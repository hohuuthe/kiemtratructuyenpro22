import { consumeSecurityAttempt } from '../../../src/security-rate-limit';
import {
  ensureFaceAuthSchema,
  generateRandomChallengeBase64Url
} from '../../../src/face-auth-core';
import {
  verifyAuthSession,
  checkIsAdmin,
  getDynamicSecret,
  getDatabase
} from '../exam/utils';
import { faceJson, faceOptions, getTenantCacheKey, readFaceFeatureEnabled } from './_http';

interface Env {
  NEON_DATABASE_URL?: string;
  DATABASE_URL?: string;
  DB?: any;
  JWT_SECRET?: string;
}

const CHALLENGE_TTL_MS = 2 * 60_000;

export const onRequestOptions: PagesFunction<Env> = async ({ request }) => {
  return faceOptions(request, 'POST, OPTIONS');
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const db = getDatabase(context);
  if (!db) {
    return faceJson(request, { error: 'Database not configured.' }, 500, 'POST, OPTIONS');
  }

  try {
    const body: any = await request.json().catch(() => ({}));
    const purpose = body?.purpose === 'enroll' ? 'enroll' : 'login';

    const enabled = await readFaceFeatureEnabled(db);
    let authUser: any = null;

    if (purpose === 'enroll') {
      const header = request.headers.get('Authorization') || '';
      if (!header.startsWith('Bearer ') || !header.slice(7).trim()) {
        return faceJson(request, { error: 'Vui lòng đăng nhập trước khi đăng ký khuôn mặt.' }, 401, 'POST, OPTIONS');
      }
      const secret = await getDynamicSecret(db, env.JWT_SECRET);
      authUser = await verifyAuthSession(header.slice(7).trim(), secret, db);
      if (!authUser || !authUser.id) {
        return faceJson(request, { error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' }, 401, 'POST, OPTIONS');
      }
      if (!enabled && !checkIsAdmin(authUser)) {
        return faceJson(request, { error: 'Tính năng đăng nhập khuôn mặt AI hiện đang tắt.', code: 'FEATURE_DISABLED' }, 503, 'POST, OPTIONS');
      }
    } else if (!enabled) {
      return faceJson(request, { error: 'Tính năng đăng nhập khuôn mặt AI hiện đang tắt.', code: 'FEATURE_DISABLED' }, 503, 'POST, OPTIONS');
    }

    const isAnonOneToMany = purpose === 'login' && !String(body?.username ?? '').trim();
    const limit = await consumeSecurityAttempt(
      db,
      request,
      `face-challenge-${purpose}`,
      authUser?.id || (isAnonOneToMany ? '__anon_1n__' : String(body?.username || '__anon__')),
      { maxAttempts: isAnonOneToMany ? 60 : 20, windowMs: 5 * 60_000, blockMs: isAnonOneToMany ? 3 * 60_000 : 5 * 60_000 }
    );
    if (!limit.allowed) {
      return faceJson(
        request,
        {
          error: 'Bạn yêu cầu quét khuôn mặt quá nhanh. Vui lòng thử lại sau ít phút.',
          code: 'FACE_RATE_LIMITED',
          retry_after_seconds: limit.retryAfterSeconds
        },
        429,
        'POST, OPTIONS',
        { 'Retry-After': String(limit.retryAfterSeconds) }
      );
    }

    await ensureFaceAuthSchema(db, getTenantCacheKey(db));
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const expiresAtIso = new Date(now + CHALLENGE_TTL_MS).toISOString();
    const challenge = await generateRandomChallengeBase64Url(32);

    // Tự dọn rác xác suất (15%) để vừa giữ bảng gọn nhẹ vừa giảm 85% lượt ghi Neon free-tier
    if (Math.random() < 0.15) {
      try {
        const cleanupCutoff = new Date(now - 10 * 60_000).toISOString();
        await db.prepare('DELETE FROM face_challenges WHERE expires_at < ?').bind(cleanupCutoff).run();
      } catch {}
    }

    await db
      .prepare(
        `INSERT INTO face_challenges (id, challenge, account_id, purpose, liveness_action, expires_at, used_at, created_at)
         VALUES (?, ?, ?, ?, 'blink', ?, NULL, ?)`
      )
      .bind(
        crypto.randomUUID(),
        challenge,
        authUser?.id ? String(authUser.id) : null,
        purpose,
        expiresAtIso,
        nowIso
      )
      .run();

    return faceJson(
      request,
      {
        challenge,
        purpose,
        livenessAction: 'blink',
        expiresInSeconds: Math.floor(CHALLENGE_TTL_MS / 1000)
      },
      200,
      'POST, OPTIONS'
    );
  } catch (e: any) {
    return faceJson(request, { error: e?.message || 'Không thể tạo phiên quét khuôn mặt.' }, 500, 'POST, OPTIONS');
  }
};

import { consumeSecurityAttempt } from '../../../src/security-rate-limit';
import { getAccountAccessStatus } from '../../../src/account-expiry';
import {
  FACE_MODEL_VERSION,
  FaceCandidate,
  decodeStoredFaceVectors,
  encryptFacePayload,
  ensureFaceAuthSchema,
  findDuplicateFaceOwner,
  hashClientIp,
  invalidateFaceCandidatesCache,
  validateEnrollmentVectors
} from '../../../src/face-auth-core';
import {
  verifyAuthSession,
  checkIsAdmin,
  getDynamicSecret,
  getDatabase
} from '../exam/utils';
import {
  faceJson,
  faceOptions,
  getTenantCacheKey,
  readFaceFeatureEnabled,
  writeFaceAuditLog
} from './_http';

interface Env {
  NEON_DATABASE_URL?: string;
  DATABASE_URL?: string;
  DB?: any;
  JWT_SECRET?: string;
}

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
    const header = request.headers.get('Authorization') || '';
    if (!header.startsWith('Bearer ') || !header.slice(7).trim()) {
      return faceJson(request, { error: 'Vui lòng đăng nhập trước khi đăng ký khuôn mặt.' }, 401, 'POST, OPTIONS');
    }

    const secret = await getDynamicSecret(db, env.JWT_SECRET);
    const user: any = await verifyAuthSession(header.slice(7).trim(), secret, db);
    if (!user || !user.id) {
      return faceJson(request, { error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' }, 401, 'POST, OPTIONS');
    }

    const enabled = await readFaceFeatureEnabled(db);
    if (!enabled && !checkIsAdmin(user)) {
      return faceJson(request, { error: 'Tính năng đăng nhập khuôn mặt AI hiện đang tắt.', code: 'FEATURE_DISABLED' }, 503, 'POST, OPTIONS');
    }

    const limit = await consumeSecurityAttempt(db, request, 'face-enroll', user.id, {
      maxAttempts: 10,
      windowMs: 10 * 60_000,
      blockMs: 10 * 60_000
    });
    if (!limit.allowed) {
      return faceJson(
        request,
        {
          error: 'Bạn đã thao tác đăng ký khuôn mặt quá nhiều lần. Vui lòng thử lại sau.',
          code: 'FACE_RATE_LIMITED',
          retry_after_seconds: limit.retryAfterSeconds
        },
        429,
        'POST, OPTIONS',
        { 'Retry-After': String(limit.retryAfterSeconds) }
      );
    }

    const body: any = await request.json().catch(() => null);
    const challenge = String(body?.challenge ?? '').trim();
    const consent = body?.consent === true;
    const rawVectors = body?.vectors;
    const deviceLabel = String(body?.device_label ?? body?.deviceLabel ?? 'Camera thiết bị')
      .trim()
      .slice(0, 120) || 'Camera thiết bị';

    if (!consent) {
      return faceJson(
        request,
        { error: 'Bạn cần đồng ý lưu dữ liệu vector khuôn mặt để kích hoạt tính năng này.' },
        400,
        'POST, OPTIONS'
      );
    }

    if (!challenge) {
      return faceJson(request, { error: 'Thiếu mã xác thực phiên quét khuôn mặt.' }, 400, 'POST, OPTIONS');
    }

    const tenantKey = getTenantCacheKey(db);
    await ensureFaceAuthSchema(db, tenantKey);

    const nowIso = new Date().toISOString();
    const ipHash = await hashClientIp(request);

    // Tiêu thụ challenge dùng 1 lần gắn đúng với tài khoản hiện tại
    const consumed: any = await db
      .prepare(
        `UPDATE face_challenges
         SET used_at = ?
         WHERE challenge = ?
           AND purpose = 'enroll'
           AND account_id = ?
           AND used_at IS NULL
           AND expires_at > ?
         RETURNING id`
      )
      .bind(nowIso, challenge, String(user.id), nowIso)
      .first();

    if (!consumed?.id) {
      return faceJson(
        request,
        { error: 'Phiên quét khuôn mặt đã hết hạn hoặc đã được sử dụng. Vui lòng thử lại.' },
        401,
        'POST, OPTIONS'
      );
    }

    // Kiểm tra chống trùng khuôn mặt với các tài khoản đang hoạt động khác trong cùng tenant
    // (loại trừ tài khoản đã khóa/hết hạn để đồng nhất với luồng đăng nhập, tránh khóa oan tài khoản mới)
    const existingOthersRes = await db
      .prepare(
        `SELECT fb.account_id, fb.vectors_json, a.role,
                a.id AS acc_id, a.password, a.is_active, a.expiry_date,
                u.is_active AS profile_active, u.expiry_date AS profile_expiry_date
         FROM face_biometrics fb
         JOIN accounts a ON a.id = fb.account_id
         LEFT JOIN users u ON u.id = COALESCE(a.user_id, a.id)
         WHERE fb.account_id != ?
           AND COALESCE(a.is_active, 1) != 0`
      )
      .bind(String(user.id))
      .all();

    const otherCandidates: FaceCandidate[] = (
      await Promise.all(
        (existingOthersRes?.results || []).map(async (row: any) => {
          const access = getAccountAccessStatus({
            id: row.acc_id || row.account_id,
            password: row.password,
            is_active: row.is_active,
            expiry_date: row.expiry_date,
            profile_active: row.profile_active,
            profile_expiry_date: row.profile_expiry_date
          });
          if (!access.allowed) return null;
          const vectors = await decodeStoredFaceVectors(row.vectors_json, secret);
          if (vectors.length === 0) return null;
          return {
            accountId: String(row.account_id),
            role: String(row.role || 'user'),
            vectors
          };
        })
      )
    ).filter((c: FaceCandidate | null): c is FaceCandidate => Boolean(c));

    const validation = validateEnrollmentVectors(rawVectors, otherCandidates);
    if (!validation.valid || !validation.vectors) {
      const reasonDetail =
        validation.reasonCode === 'FACE_ALREADY_REGISTERED'
          ? `FACE_ALREADY_REGISTERED:c=${validation.duplicateCentroidDistance ?? 'na'}:cos=${validation.duplicateCosine ?? 'na'}:md=${validation.duplicateMedianDistance ?? 'na'}:m=${validation.duplicateMatchedCount ?? 'na'}/${Array.isArray(rawVectors) ? rawVectors.length : 0}`
          : validation.reasonCode || 'ENROLL_INVALID';
      await writeFaceAuditLog(db, {
        accountId: String(user.id),
        eventType: 'enroll',
        mode: 'enroll',
        distance: validation.duplicateDistance ?? null,
        success: false,
        reason: reasonDetail,
        ipHash
      });
      return faceJson(
        request,
        {
          error: validation.error || 'Mẫu khuôn mặt chưa đạt chuẩn.',
          code: validation.reasonCode || 'ENROLL_INVALID'
        },
        validation.reasonCode === 'FACE_ALREADY_REGISTERED' ? 409 : 400,
        'POST, OPTIONS'
      );
    }

    const vectorsJson = await encryptFacePayload(validation.vectors, secret);

    // Lưu bản ghi trước đó (nếu đang cập nhật lại) để khôi phục an toàn nếu phát sinh tranh chấp đồng thời
    const previousOwnRow: any = await db
      .prepare(
        `SELECT vectors_json, model_version, device_label, consent_at, created_at, updated_at, last_used_at
         FROM face_biometrics
         WHERE account_id = ?
         LIMIT 1`
      )
      .bind(String(user.id))
      .first();

    await db
      .prepare(
        `INSERT INTO face_biometrics (
          id, account_id, vectors_json, model_version, device_label, consent_at, created_at, updated_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(account_id) DO UPDATE SET
          vectors_json = excluded.vectors_json,
          model_version = excluded.model_version,
          device_label = excluded.device_label,
          consent_at = excluded.consent_at,
          updated_at = excluded.updated_at`
      )
      .bind(
        crypto.randomUUID(),
        String(user.id),
        vectorsJson,
        FACE_MODEL_VERSION,
        deviceLabel,
        nowIso,
        nowIso,
        nowIso
      )
      .run();

    // Hậu kiểm chống race condition: nếu 2 tài khoản bấm đăng ký cùng 1 khuôn mặt ở đúng 1 mili-giây,
    // giữ lại bản ghi sớm hơn theo (updated_at, account_id) và hoàn tác bản ghi thua cuộc.
    const postCheckRes = await db
      .prepare(
        `SELECT fb.account_id, fb.vectors_json, fb.updated_at, a.role,
                a.id AS acc_id, a.password, a.is_active, a.expiry_date,
                u.is_active AS profile_active, u.expiry_date AS profile_expiry_date
         FROM face_biometrics fb
         JOIN accounts a ON a.id = fb.account_id
         LEFT JOIN users u ON u.id = COALESCE(a.user_id, a.id)
         WHERE fb.account_id != ?
           AND COALESCE(a.is_active, 1) != 0`
      )
      .bind(String(user.id))
      .all();

    let concurrentWinner: any = null;
    let concurrentDupStats: {
      distance: number;
      centroidDistance: number;
      medianDistance: number;
      cosine: number;
      matchedCount: number;
    } | null = null;
    for (const row of postCheckRes?.results || []) {
      const access = getAccountAccessStatus({
        id: row.acc_id || row.account_id,
        password: row.password,
        is_active: row.is_active,
        expiry_date: row.expiry_date,
        profile_active: row.profile_active,
        profile_expiry_date: row.profile_expiry_date
      });
      if (!access.allowed) continue;
      const otherVecs = await decodeStoredFaceVectors(row.vectors_json, secret);
      if (otherVecs.length === 0) continue;
      const dup = findDuplicateFaceOwner(validation.vectors!, [
        { accountId: String(row.account_id), role: String(row.role || 'user'), vectors: otherVecs }
      ]);
      if (!dup) continue;
      const otherTs = String(row.updated_at || '');
      const myId = String(user.id);
      const otherId = String(row.account_id);
      if (otherTs < nowIso || (otherTs === nowIso && otherId < myId)) {
        concurrentWinner = row;
        concurrentDupStats = dup;
        break;
      }
    }

    if (concurrentWinner) {
      if (previousOwnRow?.vectors_json) {
        await db
          .prepare(
            `UPDATE face_biometrics
             SET vectors_json = ?, model_version = ?, device_label = ?, consent_at = ?, updated_at = ?
             WHERE account_id = ?`
          )
          .bind(
            previousOwnRow.vectors_json,
            previousOwnRow.model_version,
            previousOwnRow.device_label,
            previousOwnRow.consent_at,
            previousOwnRow.updated_at,
            String(user.id)
          )
          .run();
      } else {
        await db.prepare('DELETE FROM face_biometrics WHERE account_id = ?').bind(String(user.id)).run();
      }
      invalidateFaceCandidatesCache(tenantKey);
      await writeFaceAuditLog(db, {
        accountId: String(user.id),
        eventType: 'enroll',
        mode: 'enroll',
        distance: concurrentDupStats?.distance ?? null,
        success: false,
        reason: `FACE_ALREADY_REGISTERED_RACE:c=${concurrentDupStats?.centroidDistance ?? 'na'}:cos=${concurrentDupStats?.cosine ?? 'na'}:md=${concurrentDupStats?.medianDistance ?? 'na'}:m=${concurrentDupStats?.matchedCount ?? 'na'}/${validation.vectors!.length}`,
        ipHash
      });
      return faceJson(
        request,
        {
          error: 'Khuôn mặt này vừa được liên kết với một tài khoản khác trên hệ thống.',
          code: 'FACE_ALREADY_REGISTERED'
        },
        409,
        'POST, OPTIONS'
      );
    }

    invalidateFaceCandidatesCache(tenantKey);

    await writeFaceAuditLog(db, {
      accountId: String(user.id),
      eventType: 'enroll',
      mode: 'enroll',
      success: true,
      reason: `samples:${validation.vectors.length}`,
      ipHash
    });

    return faceJson(
      request,
      {
        success: true,
        sampleCount: validation.vectors.length,
        updated_at: nowIso,
        modelVersion: FACE_MODEL_VERSION
      },
      200,
      'POST, OPTIONS'
    );
  } catch (e: any) {
    return faceJson(request, { error: e?.message || 'Không thể lưu dữ liệu khuôn mặt.' }, 500, 'POST, OPTIONS');
  }
};

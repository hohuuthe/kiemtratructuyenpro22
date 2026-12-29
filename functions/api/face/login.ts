import {
  consumeSecurityAttempt,
  clearSecurityAttempts,
  refundSecurityAttempt
} from '../../../src/security-rate-limit';
import { getAccountAccessStatus } from '../../../src/account-expiry';
import {
  FaceCandidate,
  decodeStoredFaceVectors,
  ensureFaceAuthSchema,
  generateRandomChallengeBase64Url,
  getCachedFaceCandidates,
  getFaceSessionAnchors,
  hashClientIp,
  isPrivilegedFaceRole,
  setCachedFaceCandidates,
  setFaceSessionAnchor,
  verifyFaceMultiProbe
} from '../../../src/face-auth-core';
import {
  signAuthSession,
  PERSISTENT_AUTH_SESSION_TTL_SECONDS,
  DEFAULT_AUTH_SESSION_TTL_SECONDS,
  getDynamicSecret,
  getDatabase,
  ensureUserVipColumn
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

function mapRowRead(row: any): any {
  if (!row) return row;
  const mapped: any = {};
  for (const [key, val] of Object.entries(row)) {
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          mapped[key] = JSON.parse(trimmed);
        } catch {
          mapped[key] = val;
        }
      } else {
        mapped[key] = val;
      }
    } else {
      mapped[key] = val;
    }
  }
  return mapped;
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
    const enabled = await readFaceFeatureEnabled(db);
    if (!enabled) {
      return faceJson(
        request,
        { error: 'Tính năng đăng nhập bằng khuôn mặt AI hiện đang tắt.', code: 'FEATURE_DISABLED' },
        503,
        'POST, OPTIONS'
      );
    }

    const body: any = await request.json().catch(() => null);
    const challenge = String(body?.challenge ?? '').trim();
    const username = String(body?.username ?? '').trim();
    const isOneToOne = username.length > 0;
    const mode = isOneToOne ? '1:1' : '1:N';
    const vector1 = body?.vector_1 ?? body?.vector1;
    const vector2 = body?.vector_2 ?? body?.vector2;
    const rawVectorsField = Array.isArray(body?.vectors) ? body.vectors : null;
    const rawProbes: any[] = rawVectorsField
      ? rawVectorsField
      : (vector1 && vector2 ? [vector1, vector2] : []);
    const livenessRaw = body?.liveness && typeof body.liveness === 'object' ? body.liveness : null;
    const livenessMode: 'passive' | 'blink' =
      rawVectorsField && (livenessRaw?.mode === 'passive' || livenessRaw?.passiveLiveness === true)
        ? 'passive'
        : 'blink';
    const isPersistent = Boolean(body?.persistent === true || body?.remember === true);

    if (!challenge || rawProbes.length < 1 || rawProbes.length > 4) {
      return faceJson(request, { error: 'Thiếu dữ liệu xác thực khuôn mặt.' }, 400, 'POST, OPTIONS');
    }

    const limit = await consumeSecurityAttempt(
      db,
      request,
      'face-login',
      isOneToOne ? username : '__1n__',
      isOneToOne
        ? { maxAttempts: 8, windowMs: 5 * 60_000, blockMs: 10 * 60_000 }
        : { maxAttempts: 30, windowMs: 5 * 60_000, blockMs: 3 * 60_000 }
    );
    if (!limit.allowed) {
      return faceJson(
        request,
        {
          error: 'Bạn đã thử đăng nhập khuôn mặt sai quá nhiều lần. Vui lòng dùng mật khẩu hoặc thử lại sau.',
          code: 'AUTH_RATE_LIMITED',
          retry_after_seconds: limit.retryAfterSeconds
        },
        429,
        'POST, OPTIONS',
        { 'Retry-After': String(limit.retryAfterSeconds) }
      );
    }

    const tenantKey = getTenantCacheKey(db);
    await ensureFaceAuthSchema(db, tenantKey);
    const nowIso = new Date().toISOString();
    const ipHash = await hashClientIp(request);

    // Tiêu thụ challenge nguyên tử dùng 1 lần (chống Replay Attack)
    const consumed: any = await db
      .prepare(
        `UPDATE face_challenges
         SET used_at = ?
         WHERE challenge = ?
           AND purpose = 'login'
           AND used_at IS NULL
           AND expires_at > ?
         RETURNING id`
      )
      .bind(nowIso, challenge, nowIso)
      .first();

    if (!consumed?.id) {
      await writeFaceAuditLog(db, {
        eventType: 'login',
        mode,
        success: false,
        reason: 'CHALLENGE_INVALID_OR_USED',
        ipHash
      });
      return faceJson(
        request,
        { error: 'Phiên quét khuôn mặt đã hết hạn hoặc đã sử dụng. Vui lòng quét lại.', code: 'CHALLENGE_INVALID' },
        401,
        'POST, OPTIONS'
      );
    }

    const secret = await getDynamicSecret(db, env.JWT_SECRET);
    let candidates: FaceCandidate[] = [];

    if (isOneToOne) {
      // Chế độ 1:1 (dành cho Admin và mọi tài khoản nhập username trước)
      const targetRow: any = await db
        .prepare(
          `SELECT a.id, a.role, fb.vectors_json
           FROM accounts a
           LEFT JOIN face_biometrics fb ON fb.account_id = a.id
           WHERE a.username = ?
           LIMIT 1`
        )
        .bind(username)
        .first();

      if (!targetRow || !targetRow.vectors_json) {
        await writeFaceAuditLog(db, {
          accountId: targetRow?.id || null,
          eventType: 'login',
          mode,
          success: false,
          reason: 'FACE_NOT_ENROLLED',
          ipHash
        });
        return faceJson(
          request,
          { error: 'Không nhận diện được khuôn mặt khớp với tài khoản đã đăng ký.' },
          401,
          'POST, OPTIONS'
        );
      }

      const vectors = await decodeStoredFaceVectors(targetRow.vectors_json, secret);
      if (vectors.length > 0) {
        candidates = [{
          accountId: String(targetRow.id),
          role: String(targetRow.role || 'user'),
          vectors
        }];
      }
    } else {
      // Chế độ 1:N (dành cho Học sinh & Giáo viên; tài khoản Admin luôn bị loại khỏi tập ứng viên ngay phía server)
      const cached = getCachedFaceCandidates(tenantKey);
      if (cached) {
        candidates = cached;
      } else {
        const res = await db
          .prepare(
            `SELECT fb.account_id, fb.vectors_json, a.role, u.target_audience,
                    a.id AS acc_id, a.password, a.is_active, a.expiry_date,
                    u.is_active AS profile_active, u.expiry_date AS profile_expiry_date
             FROM face_biometrics fb
             JOIN accounts a ON a.id = fb.account_id
             LEFT JOIN users u ON u.id = COALESCE(a.user_id, a.id)
             WHERE COALESCE(a.is_active, 1) != 0`
          )
          .all();

        const loaded: FaceCandidate[] = [];
        for (const row of res?.results || []) {
          if (isPrivilegedFaceRole(row.role, row.target_audience)) continue;
          const candidateAccess = getAccountAccessStatus({
            id: row.acc_id || row.account_id,
            password: row.password,
            is_active: row.is_active,
            expiry_date: row.expiry_date,
            profile_active: row.profile_active,
            profile_expiry_date: row.profile_expiry_date
          });
          if (!candidateAccess.allowed) continue;
          const vectors = await decodeStoredFaceVectors(row.vectors_json, secret);
          if (vectors.length === 0) continue;
          loaded.push({
            accountId: String(row.account_id),
            role: String(row.role || 'user'),
            vectors
          });
        }
        setCachedFaceCandidates(tenantKey, loaded);
        candidates = loaded;
      }

      if (candidates.length === 0) {
        return faceJson(
          request,
          {
            error: 'Chưa có học sinh hoặc giáo viên nào đăng ký khuôn mặt. Nếu bạn là Quản trị viên, vui lòng nhập tên đăng nhập trước khi quét.'
          },
          401,
          'POST, OPTIONS'
        );
      }
    }

    const verification = verifyFaceMultiProbe(rawProbes, candidates, {
      requireSeparation: !isOneToOne,
      livenessMode,
      liveness: livenessRaw
        ? {
            mode: livenessMode,
            blinkCount: livenessRaw.blinkCount,
            durationMs: livenessRaw.durationMs,
            avgMotion: livenessRaw.avgMotion,
            lumaStd: livenessRaw.lumaStd,
            clippedRatio: livenessRaw.clippedRatio,
            poseDelta: livenessRaw.poseDelta
          }
        : null,
      sessionAnchors: getFaceSessionAnchors(tenantKey)
    });

    // Tầng 1 chưa đủ độ chắc chắn / nghi ngờ ánh sáng biên → hoàn trả lượt sai & trả HTTP 428 kèm nextChallenge (0-RTT)
    if (verification.requireBlink) {
      await refundSecurityAttempt(db, 'face-login', limit.keyHash);
      const stepUpLimit = await consumeSecurityAttempt(
        db,
        request,
        'face-428',
        isOneToOne ? username : '__1n__',
        { maxAttempts: 40, windowMs: 5 * 60_000, blockMs: 3 * 60_000 }
      );
      if (!stepUpLimit.allowed) {
        return faceJson(
          request,
          {
            error: 'Bạn yêu cầu quét khuôn mặt quá nhanh. Vui lòng thử lại sau ít phút.',
            code: 'FACE_RATE_LIMITED',
            retry_after_seconds: stepUpLimit.retryAfterSeconds
          },
          429,
          'POST, OPTIONS',
          { 'Retry-After': String(stepUpLimit.retryAfterSeconds) }
        );
      }

      const nextChallenge = await generateRandomChallengeBase64Url(32);
      const nextExpiresAt = new Date(Date.now() + 2 * 60_000).toISOString();
      await db
        .prepare(
          `INSERT INTO face_challenges (id, challenge, account_id, purpose, liveness_action, expires_at, used_at, created_at)
           VALUES (?, ?, NULL, 'login', 'blink', ?, NULL, ?)`
        )
        .bind(crypto.randomUUID(), nextChallenge, nextExpiresAt, nowIso)
        .run();

      await writeFaceAuditLog(db, {
        eventType: 'login',
        mode,
        distance: verification.distance ?? null,
        success: false,
        reason: verification.reasonCode || 'BORDERLINE_NEED_BLINK',
        ipHash
      });

      return faceJson(
        request,
        {
          matched: false,
          requireBlink: true,
          nextChallenge,
          code: 'BLINK_REQUIRED',
          error: 'Vui lòng nháy mắt 1 lần để xác nhận người thật.'
        },
        428,
        'POST, OPTIONS'
      );
    }

    if (!verification.valid || !verification.accountId) {
      await writeFaceAuditLog(db, {
        eventType: 'login',
        mode,
        distance: verification.distance ?? null,
        success: false,
        reason: verification.reasonCode || 'FACE_NOT_MATCHED',
        ipHash
      });
      const message =
        !isOneToOne && verification.reasonCode === 'FACE_NOT_MATCHED'
          ? 'Không nhận diện được khuôn mặt khớp. Nếu bạn là Quản trị viên, vui lòng nhập tên đăng nhập trước khi quét.'
          : verification.error || 'Không nhận diện được khuôn mặt khớp.';
      return faceJson(
        request,
        { error: message, code: verification.reasonCode || 'FACE_NOT_MATCHED' },
        401,
        'POST, OPTIONS'
      );
    }

    await ensureUserVipColumn(db);

    // Luôn đọc lại dữ liệu tài khoản tươi mới từ CSDL trước khi cấp JWT (chống đăng nhập vào tài khoản đã khóa/hết hạn)
    const accountRow: any = await db
      .prepare(
        `SELECT accounts.id, accounts.user_id, accounts.username, accounts.password, accounts.role,
                accounts.is_active, accounts.expiry_date, accounts.created_at,
                users.full_name, users.phone_number, users.target_audience, users.donvi, users.lop,
                users.gender, users.dob, users.address, users.occupation, users.payment_status,
                users.payment_method, users.is_vip,
                users.is_active AS profile_active, users.expiry_date AS profile_expiry_date
         FROM accounts
         LEFT JOIN users ON users.id = COALESCE(accounts.user_id, accounts.id)
         WHERE accounts.id = ?
         LIMIT 1`
      )
      .bind(verification.accountId)
      .first();

    if (!accountRow || !accountRow.password) {
      return faceJson(request, { error: 'Tài khoản không còn tồn tại.' }, 401, 'POST, OPTIONS');
    }

    // Chặn tuyệt đối tài khoản đặc quyền nếu vì lý do gì đó lọt qua luồng 1:N
    if (!isOneToOne && isPrivilegedFaceRole(accountRow.role, accountRow.target_audience)) {
      await writeFaceAuditLog(db, {
        accountId: String(accountRow.id),
        eventType: 'login',
        mode,
        distance: verification.distance ?? null,
        success: false,
        reason: 'PRIVILEGED_ROLE_REQUIRES_USERNAME',
        ipHash
      });
      return faceJson(
        request,
        {
          error: 'Tài khoản Quản trị viên bắt buộc nhập tên đăng nhập trước khi quét khuôn mặt.',
          code: 'USERNAME_REQUIRED_FOR_ROLE'
        },
        403,
        'POST, OPTIONS'
      );
    }

    const accessStatus = getAccountAccessStatus(accountRow);
    if (!accessStatus.allowed) {
      await writeFaceAuditLog(db, {
        accountId: String(accountRow.id),
        eventType: 'login',
        mode,
        distance: verification.distance ?? null,
        success: false,
        reason: accessStatus.reason || 'ACCOUNT_INACTIVE',
        ipHash
      });
      if (accessStatus.reason === 'expired') {
        return faceJson(
          request,
          { error: 'Tài khoản đã hết hạn. Vui lòng liên hệ quản trị viên để gia hạn.', code: 'ACCOUNT_EXPIRED' },
          403,
          'POST, OPTIONS'
        );
      }
      if (accessStatus.reason === 'invalid_expiry') {
        return faceJson(
          request,
          { error: 'Thời hạn tài khoản không hợp lệ. Vui lòng liên hệ quản trị viên.', code: 'ACCOUNT_EXPIRY_INVALID' },
          403,
          'POST, OPTIONS'
        );
      }
      return faceJson(
        request,
        { error: 'Tài khoản của bạn đã bị khóa hoặc chưa được kích hoạt.', code: 'ACCOUNT_INACTIVE' },
        403,
        'POST, OPTIONS'
      );
    }

    await clearSecurityAttempts(db, 'face-login', limit.keyHash);

    if (verification.canSaveAnchor && verification.anchorVector) {
      setFaceSessionAnchor(tenantKey, String(accountRow.id), verification.anchorVector);
    }

    try {
      await db
        .prepare('UPDATE face_biometrics SET last_used_at = ? WHERE account_id = ?')
        .bind(nowIso, String(accountRow.id))
        .run();
    } catch {}

    await writeFaceAuditLog(db, {
      accountId: String(accountRow.id),
      eventType: 'login',
      mode,
      distance: verification.distance ?? null,
      success: true,
      reason: verification.fastPass ? 'OK_FAST_PASS' : 'OK',
      ipHash
    });

    const account = mapRowRead(accountRow);
    const finalTargetAudience =
      account.target_audience ||
      (account.role === 'admin'
        ? 'Quản trị viên'
        : account.role === 'teacher' || account.role === 'giáo viên'
          ? 'Giáo viên'
          : 'Học sinh');
    const finalFullName = account.full_name || account.username;
    account.target_audience = finalTargetAudience;
    account.full_name = finalFullName;
    account.is_vip = Boolean(Number(account.is_vip || 0));

    const sessionTtl = isPersistent ? PERSISTENT_AUTH_SESSION_TTL_SECONDS : DEFAULT_AUTH_SESSION_TTL_SECONDS;
    const token = await signAuthSession(
      account,
      {
        id: account.id,
        user_id: account.user_id || account.id,
        role: account.role,
        target_audience: finalTargetAudience,
        full_name: finalFullName,
        username: account.username,
        donvi: account.donvi || '',
        lop: account.lop || '',
        is_vip: account.is_vip,
        persistent: isPersistent,
        login_method: 'face_ai'
      },
      secret,
      String(db.connectionUrl || ''),
      sessionTtl
    );

    const { password: _passwordHash, ...safeAccount } = account;
    return faceJson(
      request,
      {
        data: safeAccount,
        token,
        error: null,
        fastPass: Boolean(verification.fastPass),
        confidencePct: verification.confidencePct
      },
      200,
      'POST, OPTIONS'
    );
  } catch (e: any) {
    return faceJson(request, { error: e?.message || 'Lỗi xác thực khuôn mặt.' }, 500, 'POST, OPTIONS');
  }
};

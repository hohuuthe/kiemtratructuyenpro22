import {
  verifyAuthSession,
  getDynamicSecret,
  checkIsAdmin,
  checkIsTeacherOrAdmin,
  getEffectiveDb
} from './exam/utils';
import {
  ensurePushNotificationTables,
  normalizeUserPushRole,
  sanitizeNotificationUrl
} from '../_lib/pushSchema';
import {
  MAX_SUBSCRIPTIONS_PER_BATCH,
  validatePushSubscriptionObject,
  type PushSubscriptionPayload
} from '../_lib/webPushEdge';
import {
  isFcmEndpoint,
  extractFcmTokenFromEndpoint,
  validateFcmRegistrationToken
} from '../_lib/fcmEdge';
import {
  checkPushChannelsReady,
  deleteExpiredPushEndpoints,
  dispatchPushInBatches,
  extractSubscriptionsFromRows
} from '../_lib/pushDispatch';

interface Env {
  NEON_DATABASE_URL?: string;
  DATABASE_URL?: string;
  JWT_SECRET?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  FCM_SERVICE_ACCOUNT_JSON?: string;
}

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Tenant-Slug',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function jsonResponse(payload: any, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

async function getTeacherAllowedClasses(db: any, user: any): Promise<string[]> {
  try {
    const teacherIds = Array.from(new Set([String(user.id || ''), String(user.user_id || '')].filter(Boolean)));
    if (teacherIds.length === 0) return [];
    const placeholders = teacherIds.map(() => '?').join(', ');
    const rows = await db
      .prepare(`SELECT DISTINCT class_name FROM teacher_classes WHERE teacher_id IN (${placeholders})`)
      .bind(...teacherIds)
      .all();
    return (rows?.results || [])
      .map((r: any) => String(r.class_name || '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

// deleteExpiredEndpoints now provided by ../_lib/pushDispatch

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    let db: any;
    try {
      db = getEffectiveDb(context);
    } catch (dbErr) {
      if ((context.env as any)?.DB) {
        db = (context.env as any).DB;
      } else {
        throw dbErr;
      }
    }
    if (!db) {
      return jsonResponse({ error: 'Database not configured.' }, 503);
    }

    const authHeader = context.request.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: 'Vui lòng đăng nhập để gửi thông báo đẩy.' }, 401);
    }

    const token = authHeader.slice(7).trim();
    const secret = await getDynamicSecret(db, context.env?.JWT_SECRET);
    const user = await verifyAuthSession(token, secret, db);
    if (!user || !user.id) {
      return jsonResponse({ error: 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ.' }, 401);
    }

    await ensurePushNotificationTables(db);

    const vapidEnv = {
      VAPID_PUBLIC_KEY: context.env?.VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY: context.env?.VAPID_PRIVATE_KEY,
      VAPID_SUBJECT: context.env?.VAPID_SUBJECT
    };
    const fcmEnv = {
      FIREBASE_SERVICE_ACCOUNT_JSON: context.env?.FIREBASE_SERVICE_ACCOUNT_JSON,
      FCM_SERVICE_ACCOUNT_JSON: context.env?.FCM_SERVICE_ACCOUNT_JSON
    };
    const { vapidStatus, fcmStatus, anyChannelReady } = await checkPushChannelsReady(vapidEnv, fcmEnv);
    if (!anyChannelReady) {
      return jsonResponse(
        {
          error: vapidStatus.message,
          reasonCode: vapidStatus.reasonCode,
          vapidConfigured: false,
          fcmConfigured: fcmStatus.readyToSend
        },
        503
      );
    }

    const body: any = await context.request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return jsonResponse({ error: 'Dữ liệu yêu cầu không hợp lệ.' }, 400);
    }

    const title = String(body.title || '').trim().slice(0, 120);
    const messageBody = String(body.body || '').trim().slice(0, 500);
    if (!title || !messageBody) {
      return jsonResponse({ error: 'Vui lòng nhập đầy đủ tiêu đề và nội dung thông báo.' }, 400);
    }

    const safeUrl = sanitizeNotificationUrl(body.url);
    const rawTag = String(body.tag || 'system-notif').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'system-notif';
    const urgency = (['very-low', 'low', 'normal', 'high'].includes(String(body.urgency || ''))
      ? String(body.urgency)
      : 'high') as 'very-low' | 'low' | 'normal' | 'high';
    const ttl = Math.max(60, Math.min(2419200, Number(body.ttl ?? 86400) || 86400));

    const userId = String(user.user_id || user.id);
    const userRole = normalizeUserPushRole(user);
    const isAdmin = checkIsAdmin(user);
    const isTeacherOrAdmin = checkIsTeacherOrAdmin(user);

    // Target resolution mode
    const rawTargetType = String(body.targetType || (Array.isArray(body.subscriptions) ? 'explicit' : 'self')).trim().toLowerCase();
    const targetValue = String(body.targetValue || '').trim().slice(0, 160);
    const offset = Math.max(0, Math.floor(Number(body.offset || 0) || 0));
    const requestedLimit = Math.floor(Number(body.limit || 25) || 25);
    const limit = Math.max(1, Math.min(MAX_SUBSCRIPTIONS_PER_BATCH, requestedLimit));
    const existingNotificationId = String(body.notificationId || '').trim().slice(0, 80);

    // Authorization matrix
    if (rawTargetType !== 'self') {
      if (!isTeacherOrAdmin) {
        return jsonResponse({ error: 'Chỉ Quản trị viên hoặc Giáo viên mới được gửi thông báo hàng loạt.' }, 403);
      }
      if (!isAdmin) {
        if (rawTargetType === 'all' || rawTargetType === 'donvi' || rawTargetType === 'explicit') {
          return jsonResponse({ error: 'Giáo viên chỉ được gửi thông báo cho học sinh thuộc lớp/phạm vi phụ trách hoặc thiết bị của chính mình.' }, 403);
        }
        if (rawTargetType === 'role' && targetValue !== 'student') {
          return jsonResponse({ error: 'Giáo viên chỉ được gửi thông báo cho nhóm Học sinh thuộc phạm vi phụ trách.' }, 403);
        }
      }
    }

    let subscriptionsToSend: PushSubscriptionPayload[] = [];
    let fcmTokensToSend: string[] = [];
    let totalDevices = 0;
    let storedTargetType = rawTargetType;
    let storedTargetValue = targetValue;

    if (rawTargetType === 'explicit' && Array.isArray(body.subscriptions)) {
      if (body.subscriptions.length > MAX_SUBSCRIPTIONS_PER_BATCH) {
        return jsonResponse(
          { error: `Mỗi batch chỉ được gửi tối đa ${MAX_SUBSCRIPTIONS_PER_BATCH} thiết bị.` },
          400
        );
      }
      for (const item of body.subscriptions) {
        const subObj = item?.subscription || item;
        if (subObj?.type === 'fcm' || subObj?.fcmToken || isFcmEndpoint(String(subObj?.endpoint || ''))) {
          const rawToken = subObj?.token || subObj?.fcmToken || extractFcmTokenFromEndpoint(String(subObj?.endpoint || ''));
          const fcmCheck = validateFcmRegistrationToken(rawToken);
          if (fcmCheck.valid && fcmCheck.token) {
            fcmTokensToSend.push(fcmCheck.token);
          }
        } else {
          const checked = validatePushSubscriptionObject(subObj);
          if (checked.valid && checked.normalized) {
            subscriptionsToSend.push(checked.normalized);
          }
        }
      }
      totalDevices = subscriptionsToSend.length + fcmTokensToSend.length;
      storedTargetType = 'explicit';
    } else {
      // Build parameterized WHERE clause on push_subscriptions
      let whereSql = '1 = 1';
      const whereParams: any[] = [];

      if (rawTargetType === 'self') {
        whereSql = 'user_id = ?';
        whereParams.push(userId);
        storedTargetType = 'self';
        storedTargetValue = userId;
      } else if (rawTargetType === 'all') {
        whereSql = '1 = 1';
        storedTargetType = 'all';
        storedTargetValue = '';
      } else if (rawTargetType === 'role') {
        const allowedRoles = new Set(['student', 'teacher', 'admin']);
        if (!allowedRoles.has(targetValue)) {
          return jsonResponse({ error: 'Nhóm vai trò nhận thông báo không hợp lệ.' }, 400);
        }
        if (isAdmin) {
          whereSql = 'role = ?';
          whereParams.push(targetValue);
        } else {
          // Teacher sending to their students
          const allowedClasses = await getTeacherAllowedClasses(db, user);
          const teacherDonvi = String(user.donvi || '').trim();
          if (allowedClasses.length > 0) {
            const ph = allowedClasses.map(() => '?').join(', ');
            whereSql = `role = 'student' AND lop IN (${ph})`;
            whereParams.push(...allowedClasses);
          } else if (teacherDonvi) {
            whereSql = `role = 'student' AND donvi = ?`;
            whereParams.push(teacherDonvi);
          } else {
            return jsonResponse({ error: 'Tài khoản giáo viên chưa được phân công lớp hoặc đơn vị.' }, 403);
          }
        }
      } else if (rawTargetType === 'lop') {
        if (!targetValue) {
          return jsonResponse({ error: 'Vui lòng chọn lớp nhận thông báo.' }, 400);
        }
        if (!isAdmin) {
          const allowedClasses = await getTeacherAllowedClasses(db, user);
          const teacherDonvi = String(user.donvi || '').trim();
          if (allowedClasses.length > 0 && !allowedClasses.includes(targetValue)) {
            return jsonResponse({ error: `Bạn không được phân công giảng dạy lớp ${targetValue}.` }, 403);
          }
          if (allowedClasses.length === 0 && teacherDonvi) {
            whereSql = `role = 'student' AND lop = ? AND donvi = ?`;
            whereParams.push(targetValue, teacherDonvi);
          } else {
            whereSql = `role = 'student' AND lop = ?`;
            whereParams.push(targetValue);
          }
        } else {
          whereSql = 'lop = ?';
          whereParams.push(targetValue);
        }
      } else if (rawTargetType === 'donvi') {
        if (!targetValue) {
          return jsonResponse({ error: 'Vui lòng chọn đơn vị nhận thông báo.' }, 400);
        }
        whereSql = 'donvi = ?';
        whereParams.push(targetValue);
      } else if (rawTargetType === 'user') {
        if (!targetValue) {
          return jsonResponse({ error: 'Thiếu mã học sinh cần gửi thông báo.' }, 400);
        }

        const profileRow: any = await db
          .prepare(
            `SELECT u.id, u.full_name, u.target_audience, u.lop, u.donvi,
                    (SELECT a.id FROM accounts a WHERE a.user_id = u.id OR a.id = u.id ORDER BY CASE WHEN a.user_id = u.id THEN 0 ELSE 1 END, a.created_at DESC, a.id DESC LIMIT 1) AS account_id,
                    (SELECT a.role FROM accounts a WHERE a.user_id = u.id OR a.id = u.id ORDER BY CASE WHEN a.user_id = u.id THEN 0 ELSE 1 END, a.created_at DESC, a.id DESC LIMIT 1) AS account_role
             FROM users u
             WHERE u.id = ?
             LIMIT 1`
          )
          .bind(targetValue)
          .first();

        let targetProfile: any = profileRow;
        let linkedAccountId = String(profileRow?.account_id || '').trim();
        let linkedAccountRole = String(profileRow?.account_role || '').trim().toLowerCase();

        if (!targetProfile) {
          const accRow: any = await db
            .prepare(`SELECT id, user_id, role, lop, donvi FROM accounts WHERE id = ? OR user_id = ? LIMIT 1`)
            .bind(targetValue, targetValue)
            .first();
          if (accRow) {
            linkedAccountId = String(accRow.id || '').trim();
            linkedAccountRole = String(accRow.role || '').trim().toLowerCase();
            if (accRow.user_id) {
              targetProfile = await db
                .prepare(`SELECT id, full_name, target_audience, lop, donvi FROM users WHERE id = ? LIMIT 1`)
                .bind(String(accRow.user_id))
                .first();
            }
            if (!targetProfile) {
              targetProfile = {
                id: String(accRow.user_id || accRow.id),
                target_audience: accRow.role === 'admin' ? 'admin' : (accRow.role === 'teacher' ? 'teacher' : 'Học sinh'),
                lop: accRow.lop || '',
                donvi: accRow.donvi || ''
              };
            }
          }
        }

        if (!targetProfile) {
          return jsonResponse({ error: 'Không tìm thấy học sinh cần gửi thông báo.' }, 404);
        }

        if (!isAdmin) {
          const audLower = String(targetProfile.target_audience || '').trim().toLowerCase();
          const isTargetAdminOrTeacher =
            linkedAccountRole === 'admin' ||
            linkedAccountRole === 'teacher' ||
            audLower === 'admin' ||
            audLower === 'quản trị viên' ||
            audLower === 'teacher' ||
            audLower === 'giáo viên';
          if (isTargetAdminOrTeacher) {
            return jsonResponse({ error: 'Giáo viên chỉ được gửi thông báo trực tiếp cho học sinh.' }, 403);
          }

          const targetLop = String(targetProfile.lop || '').trim().toLowerCase();
          const targetDonvi = String(targetProfile.donvi || '').trim().toLowerCase();
          const teacherDonvi = String(user.donvi || '').trim().toLowerCase();
          const allowedClasses = (await getTeacherAllowedClasses(db, user)).map((c) => c.toLowerCase());

          if (allowedClasses.length > 0) {
            if (!targetLop || !allowedClasses.includes(targetLop)) {
              return jsonResponse({ error: 'Bạn chỉ được gửi thông báo cho học sinh thuộc lớp mình phụ trách.' }, 403);
            }
            if (teacherDonvi && targetDonvi && targetDonvi !== teacherDonvi) {
              return jsonResponse({ error: 'Bạn chỉ được gửi thông báo cho học sinh thuộc đơn vị của mình.' }, 403);
            }
          } else if (teacherDonvi) {
            if (!targetDonvi || targetDonvi !== teacherDonvi) {
              return jsonResponse({ error: 'Bạn chỉ được gửi thông báo cho học sinh thuộc đơn vị của mình.' }, 403);
            }
          } else {
            return jsonResponse({ error: 'Tài khoản giáo viên chưa được phân công lớp hoặc đơn vị.' }, 403);
          }
        }

        const canonicalUserId = String(targetProfile.id || targetValue).trim();
        const targetIds = Array.from(new Set([canonicalUserId, linkedAccountId, targetValue].filter(Boolean)));
        const idPlaceholders = targetIds.map(() => '?').join(', ');
        whereSql = `(user_id IN (${idPlaceholders}) OR account_id IN (${idPlaceholders}))`;
        whereParams.push(...targetIds, ...targetIds);
        storedTargetType = 'user';
        storedTargetValue = canonicalUserId;
      } else {
        return jsonResponse({ error: 'Loại đối tượng nhận thông báo không hợp lệ.' }, 400);
      }

      const countRow = await db
        .prepare(`SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE ${whereSql}`)
        .bind(...whereParams)
        .first();
      totalDevices = Number(countRow?.cnt || 0);

      const subRowsRes = await db
        .prepare(
          `SELECT endpoint, subscription_json
           FROM push_subscriptions
           WHERE ${whereSql}
           ORDER BY created_at ASC, id ASC
           LIMIT ? OFFSET ?`
        )
        .bind(...whereParams, limit, offset)
        .all();

      const extracted = extractSubscriptionsFromRows(subRowsRes?.results || []);
      subscriptionsToSend = extracted.webSubs;
      fcmTokensToSend = extracted.fcmTokens;
    }

    // Create notification record on first batch (offset === 0) so Notification Center displays it
    const nowIso = new Date().toISOString();
    const notificationId = existingNotificationId || ('notif_' + crypto.randomUUID());
    const shouldSaveHistory = body.saveHistory !== false && offset === 0;

    if (shouldSaveHistory) {
      await db
        .prepare(
          `INSERT INTO push_notifications (
             id, title, body, url, tag, sender_id, sender_name, sender_role,
             target_type, target_value, sent_count, failed_count, expired_count, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)
           ON CONFLICT(id) DO NOTHING`
        )
        .bind(
          notificationId,
          title,
          messageBody,
          safeUrl,
          rawTag,
          userId,
          String(user.full_name || user.username || 'Hệ thống'),
          userRole,
          storedTargetType,
          storedTargetValue,
          nowIso
        )
        .run();
    }

    const notifUrlWithId = safeUrl.includes('?')
      ? `${safeUrl}&notif_id=${encodeURIComponent(notificationId)}`
      : `${safeUrl}?open_notifications=1&notif_id=${encodeURIComponent(notificationId)}`;

    const pushPayload = {
      id: notificationId,
      title,
      body: messageBody,
      url: notifUrlWithId,
      tag: rawTag,
      senderName: String(user.full_name || user.username || 'Hệ thống'),
      createdAt: nowIso
    };

    const batchResult = await dispatchPushInBatches({
      webSubs: subscriptionsToSend,
      fcmTokens: fcmTokensToSend,
      pushPayload,
      vapidEnv,
      fcmEnv,
      ttl,
      urgency
    });

    // Automatically remove expired (404/410/UNREGISTERED) subscriptions from DB
    if (batchResult.expiredEndpoints.length > 0) {
      await deleteExpiredPushEndpoints(db, batchResult.expiredEndpoints);
    }

    // Accumulate delivery counts on notification record
    if (body.saveHistory !== false) {
      try {
        await db
          .prepare(
            `UPDATE push_notifications
             SET sent_count = COALESCE(sent_count, 0) + ?,
                 failed_count = COALESCE(failed_count, 0) + ?,
                 expired_count = COALESCE(expired_count, 0) + ?
             WHERE id = ?`
          )
          .bind(batchResult.sent, batchResult.failed, batchResult.expiredEndpoints.length, notificationId)
          .run();
      } catch (err) {
        console.warn('[WebPush] Failed to update delivery counters:', err);
      }
    }

    const processedInBatch = subscriptionsToSend.length + fcmTokensToSend.length;
    const nextOffset = offset + processedInBatch;
    const hasMore = rawTargetType !== 'explicit' && nextOffset < totalDevices && processedInBatch > 0;

    return jsonResponse({
      data: {
        notificationId,
        totalDevices,
        processed: processedInBatch,
        offset,
        nextOffset,
        hasMore,
        sent: batchResult.sent,
        failed: batchResult.failed,
        webSent: batchResult.webSent,
        androidFcmSent: batchResult.androidFcmSent,
        expiredCount: batchResult.expiredEndpoints.length,
        expiredEndpoints: batchResult.expiredEndpoints
      },
      sent: batchResult.sent,
      failed: batchResult.failed,
      expiredEndpoints: batchResult.expiredEndpoints,
      error: null
    });
  } catch (err: any) {
    return jsonResponse({ error: err?.message || 'Lỗi gửi thông báo đẩy.' }, 500);
  }
};

export const onRequestOptions: PagesFunction = async () => {
  return new Response(null, { status: 204, headers: JSON_HEADERS });
};

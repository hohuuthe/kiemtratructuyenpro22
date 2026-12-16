import {
  verifyAuthSession,
  getDynamicSecret,
  checkIsAdmin,
  checkIsTeacherOrAdmin,
  getEffectiveDb
} from './exam/utils';
import { ensurePushNotificationTables, normalizeUserPushRole } from '../_lib/pushSchema';
import { validatePushSubscriptionObject } from '../_lib/webPushEdge';
import { validateFcmRegistrationToken } from '../_lib/fcmEdge';

interface Env {
  NEON_DATABASE_URL?: string;
  DATABASE_URL?: string;
  JWT_SECRET?: string;
}

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Tenant-Slug',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'
};

function jsonResponse(payload: any, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

async function authenticateRequest(context: any): Promise<{ user: any; db: any } | { error: Response }> {
  const db = getEffectiveDb(context);
  if (!db) {
    return { error: jsonResponse({ error: 'Database not configured.' }, 503) };
  }
  const authHeader = context.request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { error: jsonResponse({ error: 'Vui lòng đăng nhập để sử dụng thông báo đẩy.' }, 401) };
  }
  const token = authHeader.slice(7).trim();
  const secret = await getDynamicSecret(db, context.env?.JWT_SECRET);
  const user = await verifyAuthSession(token, secret, db);
  if (!user || !user.id) {
    return { error: jsonResponse({ error: 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ.' }, 401) };
  }
  await ensurePushNotificationTables(db);
  return { user, db };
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

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const auth = await authenticateRequest(context);
    if ('error' in auth) return auth.error;
    const { user, db } = auth;
    const userId = String(user.user_id || user.id);

    const myRowsRes = await db
      .prepare('SELECT id, endpoint, user_agent, updated_at FROM push_subscriptions WHERE user_id = ? ORDER BY updated_at DESC')
      .bind(userId)
      .all();
    const myDevices = myRowsRes?.results || [];

    const isAdmin = checkIsAdmin(user);
    const isTeacherOrAdmin = checkIsTeacherOrAdmin(user);

    let audienceSummary: any = null;
    if (isTeacherOrAdmin) {
      if (isAdmin) {
        const statsRes = await db
          .prepare(
            `SELECT
               COUNT(*) AS total_devices,
               COUNT(DISTINCT user_id) AS total_users,
               SUM(CASE WHEN role = 'student' THEN 1 ELSE 0 END) AS student_devices,
               SUM(CASE WHEN role = 'teacher' THEN 1 ELSE 0 END) AS teacher_devices,
               SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS admin_devices
             FROM push_subscriptions`
          )
          .first();

        const classesRes = await db
          .prepare(
            `SELECT lop, COUNT(*) AS device_count
             FROM push_subscriptions
             WHERE lop IS NOT NULL AND TRIM(lop) <> ''
             GROUP BY lop
             ORDER BY lop ASC
             LIMIT 200`
          )
          .all();

        const donvisRes = await db
          .prepare(
            `SELECT donvi, COUNT(*) AS device_count
             FROM push_subscriptions
             WHERE donvi IS NOT NULL AND TRIM(donvi) <> ''
             GROUP BY donvi
             ORDER BY donvi ASC
             LIMIT 200`
          )
          .all();

        audienceSummary = {
          canBroadcastAll: true,
          totalDevices: Number(statsRes?.total_devices || 0),
          totalUsers: Number(statsRes?.total_users || 0),
          studentDevices: Number(statsRes?.student_devices || 0),
          teacherDevices: Number(statsRes?.teacher_devices || 0),
          adminDevices: Number(statsRes?.admin_devices || 0),
          classes: (classesRes?.results || []).map((r: any) => ({
            name: String(r.lop),
            devices: Number(r.device_count || 0)
          })),
          donvis: (donvisRes?.results || []).map((r: any) => ({
            name: String(r.donvi),
            devices: Number(r.device_count || 0)
          }))
        };
      } else {
        const allowedClasses = await getTeacherAllowedClasses(db, user);
        const teacherDonvi = String(user.donvi || '').trim();
        let classes: Array<{ name: string; devices: number }> = [];
        let studentDevices = 0;

        if (allowedClasses.length > 0) {
          const ph = allowedClasses.map(() => '?').join(', ');
          const cRes = await db
            .prepare(
              `SELECT lop, COUNT(*) AS device_count
               FROM push_subscriptions
               WHERE role = 'student' AND lop IN (${ph})
               GROUP BY lop
               ORDER BY lop ASC`
            )
            .bind(...allowedClasses)
            .all();
          const countMap = new Map<string, number>();
          for (const row of cRes?.results || []) {
            const cnt = Number(row.device_count || 0);
            countMap.set(String(row.lop), cnt);
            studentDevices += cnt;
          }
          classes = allowedClasses.map((name) => ({ name, devices: countMap.get(name) || 0 }));
        } else if (teacherDonvi) {
          const cRes = await db
            .prepare(
              `SELECT lop, COUNT(*) AS device_count
               FROM push_subscriptions
               WHERE role = 'student' AND donvi = ? AND lop IS NOT NULL AND TRIM(lop) <> ''
               GROUP BY lop
               ORDER BY lop ASC`
            )
            .bind(teacherDonvi)
            .all();
          classes = (cRes?.results || []).map((r: any) => {
            const cnt = Number(r.device_count || 0);
            studentDevices += cnt;
            return { name: String(r.lop), devices: cnt };
          });
        }

        audienceSummary = {
          canBroadcastAll: false,
          totalDevices: studentDevices,
          totalUsers: studentDevices,
          studentDevices,
          teacherDevices: 0,
          adminDevices: 0,
          classes,
          donvis: teacherDonvi ? [{ name: teacherDonvi, devices: studentDevices }] : []
        };
      }
    }

    return jsonResponse({
      data: {
        myDevicesCount: myDevices.length,
        myEndpoints: myDevices.map((d: any) => String(d.endpoint)),
        role: normalizeUserPushRole(user),
        canSend: isTeacherOrAdmin,
        audienceSummary
      },
      error: null
    });
  } catch (err: any) {
    return jsonResponse({ error: err?.message || 'Không thể tải trạng thái đăng ký thông báo đẩy.' }, 500);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const auth = await authenticateRequest(context);
    if ('error' in auth) return auth.error;
    const { user, db } = auth;

    const body: any = await context.request.json().catch(() => null);
    let normalizedEndpoint = '';
    let subJson = '';

    if (body?.fcmToken || body?.platform === 'android-fcm' || body?.subscription?.type === 'fcm') {
      const rawToken = body?.fcmToken || body?.subscription?.token || '';
      const fcmCheck = validateFcmRegistrationToken(rawToken);
      if (!fcmCheck.valid || !fcmCheck.token || !fcmCheck.endpoint) {
        return jsonResponse({ error: fcmCheck.reason || 'FCM token Android không hợp lệ.' }, 400);
      }
      normalizedEndpoint = fcmCheck.endpoint;
      subJson = JSON.stringify({
        type: 'fcm',
        platform: 'android',
        token: fcmCheck.token,
        endpoint: fcmCheck.endpoint
      });
    } else {
      const subCheck = validatePushSubscriptionObject(body?.subscription || body);
      if (!subCheck.valid || !subCheck.normalized) {
        return jsonResponse({ error: subCheck.reason || 'Dữ liệu PushSubscription không hợp lệ.' }, 400);
      }
      normalizedEndpoint = subCheck.normalized.endpoint;
      subJson = JSON.stringify(subCheck.normalized);
    }

    const nowIso = new Date().toISOString();
    const userId = String(user.user_id || user.id);
    const accountId = String(user.id || '');
    const username = String(user.username || '');
    const fullName = String(user.full_name || user.username || '');
    const role = normalizeUserPushRole(user);
    const donvi = String(user.donvi || '').trim();
    const lop = String(user.lop || '').trim();
    const userAgent = String(body?.userAgent || context.request.headers.get('User-Agent') || '').slice(0, 300);
    const id = 'ps_' + crypto.randomUUID();

    await db
      .prepare(
        `INSERT INTO push_subscriptions (
           id, user_id, account_id, username, full_name, role, donvi, lop,
           endpoint, subscription_json, user_agent, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET
           user_id = EXCLUDED.user_id,
           account_id = EXCLUDED.account_id,
           username = EXCLUDED.username,
           full_name = EXCLUDED.full_name,
           role = EXCLUDED.role,
           donvi = EXCLUDED.donvi,
           lop = EXCLUDED.lop,
           subscription_json = EXCLUDED.subscription_json,
           user_agent = EXCLUDED.user_agent,
           updated_at = EXCLUDED.updated_at`
      )
      .bind(
        id,
        userId,
        accountId,
        username,
        fullName,
        role,
        donvi,
        lop,
        normalizedEndpoint,
        subJson,
        userAgent,
        nowIso,
        nowIso
      )
      .run();

    const countRow = await db
      .prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE user_id = ?')
      .bind(userId)
      .first();

    return jsonResponse({
      data: {
        subscribed: true,
        endpoint: normalizedEndpoint,
        myDevicesCount: Number(countRow?.cnt || 1),
        updatedAt: nowIso
      },
      error: null
    });
  } catch (err: any) {
    return jsonResponse({ error: err?.message || 'Không thể lưu đăng ký thông báo đẩy.' }, 500);
  }
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  try {
    const auth = await authenticateRequest(context);
    if ('error' in auth) return auth.error;
    const { user, db } = auth;
    const userId = String(user.user_id || user.id);

    const url = new URL(context.request.url);
    let endpoint = String(url.searchParams.get('endpoint') || '').trim();
    if (!endpoint) {
      const body: any = await context.request.json().catch(() => null);
      endpoint = String(body?.endpoint || '').trim();
    }

    if (!endpoint) {
      return jsonResponse({ error: 'Thiếu endpoint cần hủy đăng ký.' }, 400);
    }

    await db
      .prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?')
      .bind(endpoint, userId)
      .run();

    const countRow = await db
      .prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE user_id = ?')
      .bind(userId)
      .first();

    return jsonResponse({
      data: {
        unsubscribed: true,
        myDevicesCount: Number(countRow?.cnt || 0)
      },
      error: null
    });
  } catch (err: any) {
    return jsonResponse({ error: err?.message || 'Không thể hủy đăng ký thông báo đẩy.' }, 500);
  }
};

export const onRequestOptions: PagesFunction = async () => {
  return new Response(null, { status: 204, headers: JSON_HEADERS });
};

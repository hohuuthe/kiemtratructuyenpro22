import {
  verifyAuthSession,
  getDynamicSecret,
  checkIsAdmin,
  getEffectiveDb
} from './exam/utils';
import { ensurePushNotificationTables, normalizeUserPushRole } from '../_lib/pushSchema';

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
  const db = context.env?.DB || getEffectiveDb(context);
  if (!db) return { error: jsonResponse({ error: 'Database not configured.' }, 503) };
  const authHeader = context.request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { error: jsonResponse({ error: 'Unauthorized' }, 401) };
  }
  const token = authHeader.slice(7).trim();
  const secret = await getDynamicSecret(db, context.env?.JWT_SECRET);
  const user = await verifyAuthSession(token, secret, db);
  if (!user || !user.id) {
    return { error: jsonResponse({ error: 'Phiên đăng nhập không hợp lệ.' }, 401) };
  }
  await ensurePushNotificationTables(db);
  return { user, db };
}

async function queryUserNotifications(db: any, user: any) {
  const userId = String(user.user_id || user.id);
  const accountId = String(user.id || userId);
  const userRole = normalizeUserPushRole(user);
  const userLop = String(user.lop || '').trim();
  const userDonvi = String(user.donvi || '').trim();
  const isAdmin = checkIsAdmin(user);

  const whereParts: string[] = [
    `n.target_type = 'all'`,
    `(n.target_type = 'role' AND n.target_value = ?)`,
    `(n.target_type = 'self' AND n.target_value = ?)`,
    `(n.target_type = 'user' AND n.target_value IN (?, ?))`,
    `n.sender_id = ?`
  ];
  const params: any[] = [userId, userRole, userId, userId, accountId, userId];

  if (userLop) {
    whereParts.push(`n.target_type IN ('lop', 'lop_list')`);
  }
  if (userDonvi) {
    whereParts.push(`n.target_type = 'donvi'`);
  }
  if (isAdmin) {
    whereParts.push(`n.target_type IN ('role', 'lop', 'lop_list', 'donvi')`);
  }

  const sql = `
    SELECT
      n.id, n.title, n.body, n.url, n.tag,
      n.sender_id, n.sender_name, n.sender_role,
      n.target_type, n.target_value,
      n.sent_count, n.failed_count, n.expired_count,
      n.created_at,
      CASE WHEN r.user_id IS NOT NULL THEN 1 ELSE 0 END AS is_read,
      r.read_at
    FROM push_notifications n
    LEFT JOIN push_notification_reads r
      ON r.notification_id = n.id AND r.user_id = ?
    WHERE (${whereParts.join(' OR ')})
    ORDER BY n.created_at DESC
    LIMIT 60
  `;

  const normalizeClassKey = (v: string) => String(v || '').trim().toLowerCase().replace(/\s+/g, '');
  const normalizeUnitKey = (v: string) => String(v || '').trim().toLocaleLowerCase('vi').replace(/\s+/g, ' ');
  const normalizedUserLop = normalizeClassKey(userLop);
  const normalizedUserDonvi = normalizeUnitKey(userDonvi);

  const res = await db.prepare(sql).bind(...params).all();
  const items = (res?.results || [])
    .filter((row: any) => {
      if (isAdmin || String(row.sender_id || '') === userId) return true;
      const tType = String(row.target_type || '');
      if (tType === 'lop' || tType === 'lop_list') {
        if (!normalizedUserLop) return false;
        const allowed = String(row.target_value || '')
          .split(/[,;\n]+/)
          .map(normalizeClassKey)
          .filter(Boolean);
        return allowed.includes(normalizedUserLop);
      }
      if (tType === 'donvi') {
        if (!normalizedUserDonvi) return false;
        return normalizeUnitKey(row.target_value) === normalizedUserDonvi;
      }
      return true;
    })
    .slice(0, 50)
    .map((row: any) => ({
      id: String(row.id),
      title: String(row.title || ''),
      body: String(row.body || ''),
      url: String(row.url || '/?open_notifications=1'),
      tag: String(row.tag || 'system-notif'),
      senderId: String(row.sender_id || ''),
      senderName: String(row.sender_name || 'Hệ thống'),
      senderRole: String(row.sender_role || ''),
      targetType: String(row.target_type || ''),
      targetValue: String(row.target_value || ''),
      sentCount: Number(row.sent_count || 0),
      failedCount: Number(row.failed_count || 0),
      expiredCount: Number(row.expired_count || 0),
      createdAt: String(row.created_at || ''),
      isRead: Number(row.is_read || 0) === 1 || String(row.sender_id || '') === userId
    }));

  const unreadCount = items.filter((item: any) => !item.isRead).length;
  return { items, unreadCount };
}

const ALLOWED_ADMIN_TARGET_TYPES = new Set([
  'all',
  'role',
  'lop',
  'lop_list',
  'donvi',
  'user',
  'self',
  'explicit'
]);

function escapeSqlLikePattern(value: string): string {
  return String(value || '').replace(/[!%_]/g, (ch) => '!' + ch);
}

async function queryAdminDatabaseNotifications(
  db: any,
  opts: {
    page?: number;
    pageSize?: number;
    q?: string;
    targetType?: string;
  }
) {
  const page = Math.max(1, Math.floor(Number(opts.page || 1) || 1));
  const pageSize = Math.max(10, Math.min(100, Math.floor(Number(opts.pageSize || 25) || 25)));
  const q = String(opts.q || '').trim().slice(0, 120);
  const targetType = String(opts.targetType || '').trim().toLowerCase();

  const whereParts: string[] = [];
  const params: any[] = [];

  if (targetType && ALLOWED_ADMIN_TARGET_TYPES.has(targetType)) {
    whereParts.push(`n.target_type = ?`);
    params.push(targetType);
  }

  if (q) {
    const likePattern = `%${escapeSqlLikePattern(q.toLowerCase())}%`;
    whereParts.push(
      `(LOWER(COALESCE(n.title, '')) LIKE ? ESCAPE '!' OR ` +
      `LOWER(COALESCE(n.body, '')) LIKE ? ESCAPE '!' OR ` +
      `LOWER(COALESCE(n.sender_name, '')) LIKE ? ESCAPE '!' OR ` +
      `LOWER(COALESCE(n.target_value, '')) LIKE ? ESCAPE '!' OR ` +
      `LOWER(COALESCE(n.id, '')) LIKE ? ESCAPE '!' OR ` +
      `LOWER(COALESCE(n.tag, '')) LIKE ? ESCAPE '!')`
    );
    params.push(likePattern, likePattern, likePattern, likePattern, likePattern, likePattern);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

  const totalAllRow = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM push_notifications`)
    .first();
  const totalAll = Number(totalAllRow?.cnt || 0);

  let total = totalAll;
  if (whereParts.length > 0) {
    const countRow = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM push_notifications n ${whereSql}`)
      .bind(...params)
      .first();
    total = Number(countRow?.cnt || 0);
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const offset = (safePage - 1) * pageSize;

  const listSql = `
    SELECT
      n.id, n.title, n.body, n.url, n.tag,
      n.sender_id, n.sender_name, n.sender_role,
      n.target_type, n.target_value,
      n.sent_count, n.failed_count, n.expired_count,
      n.created_at,
      COUNT(r.user_id) AS read_count
    FROM push_notifications n
    LEFT JOIN push_notification_reads r ON r.notification_id = n.id
    ${whereSql}
    GROUP BY
      n.id, n.title, n.body, n.url, n.tag,
      n.sender_id, n.sender_name, n.sender_role,
      n.target_type, n.target_value,
      n.sent_count, n.failed_count, n.expired_count,
      n.created_at
    ORDER BY n.created_at DESC, n.id DESC
    LIMIT ? OFFSET ?
  `;

  const res = await db
    .prepare(listSql)
    .bind(...params, pageSize, offset)
    .all();

  const items = (res?.results || []).map((row: any) => ({
    id: String(row.id),
    title: String(row.title || ''),
    body: String(row.body || ''),
    url: String(row.url || '/?open_notifications=1'),
    tag: String(row.tag || 'system-notif'),
    senderId: String(row.sender_id || ''),
    senderName: String(row.sender_name || 'Hệ thống'),
    senderRole: String(row.sender_role || ''),
    targetType: String(row.target_type || ''),
    targetValue: String(row.target_value || ''),
    sentCount: Number(row.sent_count || 0),
    failedCount: Number(row.failed_count || 0),
    expiredCount: Number(row.expired_count || 0),
    readCount: Number(row.read_count || 0),
    createdAt: String(row.created_at || '')
  }));

  return {
    items,
    total,
    totalAll,
    page: safePage,
    pageSize,
    totalPages
  };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const auth = await authenticateRequest(context);
    if ('error' in auth) return auth.error;
    const { user, db } = auth;

    const reqUrl = new URL(context.request.url);
    const scope = String(reqUrl.searchParams.get('scope') || '').trim().toLowerCase();

    if (scope === 'admin_db') {
      if (!checkIsAdmin(user)) {
        return jsonResponse(
          { error: 'Chỉ Quản trị viên mới có quyền truy cập danh sách thông báo trong cơ sở dữ liệu.' },
          403
        );
      }
      const data = await queryAdminDatabaseNotifications(db, {
        page: Number(reqUrl.searchParams.get('page') || 1),
        pageSize: Number(reqUrl.searchParams.get('pageSize') || 25),
        q: reqUrl.searchParams.get('q') || '',
        targetType: reqUrl.searchParams.get('targetType') || ''
      });
      return jsonResponse({ data, error: null });
    }

    const data = await queryUserNotifications(db, user);
    return jsonResponse({ data, error: null });
  } catch (err: any) {
    return jsonResponse({ error: err?.message || 'Không thể tải danh sách thông báo.' }, 500);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const auth = await authenticateRequest(context);
    if ('error' in auth) return auth.error;
    const { user, db } = auth;
    const userId = String(user.user_id || user.id);

    const body: any = await context.request.json().catch(() => ({}));
    const nowIso = new Date().toISOString();

    if (body?.markAll) {
      const { items } = await queryUserNotifications(db, user);
      const unreadIds = items.filter((item: any) => !item.isRead).map((item: any) => item.id);
      for (const notifId of unreadIds) {
        await db
          .prepare(
            `INSERT INTO push_notification_reads (notification_id, user_id, read_at)
             VALUES (?, ?, ?)
             ON CONFLICT(notification_id, user_id) DO NOTHING`
          )
          .bind(notifId, userId, nowIso)
          .run();
      }
    } else if (body?.notificationId) {
      const notifId = String(body.notificationId).trim().slice(0, 80);
      if (notifId) {
        await db
          .prepare(
            `INSERT INTO push_notification_reads (notification_id, user_id, read_at)
             VALUES (?, ?, ?)
             ON CONFLICT(notification_id, user_id) DO NOTHING`
          )
          .bind(notifId, userId, nowIso)
          .run();
      }
    }

    const updated = await queryUserNotifications(db, user);
    return jsonResponse({ data: updated, error: null });
  } catch (err: any) {
    return jsonResponse({ error: err?.message || 'Không thể cập nhật trạng thái đã đọc.' }, 500);
  }
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  try {
    const auth = await authenticateRequest(context);
    if ('error' in auth) return auth.error;
    const { user, db } = auth;

    if (!checkIsAdmin(user)) {
      return jsonResponse({ error: 'Chỉ Quản trị viên mới có quyền xóa tin nhắn thông báo.' }, 403);
    }

    const body: any = await context.request.json().catch(() => ({}));
    const rawList = Array.isArray(body?.ids)
      ? body.ids
      : Array.isArray(body?.notificationIds)
        ? body.notificationIds
        : [];

    const cleanIds = Array.from(
      new Set(
        rawList
          .map((item: any) => String(item ?? '').trim())
          .filter((id: string) => id.length > 0 && id.length <= 80)
      )
    ) as string[];

    if (cleanIds.length === 0) {
      return jsonResponse({ error: 'Vui lòng chọn ít nhất một tin nhắn thông báo để xóa.' }, 400);
    }
    if (cleanIds.length > 100) {
      return jsonResponse({ error: 'Chỉ có thể xóa tối đa 100 tin nhắn trong một lần.' }, 400);
    }

    const placeholders = cleanIds.map(() => '?').join(', ');

    await db
      .prepare(`DELETE FROM push_notification_reads WHERE notification_id IN (${placeholders})`)
      .bind(...cleanIds)
      .run();

    const deleteRes = await db
      .prepare(`DELETE FROM push_notifications WHERE id IN (${placeholders})`)
      .bind(...cleanIds)
      .run();

    const deletedCount = Number(
      deleteRes?.meta?.changes ?? deleteRes?.changes ?? cleanIds.length
    );

    const updated = await queryUserNotifications(db, user);
    return jsonResponse({
      data: {
        ...updated,
        deletedCount
      },
      error: null
    });
  } catch (err: any) {
    return jsonResponse({ error: err?.message || 'Không thể xóa tin nhắn thông báo.' }, 500);
  }
};

export const onRequestOptions: PagesFunction = async () => {
  return new Response(null, { status: 204, headers: JSON_HEADERS });
};

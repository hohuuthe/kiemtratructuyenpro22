import {
  verifyAuthSession,
  signAuthSession,
  PERSISTENT_AUTH_SESSION_TTL_SECONDS,
  DEFAULT_AUTH_SESSION_TTL_SECONDS,
  getDynamicSecret,
  getDatabase
} from '../exam/utils';
import { isAllowedApiOrigin } from '../../_middleware';

interface Env {
  NEON_DATABASE_URL?: string;
  DATABASE_URL?: string;
  DB?: any;
  JWT_SECRET?: string;
}

function buildSessionHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  const base: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store, max-age=0',
    'Pragma': 'no-cache',
    'Vary': 'Authorization, Origin'
  };
  if (origin && isAllowedApiOrigin(origin, request.url)) {
    base['Access-Control-Allow-Origin'] = origin;
    base['Access-Control-Allow-Methods'] = 'GET, OPTIONS';
    base['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-Tenant-Slug, X-Persistent-Session';
    base['Access-Control-Max-Age'] = '86400';
  }
  return base;
}

export const onRequestOptions: PagesFunction<Env> = async (context) => {
  const origin = context.request.headers.get('Origin') || '';
  if (origin && !isAllowedApiOrigin(origin, context.request.url)) {
    return new Response(null, { status: 403 });
  }
  return new Response(null, {
    status: 204,
    headers: buildSessionHeaders(context.request)
  });
};

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const headers = buildSessionHeaders(context.request);
  try {
    const bearer = context.request.headers.get('Authorization') || '';
    if (!bearer.startsWith('Bearer ') || !bearer.slice(7).trim()) {
      return new Response(JSON.stringify({ error: 'Phiên đăng nhập không hợp lệ.' }), { status: 401, headers });
    }
    const db = context.env?.DB || getDatabase(context);
    const secret = await getDynamicSecret(db, context.env?.JWT_SECRET);
    const user: any = await verifyAuthSession(bearer.slice(7), secret, db);
    if (!user) {
      return new Response(
        JSON.stringify({ error: 'Phiên đăng nhập đã hết hạn hoặc không còn hiệu lực.' }),
        { status: 401, headers }
      );
    }

    const safe = {
      id: user.id,
      user_id: user.user_id || user.id,
      username: user.username || '',
      role: user.role || 'user',
      target_audience: user.target_audience || 'Học sinh',
      full_name: user.full_name || user.username || '',
      donvi: user.donvi || '',
      lop: user.lop || '',
      is_vip: Boolean(user.is_vip)
    };

    // Gia hạn trượt (sliding refresh) cho phiên đã được xác minh hợp lệ để giữ đăng nhập cho tới khi đăng xuất.
    let refreshedToken: string | undefined;
    try {
      const wantsPersistent =
        Boolean(user.persistent) ||
        context.request.headers.get('X-Persistent-Session') === '1';
      const nowSec = Math.floor(Date.now() / 1000);
      const remainingSec = Number(user.exp || 0) - nowSec;
      const shouldRenew =
        (wantsPersistent && remainingSec < 300 * 24 * 3600) ||
        (!wantsPersistent && remainingSec < 6 * 3600);

      if (shouldRenew && db) {
        const accountRow: any = await db.prepare(`
          SELECT a.id, a.user_id, a.username, a.password, a.role, a.is_active, a.expiry_date,
                 u.full_name, u.target_audience, u.donvi, u.lop, u.is_vip AS profile_vip,
                 u.is_active AS profile_active, u.expiry_date AS profile_expiry_date
          FROM accounts a LEFT JOIN users u ON u.id = COALESCE(a.user_id, a.id)
          WHERE a.id = ? LIMIT 1
        `).bind(user.id).first();
        if (accountRow) {
          const ttl = wantsPersistent
            ? PERSISTENT_AUTH_SESSION_TTL_SECONDS
            : DEFAULT_AUTH_SESSION_TTL_SECONDS;
          refreshedToken = await signAuthSession(
            accountRow,
            {
              id: safe.id,
              user_id: safe.user_id,
              role: safe.role,
              target_audience: safe.target_audience,
              full_name: safe.full_name,
              username: safe.username,
              donvi: safe.donvi,
              lop: safe.lop,
              is_vip: safe.is_vip,
              persistent: wantsPersistent
            },
            secret,
            String(db.connectionUrl || ''),
            ttl
          );
        }
      }
    } catch {
      // Bỏ qua nếu gia hạn trượt lỗi tạm thời; phiên hiện tại vẫn hợp lệ
    }

    return new Response(
      JSON.stringify({
        data: safe,
        ...(refreshedToken ? { token: refreshedToken } : {}),
        error: null
      }),
      { status: 200, headers }
    );
  } catch {
    return new Response(JSON.stringify({ error: 'Không thể xác minh phiên đăng nhập.' }), { status: 503, headers });
  }
};

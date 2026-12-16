import { consumeSecurityAttempt, clearSecurityAttempts } from '../../../src/security-rate-limit';
import { getAccountAccessStatus } from '../../../src/account-expiry';
import { signAuthSession, PERSISTENT_AUTH_SESSION_TTL_SECONDS, DEFAULT_AUTH_SESSION_TTL_SECONDS, isLiveAccount, getDynamicSecret, verifyPassword, hashPasswordPBKDF2, getDatabase, ensureUserVipColumn } from '../exam/utils';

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

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const db = getDatabase(context);

  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Tenant-Slug, X-Persistent-Session',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json'
  };

  try {
    const body: any = await request.json();
    const username = String(body?.username ?? '').trim();
    const password = String(body?.password ?? '');

    if (!username || !password) {
      return new Response(JSON.stringify({ error: 'Thiếu tên đăng nhập hoặc mật khẩu.' }), { status: 400, headers: corsHeaders });
    }

    if (!db) {
      return new Response(JSON.stringify({ error: "Database not configured." }), { status: 500, headers: corsHeaders });
    }

    const limit = await consumeSecurityAttempt(db, request, 'auth-login', username, {
      maxAttempts: 10, windowMs: 5 * 60_000, blockMs: 10 * 60_000
    });
    if (!limit.allowed) {
      return new Response(JSON.stringify({
        error: 'Đăng nhập tạm thời bị giới hạn do có quá nhiều lần thử. Vui lòng thử lại sau.',
        code: 'AUTH_RATE_LIMITED',
        retry_after_seconds: limit.retryAfterSeconds
      }), { status: 429, headers: { ...corsHeaders, 'Retry-After': String(limit.retryAfterSeconds) } });
    }

    await ensureUserVipColumn(db);

    // Lấy tài khoản theo username kết hợp thông tin hồ sơ người dùng từ bảng users
    const stmt = db.prepare(`
      SELECT accounts.id, accounts.user_id, accounts.username, accounts.password, accounts.role, accounts.is_active, accounts.expiry_date, accounts.created_at,
             users.full_name, users.phone_number, users.target_audience, users.donvi, users.lop, users.gender, users.dob, users.address, users.occupation, users.payment_status, users.payment_method, users.is_vip, users.is_active AS profile_active, users.expiry_date AS profile_expiry_date
      FROM accounts 
      LEFT JOIN users ON users.id = COALESCE(accounts.user_id, accounts.id)
      WHERE accounts.username = ?
    `).bind(username ?? null);
    const result: any = await stmt.first();

    if (!result || !result.password) {
        return new Response(JSON.stringify({ error: "Tên đăng nhập hoặc mật khẩu không đúng." }), { status: 401, headers: corsHeaders });
    }

    // Xác thực mật khẩu với chuẩn PBKDF2 kết hợp salt (hỗ trợ nâng cấp mật khẩu cũ SHA-256)
    const isValid = await verifyPassword(password, result.password);
    if (!isValid) {
        return new Response(JSON.stringify({ error: "Tên đăng nhập hoặc mật khẩu không đúng." }), { status: 401, headers: corsHeaders });
    }
    await clearSecurityAttempts(db, 'auth-login', limit.keyHash);

    const accessStatus = getAccountAccessStatus(result);
    if (!accessStatus.allowed) {
        if (accessStatus.reason === 'expired') {
            return new Response(JSON.stringify({ error: "Tài khoản đã hết hạn. Vui lòng liên hệ quản trị viên để gia hạn.", code: "ACCOUNT_EXPIRED" }), { status: 403, headers: corsHeaders });
        }
        if (accessStatus.reason === 'invalid_expiry') {
            return new Response(JSON.stringify({ error: "Thời hạn tài khoản không hợp lệ. Vui lòng liên hệ quản trị viên.", code: "ACCOUNT_EXPIRY_INVALID" }), { status: 403, headers: corsHeaders });
        }
        return new Response(JSON.stringify({ error: "Tài khoản của bạn đã bị khóa hoặc chưa được kích hoạt.", code: "ACCOUNT_INACTIVE" }), { status: 403, headers: corsHeaders });
    }

    // Tự động nâng cấp mật khẩu cũ (SHA-256) lên PBKDF2 cấp ngân hàng khi đăng nhập thành công
    if (!result.password.startsWith('pbkdf2:sha256:')) {
        try {
            const upgradedHash = await hashPasswordPBKDF2(password);
            await db.prepare(`UPDATE accounts SET password = ? WHERE id = ?`).bind(upgradedHash, result.id).run();
            result.password = upgradedHash;
        } catch (upgradeErr) {
            console.warn("Không thể tự động nâng cấp hash mật khẩu:", upgradeErr);
        }
    }

    const account = mapRowRead(result);
    const finalTargetAudience = account.target_audience || (account.role === 'admin' ? 'Quản trị viên' : (account.role === 'teacher' || account.role === 'giáo viên' ? 'Giáo viên' : 'Học sinh'));
    const finalFullName = account.full_name || account.username;
    account.target_audience = finalTargetAudience;
    account.full_name = finalFullName;
    account.is_vip = Boolean(Number(account.is_vip || 0));

    // Ký JWT (hỗ trợ phiên lưu dài hạn cho Android APK & "Ghi nhớ đăng nhập"; vẫn thu hồi tức thì nếu khóa/đổi mật khẩu/hết hạn nhờ authProof)
    const isPersistent = Boolean(body?.persistent === true || body?.remember === true);
    const sessionTtl = isPersistent ? PERSISTENT_AUTH_SESSION_TTL_SECONDS : DEFAULT_AUTH_SESSION_TTL_SECONDS;
    const SECRET = await getDynamicSecret(db, env.JWT_SECRET);
    const token = await signAuthSession(account, { 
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
    }, SECRET, String(db.connectionUrl || ''), sessionTtl);

    // Never return password hashes to the browser, even after successful login.
    const { password: _passwordHash, ...safeAccount } = account;
    return new Response(JSON.stringify({
        data: safeAccount,
        token: token,
        error: null
    }), { status: 200, headers: corsHeaders });

  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message || 'Lỗi server' }), { status: 500, headers: corsHeaders });
  }
}

export const onRequestOptions: PagesFunction = async () => {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Tenant-Slug, X-Persistent-Session',
        'Access-Control-Allow-Methods': 'POST, OPTIONS'
      }
    });
};

import {
  ensureFaceAuthSchema,
  hashClientIp,
  invalidateFaceCandidatesCache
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
  writeFaceAuditLog
} from './_http';

interface Env {
  NEON_DATABASE_URL?: string;
  DATABASE_URL?: string;
  DB?: any;
  JWT_SECRET?: string;
}

export const onRequestOptions: PagesFunction<Env> = async ({ request }) => {
  return faceOptions(request, 'DELETE, OPTIONS');
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const db = getDatabase(context);
  if (!db) {
    return faceJson(request, { error: 'Database not configured.' }, 500, 'DELETE, OPTIONS');
  }

  try {
    const header = request.headers.get('Authorization') || '';
    if (!header.startsWith('Bearer ') || !header.slice(7).trim()) {
      return faceJson(request, { error: 'Unauthorized' }, 401, 'DELETE, OPTIONS');
    }

    const secret = await getDynamicSecret(db, env.JWT_SECRET);
    const user: any = await verifyAuthSession(header.slice(7).trim(), secret, db);
    if (!user || !user.id) {
      return faceJson(request, { error: 'Phiên đăng nhập không hợp lệ.' }, 401, 'DELETE, OPTIONS');
    }

    const url = new URL(request.url);
    const requestedAccountId = url.searchParams.get('account_id')?.trim() || '';
    const isAdmin = checkIsAdmin(user);

    if (requestedAccountId && requestedAccountId !== String(user.id) && !isAdmin) {
      return faceJson(request, { error: 'Bạn không có quyền xóa dữ liệu khuôn mặt của người khác.' }, 403, 'DELETE, OPTIONS');
    }

    const targetAccountId = requestedAccountId || String(user.id);
    const tenantKey = getTenantCacheKey(db);
    await ensureFaceAuthSchema(db, tenantKey);

    await db.prepare('DELETE FROM face_biometrics WHERE account_id = ?').bind(targetAccountId).run();
    invalidateFaceCandidatesCache(tenantKey);

    const ipHash = await hashClientIp(request);
    await writeFaceAuditLog(db, {
      accountId: targetAccountId,
      eventType: targetAccountId === String(user.id) ? 'self_delete' : 'admin_delete',
      mode: null,
      success: true,
      reason: `by:${user.id}`,
      ipHash
    });

    return faceJson(request, { success: true }, 200, 'DELETE, OPTIONS');
  } catch (e: any) {
    return faceJson(request, { error: e?.message || 'Không thể xóa dữ liệu khuôn mặt.' }, 500, 'DELETE, OPTIONS');
  }
};

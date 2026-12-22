import {
  decodeStoredFaceVectors,
  ensureFaceAuthSchema,
  isPrivilegedFaceRole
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

export const onRequestOptions: PagesFunction<Env> = async ({ request }) => {
  return faceOptions(request, 'GET, OPTIONS');
};

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const db = getDatabase(context);
  if (!db) {
    return faceJson(request, { error: 'Database not configured.' }, 500, 'GET, OPTIONS');
  }

  try {
    const header = request.headers.get('Authorization') || '';
    if (!header.startsWith('Bearer ') || !header.slice(7).trim()) {
      return faceJson(request, { error: 'Unauthorized' }, 401, 'GET, OPTIONS');
    }

    const secret = await getDynamicSecret(db, env.JWT_SECRET);
    const user: any = await verifyAuthSession(header.slice(7).trim(), secret, db);
    if (!user || !user.id) {
      return faceJson(request, { error: 'Phiên đăng nhập không hợp lệ.' }, 401, 'GET, OPTIONS');
    }

    const tenantKey = getTenantCacheKey(db);
    await ensureFaceAuthSchema(db, tenantKey);
    const enabled = await readFaceFeatureEnabled(db);
    const url = new URL(request.url);
    const isAdmin = checkIsAdmin(user);

    if (url.searchParams.get('summary') === '1' && isAdmin) {
      const countRow: any = await db
        .prepare('SELECT COUNT(*) AS total FROM face_biometrics')
        .first();
      return faceJson(
        request,
        {
          face_login_enabled: enabled,
          enrolled_count: Number(countRow?.total || 0)
        },
        200,
        'GET, OPTIONS'
      );
    }

    const targetAccountId =
      isAdmin && url.searchParams.get('account_id')
        ? String(url.searchParams.get('account_id')).trim()
        : String(user.id);

    const row: any = await db
      .prepare(
        `SELECT vectors_json, model_version, device_label, consent_at, updated_at, last_used_at
         FROM face_biometrics
         WHERE account_id = ?
         LIMIT 1`
      )
      .bind(targetAccountId)
      .first();

    const vectors = row ? await decodeStoredFaceVectors(row.vectors_json, secret) : [];
    return faceJson(
      request,
      {
        face_login_enabled: enabled,
        enrolled: vectors.length > 0,
        sample_count: vectors.length,
        model_version: row?.model_version || null,
        device_label: row?.device_label || null,
        consent_at: row?.consent_at || null,
        updated_at: row?.updated_at || null,
        last_used_at: row?.last_used_at || null,
        requires_username_for_login: isPrivilegedFaceRole(user.role, user.target_audience)
      },
      200,
      'GET, OPTIONS'
    );
  } catch (e: any) {
    return faceJson(request, { error: e?.message || 'Không thể kiểm tra trạng thái khuôn mặt.' }, 500, 'GET, OPTIONS');
  }
};

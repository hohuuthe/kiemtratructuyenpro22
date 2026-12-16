import { getEffectiveDb, getDynamicSecret, verifyAuthSession, checkIsAdmin } from './exam/utils';
import {
  ensureAndroidApkTable,
  validateApkDownloadUrl,
  validateSha256Hex,
  serializeApkReleaseRow
} from '../_lib/androidApkSchema';

interface Env {
  NEON_DATABASE_URL?: string;
  DATABASE_URL?: string;
  JWT_SECRET?: string;
  APK_RELEASE_SECRET?: string;
}

function buildCorsHeaders(request: Request, isPublicRead: boolean): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  let allowOrigin = '*';
  if (!isPublicRead) {
    // Authenticated writes: echo safe known origin instead of wildcard
    allowOrigin = origin && /^https:\/\/(localhost|testpro\.id\.vn|[a-z0-9-]+\.pages\.dev)$/i.test(origin)
      ? origin
      : 'https://testpro.id.vn';
  } else if (origin) {
    allowOrigin = origin;
  }
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Tenant-Slug, X-Apk-Release-Secret',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    'Vary': 'Origin'
  };
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length || ab.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

export const onRequestOptions: PagesFunction<Env> = async ({ request }) => {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(request, true)
  });
};

function resolveApkDb(context: any): any {
  if (context?.data?.__testDb) return context.data.__testDb;
  try {
    return getEffectiveDb(context);
  } catch {
    return null;
  }
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { request } = context;
  const headers = buildCorsHeaders(request, true);

  try {
    const db = resolveApkDb(context);
    if (!db) {
      return new Response(
        JSON.stringify({ ok: true, data: serializeApkReleaseRow(null) }),
        { status: 200, headers }
      );
    }

    await ensureAndroidApkTable(db);
    const row = await db
      .prepare(
        `SELECT version_code, version_name, apk_url, sha256, file_size_bytes,
                release_notes, mandatory, release_tag, published_at, updated_at
         FROM android_apk_releases
         WHERE id = 1
         LIMIT 1`
      )
      .first();

    return new Response(
      JSON.stringify({
        ok: true,
        data: serializeApkReleaseRow(row)
      }),
      { status: 200, headers }
    );
  } catch (err: any) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: err?.message || 'Không thể tải thông tin phiên bản Android APK.'
      }),
      { status: 500, headers }
    );
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const headers = buildCorsHeaders(request, false);

  try {
    const db = resolveApkDb(context);
    if (!db) {
      return new Response(JSON.stringify({ ok: false, error: 'Database not configured.' }), {
        status: 503,
        headers
      });
    }

    // Authorize either via Admin JWT OR dedicated server-side CI secret
    let authorized = false;
    const configuredSecret = String(env?.APK_RELEASE_SECRET || '').trim();
    const providedSecret = String(request.headers.get('X-Apk-Release-Secret') || '').trim();
    if (configuredSecret && providedSecret && timingSafeStringEqual(configuredSecret, providedSecret)) {
      authorized = true;
    }

    if (!authorized) {
      const authHeader = String(request.headers.get('Authorization') || '');
      if (authHeader.startsWith('Bearer ')) {
        try {
          const token = authHeader.slice(7).trim();
          const secret = await getDynamicSecret(db, env.JWT_SECRET);
          const user = await verifyAuthSession(token, secret, db);
          if (user && checkIsAdmin(user)) {
            authorized = true;
          }
        } catch {
          authorized = false;
        }
      }
    }

    if (!authorized) {
      return new Response(
        JSON.stringify({ ok: false, error: 'Chỉ Quản trị viên mới có quyền cập nhật thông tin phát hành APK.' }),
        { status: 403, headers }
      );
    }

    let body: any = null;
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify({ ok: false, error: 'Dữ liệu JSON không hợp lệ.' }), {
        status: 400,
        headers
      });
    }

    const versionCode = Number(body?.versionCode ?? body?.version_code);
    if (!Number.isInteger(versionCode) || versionCode < 1 || versionCode > 2_000_000_000) {
      return new Response(
        JSON.stringify({ ok: false, error: 'versionCode phải là số nguyên dương hợp lệ.' }),
        { status: 400, headers }
      );
    }

    const versionName = String(body?.versionName ?? body?.version_name ?? '').trim().slice(0, 64);
    if (!versionName || !/^[0-9A-Za-z._-]{1,64}$/.test(versionName)) {
      return new Response(
        JSON.stringify({ ok: false, error: 'versionName không hợp lệ (VD: 1.0.12).' }),
        { status: 400, headers }
      );
    }

    const urlCheck = validateApkDownloadUrl(body?.apkUrl ?? body?.apk_url);
    if (!urlCheck.ok) {
      return new Response(JSON.stringify({ ok: false, error: urlCheck.error }), {
        status: 400,
        headers
      });
    }

    const shaCheck = validateSha256Hex(body?.sha256);
    if (!shaCheck.ok) {
      return new Response(JSON.stringify({ ok: false, error: shaCheck.error }), {
        status: 400,
        headers
      });
    }

    const rawBytes = Number(body?.fileSizeBytes ?? body?.file_size_bytes ?? body?.kich_thuoc_bytes ?? 0);
    const fileSizeBytes = Number.isFinite(rawBytes) && rawBytes >= 0 ? Math.floor(rawBytes) : 0;
    const releaseNotes = String(body?.releaseNotes ?? body?.release_notes ?? body?.ghi_chu ?? '')
      .trim()
      .slice(0, 2000);
    const mandatory = Boolean(body?.mandatory ?? body?.bat_buoc ?? false);
    const releaseTag = String(body?.releaseTag ?? body?.release_tag ?? `v${versionName}`)
      .trim()
      .slice(0, 80);
    const nowIso = new Date().toISOString();
    const publishedAt = String(body?.publishedAt ?? body?.published_at ?? body?.ngay_phat_hanh ?? nowIso)
      .trim()
      .slice(0, 64);

    await ensureAndroidApkTable(db);
    await db
      .prepare(
        `INSERT INTO android_apk_releases (
           id, version_code, version_name, apk_url, sha256,
           file_size_bytes, release_notes, mandatory, release_tag,
           published_at, updated_at
         ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           version_code = EXCLUDED.version_code,
           version_name = EXCLUDED.version_name,
           apk_url = EXCLUDED.apk_url,
           sha256 = EXCLUDED.sha256,
           file_size_bytes = EXCLUDED.file_size_bytes,
           release_notes = EXCLUDED.release_notes,
           mandatory = EXCLUDED.mandatory,
           release_tag = EXCLUDED.release_tag,
           published_at = EXCLUDED.published_at,
           updated_at = EXCLUDED.updated_at`
      )
      .bind(
        versionCode,
        versionName,
        urlCheck.url,
        shaCheck.sha256,
        fileSizeBytes,
        releaseNotes,
        mandatory,
        releaseTag,
        publishedAt,
        nowIso
      )
      .run();

    const saved = await db
      .prepare(
        `SELECT version_code, version_name, apk_url, sha256, file_size_bytes,
                release_notes, mandatory, release_tag, published_at, updated_at
         FROM android_apk_releases WHERE id = 1 LIMIT 1`
      )
      .first();

    return new Response(
      JSON.stringify({
        ok: true,
        data: serializeApkReleaseRow(saved)
      }),
      { status: 200, headers }
    );
  } catch (err: any) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: err?.message || 'Không thể lưu thông tin phát hành APK.'
      }),
      { status: 500, headers }
    );
  }
};

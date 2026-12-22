import { isAllowedApiOrigin } from '../../_middleware';
import { ensureFaceAuthSchema, isFaceLoginFeatureEnabled } from '../../../src/face-auth-core';

export function buildFaceCorsHeaders(
  request: Request,
  methods: string = 'GET, POST, DELETE, OPTIONS'
): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store, max-age=0',
    'Pragma': 'no-cache',
    'Vary': 'Origin, Authorization'
  };
  if (origin && isAllowedApiOrigin(origin, request.url)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = methods;
    headers['Access-Control-Allow-Headers'] =
      'Content-Type, Authorization, X-Tenant-Slug, X-Persistent-Session';
    headers['Access-Control-Max-Age'] = '86400';
  }
  return headers;
}

export function faceJson(
  request: Request,
  payload: unknown,
  status = 200,
  methods = 'GET, POST, DELETE, OPTIONS',
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...buildFaceCorsHeaders(request, methods), ...extraHeaders }
  });
}

export function faceOptions(request: Request, methods = 'GET, POST, DELETE, OPTIONS'): Response {
  const origin = request.headers.get('Origin') || '';
  if (origin && !isAllowedApiOrigin(origin, request.url)) {
    return new Response(null, { status: 403 });
  }
  return new Response(null, {
    status: 204,
    headers: buildFaceCorsHeaders(request, methods)
  });
}

export function getTenantCacheKey(db: any): string {
  return String(db?.connectionUrl || 'default');
}

export async function readFaceFeatureEnabled(db: any): Promise<boolean> {
  await ensureFaceAuthSchema(db, getTenantCacheKey(db));
  try {
    const row: any = await db.prepare('SELECT face_login_enabled FROM app_settings WHERE id = 1').first();
    return isFaceLoginFeatureEnabled(row);
  } catch {
    return false;
  }
}

export async function writeFaceAuditLog(
  db: any,
  entry: {
    accountId?: string | null;
    eventType: string;
    mode?: string | null;
    distance?: number | null;
    success: boolean;
    reason?: string | null;
    ipHash?: string | null;
  }
): Promise<void> {
  try {
    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO face_auth_logs (id, account_id, event_type, mode, distance, success, reason, ip_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        crypto.randomUUID(),
        entry.accountId ? String(entry.accountId) : null,
        String(entry.eventType).slice(0, 40),
        entry.mode ? String(entry.mode).slice(0, 16) : null,
        typeof entry.distance === 'number' && Number.isFinite(entry.distance) ? entry.distance : null,
        entry.success ? 1 : 0,
        entry.reason ? String(entry.reason).slice(0, 120) : null,
        entry.ipHash ? String(entry.ipHash).slice(0, 32) : null,
        nowIso
      )
      .run();

    // Dọn rác nhẹ (giữ tối đa 30 ngày log để tiết kiệm dung lượng gói miễn phí Neon)
    if (Math.random() < 0.05) {
      const cutoffIso = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
      await db.prepare('DELETE FROM face_auth_logs WHERE created_at < ?').bind(cutoffIso).run();
    }
  } catch {
    // Không làm hỏng luồng chính nếu ghi log phụ bị lỗi tạm thời
  }
}

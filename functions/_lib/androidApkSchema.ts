/**
 * Idempotent, concurrency-safe Neon PostgreSQL schema & validation helpers
 * for Android Native APK release metadata (In-App Auto-Update & Download QR).
 */

const initializedApkDbKeys = new Set<string>();
const inFlightApkInitByDbKey = new Map<string, Promise<void>>();

const ALLOWED_APK_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'testpro.id.vn'
]);

function isConcurrentPostgresDdlRace(err: any): boolean {
  const msg = String(err?.message || err || '');
  return (
    msg.includes('already exists') ||
    msg.includes('pg_type_typname_nsp_index') ||
    msg.includes('pg_class_relname_nsp_index')
  );
}

export async function ensureAndroidApkTable(db: any): Promise<void> {
  if (!db) throw new Error('Database not configured');
  const dbKey = String(db.connectionUrl || 'default');
  if (initializedApkDbKeys.has(dbKey)) return;

  const existing = inFlightApkInitByDbKey.get(dbKey);
  if (existing) return existing;

  const initPromise = (async () => {
    try {
      const checkRow = await db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name = 'android_apk_releases'`
        )
        .first();
      if (Number(checkRow?.cnt || 0) >= 1) {
        initializedApkDbKeys.add(dbKey);
        return;
      }
    } catch {
      // Fallback to idempotent CREATE TABLE IF NOT EXISTS
    }

    try {
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS android_apk_releases (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            version_code INTEGER NOT NULL,
            version_name TEXT NOT NULL,
            apk_url TEXT NOT NULL,
            sha256 TEXT NOT NULL,
            file_size_bytes BIGINT NOT NULL DEFAULT 0,
            release_notes TEXT NOT NULL DEFAULT '',
            mandatory BOOLEAN NOT NULL DEFAULT FALSE,
            release_tag TEXT NOT NULL DEFAULT '',
            published_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`
        )
        .run();
    } catch (err: any) {
      if (!isConcurrentPostgresDdlRace(err)) {
        throw err;
      }
    }

    initializedApkDbKeys.add(dbKey);
  })();

  inFlightApkInitByDbKey.set(dbKey, initPromise);
  try {
    await initPromise;
  } finally {
    inFlightApkInitByDbKey.delete(dbKey);
  }
}

export function validateApkDownloadUrl(rawUrl: unknown): { ok: true; url: string } | { ok: false; error: string } {
  const str = String(rawUrl ?? '').trim();
  if (!str || str.length > 1024) {
    return { ok: false, error: 'Liên kết tải file APK không hợp lệ.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(str);
  } catch {
    return { ok: false, error: 'Định dạng URL file APK không hợp lệ.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Liên kết tải APK bắt buộc phải dùng giao thức HTTPS.' };
  }
  const host = parsed.hostname.toLowerCase();
  const isAllowed =
    ALLOWED_APK_HOSTS.has(host) ||
    host.endsWith('.githubusercontent.com') ||
    host.endsWith('.pages.dev');
  if (!isAllowed) {
    return { ok: false, error: `Tên miền tải APK (${host}) không nằm trong danh sách tin cậy.` };
  }
  return { ok: true, url: parsed.toString() };
}

export function validateSha256Hex(rawHash: unknown): { ok: true; sha256: string } | { ok: false; error: string } {
  const clean = String(rawHash ?? '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(clean)) {
    return { ok: false, error: 'Mã kiểm chứng SHA-256 phải gồm đúng 64 ký tự thập lục phân.' };
  }
  return { ok: true, sha256: clean };
}

export interface AndroidApkReleasePayload {
  hasRelease: boolean;
  versionCode: number;
  versionName: string;
  apkUrl: string;
  sha256: string;
  fileSizeBytes: number;
  releaseNotes: string;
  mandatory: boolean;
  releaseTag: string;
  publishedAt: string;
}

export function serializeApkReleaseRow(row: any): AndroidApkReleasePayload {
  if (!row || !row.apk_url) {
    return {
      hasRelease: false,
      versionCode: 0,
      versionName: '',
      apkUrl: '',
      sha256: '',
      fileSizeBytes: 0,
      releaseNotes: '',
      mandatory: false,
      releaseTag: '',
      publishedAt: ''
    };
  }
  return {
    hasRelease: true,
    versionCode: Number(row.version_code || 0),
    versionName: String(row.version_name || ''),
    apkUrl: String(row.apk_url || ''),
    sha256: String(row.sha256 || '').toLowerCase(),
    fileSizeBytes: Number(row.file_size_bytes || 0),
    releaseNotes: String(row.release_notes || ''),
    mandatory: row.mandatory === true || row.mandatory === 1 || row.mandatory === 'true',
    releaseTag: String(row.release_tag || ''),
    publishedAt: String(row.published_at || row.updated_at || '')
  };
}

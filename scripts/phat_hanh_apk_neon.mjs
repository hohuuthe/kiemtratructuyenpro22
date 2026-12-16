#!/usr/bin/env node
/**
 * Script phát hành metadata phiên bản Android APK mới nhất vào Neon PostgreSQL.
 * Được gọi tự động trong GitHub Actions sau khi ký APK và tải lên GitHub Releases.
 *
 * Biến môi trường sử dụng:
 *  - NEON_DATABASE_URL (bắt buộc khi không dùng --dry-run)
 *  - APK_PATH: đường dẫn tới file .apk đã ký số
 *  - APK_URL: liên kết HTTPS công khai tải trực tiếp file .apk từ GitHub Releases
 *  - VER_CODE: số nguyên versionCode tăng dần (VD: GITHUB_RUN_NUMBER)
 *  - VER_NAME: chuỗi versionName (VD: 1.0.15)
 *  - RELEASE_TAG: tag GitHub Release (VD: apk-v1.0.15)
 *  - GHI_CHU: ghi chú tiếng Việt (mặc định đọc tối đa 5 dòng đầu của GHI_CHU_CAP_NHAT_APK.txt)
 *  - BAT_BUOC: 'true' nếu bắt buộc cập nhật
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export function readTopReleaseNotes(notesFilePath, maxLines = 5) {
  if (!fs.existsSync(notesFilePath)) return '';
  const lines = fs
    .readFileSync(notesFilePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  return lines.slice(0, maxLines).join('\n');
}

export function computeApkFileMetrics(apkPath) {
  if (!apkPath || !fs.existsSync(apkPath)) {
    throw new Error(`Không tìm thấy file APK tại: ${apkPath}`);
  }
  const stat = fs.statSync(apkPath);
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(apkPath));
  return {
    sha256: hash.digest('hex').toLowerCase(),
    fileSizeBytes: Number(stat.size || 0)
  };
}

export function validateReleaseMetadata(meta) {
  if (!Number.isInteger(meta.versionCode) || meta.versionCode < 1) {
    throw new Error(`VER_CODE không hợp lệ: ${meta.versionCode}`);
  }
  if (!meta.versionName || !/^[0-9A-Za-z._-]{1,64}$/.test(meta.versionName)) {
    throw new Error(`VER_NAME không hợp lệ: ${meta.versionName}`);
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(meta.apkUrl);
  } catch {
    throw new Error(`APK_URL không hợp lệ: ${meta.apkUrl}`);
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new Error('APK_URL bắt buộc phải sử dụng HTTPS.');
  }
  if (!/^[a-f0-9]{64}$/.test(meta.sha256)) {
    throw new Error('SHA-256 không hợp lệ.');
  }
}

export async function publishApkReleaseToNeon(options = {}) {
  const dryRun = Boolean(options.dryRun || process.argv.includes('--dry-run'));
  const apkPath = options.apkPath || process.env.APK_PATH || '';
  const apkUrl = String(options.apkUrl || process.env.APK_URL || '').trim();
  const versionCode = Number(options.versionCode ?? process.env.VER_CODE ?? 0);
  const versionName = String(options.versionName || process.env.VER_NAME || '').trim();
  const releaseTag = String(options.releaseTag || process.env.RELEASE_TAG || `apk-v${versionName}`).trim();
  const mandatory = String(options.mandatory ?? process.env.BAT_BUOC ?? 'false').toLowerCase() === 'true';

  const notesFromEnv = String(options.releaseNotes ?? process.env.GHI_CHU ?? '').trim();
  const releaseNotes = notesFromEnv || readTopReleaseNotes(path.join(ROOT_DIR, 'GHI_CHU_CAP_NHAT_APK.txt'), 5);

  const { sha256, fileSizeBytes } = computeApkFileMetrics(apkPath);
  const nowIso = new Date().toISOString();

  const payload = {
    versionCode,
    versionName,
    apkUrl,
    sha256,
    fileSizeBytes,
    releaseNotes,
    mandatory,
    releaseTag,
    publishedAt: nowIso
  };

  validateReleaseMetadata(payload);

  if (dryRun) {
    console.log('[APK Publish][DRY-RUN] Metadata hợp lệ:', JSON.stringify(payload, null, 2));
    return payload;
  }

  const dbUrl = String(options.databaseUrl || process.env.NEON_DATABASE_URL || process.env.DATABASE_URL || '').trim();
  if (!dbUrl) {
    throw new Error('Thiếu biến môi trường NEON_DATABASE_URL để cập nhật phiên bản Android APK.');
  }

  const sql = neon(dbUrl);
  await sql`
    CREATE TABLE IF NOT EXISTS android_apk_releases (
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
    )
  `;

  await sql`
    INSERT INTO android_apk_releases (
      id, version_code, version_name, apk_url, sha256,
      file_size_bytes, release_notes, mandatory, release_tag,
      published_at, updated_at
    ) VALUES (
      1,
      ${payload.versionCode},
      ${payload.versionName},
      ${payload.apkUrl},
      ${payload.sha256},
      ${payload.fileSizeBytes},
      ${payload.releaseNotes},
      ${payload.mandatory},
      ${payload.releaseTag},
      ${payload.publishedAt},
      ${nowIso}
    )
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
      updated_at = EXCLUDED.updated_at
  `;

  console.log(
    `[APK Publish] Đã cập nhật Neon PostgreSQL thành công: v${payload.versionName} (code=${payload.versionCode}, size=${payload.fileSizeBytes} bytes, sha256=${payload.sha256.slice(0, 12)}...).`
  );
  return payload;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  publishApkReleaseToNeon().catch((err) => {
    console.error('[APK Publish] Lỗi:', err?.message || err);
    process.exit(1);
  });
}

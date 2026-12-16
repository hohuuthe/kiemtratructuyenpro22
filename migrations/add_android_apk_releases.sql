-- Migration: Android Native APK Release Metadata (In-App Auto-Update)
-- Lưu metadata nhẹ (~300 bytes) cho phiên bản Android APK mới nhất phát hành qua GitHub Releases.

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
);

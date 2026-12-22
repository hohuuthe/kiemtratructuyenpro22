-- ============================================================================
-- MIGRATION: ĐĂNG NHẬP KHUÔN MẶT AI (CHỈ CAMERA AI, ĐA THIẾT BỊ)
-- Thiết kế tối ưu cho gói miễn phí Neon PostgreSQL + Cloudflare Pages
-- An toàn tuyệt đối (Additive-only): Không sửa/xóa bảng accounts, users, results
-- ============================================================================

-- 1. Cờ bật/tắt tính năng trên app_settings (MẶC ĐỊNH = 0 / TẮT để triển khai an toàn)
ALTER TABLE app_settings
  ADD COLUMN IF NOT EXISTS face_login_enabled INTEGER NOT NULL DEFAULT 0;

-- 2. Bảng lưu vector khuôn mặt 128 chiều đã chuẩn hóa L2 (KHÔNG lưu ảnh mặt thô)
-- Mỗi tài khoản tối đa 3..5 vector làm tròn 5 chữ số (~2.7 KB - 4.5 KB / tài khoản)
CREATE TABLE IF NOT EXISTS face_biometrics (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  vectors_json TEXT NOT NULL,
  model_version TEXT NOT NULL DEFAULT 'faceapi-resnet34-l2-v1',
  device_label TEXT NOT NULL DEFAULT 'Camera thiết bị',
  consent_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_face_biometrics_account_id
  ON face_biometrics(account_id);

-- 3. Bảng thử thách Liveness dùng 1 lần (TTL 2 phút, tự dọn rác khi sinh mới)
CREATE TABLE IF NOT EXISTS face_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL UNIQUE,
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('enroll', 'login')),
  liveness_action TEXT NOT NULL DEFAULT 'blink',
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_face_challenges_expires_at
  ON face_challenges(expires_at);

-- 4. Nhật ký sự kiện khuôn mặt (chỉ ghi khi đăng ký/xóa/đăng nhập, tự cắt sau 30 ngày)
CREATE TABLE IF NOT EXISTS face_auth_logs (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  event_type TEXT NOT NULL,
  mode TEXT,
  distance REAL,
  success INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  ip_hash TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_face_auth_logs_created_at
  ON face_auth_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_face_auth_logs_account_id
  ON face_auth_logs(account_id, created_at DESC);

-- 5. Khóa truy cập trực tiếp (tương thích nếu DB bật role anon/authenticated)
ALTER TABLE face_biometrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE face_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE face_auth_logs ENABLE ROW LEVEL SECURITY;

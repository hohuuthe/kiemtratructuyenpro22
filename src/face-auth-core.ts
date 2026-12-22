/**
 * Lõi toán học & chính sách bảo mật cho Đăng nhập Khuôn mặt AI (Camera AI đa thiết bị).
 * Chạy thuần JS/TS (zero-dependency) trên cả Cloudflare Pages Edge, Node/Express và unit test.
 *
 * Nguyên tắc tối ưu cho gói miễn phí Neon + Cloudflare Pages:
 * - Lưu vector 128 chiều đã chuẩn hóa L2 và làm tròn 5 chữ số thập phân (~900B/vector).
 * - Không lưu ảnh mặt thô.
 * - Tính khoảng cách Euclidean siêu nhanh (< 2 ms CPU cho 1.500 vector).
 * - Tái sử dụng cache ứng viên trong bộ nhớ ngắn hạn (60s) nhưng luôn đọc lại trạng thái
 *   tài khoản tươi mới từ CSDL trước khi cấp phiên đăng nhập.
 */

export const FACE_MODEL_VERSION = 'faceapi-resnet34-l2-v1';
export const FACE_DIM = 128;
export const FACE_MIN_ENROLL_SAMPLES = 3;
export const FACE_MAX_ENROLL_SAMPLES = 5;

// Ngưỡng trên vector đơn vị đã chuẩn hóa L2 (||v|| = 1) — hiệu chỉnh cho ResNet-34 đa thiết bị
// d = 0.45 <=> cosine similarity >= 0.899 (chịu khác ánh sáng/webcam nhưng vẫn tách biệt chặt giữa 2 người)
export const FACE_MATCH_THRESHOLD_PRIMARY = 0.45;
export const FACE_MATCH_THRESHOLD_SECONDARY = 0.48;
export const FACE_LIVENESS_SAME_PERSON_MAX = 0.46;
export const FACE_CLONE_MIN_DISTANCE = 0.0002;
export const FACE_CANDIDATE_SAFE_MARGIN = 0.05;
export const FACE_ENROLL_SELF_CONSISTENCY_MAX = 0.50;
// Đặt >= FACE_MATCH_THRESHOLD_PRIMARY (0.45) để mọi khuôn mặt đủ khả năng khớp tài khoản A khi đăng nhập
// đều bị chặn không thể đăng ký trùng sang tài khoản B (kể cả khi đổi góc/ánh sáng nhẹ)
export const FACE_ENROLL_DUPLICATE_ACCOUNT_MAX = 0.46;

export interface FaceCandidate {
  accountId: string;
  role: string;
  vectors: number[][];
}

export interface FaceVerificationResult {
  valid: boolean;
  accountId?: string;
  distance?: number;
  secondaryDistance?: number;
  centroidDistance?: number;
  reasonCode?: string;
  error?: string;
}

export interface FaceEnrollmentValidationResult {
  valid: boolean;
  vectors?: number[][];
  reasonCode?: string;
  error?: string;
}

/**
 * Tài khoản Quản trị viên (Admin / Superadmin) BẮT BUỘC nhập tên đăng nhập + quét mặt (1:1).
 * Học sinh và Giáo viên được phép đăng nhập không cần nhập tên đăng nhập (1:N).
 */
export function isPrivilegedFaceRole(role: unknown, targetAudience?: unknown): boolean {
  const r = String(role ?? '').trim().toLowerCase();
  const a = String(targetAudience ?? '').trim().toLowerCase();
  if (r === 'admin' || r === 'superadmin' || r === 'quản trị viên' || r === 'quan tri vien') {
    return true;
  }
  if (a === 'quản trị viên' || a === 'quan tri vien') {
    return true;
  }
  return false;
}

/**
 * Lớp 1: Kiểm tra định dạng vector 128 chiều hữu hạn và chống Norm-Shrinkage Attack.
 * Vector thật từ ResNet-34 luôn có norm gốc nằm trong [0.55, 2.2].
 */
export function isValidFaceVector128(raw: unknown): raw is number[] {
  if (!Array.isArray(raw) || raw.length !== FACE_DIM) return false;
  let sumSq = 0;
  for (let i = 0; i < FACE_DIM; i++) {
    const val = raw[i];
    if (typeof val !== 'number' || !Number.isFinite(val) || Math.abs(val) > 5) return false;
    sumSq += val * val;
  }
  const norm = Math.sqrt(sumSq);
  return norm >= 0.55 && norm <= 2.2;
}

/**
 * Lớp 2: Chuẩn hóa L2 về vector đơn vị ||v|| = 1 và làm tròn 5 chữ số để tiết kiệm dung lượng Neon.
 */
export function normalizeFaceVectorL2(vec: number[], decimals = 5): number[] {
  let sumSq = 0;
  for (let i = 0; i < FACE_DIM; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm <= 0) return vec.map(() => 0);
  const scale = decimals > 0 ? Math.pow(10, decimals) : 0;
  return vec.map((x) => {
    const unit = x / norm;
    return scale > 0 ? Math.round(unit * scale) / scale : unit;
  });
}

export function euclideanDistance128(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < FACE_DIM; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/**
 * Lớp 3: Kiểm tra biến thiên tự nhiên giữa 2 khung hình camera sống.
 * Chống gửi 2 vector giống hệt nhau hoặc cố tình cộng nhiễu giả tạo vào vài chiều.
 */
export function hasNaturalCameraVariation(a: number[], b: number[]): boolean {
  let variedDims = 0;
  let positive = 0;
  let negative = 0;
  for (let i = 0; i < FACE_DIM; i++) {
    const d = a[i] - b[i];
    if (d > 1e-6) {
      variedDims++;
      positive++;
    } else if (d < -1e-6) {
      variedDims++;
      negative++;
    }
  }
  return variedDims >= 20 && positive >= 4 && negative >= 4;
}

/**
 * Tính tâm cụm (centroid) đã chuẩn hóa L2 từ tập mẫu khuôn mặt của 1 tài khoản.
 * Giúp ổn định xếp hạng/phân xử hòa mà không nới lỏng các ngưỡng chống giả mạo gốc.
 */
export function computeFaceCentroid128(vectors: number[][], decimals = 5): number[] {
  if (!Array.isArray(vectors) || vectors.length === 0) return [];
  if (vectors.length === 1) return normalizeFaceVectorL2(vectors[0], decimals);
  const sum = new Array<number>(FACE_DIM).fill(0);
  let validCount = 0;
  for (const vec of vectors) {
    if (!Array.isArray(vec) || vec.length !== FACE_DIM) continue;
    for (let i = 0; i < FACE_DIM; i++) sum[i] += vec[i];
    validCount += 1;
  }
  if (validCount === 0) return [];
  const avg = sum.map((x) => x / validCount);
  return normalizeFaceVectorL2(avg, decimals);
}

const FACE_VAULT_PREFIX = 'v1.';

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array | null {
  try {
    const clean = input.replace(/-/g, '+').replace(/_/g, '/');
    const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function deriveFaceVaultKey(secret: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`kttt-face-vault-v1:${secret}`)
  );
  return crypto.subtle.importKey('raw', keyMaterial, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/**
 * Mã hóa AES-256-GCM gói vector khuôn mặt + centroid để lưu an toàn trong CSDL (`v1.<iv>.<cipher>`).
 * Tương thích ngược: nếu chưa truyền secret thì rơi về JSON chuẩn.
 */
export async function encryptFacePayload(vectors: number[][], secret?: string): Promise<string> {
  const cleanSecret = String(secret ?? '').trim();
  if (!cleanSecret) {
    return JSON.stringify(vectors);
  }
  const key = await deriveFaceVaultKey(cleanSecret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const payload = JSON.stringify({
    v: 1,
    vectors,
    centroid: computeFaceCentroid128(vectors, 5)
  });
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(payload)
  );
  return `${FACE_VAULT_PREFIX}${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(cipherBuf))}`;
}

/**
 * Giải mã mảng vectors_json đã lưu trong CSDL một cách an toàn (đồng bộ cho JSON cũ).
 */
export function parseStoredFaceVectors(raw: unknown): number[][] {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith(FACE_VAULT_PREFIX)) {
      return [];
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const valid: number[][] = [];
  for (const item of parsed) {
    if (isValidFaceVector128(item)) {
      valid.push(normalizeFaceVectorL2(item, 5));
    }
  }
  return valid;
}

/**
 * Giải mã tương thích ngược cả 2 định dạng:
 * - Bản ghi mới mã hóa `v1.<iv>.<cipher>` (AES-256-GCM bằng secret phía server).
 * - Bản ghi cũ lưu mảng JSON thuần (giữ 100% tài khoản đã đăng ký hoạt động bình thường).
 * Fail-safe: nếu giải mã lỗi hoặc thiếu secret thì trả về `[]`.
 */
export async function decodeStoredFaceVectors(raw: unknown, secret?: string): Promise<number[][]> {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith(FACE_VAULT_PREFIX)) {
      const cleanSecret = String(secret ?? '').trim();
      if (!cleanSecret) return [];
      const parts = trimmed.split('.');
      if (parts.length !== 3 || !parts[1] || !parts[2]) return [];
      const iv = base64UrlToBytes(parts[1]);
      const cipher = base64UrlToBytes(parts[2]);
      if (!iv || iv.length !== 12 || !cipher || cipher.length === 0) return [];
      try {
        const key = await deriveFaceVaultKey(cleanSecret);
        const plainBuf = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: iv as BufferSource },
          key,
          cipher as BufferSource
        );
        const decoded = JSON.parse(new TextDecoder().decode(plainBuf));
        const vectorsRaw = Array.isArray(decoded) ? decoded : decoded?.vectors;
        return parseStoredFaceVectors(vectorsRaw);
      } catch {
        return [];
      }
    }
  }
  return parseStoredFaceVectors(raw);
}

/**
 * Tìm xem bộ vector mới có trùng (hoặc quá gần ngưỡng đăng nhập) với bất kỳ tài khoản nào khác không.
 */
export function findDuplicateFaceOwner(
  newVectors: number[][],
  otherAccountCandidates: FaceCandidate[]
): { accountId: string; distance: number } | null {
  let closest: { accountId: string; distance: number } | null = null;
  for (const other of otherAccountCandidates) {
    for (const storedVec of other.vectors) {
      for (const newVec of newVectors) {
        const dist = euclideanDistance128(newVec, storedVec);
        if (dist < FACE_ENROLL_DUPLICATE_ACCOUNT_MAX) {
          if (!closest || dist < closest.distance) {
            closest = { accountId: other.accountId, distance: Math.round(dist * 10000) / 10000 };
          }
        }
      }
    }
  }
  return closest;
}

/**
 * Xác thực bộ mẫu đăng ký (3..5 vector đa góc nhìn):
 * - Mỗi vector hợp lệ và chuẩn hóa L2.
 * - Các mẫu phải là cùng 1 người (dist <= 0.50).
 * - Các mẫu không được là bản sao tĩnh của nhau.
 * - Chống đăng ký trùng khuôn mặt của tài khoản khác (dist < 0.46).
 */
export function validateEnrollmentVectors(
  rawVectors: unknown,
  otherAccountCandidates: FaceCandidate[] = []
): FaceEnrollmentValidationResult {
  if (!Array.isArray(rawVectors)) {
    return { valid: false, reasonCode: 'INVALID_VECTORS', error: 'Dữ liệu mẫu khuôn mặt không hợp lệ.' };
  }
  if (rawVectors.length < FACE_MIN_ENROLL_SAMPLES || rawVectors.length > FACE_MAX_ENROLL_SAMPLES) {
    return {
      valid: false,
      reasonCode: 'INVALID_SAMPLE_COUNT',
      error: `Cần từ ${FACE_MIN_ENROLL_SAMPLES} đến ${FACE_MAX_ENROLL_SAMPLES} mẫu khuôn mặt hợp lệ.`
    };
  }

  const normalized: number[][] = [];
  for (const item of rawVectors) {
    if (!isValidFaceVector128(item)) {
      return { valid: false, reasonCode: 'INVALID_VECTOR_NORM', error: 'Một hoặc nhiều mẫu khuôn mặt không đạt chuẩn chất lượng.' };
    }
    normalized.push(normalizeFaceVectorL2(item, 5));
  }

  // Kiểm tra độ đồng nhất nội bộ và chống ảnh tĩnh lặp lại
  for (let i = 0; i < normalized.length; i++) {
    for (let j = i + 1; j < normalized.length; j++) {
      const dist = euclideanDistance128(normalized[i], normalized[j]);
      if (dist < FACE_CLONE_MIN_DISTANCE) {
        return {
          valid: false,
          reasonCode: 'DUPLICATE_STATIC_SAMPLES',
          error: 'Phát hiện mẫu chụp trùng lặp hoàn toàn. Vui lòng chụp trực tiếp qua camera.'
        };
      }
      if (dist > FACE_ENROLL_SELF_CONSISTENCY_MAX) {
        return {
          valid: false,
          reasonCode: 'INCONSISTENT_SAMPLES',
          error: 'Các mẫu khuôn mặt không đồng nhất. Vui lòng đảm bảo chỉ có 1 người trong khung hình và ánh sáng rõ.'
        };
      }
    }
  }

  // Chống đăng ký khuôn mặt trùng với tài khoản khác
  const duplicateOwner = findDuplicateFaceOwner(normalized, otherAccountCandidates);
  if (duplicateOwner) {
    return {
      valid: false,
      reasonCode: 'FACE_ALREADY_REGISTERED',
      error: 'Khuôn mặt này đã được liên kết với một tài khoản khác trên hệ thống.'
    };
  }

  return { valid: true, vectors: normalized };
}

/**
 * Lớp 4 & 5: Xác minh đăng nhập cặp vector (v1 trước nháy mắt, v2 sau nháy mắt).
 * Khi requireSeparation = true (1:N): bắt buộc khoảng cách giữa ứng viên #1 và #2 >= 0.04.
 */
export function verifyFaceVectorPair(
  v1Raw: unknown,
  v2Raw: unknown,
  candidates: FaceCandidate[],
  options: { requireSeparation?: boolean } = {}
): FaceVerificationResult {
  if (!isValidFaceVector128(v1Raw) || !isValidFaceVector128(v2Raw)) {
    return { valid: false, reasonCode: 'INVALID_VECTORS', error: 'Dữ liệu khuôn mặt không hợp lệ.' };
  }
  const v1 = normalizeFaceVectorL2(v1Raw, 0);
  const v2 = normalizeFaceVectorL2(v2Raw, 0);

  const pairDist = euclideanDistance128(v1, v2);
  if (pairDist < FACE_CLONE_MIN_DISTANCE || !hasNaturalCameraVariation(v1, v2)) {
    return {
      valid: false,
      reasonCode: 'STATIC_FRAME_DETECTED',
      error: 'Phát hiện khung hình tĩnh hoặc bất thường. Vui lòng quét trực tiếp trước camera.'
    };
  }
  if (pairDist > FACE_LIVENESS_SAME_PERSON_MAX) {
    return {
      valid: false,
      reasonCode: 'FACE_CHANGED_DURING_LIVENESS',
      error: 'Khuôn mặt thay đổi quá nhiều khi nháy mắt. Vui lòng giữ nguyên vị trí và thử lại.'
    };
  }

  const scored = candidates
    .map((candidate) => {
      if (!candidate.vectors || candidate.vectors.length === 0) return null;
      let min1 = Infinity;
      let min2 = Infinity;
      for (const sample of candidate.vectors) {
        const d1 = euclideanDistance128(v1, sample);
        const d2 = euclideanDistance128(v2, sample);
        if (d1 < min1) min1 = d1;
        if (d2 < min2) min2 = d2;
      }
      const best = Math.min(min1, min2);
      let centroidDist = best;
      if (candidate.vectors.length >= 2) {
        const centroid = computeFaceCentroid128(candidate.vectors, 0);
        if (centroid.length === FACE_DIM) {
          centroidDist = Math.min(
            euclideanDistance128(v1, centroid),
            euclideanDistance128(v2, centroid)
          );
        }
      }
      return {
        accountId: candidate.accountId,
        best,
        min1,
        min2,
        centroidDist
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort((a, b) => a.best - b.best || a.centroidDist - b.centroidDist);

  const bestMatch = scored[0];
  if (
    !bestMatch ||
    bestMatch.min1 > FACE_MATCH_THRESHOLD_PRIMARY ||
    bestMatch.min2 > FACE_MATCH_THRESHOLD_SECONDARY
  ) {
    return {
      valid: false,
      distance: bestMatch?.best,
      centroidDistance: bestMatch ? Math.round(bestMatch.centroidDist * 10000) / 10000 : undefined,
      reasonCode: 'FACE_NOT_MATCHED',
      error: 'Không nhận diện được khuôn mặt khớp với tài khoản đã đăng ký.'
    };
  }

  const requireSeparation = options.requireSeparation !== false;
  const secondMatch = scored[1];
  if (requireSeparation && secondMatch && secondMatch.best - bestMatch.best < FACE_CANDIDATE_SAFE_MARGIN) {
    return {
      valid: false,
      distance: bestMatch.best,
      centroidDistance: Math.round(bestMatch.centroidDist * 10000) / 10000,
      reasonCode: 'AMBIGUOUS_MATCH',
      error: 'Độ tương đồng giữa nhiều khuôn mặt quá gần. Vui lòng nhập tên đăng nhập rồi quét lại.'
    };
  }

  return {
    valid: true,
    accountId: bestMatch.accountId,
    distance: Math.round(bestMatch.best * 10000) / 10000,
    secondaryDistance: Math.round(Math.max(bestMatch.min1, bestMatch.min2) * 10000) / 10000,
    centroidDistance: Math.round(bestMatch.centroidDist * 10000) / 10000
  };
}

/**
 * Cache ứng viên trong bộ nhớ ngắn hạn (60s) theo tenant để tiết kiệm compute/egress gói miễn phí Neon.
 * Luôn vô hiệu hóa ngay khi đăng ký/xóa khuôn mặt.
 */
const CANDIDATE_CACHE_TTL_MS = 60_000;
const candidateCache = new Map<string, { expiresAt: number; candidates: FaceCandidate[] }>();

export function getCachedFaceCandidates(tenantKey: string): FaceCandidate[] | null {
  const key = tenantKey || 'default';
  const entry = candidateCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    candidateCache.delete(key);
    return null;
  }
  return entry.candidates;
}

export function setCachedFaceCandidates(tenantKey: string, candidates: FaceCandidate[]): void {
  const key = tenantKey || 'default';
  // Chặn phình RAM isolate nếu có quá nhiều tenant
  if (candidateCache.size > 50) {
    const oldestKey = candidateCache.keys().next().value;
    if (oldestKey) candidateCache.delete(oldestKey);
  }
  candidateCache.set(key, {
    expiresAt: Date.now() + CANDIDATE_CACHE_TTL_MS,
    candidates
  });
}

export function invalidateFaceCandidatesCache(tenantKey?: string): void {
  if (!tenantKey) {
    candidateCache.clear();
    return;
  }
  candidateCache.delete(tenantKey);
}

/**
 * Kiểm tra schema face_* đã sẵn sàng chưa, chỉ chạy DDL đúng 1 lần trên mỗi tenant isolate
 * để tiết kiệm số subrequest & compute trên gói miễn phí Cloudflare + Neon.
 */
const schemaReadyTenants = new Set<string>();

export async function ensureFaceAuthSchema(db: any, tenantKey?: string): Promise<void> {
  if (!db) return;
  const key = tenantKey || String(db.connectionUrl || 'default');
  if (schemaReadyTenants.has(key)) return;

  try {
    // Kiểm tra nhanh bằng zero-row projection (chỉ tốn 1 query cực rẻ)
    await db.prepare('SELECT id FROM face_biometrics LIMIT 0').all();
    await db.prepare('SELECT id FROM face_challenges LIMIT 0').all();
    await db.prepare('SELECT id FROM face_auth_logs LIMIT 0').all();
    await db.prepare('SELECT face_login_enabled FROM app_settings LIMIT 0').all();
    schemaReadyTenants.add(key);
    return;
  } catch {
    // Schema chưa đủ -> chạy migration idempotent
  }

  for (const ddl of [
    'ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS face_login_enabled INTEGER NOT NULL DEFAULT 0',
    `CREATE TABLE IF NOT EXISTS face_biometrics (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
      vectors_json TEXT NOT NULL,
      model_version TEXT NOT NULL DEFAULT '${FACE_MODEL_VERSION}',
      device_label TEXT NOT NULL DEFAULT 'Camera thiết bị',
      consent_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_used_at TEXT
    )`,
    'CREATE INDEX IF NOT EXISTS idx_face_biometrics_account_id ON face_biometrics(account_id)',
    `CREATE TABLE IF NOT EXISTS face_challenges (
      id TEXT PRIMARY KEY,
      challenge TEXT NOT NULL UNIQUE,
      account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL CHECK (purpose IN ('enroll', 'login')),
      liveness_action TEXT NOT NULL DEFAULT 'blink',
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS idx_face_challenges_expires_at ON face_challenges(expires_at)',
    `CREATE TABLE IF NOT EXISTS face_auth_logs (
      id TEXT PRIMARY KEY,
      account_id TEXT,
      event_type TEXT NOT NULL,
      mode TEXT,
      distance REAL,
      success INTEGER NOT NULL DEFAULT 0,
      reason TEXT,
      ip_hash TEXT,
      created_at TEXT NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS idx_face_auth_logs_created_at ON face_auth_logs(created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_face_auth_logs_account_id ON face_auth_logs(account_id, created_at DESC)'
  ]) {
    await db.prepare(ddl).run();
  }

  // Cố gắng bật RLS (không fail nếu SQLite/PGlite hoặc user không có quyền)
  for (const tbl of ['face_biometrics', 'face_challenges', 'face_auth_logs']) {
    try {
      await db.prepare(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY`).run();
    } catch {}
  }

  schemaReadyTenants.add(key);
}

/** Reset trạng thái schema ready (dành cho test/dev) */
export function resetFaceAuthSchemaCache(): void {
  schemaReadyTenants.clear();
  candidateCache.clear();
}

export async function generateRandomChallengeBase64Url(bytesLen = 32): Promise<string> {
  const bytes = new Uint8Array(bytesLen);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function hashClientIp(request: Request): Promise<string> {
  const ip = String(
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0] ||
    'unknown'
  ).trim().slice(0, 120);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`face-ip|${ip}`));
  return Array.from(new Uint8Array(digest)).slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function isFaceLoginFeatureEnabled(settingsRow: any): boolean {
  if (!settingsRow) return false;
  const v = settingsRow.face_login_enabled;
  return v === 1 || v === true || v === '1' || v === 'true';
}

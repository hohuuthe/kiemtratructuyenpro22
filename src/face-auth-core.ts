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
// Ngưỡng chống đăng ký trùng khuôn mặt trên vector đơn vị L2 (||v|| = 1) của ResNet-34:
// - Lưu ý toán học: chuẩn hóa L2 nén khoảng cách thô dlib (~1.25–1.55) xuống ~20–35%, nên hai người Việt Nam
//   hoàn toàn khác nhau vẫn có thể rơi vào vùng d_unit ~0.34–0.44 (cos ~0.903–0.942).
// - d_L2 = 0.34 <=> cos ~0.9422; tâm cụm Huber d_L2 = 0.33 <=> cos ~0.9456 (đi kèm cổng cos >= 0.945 không dư thừa):
//   chặn chặt cùng 1 người đăng ký nhiều tài khoản (thường d_unit ~0.14–0.30, cos ~0.955–0.990) nhưng loại bỏ
//   hầu hết báo trùng nhầm giữa 2 người khác nhau.
// - An toàn đăng nhập 1:N vẫn được bảo toàn bởi `margin >= 0.05` (AMBIGUOUS_MATCH -> yêu cầu nhập tên đăng nhập 1:1).
export const FACE_ENROLL_DUPLICATE_ACCOUNT_MAX = 0.34;
export const FACE_ENROLL_DUPLICATE_CENTROID_MAX = 0.33;
export const FACE_ENROLL_DUPLICATE_COSINE_MIN = 0.945;
export const FACE_ENROLL_DUPLICATE_MAX_BEST_SPREAD = 0.04;

// Ngưỡng siêu chặt cho Tầng 1 Passive Fast-Pass (0-blink) — luôn khắt khe hơn ngưỡng chính 0.45
export const FACE_FASTPASS_THRESHOLD_PRIMARY = 0.42;
export const FACE_FASTPASS_AVG_TOP3_MAX = 0.445;
export const FACE_FASTPASS_CENTROID_MAX = 0.435;
export const FACE_FASTPASS_COSINE_MIN = 0.90;
export const FACE_TIER2_COSINE_MIN = 0.88;

// Ngưỡng kiểm tra đa dạng vector liên khung (chống phát lại 1 ảnh tĩnh & chống trộn 2 người)
export const FACE_MIN_INTER_PROBE_DIST = 0.0005;
export const FACE_MAX_INTER_PROBE_DIST = 0.52;

// Mỏ neo ánh sáng tạm thời trên RAM (TTL 30 phút, luôn bị khóa bởi tâm cụm gốc bất biến)
export const FACE_SESSION_ANCHOR_TTL_MS = 30 * 60_000;
export const FACE_SESSION_ANCHOR_SAVE_CENTROID_MAX = 0.41;
export const FACE_SESSION_ANCHOR_SAVE_COSINE_MIN = 0.915;
export const FACE_SESSION_ANCHOR_MATCH_DIST_MAX = 0.36;
export const FACE_SESSION_ANCHOR_MATCH_COSINE_MIN = 0.925;
export const FACE_SESSION_ANCHOR_ROOT_CENTROID_MAX = 0.465;
export const FACE_SESSION_ANCHOR_ROOT_COSINE_MIN = 0.89;

export interface FaceCandidate {
  accountId: string;
  role: string;
  vectors: number[][];
}

export interface FacePassiveLivenessInput {
  mode?: 'passive' | 'blink';
  passiveLiveness?: boolean;
  blinkCount?: number;
  durationMs?: number;
  avgMotion?: number;
  lumaStd?: number;
  clippedRatio?: number;
  poseDelta?: number;
}

export interface FaceSessionAnchorEntry {
  vector: number[];
  expiresAt: number;
}

export interface FaceVerificationResult {
  valid: boolean;
  requireBlink?: boolean;
  fastPass?: boolean;
  accountId?: string;
  distance?: number;
  secondaryDistance?: number;
  centroidDistance?: number;
  cosine?: number;
  confidencePct?: number;
  reasonCode?: string;
  error?: string;
  canSaveAnchor?: boolean;
  anchorVector?: number[];
}

export interface FaceEnrollmentValidationResult {
  valid: boolean;
  vectors?: number[][];
  reasonCode?: string;
  error?: string;
  duplicateDistance?: number;
  duplicateCentroidDistance?: number;
  duplicateMedianDistance?: number;
  duplicateCosine?: number;
  duplicateMatchedCount?: number;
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

export function cosineSimilarity128(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < FACE_DIM; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA * normB);
  if (!Number.isFinite(denom) || denom <= 0) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

function medianValue(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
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

/**
 * Tâm cụm bền vững trọng số Huber (Huber-Weighted Robust Centroid):
 * Giảm trọng số của mẫu lệch góc/nhiễu (outlier) để neo tâm vào cụm chính diện ổn định hơn trung bình cộng.
 * scale = max(0.10, 1.25 * median(d_i)); w_i = 1 / (1 + (d_i / scale)^2)
 */
export function computeHuberFaceCentroid128(vectors: number[][], decimals = 5): number[] {
  const clean = (Array.isArray(vectors) ? vectors : []).filter(
    (v) => Array.isArray(v) && v.length === FACE_DIM
  );
  if (clean.length === 0) return [];
  if (clean.length <= 2) return computeFaceCentroid128(clean, decimals);

  const initialMean = computeFaceCentroid128(clean, 0);
  const distances = clean.map((v) => euclideanDistance128(v, initialMean));
  const scale = Math.max(0.10, 1.25 * medianValue(distances));

  const weighted = new Array<number>(FACE_DIM).fill(0);
  for (let idx = 0; idx < clean.length; idx++) {
    const ratio = distances[idx] / scale;
    const w = 1 / (1 + ratio * ratio);
    const vec = clean[idx];
    for (let i = 0; i < FACE_DIM; i++) weighted[i] += vec[i] * w;
  }
  return normalizeFaceVectorL2(weighted, decimals);
}

/**
 * Kiểm tra đa dạng vector liên khung (Temporal Probe Diversity):
 * Chặn gửi lặp lại cùng 1 ảnh tĩnh bit-identical (`< 0.0005`) và chặn trộn 2 khuôn mặt khác nhau (`> 0.52`).
 */
export function verifyTemporalProbeDiversity(
  probes: number[][]
): { ok: boolean; maxInterDist: number; minInterDist: number; reasonCode?: string } {
  if (!Array.isArray(probes) || probes.length < 2) {
    return { ok: false, maxInterDist: 0, minInterDist: 0, reasonCode: 'INSUFFICIENT_PROBES' };
  }
  let maxInterDist = 0;
  let minInterDist = Infinity;
  let naturalPairFound = false;

  for (let i = 0; i < probes.length; i++) {
    for (let j = i + 1; j < probes.length; j++) {
      const d = euclideanDistance128(probes[i], probes[j]);
      if (d > maxInterDist) maxInterDist = d;
      if (d < minInterDist) minInterDist = d;
      if (d >= FACE_CLONE_MIN_DISTANCE && hasNaturalCameraVariation(probes[i], probes[j])) {
        naturalPairFound = true;
      }
    }
  }

  if (maxInterDist < FACE_MIN_INTER_PROBE_DIST || !naturalPairFound) {
    return { ok: false, maxInterDist, minInterDist, reasonCode: 'STATIC_FRAME_DETECTED' };
  }
  if (maxInterDist > FACE_MAX_INTER_PROBE_DIST) {
    return { ok: false, maxInterDist, minInterDist, reasonCode: 'FACE_CHANGED_DURING_LIVENESS' };
  }
  return { ok: true, maxInterDist, minInterDist };
}

/**
 * Kiểm tra các chỉ số sống thụ động (Passive Liveness Tier-1) do client gửi kèm.
 * Chỉ đóng vai trò cổng phòng thủ bổ sung bên cạnh đa dạng vector, ngưỡng siêu chặt và margin 1:N phía server.
 */
export function validatePassiveLivenessPayload(
  liveness?: FacePassiveLivenessInput | null
): { ok: boolean; reasonCode?: string } {
  if (!liveness || typeof liveness !== 'object') {
    return { ok: false, reasonCode: 'PASSIVE_MISSING' };
  }
  const durationMs = Number(liveness.durationMs);
  const avgMotion = Number(liveness.avgMotion);
  const lumaStd = Number(liveness.lumaStd);
  const clippedRatio = Number(liveness.clippedRatio);
  const poseDelta = Number(liveness.poseDelta ?? 0);

  if (!Number.isFinite(durationMs) || durationMs < 95) {
    return { ok: false, reasonCode: 'PASSIVE_DURATION_TOO_SHORT' };
  }
  if (!Number.isFinite(avgMotion) || avgMotion < 0.22 || avgMotion > 28) {
    return { ok: false, reasonCode: 'PASSIVE_MOTION_OUT_OF_RANGE' };
  }
  if (!Number.isFinite(lumaStd) || lumaStd < 9.0) {
    return { ok: false, reasonCode: 'PASSIVE_FLAT_SURFACE' };
  }
  if (!Number.isFinite(clippedRatio) || clippedRatio > 0.20) {
    return { ok: false, reasonCode: 'PASSIVE_GLARE_DETECTED' };
  }
  if (avgMotion < 0.42 && (!Number.isFinite(poseDelta) || poseDelta < 0.0006)) {
    return { ok: false, reasonCode: 'PASSIVE_LOW_PARALLAX' };
  }
  return { ok: true };
}

/**
 * Tạo tập ứng viên vector hợp nhất theo trọng số chất lượng (Quality-Weighted Multi-Probe Fusion):
 * 1) Vector hợp nhất `w_p = 1 / (1 + 0.45 * p)` (giảm nhiễu cảm biến camera).
 * 2) Vector trung bình đều.
 * 3) Từng probe sắc nét riêng lẻ.
 */
export function buildMultiProbeVectors(probes: number[][]): {
  fusedWeighted: number[];
  uniformMean: number[];
  probeList: number[][];
} {
  const weighted = new Array<number>(FACE_DIM).fill(0);
  const uniform = new Array<number>(FACE_DIM).fill(0);
  for (let p = 0; p < probes.length; p++) {
    const w = 1 / (1 + 0.45 * p);
    const vec = probes[p];
    for (let i = 0; i < FACE_DIM; i++) {
      weighted[i] += vec[i] * w;
      uniform[i] += vec[i];
    }
  }
  return {
    fusedWeighted: normalizeFaceVectorL2(weighted, 0),
    uniformMean: normalizeFaceVectorL2(uniform, 0),
    probeList: probes
  };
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
 * Tìm xem bộ vector mới có thực sự trùng với một tài khoản đang hoạt động khác không.
 * Sử dụng kiểm chứng đồng thuận đa điều kiện (Huber Centroid + Cosine + Median & Worst-Sample Best-Pair Distance):
 * - Khi bộ mẫu mới có >= 2 vector (đăng ký chuẩn 3–5 mẫu), yêu cầu:
 *   1) Ít nhất 2 mẫu đạt khoảng cách < `0.34` (`FACE_ENROLL_DUPLICATE_ACCOUNT_MAX`).
 *   2) Trung vị khoảng cách tốt nhất của từng mẫu mới < `0.34` và mẫu xa nhất <= `0.38` (chống 1 khung nhiễu kéo lệch).
 *   3) Khoảng cách giữa 2 tâm cụm Huber <= `0.33` VÀ cosine >= `0.945` (KHÔNG cho phép 1 cặp đơn lẻ vượt rào tâm cụm).
 * - Khi tài khoản cũ chỉ có 1 vector (dữ liệu legacy): yêu cầu chặt hơn (cặp tốt nhất < `0.33`, trung vị < `0.34`,
 *   tâm cụm <= `0.33` VÀ cosine >= `0.945`) để tránh 1 vector cũ nhiễu chặn nhầm người mới.
 * - Khi hàm được gọi với 1 vector đơn lẻ: kiểm tra trực tiếp < `0.34` và cosine >= `0.945`.
 */
export function findDuplicateFaceOwner(
  newVectors: number[][],
  otherAccountCandidates: FaceCandidate[]
): {
  accountId: string;
  distance: number;
  centroidDistance: number;
  medianDistance: number;
  cosine: number;
  matchedCount: number;
} | null {
  if (!Array.isArray(newVectors) || newVectors.length === 0) return null;
  const newCentroid =
    newVectors.length >= 2 ? computeHuberFaceCentroid128(newVectors, 5) : normalizeFaceVectorL2(newVectors[0], 5);
  // 1->1, 2->2, 3->2 (giữ tương thích cũ), 4->3, 5->3 (đa số nghiêm ngặt để 2 mẫu nhiễu không gây báo trùng oan)
  const minRequiredMatches =
    newVectors.length >= 4
      ? Math.ceil(newVectors.length * 0.6)
      : Math.min(2, newVectors.length);
  const maxAllowedBestDist = FACE_ENROLL_DUPLICATE_ACCOUNT_MAX + FACE_ENROLL_DUPLICATE_MAX_BEST_SPREAD;
  let closest: {
    accountId: string;
    distance: number;
    centroidDistance: number;
    medianDistance: number;
    cosine: number;
    matchedCount: number;
  } | null = null;

  for (const other of otherAccountCandidates) {
    if (!other.vectors || other.vectors.length === 0) continue;

    let closestPairDist = Infinity;
    let maxBestDist = 0;
    let matchedNewCount = 0;
    const bestPerNew: number[] = [];

    for (const newVec of newVectors) {
      let bestForThisNew = Infinity;
      for (const storedVec of other.vectors) {
        const dist = euclideanDistance128(newVec, storedVec);
        if (dist < bestForThisNew) bestForThisNew = dist;
        if (dist < closestPairDist) closestPairDist = dist;
      }
      bestPerNew.push(bestForThisNew);
      if (bestForThisNew > maxBestDist) maxBestDist = bestForThisNew;
      if (bestForThisNew < FACE_ENROLL_DUPLICATE_ACCOUNT_MAX) {
        matchedNewCount += 1;
      }
    }

    if (closestPairDist >= FACE_ENROLL_DUPLICATE_ACCOUNT_MAX) continue;
    if (matchedNewCount < minRequiredMatches) continue;

    const medianBestDist = medianValue(bestPerNew);
    if (newVectors.length >= 2) {
      if (medianBestDist >= FACE_ENROLL_DUPLICATE_ACCOUNT_MAX) continue;
      if (maxBestDist > maxAllowedBestDist) continue;
    }

    const otherCentroid =
      other.vectors.length >= 2
        ? computeHuberFaceCentroid128(other.vectors, 5)
        : normalizeFaceVectorL2(other.vectors[0], 5);
    const centroidDist =
      newCentroid.length === FACE_DIM && otherCentroid.length === FACE_DIM
        ? euclideanDistance128(newCentroid, otherCentroid)
        : closestPairDist;
    const centroidCos =
      newCentroid.length === FACE_DIM && otherCentroid.length === FACE_DIM
        ? cosineSimilarity128(newCentroid, otherCentroid)
        : -1;

    if (newVectors.length >= 2 && other.vectors.length >= 2) {
      if (centroidDist > FACE_ENROLL_DUPLICATE_CENTROID_MAX || centroidCos < FACE_ENROLL_DUPLICATE_COSINE_MIN) {
        continue;
      }
    } else if (other.vectors.length === 1 && newVectors.length >= 2) {
      if (
        closestPairDist >= FACE_ENROLL_DUPLICATE_CENTROID_MAX ||
        centroidDist > FACE_ENROLL_DUPLICATE_CENTROID_MAX ||
        centroidCos < FACE_ENROLL_DUPLICATE_COSINE_MIN
      ) {
        continue;
      }
    } else {
      if (centroidCos < FACE_ENROLL_DUPLICATE_COSINE_MIN) {
        continue;
      }
    }

    if (
      !closest ||
      centroidDist < closest.centroidDistance ||
      (centroidDist === closest.centroidDistance && closestPairDist < closest.distance)
    ) {
      closest = {
        accountId: other.accountId,
        distance: Math.round(closestPairDist * 10000) / 10000,
        centroidDistance: Math.round(centroidDist * 10000) / 10000,
        medianDistance: Math.round(medianBestDist * 10000) / 10000,
        cosine: Math.round(centroidCos * 10000) / 10000,
        matchedCount: matchedNewCount
      };
    }
  }
  return closest;
}

/**
 * Xác thực bộ mẫu đăng ký (3..5 vector đa góc nhìn):
 * - Mỗi vector hợp lệ và chuẩn hóa L2.
 * - Các mẫu phải là cùng 1 người (dist <= 0.50).
 * - Các mẫu không được là bản sao tĩnh của nhau.
 * - Chống đăng ký trùng khuôn mặt của tài khoản khác (tâm cụm Huber <= 0.33, cosine >= 0.945, trung vị cặp < 0.34).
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

  // Chống đăng ký khuôn mặt trùng với tài khoản khác (tách bạch rõ bằng tâm cụm Huber + cosine + trung vị & biên mẫu xa nhất)
  const duplicateOwner = findDuplicateFaceOwner(normalized, otherAccountCandidates);
  if (duplicateOwner) {
    return {
      valid: false,
      reasonCode: 'FACE_ALREADY_REGISTERED',
      duplicateDistance: duplicateOwner.distance,
      duplicateCentroidDistance: duplicateOwner.centroidDistance,
      duplicateMedianDistance: duplicateOwner.medianDistance,
      duplicateCosine: duplicateOwner.cosine,
      duplicateMatchedCount: duplicateOwner.matchedCount,
      error:
        'Khuôn mặt này có độ tương đồng rất cao với một tài khoản khác đang hoạt động. Nếu bạn từng quét thử trên tài khoản khác (như tài khoản Admin hoặc tài khoản cũ), hãy vào tài khoản đó xóa dữ liệu khuôn mặt rồi thử lại.'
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

function euclideanToConfidencePct(dist: number): number {
  if (!Number.isFinite(dist)) return 0;
  // Ánh xạ trực quan từ khoảng cách L2 ResNet-34 (0.20 -> ~99%, 0.45 -> ~82%, 0.65 -> ~45%)
  const pct = Math.round(Math.max(0, Math.min(99, (1 - Math.max(0, dist - 0.16) / 0.90) * 100)));
  return pct;
}

/**
 * Xác thực đa khung 2 tầng (Quality-Weighted Multi-Probe + Hybrid Euclidean/Cosine + Anti-Poisoning Session Anchor):
 * - Tier-1 (`livenessMode: 'passive'`): yêu cầu đa dạng vector + chỉ số thụ động đạt chuẩn + ngưỡng siêu chặt (`<= 0.42`, `centroid <= 0.435`, `cos >= 0.90`).
 *   Nếu đúng người nhưng ở mức biên / nghi ngờ ảnh phẳng → trả `requireBlink: true` (để API trả HTTP 428 + `nextChallenge`, KHÔNG trừ lượt sai).
 * - Tier-2 (`livenessMode: 'blink'`): áp dụng ngưỡng chuẩn KTTT (`<= 0.45 / 0.48`, `margin >= 0.05` cho 1:N).
 * - Bất biến chống đầu độc: khớp qua `sessionAnchor` vẫn bắt buộc vượt cổng tâm cụm gốc bất biến (`<= 0.465 && cos >= 0.89`).
 */
export function verifyFaceMultiProbe(
  rawProbes: unknown,
  candidates: FaceCandidate[],
  options: {
    requireSeparation?: boolean;
    livenessMode?: 'passive' | 'blink';
    liveness?: FacePassiveLivenessInput | null;
    sessionAnchors?: Map<string, FaceSessionAnchorEntry> | null;
    nowMs?: number;
  } = {}
): FaceVerificationResult {
  if (!Array.isArray(rawProbes) || rawProbes.length < 1 || rawProbes.length > 4) {
    return { valid: false, reasonCode: 'INVALID_VECTORS', error: 'Dữ liệu khuôn mặt không hợp lệ.' };
  }

  const normalizedProbes: number[][] = [];
  for (const item of rawProbes) {
    if (!isValidFaceVector128(item)) {
      return { valid: false, reasonCode: 'INVALID_VECTORS', error: 'Dữ liệu khuôn mặt không hợp lệ.' };
    }
    normalizedProbes.push(normalizeFaceVectorL2(item, 0));
  }

  const livenessMode = options.livenessMode === 'passive' ? 'passive' : 'blink';
  const requireSeparation = options.requireSeparation !== false;
  const nowMs = options.nowMs ?? Date.now();

  if (normalizedProbes.length >= 2) {
    const diversity = verifyTemporalProbeDiversity(normalizedProbes);
    if (!diversity.ok) {
      if (livenessMode === 'passive') {
        return {
          valid: false,
          requireBlink: true,
          reasonCode: diversity.reasonCode === 'STATIC_FRAME_DETECTED' ? 'PASSIVE_STATIC_NEED_BLINK' : 'PASSIVE_UNSTABLE_NEED_BLINK',
          error: 'Vui lòng nháy mắt 1 lần để xác nhận người thật.'
        };
      }
      return {
        valid: false,
        reasonCode: diversity.reasonCode || 'STATIC_FRAME_DETECTED',
        error:
          diversity.reasonCode === 'FACE_CHANGED_DURING_LIVENESS'
            ? 'Khuôn mặt thay đổi quá nhiều khi nháy mắt. Vui lòng giữ nguyên vị trí và thử lại.'
            : 'Phát hiện khung hình tĩnh hoặc bất thường. Vui lòng quét trực tiếp trước camera.'
      };
    }
  } else if (livenessMode === 'passive') {
    return {
      valid: false,
      requireBlink: true,
      reasonCode: 'PASSIVE_NEED_MULTI_FRAME',
      error: 'Vui lòng nháy mắt 1 lần để xác nhận người thật.'
    };
  }

  const passiveCheck = livenessMode === 'passive' ? validatePassiveLivenessPayload(options.liveness) : { ok: true };
  const { fusedWeighted, uniformMean, probeList } = buildMultiProbeVectors(normalizedProbes);
  const queryVectors = probeList.length >= 2 ? [fusedWeighted, uniformMean, ...probeList] : probeList;

  const scored = candidates
    .map((candidate) => {
      if (!candidate.vectors || candidate.vectors.length === 0) return null;
      const centroid =
        candidate.vectors.length >= 2
          ? computeHuberFaceCentroid128(candidate.vectors, 0)
          : normalizeFaceVectorL2(candidate.vectors[0], 0);

      let minDist = Infinity;
      let maxCosine = -1;
      const pairDists: number[] = [];

      for (const sample of candidate.vectors) {
        let bestForSample = Infinity;
        for (const qv of queryVectors) {
          const d = euclideanDistance128(qv, sample);
          const c = cosineSimilarity128(qv, sample);
          if (d < bestForSample) bestForSample = d;
          if (d < minDist) minDist = d;
          if (c > maxCosine) maxCosine = c;
        }
        pairDists.push(bestForSample);
      }

      pairDists.sort((a, b) => a - b);
      const top3 = pairDists.slice(0, 3);
      const avgTop3Dist = top3.reduce((s, x) => s + x, 0) / top3.length;

      let centroidDist = minDist;
      let centroidCosine = maxCosine;
      if (centroid.length === FACE_DIM) {
        centroidDist = Math.min(
          euclideanDistance128(fusedWeighted, centroid),
          euclideanDistance128(uniformMean, centroid)
        );
        centroidCosine = Math.max(
          cosineSimilarity128(fusedWeighted, centroid),
          cosineSimilarity128(uniformMean, centroid)
        );
      }

      let anchorDist = Infinity;
      let anchorCosine = -1;
      const anchorEntry = options.sessionAnchors?.get(candidate.accountId);
      if (anchorEntry && anchorEntry.expiresAt > nowMs && Array.isArray(anchorEntry.vector) && anchorEntry.vector.length === FACE_DIM) {
        anchorDist = Math.min(
          euclideanDistance128(fusedWeighted, anchorEntry.vector),
          euclideanDistance128(uniformMean, anchorEntry.vector)
        );
        anchorCosine = Math.max(
          cosineSimilarity128(fusedWeighted, anchorEntry.vector),
          cosineSimilarity128(uniformMean, anchorEntry.vector)
        );
      }

      return {
        accountId: candidate.accountId,
        best: minDist,
        avgTop3Dist,
        centroidDist,
        centroidCosine,
        maxCosine,
        anchorDist,
        anchorCosine
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort((a, b) => a.best - b.best || a.centroidDist - b.centroidDist);

  const bestMatch = scored[0];
  if (!bestMatch) {
    return {
      valid: false,
      reasonCode: 'FACE_NOT_MATCHED',
      error: 'Không nhận diện được khuôn mặt khớp với tài khoản đã đăng ký.'
    };
  }

  const secondMatch = scored[1];
  const hasSafeMargin =
    !requireSeparation ||
    !secondMatch ||
    secondMatch.best - bestMatch.best >= FACE_CANDIDATE_SAFE_MARGIN;

  // Kiểm tra cổng khớp gốc & cổng mỏ neo phiên (chống đầu độc: luôn phải vượt cổng tâm cụm gốc bất biến)
  const rootAnchorSafe =
    bestMatch.centroidDist <= FACE_SESSION_ANCHOR_ROOT_CENTROID_MAX &&
    bestMatch.centroidCosine >= FACE_SESSION_ANCHOR_ROOT_COSINE_MIN;

  const anchorFastPass =
    rootAnchorSafe &&
    bestMatch.anchorDist <= FACE_SESSION_ANCHOR_MATCH_DIST_MAX &&
    bestMatch.anchorCosine >= FACE_SESSION_ANCHOR_MATCH_COSINE_MIN &&
    bestMatch.maxCosine >= FACE_FASTPASS_COSINE_MIN;

  const fastPassBiometricOk =
    (bestMatch.best <= FACE_FASTPASS_THRESHOLD_PRIMARY &&
      bestMatch.avgTop3Dist <= FACE_FASTPASS_AVG_TOP3_MAX &&
      bestMatch.centroidDist <= FACE_FASTPASS_CENTROID_MAX &&
      bestMatch.maxCosine >= FACE_FASTPASS_COSINE_MIN) ||
    anchorFastPass;

  const standardBiometricOk =
    (bestMatch.best <= FACE_MATCH_THRESHOLD_PRIMARY &&
      bestMatch.centroidDist <= FACE_MATCH_THRESHOLD_SECONDARY &&
      bestMatch.maxCosine >= FACE_TIER2_COSINE_MIN) ||
    (rootAnchorSafe &&
      bestMatch.anchorDist <= FACE_SESSION_ANCHOR_MATCH_DIST_MAX &&
      bestMatch.anchorCosine >= FACE_SESSION_ANCHOR_MATCH_COSINE_MIN);

  if (livenessMode === 'passive') {
    if (passiveCheck.ok && fastPassBiometricOk && !hasSafeMargin) {
      return {
        valid: false,
        distance: Math.round(bestMatch.best * 10000) / 10000,
        centroidDistance: Math.round(bestMatch.centroidDist * 10000) / 10000,
        cosine: Math.round(bestMatch.maxCosine * 10000) / 10000,
        reasonCode: 'AMBIGUOUS_MATCH',
        error: 'Độ tương đồng giữa nhiều khuôn mặt quá gần. Vui lòng nhập tên đăng nhập rồi quét lại.'
      };
    }

    if (passiveCheck.ok && fastPassBiometricOk && hasSafeMargin) {
      const canSaveAnchor =
        bestMatch.centroidDist <= FACE_SESSION_ANCHOR_SAVE_CENTROID_MAX &&
        bestMatch.maxCosine >= FACE_SESSION_ANCHOR_SAVE_COSINE_MIN;
      return {
        valid: true,
        fastPass: true,
        accountId: bestMatch.accountId,
        distance: Math.round(bestMatch.best * 10000) / 10000,
        secondaryDistance: Math.round(bestMatch.avgTop3Dist * 10000) / 10000,
        centroidDistance: Math.round(bestMatch.centroidDist * 10000) / 10000,
        cosine: Math.round(bestMatch.maxCosine * 10000) / 10000,
        confidencePct: euclideanToConfidencePct(bestMatch.best),
        canSaveAnchor,
        anchorVector: canSaveAnchor ? normalizeFaceVectorL2(fusedWeighted, 5) : undefined
      };
    }

    // Nếu khá gần người đã đăng ký (hoặc trượt cổng thụ động nhẹ) → hạ tầng mượt sang yêu cầu nháy mắt (HTTP 428)
    if (bestMatch.best <= FACE_MATCH_THRESHOLD_SECONDARY + 0.04) {
      return {
        valid: false,
        requireBlink: true,
        distance: Math.round(bestMatch.best * 10000) / 10000,
        centroidDistance: Math.round(bestMatch.centroidDist * 10000) / 10000,
        cosine: Math.round(bestMatch.maxCosine * 10000) / 10000,
        reasonCode: passiveCheck.ok ? 'BORDERLINE_NEED_BLINK' : (passiveCheck.reasonCode || 'PASSIVE_NEED_BLINK'),
        error: 'Vui lòng nháy mắt 1 lần để xác nhận người thật.'
      };
    }

    return {
      valid: false,
      distance: Math.round(bestMatch.best * 10000) / 10000,
      centroidDistance: Math.round(bestMatch.centroidDist * 10000) / 10000,
      cosine: Math.round(bestMatch.maxCosine * 10000) / 10000,
      reasonCode: 'FACE_NOT_MATCHED',
      error: 'Không nhận diện được khuôn mặt khớp với tài khoản đã đăng ký.'
    };
  }

  // Tier-2 Blink mode
  if (!standardBiometricOk) {
    return {
      valid: false,
      distance: Math.round(bestMatch.best * 10000) / 10000,
      centroidDistance: Math.round(bestMatch.centroidDist * 10000) / 10000,
      cosine: Math.round(bestMatch.maxCosine * 10000) / 10000,
      reasonCode: 'FACE_NOT_MATCHED',
      error: 'Không nhận diện được khuôn mặt khớp với tài khoản đã đăng ký.'
    };
  }

  if (!hasSafeMargin) {
    return {
      valid: false,
      distance: Math.round(bestMatch.best * 10000) / 10000,
      centroidDistance: Math.round(bestMatch.centroidDist * 10000) / 10000,
      cosine: Math.round(bestMatch.maxCosine * 10000) / 10000,
      reasonCode: 'AMBIGUOUS_MATCH',
      error: 'Độ tương đồng giữa nhiều khuôn mặt quá gần. Vui lòng nhập tên đăng nhập rồi quét lại.'
    };
  }

  const canSaveAnchor =
    bestMatch.centroidDist <= FACE_SESSION_ANCHOR_SAVE_CENTROID_MAX &&
    bestMatch.maxCosine >= FACE_SESSION_ANCHOR_SAVE_COSINE_MIN;

  return {
    valid: true,
    fastPass: false,
    accountId: bestMatch.accountId,
    distance: Math.round(bestMatch.best * 10000) / 10000,
    secondaryDistance: Math.round(bestMatch.avgTop3Dist * 10000) / 10000,
    centroidDistance: Math.round(bestMatch.centroidDist * 10000) / 10000,
    cosine: Math.round(bestMatch.maxCosine * 10000) / 10000,
    confidencePct: euclideanToConfidencePct(bestMatch.best),
    canSaveAnchor,
    anchorVector: canSaveAnchor ? normalizeFaceVectorL2(fusedWeighted, 5) : undefined
  };
}

/**
 * Cache ứng viên & mỏ neo ánh sáng phiên (best-effort RAM cache theo tenant).
 * Luôn vô hiệu hóa ngay khi đăng ký/xóa/khóa/hết hạn tài khoản.
 */
const CANDIDATE_CACHE_TTL_MS = 60_000;
const candidateCache = new Map<string, { expiresAt: number; candidates: FaceCandidate[] }>();
const sessionAnchorCache = new Map<string, Map<string, FaceSessionAnchorEntry>>();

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
  if (candidateCache.size > 50) {
    const oldestKey = candidateCache.keys().next().value;
    if (oldestKey) candidateCache.delete(oldestKey);
  }
  candidateCache.set(key, {
    expiresAt: Date.now() + CANDIDATE_CACHE_TTL_MS,
    candidates
  });
}

export function getFaceSessionAnchors(tenantKey: string): Map<string, FaceSessionAnchorEntry> | null {
  const key = tenantKey || 'default';
  return sessionAnchorCache.get(key) || null;
}

export function setFaceSessionAnchor(tenantKey: string, accountId: string, vector: number[]): void {
  if (!accountId || !Array.isArray(vector) || vector.length !== FACE_DIM) return;
  const key = tenantKey || 'default';
  let bucket = sessionAnchorCache.get(key);
  if (!bucket) {
    if (sessionAnchorCache.size > 50) {
      const oldestKey = sessionAnchorCache.keys().next().value;
      if (oldestKey) sessionAnchorCache.delete(oldestKey);
    }
    bucket = new Map();
    sessionAnchorCache.set(key, bucket);
  }
  if (bucket.size > 500) {
    const oldestAcc = bucket.keys().next().value;
    if (oldestAcc) bucket.delete(oldestAcc);
  }
  bucket.set(String(accountId), {
    vector: normalizeFaceVectorL2(vector, 5),
    expiresAt: Date.now() + FACE_SESSION_ANCHOR_TTL_MS
  });
}

export function deleteFaceSessionAnchor(tenantKey: string, accountId: string): void {
  const key = tenantKey || 'default';
  sessionAnchorCache.get(key)?.delete(String(accountId));
}

export function invalidateFaceCandidatesCache(tenantKey?: string): void {
  if (!tenantKey) {
    candidateCache.clear();
    sessionAnchorCache.clear();
    return;
  }
  candidateCache.delete(tenantKey);
  sessionAnchorCache.delete(tenantKey);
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
  sessionAnchorCache.clear();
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

/**
 * Client Camera AI tốc độ cao (Thuần @vladmandic/face-api + TinyLandmark68 + Direct 150×150 GPU ROI Blit + Composite 96×48 Sampler)
 * cho hệ thống KTTT:
 * - Tối ưu tải mạng: dùng `face_landmark_68_tiny_model` (76 KB) thay cho bản đầy đủ (349 KB), tổng ~6.4 MiB.
 * - Direct GPU ROI Blit: trích xuất vector ResNet-34 128-D trực tiếp trên canvas 150×150 từ `alignedBox` (~2.5–3× nhanh hơn, bỏ dò mặt lần 2).
 * - Composite 96×48 Sampler: chỉ 1 lệnh GPU `getImageData` mỗi frame cho cả `eyeContrast`, `sharpness`, `meanLuma`, `lumaStd` (3D shading), `clippedRatio` (chống lóa) và lưới chuyển động 8×8.
 * - Dual-Signal Blink Liveness có bộ lọc chống gật đầu (`noseYNorm`).
 * - Giữ nguyên 100% không gian vector 128-D ResNet-34 (tương thích tuyệt đối dữ liệu đã đăng ký).
 * - Không lưu ảnh mặt thô; luôn tắt track camera triệt để khi đóng modal.
 */

export const FACE_MODELS_CACHE = 'kttt-face-models-v3';
export const FACE_TRACK_INPUT_SIZE = 160;
export const FACE_EXTRACT_INPUT_SIZE = 192;
export const FACE_DESCRIPTOR_ROI_SIZE = 150;
export const FACE_SCORE_THRESHOLD = 0.45;
export const FACE_MOTION_W = 80;
export const FACE_MOTION_H = 60;
export const FACE_COMPOSITE_W = 96;
export const FACE_COMPOSITE_H = 48;
export const FACE_CROP_SIZE = 256;
export const FACE_PROBE_SIZE = 192;

// Tương thích ngược với các hằng cũ (nếu test/module khác tham chiếu)
export const BLINK_OPEN_MAX = 0.30;
export const BLINK_CLOSED_MIN = 0.42;
export const EAR_CLOSED_MAX = 0.22;
export const EAR_OPEN_MIN = 0.25;

// Kích thước thật (bytes) của 3 file trọng số face-api (TinyFaceDetector + TinyLandmark68 + ResNet-34)
const FACE_API_TOTAL_BYTES = 193321 + 77224 + 6444032; // ~6.40 MiB raw

let faceApiModulePromise = null;
let faceApiBackendReady = false;
let faceApiPatchedEnv = false;
let faceApiDetectorPromise = null;
let faceApiDetectorReady = false;
let faceApiRecognitionPromise = null;
let faceApiModelsReady = false;
let faceApiFullLandmarkPromise = null;
let faceApiFullLandmarkReady = false;
let faceApiWarmupPromise = null;
let faceApiForcedCpu = false;
let sharedRoiCanvas = null;
let sharedFullLandmarkCanvas = null;

const EXTRACT_WEBGL_TIMEOUT_MS = 12_000;
const EXTRACT_CPU_TIMEOUT_MS = 30_000;

function isAndroidDevice() {
  return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '');
}

const progressListeners = new Set();
const loadedBytesByUrl = new Map();
let lastProgressPayload = {
  percent: 0,
  loadedBytes: 0,
  totalBytes: FACE_API_TOTAL_BYTES,
  cached: false
};

function emitProgress(payload) {
  lastProgressPayload = payload;
  for (const listener of progressListeners) {
    try {
      listener(payload);
    } catch {}
  }
}

function subscribeProgress(listener) {
  if (typeof listener !== 'function') return () => {};
  progressListeners.add(listener);
  if (lastProgressPayload.percent > 0) {
    try {
      listener(lastProgressPayload);
    } catch {}
  }
  return () => {
    progressListeners.delete(listener);
  };
}

function getModelTotalLoaded() {
  let sum = 0;
  for (const val of loadedBytesByUrl.values()) sum += val;
  return sum;
}

function isTrackedBinary(cacheKey) {
  return cacheKey.includes('/models/face_api/') && cacheKey.endsWith('.bin');
}

function isProgressTrackedBinary(cacheKey) {
  return isTrackedBinary(cacheKey) && !cacheKey.endsWith('/face_landmark_68_model.bin');
}

function normalizeModelCacheKey(input) {
  const raw = typeof input === 'string' ? input : input?.url || '';
  if (!raw) return '';
  try {
    const u = new URL(raw, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    return u.pathname;
  } catch {
    return raw;
  }
}

function isModelAssetUrl(input) {
  return normalizeModelCacheKey(input).startsWith('/models/');
}

async function openFaceModelsCache() {
  if (typeof window === 'undefined' || !('caches' in window)) return null;
  try {
    return await window.caches.open(FACE_MODELS_CACHE);
  } catch {
    return null;
  }
}

function emitCurrentProgress(cached = false) {
  const loaded = getModelTotalLoaded();
  const denom = Math.max(FACE_API_TOTAL_BYTES, loaded || 1);
  emitProgress({
    percent: Math.min(99, Math.round((loaded / denom) * 100)),
    loadedBytes: loaded,
    totalBytes: FACE_API_TOTAL_BYTES,
    cached
  });
}

function isPoisonedModelResponse(res, cacheKey) {
  const ct = String(res?.headers?.get?.('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) return true;
  if (cacheKey.endsWith('.json') && ct && !ct.includes('json') && !ct.includes('octet-stream') && !ct.includes('text/plain')) {
    return true;
  }
  return false;
}

/**
 * Fetch ưu tiên Cache API bền vững (`kttt-face-models-v3`) + đo tiến độ tải thực tế qua ReadableStream.
 * Luôn xóa header `content-encoding` cũ trước khi lưu và chặn tuyệt đối phản hồi `text/html` lỗi hoặc file `.bin` cụt.
 */
async function cachedModelFetch(input, init) {
  if (!isModelAssetUrl(input)) {
    return fetch(input, init);
  }

  const cacheKey = normalizeModelCacheKey(input);
  const trackBytes = isTrackedBinary(cacheKey);
  const trackProgress = isProgressTrackedBinary(cacheKey);
  const minValidBytes = cacheKey.endsWith('.bin') ? 1000 : 10;
  const cache = await openFaceModelsCache();

  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit && hit.ok) {
        if (isPoisonedModelResponse(hit, cacheKey)) {
          await cache.delete(cacheKey).catch(() => {});
        } else if (trackBytes) {
          const buf = await hit.arrayBuffer();
          if (buf.byteLength >= minValidBytes) {
            if (trackProgress) {
              loadedBytesByUrl.set(cacheKey, buf.byteLength);
              emitCurrentProgress(true);
            }
            const cleanHeaders = new Headers(hit.headers);
            cleanHeaders.delete('content-encoding');
            cleanHeaders.set('Content-Length', String(buf.byteLength));
            return new Response(buf, {
              status: hit.status,
              statusText: hit.statusText,
              headers: cleanHeaders
            });
          }
          await cache.delete(cacheKey).catch(() => {});
        } else {
          const buf = await hit.clone().arrayBuffer();
          if (buf.byteLength >= minValidBytes) {
            return hit.clone();
          }
          await cache.delete(cacheKey).catch(() => {});
        }
      }
    } catch {
      // Bỏ qua lỗi đọc cache, rơi về tải mạng
    }
  }

  const res = await fetch(input, { ...init, cache: 'force-cache' });
  if (!res.ok) return res;
  if (isPoisonedModelResponse(res, cacheKey)) {
    throw new Error('Không tải được mô hình AI hợp lệ (nhận phản hồi HTML thay vì dữ liệu mô hình). Vui lòng làm mới trang hoặc thử lại.');
  }

  if (!trackBytes || !res.body || typeof res.body.getReader !== 'function') {
    if (cache) {
      try {
        const cleanHeaders = new Headers(res.headers);
        cleanHeaders.delete('content-encoding');
        cleanHeaders.delete('content-length');
        const buf = await res.clone().arrayBuffer();
        if (buf.byteLength >= minValidBytes) {
          cleanHeaders.set('Content-Length', String(buf.byteLength));
          await cache.put(cacheKey, new Response(buf, { status: 200, headers: cleanHeaders }));
        }
      } catch {}
    }
    return res;
  }

  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  let lastEmitTs = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength) {
      chunks.push(value);
      received += value.byteLength;
      if (trackProgress) {
        loadedBytesByUrl.set(cacheKey, received);
        const now = performance.now();
        if (now - lastEmitTs > 80) {
          lastEmitTs = now;
          emitCurrentProgress(false);
        }
      }
    }
  }

  const combined = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  if (received < minValidBytes) {
    throw new Error('Tệp mô hình AI tải về chưa đầy đủ. Vui lòng kiểm tra kết nối mạng và thử lại.');
  }

  const headers = new Headers(res.headers);
  // QUAN TRỌNG: body đã được giải nén bởi ReadableStream -> bắt buộc xóa content-encoding
  headers.delete('content-encoding');
  headers.delete('content-length');
  headers.set('Content-Length', String(received));

  if (cache && received >= minValidBytes) {
    try {
      await cache.put(cacheKey, new Response(combined.slice(0).buffer, { status: 200, headers }));
    } catch {}
  }

  if (trackProgress) {
    emitCurrentProgress(false);
  }

  return new Response(combined.buffer, {
    status: res.status,
    statusText: res.statusText,
    headers
  });
}

export function isCameraSupported() {
  return Boolean(
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === 'function'
  );
}

export function isFaceRecognitionReady() {
  return faceApiModelsReady;
}

export function isFaceDetectorReady() {
  return faceApiDetectorReady;
}

/**
 * Vá môi trường @vladmandic/face-api AN TOÀN:
 * Khi truyền `fetch` vào `faceapi.env.monkeyPatch`, thư viện mặc định ghi đè
 * `createCanvasElement = () => new HTMLCanvasElement()` gây lỗi `Illegal constructor`!
 * Hàm này luôn giữ nguyên `document.createElement(...)` chuẩn của trình duyệt.
 */
export function buildSafeFaceApiEnvPatch(fetchFn = cachedModelFetch) {
  const patch = { fetch: fetchFn };
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    patch.createCanvasElement = () => document.createElement('canvas');
    patch.createImageElement = () => document.createElement('img');
    patch.createVideoElement = () => document.createElement('video');
  }
  return patch;
}

async function ensureFaceApiInstance() {
  if (!faceApiModulePromise) {
    faceApiModulePromise = import('@vladmandic/face-api');
  }
  const faceapi = await faceApiModulePromise;

  if (!faceApiPatchedEnv && typeof faceapi?.env?.monkeyPatch === 'function') {
    faceapi.env.monkeyPatch(buildSafeFaceApiEnvPatch(cachedModelFetch));
    faceApiPatchedEnv = true;
  }

  if (!faceApiBackendReady && faceapi?.tf) {
    try {
      if (isAndroidDevice() && typeof faceapi.tf.env === 'function') {
        try {
          // Tắt WEBGL_PACK & F16 texture trên Android để tránh biên dịch shader GLSL bị treo trên Mali/Adreno
          faceapi.tf.env().set('WEBGL_PACK', false);
          faceapi.tf.env().set('WEBGL_FORCE_F16_TEXTURES', false);
        } catch {}
      }
      if (faceApiForcedCpu) {
        if (typeof faceapi.tf.setBackend === 'function') {
          await faceapi.tf.setBackend('cpu');
        }
        if (typeof faceapi.tf.ready === 'function') {
          await faceapi.tf.ready();
        }
      } else {
        if (faceapi.tf.getBackend && faceapi.tf.getBackend() !== 'webgl' && typeof faceapi.tf.setBackend === 'function') {
          await faceapi.tf.setBackend('webgl').catch(() => faceapi.tf.setBackend('cpu'));
        }
        if (typeof faceapi.tf.ready === 'function') {
          await faceapi.tf.ready();
        }
      }
    } catch {
      try {
        faceApiForcedCpu = true;
        await faceapi.tf.setBackend('cpu');
        await faceapi.tf.ready();
      } catch {}
    }
    faceApiBackendReady = true;
  }

  return faceapi;
}

/**
 * Làm nóng WebGL shader đúng 1 lần trên canvas 160×160 (tracking) và 150×150 (descriptor ResNet-34)
 * để khung hình camera thật đầu tiên chạy mượt ngay không bị khựng 1–2 giây.
 */
function triggerWarmup(faceapi) {
  if (faceApiWarmupPromise || typeof document === 'undefined') return faceApiWarmupPromise;
  faceApiWarmupPromise = (async () => {
    try {
      const dummyTrack = document.createElement('canvas');
      dummyTrack.width = FACE_TRACK_INPUT_SIZE;
      dummyTrack.height = FACE_TRACK_INPUT_SIZE;
      const tCtx = dummyTrack.getContext('2d');
      if (tCtx) {
        tCtx.fillStyle = '#808080';
        tCtx.fillRect(0, 0, dummyTrack.width, dummyTrack.height);
      }
      const dummyRoi = document.createElement('canvas');
      dummyRoi.width = FACE_DESCRIPTOR_ROI_SIZE;
      dummyRoi.height = FACE_DESCRIPTOR_ROI_SIZE;
      const rCtx = dummyRoi.getContext('2d');
      if (rCtx) {
        rCtx.fillStyle = '#808080';
        rCtx.fillRect(0, 0, dummyRoi.width, dummyRoi.height);
      }

      if (faceapi.nets.tinyFaceDetector.isLoaded) {
        await withTimeout(
          (async () => {
            await faceapi.detectAllFaces(
              dummyTrack,
              new faceapi.TinyFaceDetectorOptions({
                inputSize: FACE_TRACK_INPUT_SIZE,
                scoreThreshold: 0.9
              })
            );
            if (faceapi.nets.faceLandmark68TinyNet?.isLoaded) {
              await faceapi.nets.faceLandmark68TinyNet.detectLandmarks(dummyTrack);
            }
            if (faceapi.nets.faceRecognitionNet?.isLoaded) {
              await faceapi.nets.faceRecognitionNet.computeFaceDescriptor(dummyRoi);
            }
          })(),
          4500,
          'WebGL warmup timeout'
        ).catch(() => {});
      }
    } catch {}
  })();
  return faceApiWarmupPromise;
}

export async function loadFaceDetectorFast({ onProgress } = {}) {
  const unsubscribe = subscribeProgress(onProgress);
  try {
    const faceapi = await ensureFaceApiInstance();
    if (!faceApiDetectorReady) {
      if (!faceApiDetectorPromise) {
        faceApiDetectorPromise = Promise.all([
          faceapi.nets.tinyFaceDetector.isLoaded
            ? Promise.resolve()
            : faceapi.nets.tinyFaceDetector.loadFromUri('/models/face_api'),
          faceapi.nets.faceLandmark68TinyNet.isLoaded
            ? Promise.resolve()
            : faceapi.nets.faceLandmark68TinyNet.loadFromUri('/models/face_api')
        ])
          .then(() => {
            faceApiDetectorReady = true;
          })
          .catch((err) => {
            faceApiDetectorPromise = null;
            faceApiDetectorReady = false;
            throw err;
          });
      }
      await faceApiDetectorPromise;
    }
    return faceapi;
  } catch (err) {
    faceApiModulePromise = null;
    faceApiPatchedEnv = false;
    faceApiBackendReady = false;
    faceApiDetectorPromise = null;
    faceApiDetectorReady = false;
    throw err;
  } finally {
    unsubscribe();
  }
}

export async function loadFaceApi({ onProgress, skipWarmup = false } = {}) {
  const unsubscribe = subscribeProgress(onProgress);
  try {
    const faceapi = await ensureFaceApiInstance();
    if (!faceApiModelsReady) {
      const detectorTask = faceApiDetectorReady
        ? Promise.resolve()
        : (faceApiDetectorPromise ||= Promise.all([
            faceapi.nets.tinyFaceDetector.isLoaded
              ? Promise.resolve()
              : faceapi.nets.tinyFaceDetector.loadFromUri('/models/face_api'),
            faceapi.nets.faceLandmark68TinyNet.isLoaded
              ? Promise.resolve()
              : faceapi.nets.faceLandmark68TinyNet.loadFromUri('/models/face_api')
          ])
            .then(() => {
              faceApiDetectorReady = true;
            })
            .catch((err) => {
              faceApiDetectorPromise = null;
              faceApiDetectorReady = false;
              throw err;
            }));

      const recognitionTask = (faceApiRecognitionPromise ||= (
        faceapi.nets.faceRecognitionNet.isLoaded
          ? Promise.resolve()
          : faceapi.nets.faceRecognitionNet.loadFromUri('/models/face_api')
      ).catch((err) => {
        faceApiRecognitionPromise = null;
        throw err;
      }));

      await Promise.all([detectorTask, recognitionTask]);
      faceApiModelsReady = true;
      emitProgress({
        percent: 100,
        loadedBytes: FACE_API_TOTAL_BYTES,
        totalBytes: FACE_API_TOTAL_BYTES,
        cached: lastProgressPayload.cached
      });
    }
    if (!skipWarmup) {
      await triggerWarmup(faceapi);
    }
    return faceapi;
  } catch (err) {
    loadedBytesByUrl.clear();
    faceApiModulePromise = null;
    faceApiPatchedEnv = false;
    faceApiBackendReady = false;
    faceApiDetectorPromise = null;
    faceApiDetectorReady = false;
    faceApiRecognitionPromise = null;
    faceApiModelsReady = false;
    faceApiWarmupPromise = null;
    throw err;
  } finally {
    unsubscribe();
  }
}

/**
 * Wrapper tương thích ngược: nạp 3 model thuần @vladmandic/face-api kèm WebGL Warmup.
 */
export async function loadFullFaceLoginModels({ onProgress } = {}) {
  const faceapi = await loadFaceApi({ onProgress, skipWarmup: false });
  return { faceapi, landmarker: null };
}

/**
 * Nạp lười mô hình 68 điểm mốc bản đầy đủ (`face_landmark_68_model.bin`, ~349 KB, đã có sẵn trên đĩa và lưu Cache API v3)
 * CHỈ khi người dùng mở hộp thoại ĐĂNG KÝ để tăng độ chính xác căn chỉnh `alignDlib()` và tách bạch vector giữa 2 người khác nhau.
 * Không ảnh hưởng dung lượng tải khi đăng nhập.
 */
export async function loadFullLandmark68Model() {
  try {
    const faceapi = await ensureFaceApiInstance();
    if (!faceapi?.nets?.faceLandmark68Net) return null;
    if (!faceApiFullLandmarkReady && !faceapi.nets.faceLandmark68Net.isLoaded) {
      if (!faceApiFullLandmarkPromise) {
        faceApiFullLandmarkPromise = faceapi.nets.faceLandmark68Net
          .loadFromUri('/models/face_api')
          .then(() => {
            faceApiFullLandmarkReady = true;
            return faceapi;
          })
          .catch(() => {
            faceApiFullLandmarkPromise = null;
            faceApiFullLandmarkReady = false;
            return null;
          });
      }
      return await faceApiFullLandmarkPromise;
    }
    faceApiFullLandmarkReady = true;
    return faceapi;
  } catch {
    faceApiFullLandmarkPromise = null;
    faceApiFullLandmarkReady = false;
    return null;
  }
}

/**
 * Tải trước âm thầm trong nền khi người dùng mở hộp thoại Đăng nhập hoặc Tài khoản.
 * Bỏ qua nếu máy bật Tiết kiệm dữ liệu (Save-Data) hoặc mạng quá chậm (2g).
 */
export function preloadFaceModels() {
  if (typeof window === 'undefined' || !isCameraSupported() || faceApiModelsReady) return;
  try {
    const conn = navigator.connection;
    if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') {
      return;
    }
  } catch {}
  const kick = () => {
    void loadFaceApi({ skipWarmup: false }).catch(() => {});
  };
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(kick, { timeout: 600 });
  } else {
    setTimeout(kick, 200);
  }
}

function pointDist(p1, p2) {
  const dx = p1.x - p2.x;
  const dy = p1.y - p2.y;
  return Math.sqrt(dx * dx + dy * dy);
}

export function computeEyeAspectRatio(eyePoints) {
  if (!Array.isArray(eyePoints) || eyePoints.length < 6) return 0.3;
  const v1 = pointDist(eyePoints[1], eyePoints[5]);
  const v2 = pointDist(eyePoints[2], eyePoints[4]);
  const h = pointDist(eyePoints[0], eyePoints[3]);
  if (h <= 0.0001) return 0.3;
  return (v1 + v2) / (2 * h);
}

export function getAverageEarFromLandmarks(landmarks) {
  if (!landmarks || typeof landmarks.getLeftEye !== 'function') return 0.3;
  const left = computeEyeAspectRatio(landmarks.getLeftEye());
  const right = computeEyeAspectRatio(landmarks.getRightEye());
  return (left + right) / 2;
}

export function computeAdaptiveEarThresholds(baselineEar) {
  const safeBase = Math.max(0.16, Math.min(0.42, Number(baselineEar) || 0.25));
  const closedMax = Math.max(0.125, Math.min(0.24, safeBase * 0.78));
  const openMin = Math.max(closedMax + 0.015, safeBase * 0.88);
  return { baseline: safeBase, closedMax, openMin };
}

export function percentileValue(values, q = 0.72) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q)));
  return sorted[idx];
}

function averageLandmarkPoint(points) {
  if (!Array.isArray(points) || points.length === 0) return null;
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (const p of points) {
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      sx += p.x;
      sy += p.y;
      count += 1;
    }
  }
  return count > 0 ? { x: sx / count, y: sy / count } : null;
}

/**
 * Ước lượng góc mặt ngang (yaw), góc nghiêng đầu (roll, radians), tỷ lệ kích thước, độ lệch mũi chuẩn hóa và căn giữa từ 68 điểm mốc.
 */
export function getHeadPoseFrom68Landmarks(landmarks, box, frameW, frameH) {
  if (!landmarks || !box || !frameW || !frameH) return null;
  const positions = typeof landmarks.positions === 'function' ? landmarks.positions() : landmarks.positions;
  if (!Array.isArray(positions) || positions.length < 31) return null;
  const leftJaw = positions[0];
  const rightJaw = positions[16];
  const noseTip = positions[30];
  if (!leftJaw || !rightJaw || !noseTip) return null;

  const jawSpan = Math.max(8, Math.abs(rightJaw.x - leftJaw.x));
  const midJawX = (leftJaw.x + rightJaw.x) / 2;
  const yaw = (noseTip.x - midJawX) / jawSpan;

  let roll = 0;
  let leftEyePts = null;
  let rightEyePts = null;
  try {
    if (typeof landmarks.getLeftEye === 'function' && typeof landmarks.getRightEye === 'function') {
      leftEyePts = landmarks.getLeftEye();
      rightEyePts = landmarks.getRightEye();
    } else if (positions.length >= 48) {
      leftEyePts = positions.slice(36, 42);
      rightEyePts = positions.slice(42, 48);
    }
  } catch {}
  const leftEyeCenter = averageLandmarkPoint(leftEyePts);
  const rightEyeCenter = averageLandmarkPoint(rightEyePts);
  if (leftEyeCenter && rightEyeCenter && rightEyeCenter.x > leftEyeCenter.x + 1) {
    roll = Math.atan2(rightEyeCenter.y - leftEyeCenter.y, rightEyeCenter.x - leftEyeCenter.x);
  }

  const faceWidthRatio = box.width / frameW;
  const faceHeightRatio = box.height / frameH;
  const midX = (box.x + box.width / 2) / frameW;
  const midY = (box.y + box.height / 2) / frameH;
  const noseXNorm = (noseTip.x - box.x) / Math.max(1, box.width);
  const noseYNorm = (noseTip.y - box.y) / Math.max(1, box.height);
  const tooFar = faceWidthRatio < 0.16 || faceHeightRatio < 0.18;
  const centered = !tooFar && midX >= 0.15 && midX <= 0.85 && midY >= 0.12 && midY <= 0.88;

  return { yaw, roll, faceWidthRatio, faceHeightRatio, midX, midY, noseXNorm, noseYNorm, centered, tooFar };
}

/**
 * Chấm điểm chất lượng khung hình để chọn Top-3 sắc nét nhất (Quality-Weighted Multi-Probe).
 */
export function scoreFaceFrameQuality({
  score = 0.5,
  sharpness = 0,
  lumaStd = 0,
  clippedRatio = 0,
  yaw = 0,
  faceWidthRatio = 0.3
} = {}) {
  const detScore = Math.max(0, Math.min(1, Number(score) || 0));
  const sharpNorm = Math.max(0, Math.min(1, (Number(sharpness) || 0) / 28));
  const shadeNorm = Math.max(0, Math.min(1, (Number(lumaStd) || 0) / 48));
  const glarePenalty = Math.max(0, Math.min(1, (Number(clippedRatio) || 0) / 0.25));
  const yawPenalty = Math.max(0, Math.min(1, Math.abs(Number(yaw) || 0) / 0.32));
  const sizeNorm = Math.max(0, Math.min(1, (Number(faceWidthRatio) || 0) / 0.38));

  return Number(
    (
      0.30 * detScore +
      0.30 * sharpNorm +
      0.16 * shadeNorm +
      0.10 * sizeNorm +
      0.14 * (1 - yawPenalty) -
      0.18 * glarePenalty
    ).toFixed(4)
  );
}

/**
 * Bộ lấy mẫu gộp Composite 96×48 (~1 lần readback GPU duy nhất mỗi khung hình):
 * - `[0..48, 0..24]`: mắt trái (tính `eyeContrast` độ phân giải cao)
 * - `[48..96, 0..24]`: mắt phải (tính `eyeContrast`)
 * - `[0..64, 24..48]`: lõi khuôn mặt (tính `meanLuma`, `lumaStd` khối 3D, `clippedRatio` chống lóa, `sharpness` & lưới chuyển động 8×8)
 */
export function createCompositeFaceSampler() {
  const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  if (canvas) {
    canvas.width = FACE_COMPOSITE_W;
    canvas.height = FACE_COMPOSITE_H;
  }
  const ctx = canvas ? canvas.getContext('2d', { willReadFrequently: true }) : null;
  let prevGrid = null;

  const cropEyeBox = (points, fallback) => {
    if (!Array.isArray(points) || points.length < 4) return fallback;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = Math.max(8, maxX - minX);
    const h = Math.max(6, maxY - minY);
    const padX = w * 0.25;
    const padY = h * 0.55;
    return {
      x: minX - padX,
      y: minY - padY,
      w: w + padX * 2,
      h: h + padY * 2
    };
  };

  const regionStats = (img, x0, y0, x1, y1) => {
    let sum = 0;
    let sumSq = 0;
    let count = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * FACE_COMPOSITE_W + x) * 4;
        const lum = 0.299 * img[idx] + 0.587 * img[idx + 1] + 0.114 * img[idx + 2];
        sum += lum;
        sumSq += lum * lum;
        count++;
      }
    }
    const mean = count > 0 ? sum / count : 0;
    const variance = count > 0 ? Math.max(0, sumSq / count - mean * mean) : 0;
    return { mean, std: Math.sqrt(variance) };
  };

  return {
    reset() {
      prevGrid = null;
    },
    measure(video, box, landmarks) {
      const vw = video?.videoWidth || video?.width || 0;
      const vh = video?.videoHeight || video?.height || 0;
      if (!ctx || !canvas || !box || !vw || !vh) {
        return {
          eyeContrast: 0,
          liveMotion: 0,
          sharpness: 0,
          meanLuma: 128,
          lumaStd: 0,
          clippedRatio: 0,
          noseXNorm: 0.5,
          noseYNorm: 0.5
        };
      }
      try {
        ctx.clearRect(0, 0, FACE_COMPOSITE_W, FACE_COMPOSITE_H);

        const clampRect = (r) => {
          const sx = Math.max(0, Math.min(vw - 2, r.x));
          const sy = Math.max(0, Math.min(vh - 2, r.y));
          const sw = Math.max(2, Math.min(vw - sx, r.w));
          const sh = Math.max(2, Math.min(vh - sy, r.h));
          return { sx, sy, sw, sh };
        };

        let leftPts = null;
        let rightPts = null;
        let noseXNorm = 0.5;
        let noseYNorm = 0.5;
        try {
          if (landmarks && typeof landmarks.getLeftEye === 'function') {
            leftPts = landmarks.getLeftEye();
            rightPts = landmarks.getRightEye();
          }
          const positions =
            landmarks && (typeof landmarks.positions === 'function' ? landmarks.positions() : landmarks.positions);
          if (Array.isArray(positions) && positions[30]) {
            noseXNorm = (positions[30].x - box.x) / Math.max(1, box.width);
            noseYNorm = (positions[30].y - box.y) / Math.max(1, box.height);
          }
        } catch {}

        const fallbackLeft = { x: box.x + box.width * 0.16, y: box.y + box.height * 0.24, w: box.width * 0.28, h: box.height * 0.22 };
        const fallbackRight = { x: box.x + box.width * 0.56, y: box.y + box.height * 0.24, w: box.width * 0.28, h: box.height * 0.22 };
        const lRect = clampRect(cropEyeBox(leftPts, fallbackLeft));
        const rRect = clampRect(cropEyeBox(rightPts, fallbackRight));
        const faceRect = clampRect({
          x: box.x + box.width * 0.12,
          y: box.y + box.height * 0.12,
          w: box.width * 0.76,
          h: box.height * 0.76
        });

        ctx.drawImage(video, lRect.sx, lRect.sy, lRect.sw, lRect.sh, 0, 0, 48, 24);
        ctx.drawImage(video, rRect.sx, rRect.sy, rRect.sw, rRect.sh, 48, 0, 48, 24);
        ctx.drawImage(video, faceRect.sx, faceRect.sy, faceRect.sw, faceRect.sh, 0, 24, 64, 24);

        const img = ctx.getImageData(0, 0, FACE_COMPOSITE_W, FACE_COMPOSITE_H).data;

        // 1) Tương phản 2 mắt (lấy trung bình)
        const leftStats = regionStats(img, 2, 2, 46, 22);
        const rightStats = regionStats(img, 50, 2, 94, 22);
        const eyeContrast = (leftStats.std + rightStats.std) / 2;

        // 2) Thống kê vùng mặt lõi: meanLuma, lumaStd (khối 3D), clippedRatio (chống lóa), sharpness & lưới 8×8
        const faceLuma = new Float32Array(64 * 24);
        let sum = 0;
        let sumSq = 0;
        let clipped = 0;
        for (let y = 0; y < 24; y++) {
          for (let x = 0; x < 64; x++) {
            const idx = ((y + 24) * FACE_COMPOSITE_W + x) * 4;
            const lum = 0.299 * img[idx] + 0.587 * img[idx + 1] + 0.114 * img[idx + 2];
            faceLuma[y * 64 + x] = lum;
            sum += lum;
            sumSq += lum * lum;
            if (lum <= 5 || lum >= 250) clipped += 1;
          }
        }
        const total = 64 * 24;
        const meanLuma = sum / total;
        const lumaStd = Math.sqrt(Math.max(0, sumSq / total - meanLuma * meanLuma));
        const clippedRatio = clipped / total;

        // Gradient năng lượng để đo độ nét (sharpness)
        let gradSum = 0;
        let gradCount = 0;
        for (let y = 1; y < 23; y++) {
          for (let x = 1; x < 63; x++) {
            const p = y * 64 + x;
            const gx = Math.abs(faceLuma[p + 1] - faceLuma[p - 1]);
            const gy = Math.abs(faceLuma[p + 64] - faceLuma[p - 64]);
            gradSum += gx + gy;
            gradCount += 1;
          }
        }
        const sharpness = gradCount > 0 ? gradSum / gradCount : 0;

        // Lưới chuyển động 8×8 (mỗi ô 8×3 px trên vùng 64×24)
        const grid = new Float32Array(64);
        for (let gy = 0; gy < 8; gy++) {
          const yStart = gy * 3;
          for (let gx = 0; gx < 8; gx++) {
            const xStart = gx * 8;
            let cellSum = 0;
            for (let dy = 0; dy < 3; dy++) {
              const rowOff = (yStart + dy) * 64 + xStart;
              for (let dx = 0; dx < 8; dx++) {
                cellSum += faceLuma[rowOff + dx];
              }
            }
            grid[gy * 8 + gx] = cellSum / 24;
          }
        }
        let liveMotion = 0;
        if (prevGrid) {
          let diffSum = 0;
          for (let i = 0; i < 64; i++) diffSum += Math.abs(grid[i] - prevGrid[i]);
          liveMotion = diffSum / 64;
        }
        prevGrid = grid;

        return {
          eyeContrast,
          liveMotion,
          sharpness,
          meanLuma,
          lumaStd,
          clippedRatio,
          noseXNorm,
          noseYNorm
        };
      } catch {
        return {
          eyeContrast: 0,
          liveMotion: 0,
          sharpness: 0,
          meanLuma: 128,
          lumaStd: 0,
          clippedRatio: 0,
          noseXNorm: 0.5,
          noseYNorm: 0.5
        };
      }
    }
  };
}

/**
 * Wrapper tương thích ngược cho các module/test gọi `createEyeMotionAnalyzer`.
 */
export function createEyeMotionAnalyzer() {
  return createCompositeFaceSampler();
}

/**
 * Máy trạng thái chống giả mạo kép (Dual-Signal Blink Liveness):
 * Kết hợp EAR phân vị 72% (12 mẫu gần nhất) + độ tương phản vùng mắt + chuyển động sống + bộ lọc chống gật đầu (`noseYNorm`).
 */
export function createDualSignalBlinkTracker() {
  const openEarHistory = [];
  const openContrastHistory = [];
  let openNoseY = null;
  let state = 'calibrating'; // calibrating -> wait_blink -> closing -> done
  let minEarDuringClose = Infinity;
  let minContrastDuringClose = Infinity;
  let liveMotionFrames = 0;
  let closedAtMs = 0;

  return {
    get state() {
      return state;
    },
    get openEarCount() {
      return openEarHistory.length;
    },
    reset() {
      openEarHistory.length = 0;
      openContrastHistory.length = 0;
      openNoseY = null;
      state = 'calibrating';
      minEarDuringClose = Infinity;
      minContrastDuringClose = Infinity;
      liveMotionFrames = 0;
      closedAtMs = 0;
    },
    update({ ear, eyeContrast = 0, liveMotion = 0, noseYNorm = null, nowMs = Date.now() }) {
      if (state === 'done') {
        return { state, blinked: true, shouldPreCapture: false };
      }

      if (liveMotion >= 0.8) {
        liveMotionFrames += 1;
      }

      // Bộ lọc chống gật/ngẩng đầu giả làm nháy mắt
      const nodTooLarge =
        typeof noseYNorm === 'number' &&
        Number.isFinite(noseYNorm) &&
        openNoseY !== null &&
        Math.abs(noseYNorm - openNoseY) > 0.055;

      if (state === 'calibrating' || state === 'wait_blink') {
        const rollingMed = openEarHistory.length >= 4 ? percentileValue(openEarHistory, 0.5) : 0;
        if (ear >= 0.13 && ear <= 0.48 && (openEarHistory.length < 4 || ear >= rollingMed * 0.90)) {
          openEarHistory.push(ear);
          if (openEarHistory.length > 12) openEarHistory.shift();
          if (typeof noseYNorm === 'number' && Number.isFinite(noseYNorm)) {
            openNoseY = openNoseY === null ? noseYNorm : openNoseY * 0.8 + noseYNorm * 0.2;
          }
        }
        if (eyeContrast > 0 && (openContrastHistory.length < 4 || eyeContrast >= percentileValue(openContrastHistory, 0.5) * 0.88)) {
          openContrastHistory.push(eyeContrast);
          if (openContrastHistory.length > 12) openContrastHistory.shift();
        }
      }

      if (state === 'calibrating') {
        if (openEarHistory.length >= 2) {
          state = 'wait_blink';
        }
        return {
          state,
          blinked: false,
          shouldPreCapture: openEarHistory.length === 1
        };
      }

      const baselineEar = percentileValue(openEarHistory, 0.72) || ear;
      const baselineCon = percentileValue(openContrastHistory, 0.72) || 0;

      if (state === 'wait_blink') {
        if (nodTooLarge) {
          return { state, blinked: false, shouldPreCapture: false, nodRejected: true };
        }
        const earDropped =
          ear <= baselineEar * 0.84 ||
          baselineEar - ear >= 0.032;
        const contrastDropped =
          baselineCon >= 8 &&
          eyeContrast > 0 &&
          eyeContrast <= baselineCon * 0.83 &&
          liveMotionFrames >= 1;

        if (earDropped || contrastDropped) {
          state = 'closing';
          minEarDuringClose = ear;
          minContrastDuringClose = eyeContrast || Infinity;
          closedAtMs = nowMs;
        }
        return { state, blinked: false, shouldPreCapture: false };
      }

      // state === 'closing'
      if (nowMs - closedAtMs > 900) {
        // Quá 900ms chưa mở mắt -> reset nhẹ để chờ nhịp chớp mắt tự nhiên tiếp theo
        state = 'wait_blink';
        minEarDuringClose = Infinity;
        minContrastDuringClose = Infinity;
        closedAtMs = 0;
        return { state, blinked: false, shouldPreCapture: false };
      }

      if (ear < minEarDuringClose) minEarDuringClose = ear;
      if (eyeContrast > 0 && eyeContrast < minContrastDuringClose) {
        minContrastDuringClose = eyeContrast;
      }

      const minCloseElapsed = nowMs - closedAtMs >= 45;
      const earReopened =
        ear >= baselineEar * 0.90 ||
        (ear >= minEarDuringClose + 0.020 && ear >= baselineEar * 0.85);
      const contrastReopened =
        baselineCon >= 8 &&
        eyeContrast > 0 &&
        (eyeContrast >= minContrastDuringClose * 1.12 || eyeContrast >= baselineCon * 0.88);

      if (minCloseElapsed && !nodTooLarge && (earReopened || contrastReopened)) {
        state = 'done';
        return { state, blinked: true, shouldPreCapture: false };
      }

      return { state, blinked: false, shouldPreCapture: false };
    }
  };
}

export function captureCenterCropSquare(video, targetCanvas, size = FACE_CROP_SIZE) {
  if (!video || !targetCanvas || !video.videoWidth || !video.videoHeight) return false;
  const side = Math.min(video.videoWidth, video.videoHeight);
  const sx = (video.videoWidth - side) / 2;
  const sy = (video.videoHeight - side) / 2;
  if (targetCanvas.width !== size) targetCanvas.width = size;
  if (targetCanvas.height !== size) targetCanvas.height = size;
  const ctx = targetCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(video, sx, sy, side, side, 0, 0, size, size);
  return true;
}

/**
 * Cắt hình vuông không méo tỷ lệ xoay quanh đúng hộp khuôn mặt đã dò (đệm 1.9×, kẹp biên video).
 */
export function captureFaceCropSquare(video, box, targetCanvas, size = FACE_CROP_SIZE) {
  const vw = video?.videoWidth || 0;
  const vh = video?.videoHeight || 0;
  if (!video || !targetCanvas || !vw || !vh) return false;
  if (!box || !(box.width > 0) || !(box.height > 0)) {
    return captureCenterCropSquare(video, targetCanvas, size);
  }
  const maxSide = Math.min(vw, vh);
  const desired = Math.max(box.width, box.height) * 1.9;
  const side = Math.max(Math.min(maxSide, desired), Math.min(maxSide, 180));
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const sx = Math.max(0, Math.min(vw - side, cx - side / 2));
  const sy = Math.max(0, Math.min(vh - side, cy - side / 2));

  if (targetCanvas.width !== size) targetCanvas.width = size;
  if (targetCanvas.height !== size) targetCanvas.height = size;
  const ctx = targetCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(video, sx, sy, side, side, 0, 0, size, size);
  return true;
}

/**
 * Blit trực tiếp vùng `alignedBox` (từ `landmarks.align(null, { useDlibAlignment: true })`)
 * lên canvas vuông `150×150` tương thích 100% với `imageToSquare(150, true)` của `@vladmandic/face-api`.
 */
export function blitAlignedBoxToSquareCanvas(source, box, targetCanvas, size = FACE_DESCRIPTOR_ROI_SIZE) {
  const vw = source?.videoWidth || source?.width || 0;
  const vh = source?.videoHeight || source?.height || 0;
  if (!source || !targetCanvas || !box || !vw || !vh || !(box.width > 0) || !(box.height > 0)) {
    return false;
  }
  const sx = Math.max(0, Math.floor(box.x));
  const sy = Math.max(0, Math.floor(box.y));
  const ex = Math.min(vw, Math.ceil(box.x + box.width));
  const ey = Math.min(vh, Math.ceil(box.y + box.height));
  const sw = ex - sx;
  const sh = ey - sy;
  if (sw < 16 || sh < 16) return false;

  if (targetCanvas.width !== size) targetCanvas.width = size;
  if (targetCanvas.height !== size) targetCanvas.height = size;
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return false;

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);
  const scale = size / Math.max(sw, sh);
  const dw = sw * scale;
  const dh = sh * scale;
  const dx = (size - dw) / 2;
  const dy = (size - dh) / 2;
  ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
  return true;
}

export function estimateBrightness(canvas, centerOnly = true) {
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 128;
    const { width, height } = canvas;
    const x0 = centerOnly ? Math.floor(width * 0.2) : 0;
    const y0 = centerOnly ? Math.floor(height * 0.2) : 0;
    const cw = centerOnly ? Math.max(1, Math.floor(width * 0.6)) : width;
    const ch = centerOnly ? Math.max(1, Math.floor(height * 0.6)) : height;
    const data = ctx.getImageData(x0, y0, cw, ch).data;
    let total = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 64) {
      total += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      count++;
    }
    return count > 0 ? total / count : 128;
  } catch {
    return 128;
  }
}

function isWebglContextLost(faceapi) {
  try {
    if (faceapi?.tf?.getBackend?.() !== 'webgl') return false;
    const gl = faceapi.tf.backend?.()?.gpgpu?.gl;
    return Boolean(gl && typeof gl.isContextLost === 'function' && gl.isContextLost());
  } catch {
    return false;
  }
}

function withTimeout(promise, ms, labelOrFactory) {
  let timer = 0;
  Promise.resolve(promise).catch(() => {});
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const msg =
        typeof labelOrFactory === 'function'
          ? labelOrFactory()
          : labelOrFactory || 'Phân tích khuôn mặt quá thời gian chờ.';
      reject(new Error(msg));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function switchFaceApiToCpu(faceapi) {
  faceApiForcedCpu = true;
  faceApiBackendReady = false;
  for (const net of [
    faceapi?.nets?.tinyFaceDetector,
    faceapi?.nets?.faceLandmark68TinyNet,
    faceapi?.nets?.faceLandmark68Net,
    faceapi?.nets?.faceRecognitionNet
  ]) {
    try {
      if (net && net.isLoaded && typeof net.dispose === 'function') {
        net.dispose(false);
      }
    } catch {}
  }
  faceApiDetectorPromise = null;
  faceApiDetectorReady = false;
  faceApiRecognitionPromise = null;
  faceApiModelsReady = false;
  faceApiFullLandmarkPromise = null;
  faceApiFullLandmarkReady = false;
  faceApiWarmupPromise = null;

  if (faceapi?.tf) {
    if (typeof faceapi.tf.setBackend === 'function') {
      await faceapi.tf.setBackend('cpu');
    }
    if (typeof faceapi.tf.ready === 'function') {
      await faceapi.tf.ready();
    }
    faceApiBackendReady = true;
  }
  return loadFaceApi({ skipWarmup: true });
}

async function runWithWebglCpuFallback(runOnce, options = {}) {
  let faceapi = await loadFaceApi({ skipWarmup: true });
  const onCpuFallback = typeof options.onFallback === 'function' ? options.onFallback : null;
  const usingWebgl = faceapi?.tf?.getBackend?.() === 'webgl' && !faceApiForcedCpu;
  const startedAt = Date.now();
  const makeSlowMsg = (mode) => () => {
    const secs = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    return `Trích xuất khuôn mặt quá chậm trên thiết bị này (${mode}, ${secs}s). Vui lòng thử lại.`;
  };

  if (usingWebgl && isWebglContextLost(faceapi)) {
    onCpuFallback?.('cpu');
    faceapi = await switchFaceApiToCpu(faceapi);
    return withTimeout(runOnce(faceapi), EXTRACT_CPU_TIMEOUT_MS, makeSlowMsg('cpu-lost'));
  }

  if (usingWebgl) {
    try {
      return await withTimeout(
        runOnce(faceapi),
        EXTRACT_WEBGL_TIMEOUT_MS,
        'WebGL phân tích quá thời gian chờ.'
      );
    } catch (webglErr) {
      onCpuFallback?.('cpu');
      faceapi = await switchFaceApiToCpu(faceapi);
      const tag = webglErr?.message?.includes('thời gian')
        ? 'cpu-after-webgl-timeout'
        : 'cpu-after-webgl-err';
      return withTimeout(runOnce(faceapi), EXTRACT_CPU_TIMEOUT_MS, makeSlowMsg(tag));
    }
  }

  return withTimeout(runOnce(faceapi), EXTRACT_CPU_TIMEOUT_MS, makeSlowMsg('cpu'));
}

function isValidRectBox(b) {
  return Boolean(
    b &&
    Number.isFinite(b.x) &&
    Number.isFinite(b.y) &&
    Number.isFinite(b.width) &&
    Number.isFinite(b.height) &&
    b.width > 0 &&
    b.height > 0
  );
}

function isSaneAlignedRect(cand, ref) {
  if (!isValidRectBox(cand)) return false;
  if (!isValidRectBox(ref)) return true;
  const wRatio = cand.width / ref.width;
  const hRatio = cand.height / ref.height;
  const cxDiff = Math.abs((cand.x + cand.width / 2) - (ref.x + ref.width / 2)) / ref.width;
  const cyDiff = Math.abs((cand.y + cand.height / 2) - (ref.y + ref.height / 2)) / ref.height;
  return wRatio >= 0.55 && wRatio <= 1.85 && hRatio >= 0.55 && hRatio <= 1.85 && cxDiff <= 0.45 && cyDiff <= 0.45;
}

export function isFullLandmark68Ready() {
  return Boolean(faceApiFullLandmarkReady && !faceApiForcedCpu);
}

/**
 * Rút trích hộp căn chỉnh `alignDlib()` đúng với kiểu trả về thật của `@vladmandic/face-api`:
 * - `landmarks.align(null, { useDlibAlignment: true })` trả về `Rect` (kế thừa `Box`: có `.x/.y/.width/.height` trực tiếp, KHÔNG có `.box`!).
 * - `alignedRect` là `FaceDetection` (có `.box`).
 * Đồng thời kiểm tra hợp lý kích thước & tâm so với `detection.box` để chặn lỗi mốc mặt lệch trên khung hình mờ/ngược sáng.
 */
export function resolveAlignedFaceBox(result) {
  const detBox = result?.detection?.box || null;
  try {
    const rawAligned = result?.landmarks?.align?.(null, { useDlibAlignment: true });
    const dlibBox = rawAligned?.box || rawAligned;
    if (isSaneAlignedRect(dlibBox, detBox)) {
      return dlibBox;
    }
  } catch {}

  const fallbackBox = result?.alignedRect?.box || detBox;
  if (isSaneAlignedRect(fallbackBox, detBox)) {
    return fallbackBox;
  }
  return isValidRectBox(detBox) ? detBox : null;
}

/**
 * Pipeline đa độ phân giải tốc độ cao:
 * - `withDescriptor = false`: chạy TinyFaceDetector(160px) + TinyLandmark68 để theo dõi chớp mắt, đa mặt & trả `alignedBox`.
 * - `withDescriptor = true`: chạy TinyFaceDetector(192px) + TinyLandmark68 + ResNet-34 (chỉ dùng làm fallback).
 */
export async function analyzeFaceFrame(
  input,
  { withDescriptor = false, useFullLandmarks = false, inputSize, scoreThreshold, onFallback } = {}
) {
  const size = inputSize || (withDescriptor ? FACE_EXTRACT_INPUT_SIZE : FACE_TRACK_INPUT_SIZE);
  const threshold = scoreThreshold ?? FACE_SCORE_THRESHOLD;

  const exec = async (api) => {
    const opts = new api.TinyFaceDetectorOptions({
      inputSize: size,
      scoreThreshold: threshold
    });
    if (!withDescriptor) {
      const all = await api.detectAllFaces(input, opts).withFaceLandmarks(true);
      if (!all || all.length === 0) {
        return { count: 0, detection: null, landmarks: null, box: null, alignedBox: null, score: 0 };
      }
      if (all.length > 1) {
        return { count: all.length, detection: null, landmarks: null, box: null, alignedBox: null, score: 0 };
      }
      const best = all[0];
      const alignedBox = resolveAlignedFaceBox(best);
      return {
        count: 1,
        detection: best.detection,
        landmarks: best.landmarks,
        box: best.detection?.box || null,
        alignedBox,
        score: best.detection?.score ?? 0
      };
    }

    const useTinyLandmarks = !(useFullLandmarks && api?.nets?.faceLandmark68Net?.isLoaded);
    const det = await api.detectSingleFace(input, opts).withFaceLandmarks(useTinyLandmarks).withFaceDescriptor();
    if (!det || !det.descriptor) {
      return { count: 0, descriptor: null, landmarks: null, box: null, alignedBox: null, score: 0 };
    }
    return {
      count: 1,
      descriptor: Array.from(det.descriptor),
      landmarks: det.landmarks,
      box: det.detection?.box || null,
      alignedBox: resolveAlignedFaceBox(det),
      score: det.detection?.score ?? 0
    };
  };

  if (withDescriptor) {
    return runWithWebglCpuFallback(exec, { onFallback });
  }
  const faceapi = await loadFaceDetectorFast();
  if (faceapi?.tf?.getBackend?.() === 'webgl' && !faceApiForcedCpu) {
    try {
      return await withTimeout(exec(faceapi), 5000, 'WebGL theo dõi quá thời gian chờ.');
    } catch {
      onFallback?.('cpu');
      const cpuApi = await switchFaceApiToCpu(faceapi);
      return exec(cpuApi);
    }
  }
  return exec(faceapi);
}

/**
 * Trích xuất nhanh vector 128-D trực tiếp từ `alignedBox` qua canvas 150×150 tái sử dụng.
 * Bỏ hẳn bước dò mặt & mốc mặt lần thứ hai → nhanh hơn ~2.5–3× trên mobile/webcam.
 */
export async function extractDescriptorFromAlignedBox(source, alignedBox, options = {}) {
  if (!source || !alignedBox || typeof document === 'undefined') return null;
  if (!sharedRoiCanvas) {
    sharedRoiCanvas = document.createElement('canvas');
    sharedRoiCanvas.width = FACE_DESCRIPTOR_ROI_SIZE;
    sharedRoiCanvas.height = FACE_DESCRIPTOR_ROI_SIZE;
  }
  if (!blitAlignedBoxToSquareCanvas(source, alignedBox, sharedRoiCanvas, FACE_DESCRIPTOR_ROI_SIZE)) {
    return null;
  }
  const desc = await runWithWebglCpuFallback(
    async (api) => {
      const raw = await api.nets.faceRecognitionNet.computeFaceDescriptor(sharedRoiCanvas);
      return raw ? Array.from(raw) : null;
    },
    { onFallback: options.onFallback }
  );
  if (!desc || desc.length !== 128) return null;
  return { descriptor: desc, score: 1 };
}

/**
 * Trích xuất vector 128-D độ chính xác cao phục vụ ĐĂNG KÝ:
 * - Cắt đúng hộp khuôn mặt khít `detBox` (1:1 pixel, đúng chuẩn huấn luyện `extractFaces/Pd` của `@vladmandic/face-api`),
 *   chạy `faceLandmark68Net` bản đầy đủ (~349 KB), ánh xạ ngược về tọa độ khung hình gốc qua `shiftBy(sx, sy)` (y hệt `Vd`),
 *   tính lại `alignDlib()`, rồi blit từ khung hình gốc về `150×150` cho ResNet-34.
 * - KHÔNG bọc `faceLandmark68Net` vào `runWithWebglCpuFallback` để tránh hạ cấp cả phiên sang CPU chậm nếu mô hình phụ lỗi tạm thời.
 * - Tự động rơi về `extractDescriptorFromAlignedBox` nếu mô hình đầy đủ chưa tải xong, WebGL bận hoặc hộp căn chỉnh lệch.
 */
export async function extractDescriptorWithFullLandmarks(source, detBox, fallbackAlignedBox, options = {}) {
  const vw = source?.videoWidth || source?.width || 0;
  const vh = source?.videoHeight || source?.height || 0;
  if (!source || !vw || !vh || typeof document === 'undefined') return null;

  let chosenAlignedBox = fallbackAlignedBox || null;
  let usedPrecisionLandmarks = false;

  const canUseFullLandmark =
    isValidRectBox(detBox) &&
    detBox.width >= 48 &&
    detBox.height >= 48 &&
    faceApiFullLandmarkReady &&
    !faceApiForcedCpu;

  if (canUseFullLandmark) {
    try {
      // Cắt đúng hộp khít `detBox` kẹp biên (chuẩn `extractFaces` của @vladmandic/face-api, KHÔNG đệm 1.45×)
      const sx = Math.max(0, Math.floor(detBox.x));
      const sy = Math.max(0, Math.floor(detBox.y));
      const ex = Math.min(vw, Math.ceil(detBox.x + detBox.width));
      const ey = Math.min(vh, Math.ceil(detBox.y + detBox.height));
      const sw = ex - sx;
      const sh = ey - sy;

      if (sw >= 48 && sh >= 48) {
        const api = await loadFaceApi({ skipWarmup: true });
        if (api?.nets?.faceLandmark68Net?.isLoaded && !isWebglContextLost(api)) {
          if (!sharedFullLandmarkCanvas) {
            sharedFullLandmarkCanvas = document.createElement('canvas');
          }
          if (sharedFullLandmarkCanvas.width !== sw) sharedFullLandmarkCanvas.width = sw;
          if (sharedFullLandmarkCanvas.height !== sh) sharedFullLandmarkCanvas.height = sh;
          const cCtx = sharedFullLandmarkCanvas.getContext('2d');
          if (cCtx) {
            cCtx.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);
            const rawLandmarks = await withTimeout(
              api.nets.faceLandmark68Net.detectLandmarks(sharedFullLandmarkCanvas),
              4500,
              'Full landmark timeout'
            );
            const fullFrameLandmarks = rawLandmarks?.shiftBy?.(sx, sy);
            const rawAligned = fullFrameLandmarks?.align?.(null, { useDlibAlignment: true });
            const alignedCandidate = rawAligned?.box || rawAligned;
            if (isSaneAlignedRect(alignedCandidate, detBox)) {
              chosenAlignedBox = alignedCandidate;
              usedPrecisionLandmarks = true;
            }
          }
        }
      }
    } catch {
      // Giữ nguyên WebGL và rơi êm về fallbackAlignedBox của TinyLandmark68
    }
  }

  if (!chosenAlignedBox) return null;
  const extracted = await extractDescriptorFromAlignedBox(source, chosenAlignedBox, options);
  if (!extracted) return null;
  return usedPrecisionLandmarks ? { ...extracted, precisionLandmarks: true } : extracted;
}

export async function detectFaceLandmarksFast(input, options = {}) {
  const res = await analyzeFaceFrame(input, {
    withDescriptor: false,
    inputSize: options.inputSize || FACE_TRACK_INPUT_SIZE,
    scoreThreshold: options.scoreThreshold ?? FACE_SCORE_THRESHOLD
  });
  if (!res || res.count !== 1 || !res.landmarks) return null;
  return {
    landmarks: res.landmarks,
    box: res.box,
    alignedBox: res.alignedBox,
    score: res.score
  };
}

export async function extractFaceDescriptor128(input, options = {}) {
  const res = await analyzeFaceFrame(input, {
    withDescriptor: true,
    useFullLandmarks: Boolean(options.useFullLandmarks),
    inputSize: options.inputSize || FACE_EXTRACT_INPUT_SIZE,
    scoreThreshold: options.scoreThreshold ?? FACE_SCORE_THRESHOLD,
    onFallback: options.onFallback
  });
  if (!res || !res.descriptor) return null;
  return {
    descriptor: res.descriptor,
    landmarks: res.landmarks,
    score: res.score
  };
}

export function stopCameraStream(stream) {
  if (!stream) return;
  try {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {}
    });
  } catch {}
}

export function detectFriendlyDeviceLabel() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/iPhone/i.test(ua)) return 'Camera iPhone';
  if (/iPad/i.test(ua)) return 'Camera iPad';
  if (/Android/i.test(ua)) return 'Camera Android';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Camera Mac';
  if (/Windows/i.test(ua)) return 'Camera Windows';
  return 'Camera thiết bị';
}

export function formatFriendlyCameraError(err) {
  const name = String(err?.name || '');
  const msg = String(err?.message || '').toLowerCase();
  if (name === 'NotAllowedError' || msg.includes('permission denied')) {
    return 'Bạn chưa cấp quyền Camera. Vui lòng bật quyền truy cập Camera trong trình duyệt rồi thử lại.';
  }
  if (name === 'NotFoundError' || msg.includes('requested device not found')) {
    return 'Không tìm thấy camera trên thiết bị này. Vui lòng đăng nhập bằng tên đăng nhập và mật khẩu.';
  }
  if (name === 'NotReadableError' || msg.includes('could not start video source')) {
    return 'Camera đang được ứng dụng khác sử dụng. Hãy đóng ứng dụng kia rồi thử lại.';
  }
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return 'Camera AI yêu cầu truy cập qua kết nối bảo mật HTTPS.';
  }
  return err?.message || 'Không thể khởi động camera AI. Vui lòng thử lại hoặc đăng nhập bằng mật khẩu.';
}

export function normalizedEuclidean(a, b) {
  const norm = (v) => {
    let s = 0;
    for (let i = 0; i < v.length; i++) s += v[i] * v[i];
    return Math.sqrt(s) || 1;
  };
  const na = norm(a);
  const nb = norm(b);
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] / na - b[i] / nb;
    sum += d * d;
  }
  return Math.sqrt(sum);
}

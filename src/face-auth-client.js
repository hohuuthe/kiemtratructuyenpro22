/**
 * Client Camera AI chuyên nghiệp (MediaPipe Primary + face-api ResNet-34 + Cache API v3)
 * cho hệ thống KTTT:
 * - Bộ dò chính: MediaPipe FaceLandmarker (GPU -> tự fallback CPU), nạp qua `modelAssetBuffer`
 *   từ Cache API `kttt-face-models-v3` để không tải trùng và chạy mượt trên Android Chrome / WebView.
 * - Bộ định danh: @vladmandic/face-api (ResNet-34) trích vector 128 chiều sau khi nháy mắt xong.
 * - Bộ dò dự phòng: EAR 68 điểm (256px + tự hiệu chuẩn baseline) chỉ dùng nếu máy cũ không chạy được MediaPipe.
 * - Chỉ nạp khi người dùng mở tab/mục khuôn mặt -> 0 ms ảnh hưởng tốc độ tải trang bình thường.
 * - Không lưu ảnh mặt thô; luôn tắt track camera triệt để khi đóng modal.
 */

export const FACE_MODELS_CACHE = 'kttt-face-models-v3';
export const FACE_CROP_SIZE = 256;
export const FACE_PROBE_SIZE = 256;
export const FACE_ALIGNED_SIZE = 150;
export const BLINK_OPEN_MAX = 0.30;
export const BLINK_CLOSED_MIN = 0.42;
export const EAR_CLOSED_MAX = 0.22;
export const EAR_OPEN_MIN = 0.25;

// Kích thước thật (bytes) của các file model để hiển thị tiến trình "Đang tải: XX%" chính xác
const FACE_API_TOTAL_BYTES = 193321 + 356840 + 6444032; // ~6.67 MB raw (~4.29 MB gzip)
const MEDIAPIPE_TOTAL_BYTES = 3758596 + 13793926 + 345233; // ~17.07 MB raw (~6.85 MB gzip)
const COMBINED_TOTAL_BYTES = FACE_API_TOTAL_BYTES + MEDIAPIPE_TOTAL_BYTES;

const MEDIAPIPE_TASK_URL = '/models/mediapipe/face_landmarker.task';
const MEDIAPIPE_WASM_URL = '/models/mediapipe_wasm/vision_wasm_internal.wasm';
const MEDIAPIPE_JS_URL = '/models/mediapipe_wasm/vision_wasm_internal.js';

let faceApiModulePromise = null;
let faceApiBackendReady = false;
let faceApiPatchedFetch = false;
let faceApiDetectorPromise = null;
let faceApiDetectorReady = false;
let faceApiRecognitionPromise = null;
let faceApiModelsReady = false;
let faceApiWarmupPromise = null;
let faceApiForcedCpu = false;
let mediaPipeLandmarkerPromise = null;
let mediaPipeLoading = false;

const EXTRACT_WEBGL_TIMEOUT_MS = 15_000;
const EXTRACT_CPU_TIMEOUT_MS = 35_000;

function isAndroidDevice() {
  return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '');
}

let activeTotalBytes = FACE_API_TOTAL_BYTES;
const progressListeners = new Set();
const loadedBytesByUrl = new Map();
let lastProgressPayload = { percent: 0, loadedBytes: 0, totalBytes: FACE_API_TOTAL_BYTES, cached: false };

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
  if (cacheKey.includes('/models/face_api/') && cacheKey.endsWith('.bin')) return true;
  if (
    cacheKey === MEDIAPIPE_TASK_URL ||
    cacheKey === MEDIAPIPE_WASM_URL ||
    cacheKey === MEDIAPIPE_JS_URL
  ) {
    return true;
  }
  return false;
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
  const key = normalizeModelCacheKey(input);
  return key.startsWith('/models/');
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
  const denom = Math.max(activeTotalBytes, loaded || 1);
  emitProgress({
    percent: Math.min(99, Math.round((loaded / denom) * 100)),
    loadedBytes: loaded,
    totalBytes: activeTotalBytes,
    cached
  });
}

/**
 * Fetch ưu tiên Cache API bền vững (`kttt-face-models-v3`) + đo tiến độ tải thực tế qua ReadableStream.
 * Luôn xóa header `content-encoding` cũ trước khi lưu để mọi trình duyệt và Android WebView đọc sạch 100%.
 */
async function cachedModelFetch(input, init) {
  if (!isModelAssetUrl(input)) {
    return fetch(input, init);
  }

  const cacheKey = normalizeModelCacheKey(input);
  const trackBytes = isTrackedBinary(cacheKey);
  const cache = await openFaceModelsCache();

  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit && hit.ok) {
        if (trackBytes) {
          const buf = await hit.arrayBuffer();
          if (buf.byteLength > 0) {
            loadedBytesByUrl.set(cacheKey, buf.byteLength);
            emitCurrentProgress(true);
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
          return hit.clone();
        }
      }
    } catch {
      // Bỏ qua lỗi đọc cache, rơi về tải mạng
    }
  }

  const res = await fetch(input, { ...init, cache: 'force-cache' });
  if (!res.ok) return res;

  if (!trackBytes || !res.body || typeof res.body.getReader !== 'function') {
    if (cache) {
      try {
        const cleanHeaders = new Headers(res.headers);
        cleanHeaders.delete('content-encoding');
        cleanHeaders.delete('content-length');
        const buf = await res.clone().arrayBuffer();
        cleanHeaders.set('Content-Length', String(buf.byteLength));
        await cache.put(cacheKey, new Response(buf, { status: 200, headers: cleanHeaders }));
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
      loadedBytesByUrl.set(cacheKey, received);
      const now = performance.now();
      if (now - lastEmitTs > 80) {
        lastEmitTs = now;
        emitCurrentProgress(false);
      }
    }
  }

  const combined = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const headers = new Headers(res.headers);
  // QUAN TRỌNG: body đã được giải nén bởi ReadableStream -> bắt buộc xóa content-encoding để tránh lỗi cache
  headers.delete('content-encoding');
  headers.delete('content-length');
  headers.set('Content-Length', String(received));

  if (cache && received > 0) {
    try {
      await cache.put(cacheKey, new Response(combined.slice(0).buffer, { status: 200, headers }));
    } catch {}
  }

  emitCurrentProgress(false);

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

async function ensureFaceApiInstance() {
  if (!faceApiModulePromise) {
    faceApiModulePromise = import('@vladmandic/face-api');
  }
  const faceapi = await faceApiModulePromise;

  if (!faceApiPatchedFetch && typeof faceapi?.env?.monkeyPatch === 'function') {
    faceapi.env.monkeyPatch({ fetch: cachedModelFetch });
    faceApiPatchedFetch = true;
  }

  if (!faceApiBackendReady && faceapi?.tf) {
    try {
      if (isAndroidDevice() && typeof faceapi.tf.env === 'function') {
        try {
          // Tắt WEBGL_PACK trên Android để tránh trình biên dịch GLSL bị treo/compile cực chậm trên Mali & Adreno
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
 * Warm-up siêu nhẹ CHỈ cho tầng detector (không chạy ResNet-34 lúc đang quét tránh nghẽn WebGL).
 */
function triggerWarmup(faceapi) {
  if (faceApiWarmupPromise || typeof document === 'undefined') return faceApiWarmupPromise;
  faceApiWarmupPromise = (async () => {
    try {
      const dummy = document.createElement('canvas');
      dummy.width = 224;
      dummy.height = 224;
      const ctx = dummy.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, 224, 224);
      }
      if (faceapi.nets.tinyFaceDetector.isLoaded) {
        await faceapi.detectSingleFace(
          dummy,
          new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.9 })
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
          faceapi.nets.faceLandmark68Net.isLoaded
            ? Promise.resolve()
            : faceapi.nets.faceLandmark68Net.loadFromUri('/models/face_api')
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
    faceApiPatchedFetch = false;
    faceApiBackendReady = false;
    faceApiDetectorPromise = null;
    faceApiDetectorReady = false;
    throw err;
  } finally {
    unsubscribe();
  }
}

export async function loadFaceApi({ onProgress, skipWarmup = false, _combined = false } = {}) {
  if (!_combined && !mediaPipeLoading && !faceApiModelsReady) {
    activeTotalBytes = FACE_API_TOTAL_BYTES;
  }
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
            faceapi.nets.faceLandmark68Net.isLoaded
              ? Promise.resolve()
              : faceapi.nets.faceLandmark68Net.loadFromUri('/models/face_api')
          ])
            .then(() => {
              faceApiDetectorReady = true;
            })
            .catch((err) => {
              faceApiDetectorPromise = null;
              faceApiDetectorReady = false;
              throw err;
            }));

      const recognitionTask = faceApiRecognitionPromise ||= (
        faceapi.nets.faceRecognitionNet.isLoaded
          ? Promise.resolve()
          : faceapi.nets.faceRecognitionNet.loadFromUri('/models/face_api')
      ).catch((err) => {
        faceApiRecognitionPromise = null;
        throw err;
      });

      await Promise.all([detectorTask, recognitionTask]);
      faceApiModelsReady = true;
      if (activeTotalBytes === FACE_API_TOTAL_BYTES) {
        emitProgress({
          percent: 100,
          loadedBytes: FACE_API_TOTAL_BYTES,
          totalBytes: FACE_API_TOTAL_BYTES,
          cached: lastProgressPayload.cached
        });
      }
    }
    if (!skipWarmup) {
      void triggerWarmup(faceapi);
    }
    return faceapi;
  } catch (err) {
    loadedBytesByUrl.clear();
    faceApiModulePromise = null;
    faceApiPatchedFetch = false;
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
 * Nạp MediaPipe FaceLandmarker qua Cache API `kttt-face-models-v3` và truyền trực tiếp `modelAssetBuffer`
 * để tránh tải trùng 2 lần và chạy bền vững cả trên Android App Capacitor WebView.
 * Thử delegate GPU trước; nếu driver Android từ chối thì tự fallback sang CPU mượt mà.
 */
export async function loadMediaPipeLandmarker({ onProgress } = {}) {
  const unsubscribe = subscribeProgress(onProgress);
  try {
    if (mediaPipeLandmarkerPromise) return await mediaPipeLandmarkerPromise;
    mediaPipeLoading = true;
    mediaPipeLandmarkerPromise = (async () => {
      try {
        // Nạp song song: package JS + model .task (truyền buffer) + warm cache wasm/js
        const [visionPkg, taskRes] = await Promise.all([
          import('@mediapipe/tasks-vision'),
          cachedModelFetch(MEDIAPIPE_TASK_URL),
          cachedModelFetch(MEDIAPIPE_WASM_URL).catch(() => null),
          cachedModelFetch(MEDIAPIPE_JS_URL).catch(() => null)
        ]);
        if (!taskRes.ok) {
          throw new Error(`MediaPipe task HTTP ${taskRes.status}`);
        }
        const taskBuffer = new Uint8Array(await taskRes.arrayBuffer());
        const { FilesetResolver, FaceLandmarker } = visionPkg;
        const vision = await FilesetResolver.forVisionTasks('/models/mediapipe_wasm');
        // Trên Android Chrome/WebView: chạy MediaPipe bằng WASM SIMD (CPU) để nhường 100% GPU cho face-api ResNet-34,
        // tránh 2 ngữ cảnh WebGL tranh chấp gây treo/lỗi mất ngữ cảnh GPU. Máy tính vẫn ưu tiên GPU -> fallback CPU.
        if (isAndroidDevice()) {
          return await FaceLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetBuffer: taskBuffer,
              delegate: 'CPU'
            },
            runningMode: 'VIDEO',
            numFaces: 1,
            outputFaceBlendshapes: true
          });
        }
        try {
          return await FaceLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetBuffer: taskBuffer,
              delegate: 'GPU'
            },
            runningMode: 'VIDEO',
            numFaces: 1,
            outputFaceBlendshapes: true
          });
        } catch {
          return await FaceLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetBuffer: taskBuffer.slice(0),
              delegate: 'CPU'
            },
            runningMode: 'VIDEO',
            numFaces: 1,
            outputFaceBlendshapes: true
          });
        }
      } catch {
        mediaPipeLandmarkerPromise = null;
        return null;
      } finally {
        mediaPipeLoading = false;
      }
    })();
    return await mediaPipeLandmarkerPromise;
  } finally {
    unsubscribe();
  }
}

/**
 * Nạp SONG SONG trọn bộ MediaPipe (bộ dò chính) + face-api (định danh 128-D)
 * với thanh tiến độ "Đang tải: 0% → 100%" chính xác theo tổng dung lượng thật.
 */
export async function loadFullFaceLoginModels({ onProgress } = {}) {
  activeTotalBytes = COMBINED_TOTAL_BYTES;
  const unsubscribe = subscribeProgress(onProgress);
  try {
    const [, landmarker] = await Promise.all([
      loadFaceApi({ skipWarmup: true, _combined: true }),
      loadMediaPipeLandmarker()
    ]);
    emitProgress({
      percent: 100,
      loadedBytes: COMBINED_TOTAL_BYTES,
      totalBytes: COMBINED_TOTAL_BYTES,
      cached: lastProgressPayload.cached
    });
    return { landmarker };
  } finally {
    unsubscribe();
  }
}

/**
 * Tải trước âm thầm trong nền khi người dùng mở tab "Khuôn mặt AI" hoặc hộp thoại Tài khoản.
 * Bỏ qua nếu máy bật Tiết kiệm dữ liệu (Save-Data) hoặc mạng quá chậm (2g).
 */
export function preloadFaceModels({ includeMediaPipe = false } = {}) {
  if (typeof window === 'undefined' || !isCameraSupported()) return;
  if (!includeMediaPipe && faceApiModelsReady) return;
  try {
    const conn = navigator.connection;
    if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') {
      return;
    }
  } catch {}
  const kick = () => {
    if (includeMediaPipe) {
      activeTotalBytes = COMBINED_TOTAL_BYTES;
      void loadFullFaceLoginModels().catch(() => {});
    } else {
      void loadFaceApi({ skipWarmup: true }).catch(() => {});
    }
  };
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(kick, { timeout: 500 });
  } else {
    setTimeout(kick, 80);
  }
}

export async function isMediaPipeCached() {
  const cache = await openFaceModelsCache();
  if (!cache) return false;
  try {
    const [taskHit, wasmHit] = await Promise.all([
      cache.match(MEDIAPIPE_TASK_URL),
      cache.match(MEDIAPIPE_WASM_URL)
    ]);
    return Boolean(taskHit && wasmHit);
  } catch {
    return false;
  }
}

export function isMediaPipeLoading() {
  return mediaPipeLoading;
}

export function getBlinkScoreFromMediaPipe(result) {
  const cats = result?.faceBlendshapes?.[0]?.categories || [];
  const left = cats.find((c) => c.categoryName === 'eyeBlinkLeft')?.score ?? 0;
  const right = cats.find((c) => c.categoryName === 'eyeBlinkRight')?.score ?? 0;
  return (left + right) / 2;
}

/**
 * Ước lượng góc xoay đầu ngang (yaw) và độ căn giữa khuôn mặt từ 478 điểm MediaPipe.
 * Chạy siêu nhanh (~0ms), dùng để dẫn hướng 3 góc đăng ký mà không gọi ResNet-34 thừa.
 */
export function getHeadPoseFromMediaPipe(result) {
  const lm = result?.faceLandmarks?.[0];
  if (!Array.isArray(lm) || lm.length <= 454) return null;
  const nose = lm[1];
  const leftCheek = lm[234];
  const rightCheek = lm[454];
  const forehead = lm[10];
  const chin = lm[152];
  if (!nose || !leftCheek || !rightCheek || !forehead || !chin) return null;

  const spanX = Math.abs(rightCheek.x - leftCheek.x);
  const spanY = Math.abs(chin.y - forehead.y);
  const midX = (leftCheek.x + rightCheek.x) / 2;
  const midY = (forehead.y + chin.y) / 2;
  const yaw = (nose.x - midX) / Math.max(0.08, spanX);
  const faceWidthRatio = spanX;
  const faceHeightRatio = spanY;
  const tooFar = faceWidthRatio < 0.14 || faceHeightRatio < 0.16;
  const centered =
    !tooFar &&
    midX >= 0.15 &&
    midX <= 0.85 &&
    midY >= 0.12 &&
    midY <= 0.88;

  return { yaw, faceWidthRatio, faceHeightRatio, midX, midY, centered, tooFar };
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

function meanLandmarkPoint(lm, indices, width, height) {
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (const idx of indices) {
    const pt = lm[idx];
    if (!pt) continue;
    sx += pt.x * width;
    sy += pt.y * height;
    count += 1;
  }
  if (count === 0) return null;
  return { x: sx / count, y: sy / count };
}

/**
 * Tính khung cắt vuông chuẩn dLib (Eo=0.45, Fo=0.50, Do=0.43 — khớp chính xác công thức alignDlib của face-api)
 * từ 478 điểm MediaPipe để truyền thẳng vào ResNet-34, bỏ qua hoàn toàn TinyFaceDetector & Landmark68.
 */
export function computeDlibAlignedCropBox(landmarks, width, height) {
  if (!Array.isArray(landmarks) || landmarks.length <= 386 || !width || !height) return null;
  const leftEye = meanLandmarkPoint(landmarks, [33, 133, 159, 145], width, height);
  const rightEye = meanLandmarkPoint(landmarks, [362, 263, 386, 374], width, height);
  const mouth = meanLandmarkPoint(landmarks, [61, 291, 0, 13, 14, 17], width, height);
  if (!leftEye || !rightEye || !mouth) return null;

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const avgEyeToMouth = (dist(mouth, leftEye) + dist(mouth, rightEye)) / 2;
  if (avgEyeToMouth < 6) return null;

  const size = Math.max(48, Math.floor(avgEyeToMouth / 0.45));
  const centerX = (leftEye.x + rightEye.x + mouth.x) / 3;
  const centerY = (leftEye.y + rightEye.y + mouth.y) / 3;
  const x = Math.floor(centerX - 0.50 * size);
  const y = Math.floor(centerY - 0.43 * size);
  return { x, y, size };
}

/**
 * Cắt thẳng khuôn mặt đã căn chỉnh dLib 150×150 từ khung video gốc (không làm méo tỷ lệ ở biên).
 */
export function captureAlignedFaceFromMediaPipe(source, landmarks, targetCanvas, size = FACE_ALIGNED_SIZE) {
  const sw = source?.videoWidth || source?.width || 0;
  const sh = source?.videoHeight || source?.height || 0;
  if (!source || !targetCanvas || !sw || !sh) return false;

  const box = computeDlibAlignedCropBox(landmarks, sw, sh);
  if (!box) return false;

  if (targetCanvas.width !== size) targetCanvas.width = size;
  if (targetCanvas.height !== size) targetCanvas.height = size;
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return false;

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  const srcX = Math.max(0, box.x);
  const srcY = Math.max(0, box.y);
  const srcRight = Math.min(sw, box.x + box.size);
  const srcBottom = Math.min(sh, box.y + box.size);
  const srcW = srcRight - srcX;
  const srcH = srcBottom - srcY;
  if (srcW <= 4 || srcH <= 4) return false;

  const scale = size / box.size;
  const dstX = (srcX - box.x) * scale;
  const dstY = (srcY - box.y) * scale;
  const dstW = srcW * scale;
  const dstH = srcH * scale;
  ctx.drawImage(source, srcX, srcY, srcW, srcH, dstX, dstY, dstW, dstH);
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

export async function detectFaceLandmarksFast(canvas, options = {}) {
  const faceapi = await loadFaceDetectorFast();
  const det = await faceapi
    .detectSingleFace(
      canvas,
      new faceapi.TinyFaceDetectorOptions({
        inputSize: options.inputSize || 224,
        scoreThreshold: options.scoreThreshold ?? 0.38
      })
    )
    .withFaceLandmarks();
  if (!det || !det.landmarks) return null;
  return {
    landmarks: det.landmarks,
    score: det.detection?.score ?? 0
  };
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

function copyToCleanCanvas(sourceCanvas) {
  if (typeof document === 'undefined' || !sourceCanvas?.width || !sourceCanvas?.height) {
    return sourceCanvas;
  }
  try {
    const clean = document.createElement('canvas');
    clean.width = sourceCanvas.width;
    clean.height = sourceCanvas.height;
    const ctx = clean.getContext('2d');
    if (!ctx) return sourceCanvas;
    ctx.drawImage(sourceCanvas, 0, 0);
    return clean;
  } catch {
    return sourceCanvas;
  }
}

function withExtractTimeout(promise, ms, labelOrFactory) {
  let timer = 0;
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
    faceapi?.nets?.faceLandmark68Net,
    faceapi?.nets?.faceRecognitionNet
  ]) {
    try {
      if (net && net.isLoaded && typeof net.dispose === 'function') {
        net.dispose();
      }
    } catch {}
  }
  faceApiDetectorPromise = null;
  faceApiDetectorReady = false;
  faceApiRecognitionPromise = null;
  faceApiModelsReady = false;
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
  // Nạp lại trọng số từ Cache API kttt-face-models-v3 (không tốn mạng) trên backend CPU ổn định
  return loadFaceApi({ skipWarmup: true, _combined: true });
}

async function runWithWebglCpuFallback(runOnce, options = {}) {
  let faceapi = await loadFaceApi({ skipWarmup: true, _combined: true });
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
    return withExtractTimeout(
      runOnce(faceapi),
      EXTRACT_CPU_TIMEOUT_MS,
      makeSlowMsg('cpu-lost')
    );
  }

  if (usingWebgl) {
    try {
      return await withExtractTimeout(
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
      return withExtractTimeout(
        runOnce(faceapi),
        EXTRACT_CPU_TIMEOUT_MS,
        makeSlowMsg(tag)
      );
    }
  }

  return withExtractTimeout(
    runOnce(faceapi),
    EXTRACT_CPU_TIMEOUT_MS,
    makeSlowMsg('cpu')
  );
}

/**
 * Đường dẫn NHANH NHẤT: nhận khung mặt đã căn chỉnh dLib 150×150 từ MediaPipe,
 * gọi THẲNG ResNet-34 (bỏ qua hoàn toàn TinyFaceDetector + Landmark68 + dataSync/arraySync gây treo trên Android).
 * Vẫn xuất đúng vector 128 chiều tương thích 100% với dữ liệu đã đăng ký trong CSDL.
 */
export async function extractDescriptorFromAligned150(alignedCanvas, options = {}) {
  const inputCanvas = copyToCleanCanvas(alignedCanvas);
  const raw = await runWithWebglCpuFallback(
    (api) => api.nets.faceRecognitionNet.computeFaceDescriptor(inputCanvas),
    options
  );
  const vec = Array.isArray(raw) ? raw[0] : raw;
  if (!vec || vec.length !== 128) return null;
  return {
    descriptor: Array.from(vec),
    score: 1
  };
}

export async function extractFaceDescriptor128(canvas, options = {}) {
  const inputCanvas = copyToCleanCanvas(canvas);
  const det = await runWithWebglCpuFallback(
    (api) =>
      api
        .detectSingleFace(
          inputCanvas,
          new api.TinyFaceDetectorOptions({
            inputSize: options.inputSize || 224,
            scoreThreshold: options.scoreThreshold ?? 0.38
          })
        )
        .withFaceLandmarks()
        .withFaceDescriptor(),
    options
  );
  if (!det || !det.descriptor) return null;
  return {
    descriptor: Array.from(det.descriptor),
    landmarks: det.landmarks,
    score: det.detection?.score ?? 0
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

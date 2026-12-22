/**
 * Client Camera AI 2 tầng siêu tốc (Lazy-Load + Cache API + Progressive + WebGL Warm-up)
 * cho hệ thống KTTT:
 * - Tầng nhanh (0.43 MB gzip): TinyFaceDetector + FaceLandmark68 -> mở khung nhận diện & nháy mắt EAR gần như tức thì
 * - Tầng định danh (3.86 MB gzip): ResNet-34 trích vector 128 chiều -> tải song song, warm-up WebGL & trích trước vector_1 trong lúc người dùng đang nháy mắt
 * - Tầng bổ trợ (tùy chọn, không bao giờ chặn khởi động): MediaPipe FaceLandmarker blendshape (chỉ nạp sẵn khi đã có trong Cache API hoặc khi người dùng đeo kính bấm bật)
 *
 * Chỉ nạp khi người dùng mở tab/mục khuôn mặt -> 0 ms ảnh hưởng tốc độ tải trang bình thường.
 * Không lưu ảnh mặt thô; luôn tắt track camera triệt để khi đóng modal.
 */

export const FACE_MODELS_CACHE = 'kttt-face-models-v2';
export const FACE_CROP_SIZE = 256;
export const FACE_PROBE_SIZE = 256;
export const BLINK_OPEN_MAX = 0.30;
export const BLINK_CLOSED_MIN = 0.42;
export const EAR_CLOSED_MAX = 0.22;
export const EAR_OPEN_MIN = 0.25;

// Tổng kích thước thật (bytes) của 3 file .bin face-api để hiển thị tiến độ % chính xác
const FACE_API_TOTAL_BYTES = 193321 + 356840 + 6444032; // ~6.67 MB raw (~4.29 MB gzip)

let faceApiModulePromise = null;
let faceApiBackendReady = false;
let faceApiPatchedFetch = false;
let faceApiDetectorPromise = null;
let faceApiDetectorReady = false;
let faceApiRecognitionPromise = null;
let faceApiModelsReady = false;
let faceApiWarmupPromise = null;
let mediaPipeLandmarkerPromise = null;
let mediaPipeLoading = false;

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

/**
 * Fetch ưu tiên Cache API bền vững (`kttt-face-models-v1`) + đo tiến độ tải thực tế qua ReadableStream.
 * Nếu cache lỗi hoặc chưa có, tự động tải từ mạng (force-cache) và lưu vào Cache API cho lần sau <150ms.
 */
async function cachedModelFetch(input, init) {
  if (!isModelAssetUrl(input)) {
    return fetch(input, init);
  }

  const cacheKey = normalizeModelCacheKey(input);
  const isBinWeight = cacheKey.includes('/models/face_api/') && cacheKey.endsWith('.bin');
  const cache = await openFaceModelsCache();

  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit && hit.ok) {
        if (isBinWeight) {
          const lenHeader = Number(hit.headers.get('content-length') || 0);
          const buf = await hit.arrayBuffer();
          const byteLen = buf.byteLength || lenHeader;
          if (byteLen > 0) {
            loadedBytesByUrl.set(cacheKey, byteLen);
            const loaded = getModelTotalLoaded();
            emitProgress({
              percent: Math.min(99, Math.round((loaded / FACE_API_TOTAL_BYTES) * 100)),
              loadedBytes: loaded,
              totalBytes: FACE_API_TOTAL_BYTES,
              cached: true
            });
            const cleanHeaders = new Headers(hit.headers);
            cleanHeaders.delete('content-encoding');
            cleanHeaders.set('Content-Length', String(byteLen));
            return new Response(buf, {
              status: hit.status,
              statusText: hit.statusText,
              headers: cleanHeaders
            });
          }
          // Cache rỗng/hỏng -> xóa và tải lại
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

  if (!isBinWeight || !res.body || typeof res.body.getReader !== 'function') {
    if (cache) {
      try {
        await cache.put(cacheKey, res.clone());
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
        const loaded = getModelTotalLoaded();
        emitProgress({
          percent: Math.min(99, Math.round((loaded / FACE_API_TOTAL_BYTES) * 100)),
          loadedBytes: loaded,
          totalBytes: FACE_API_TOTAL_BYTES,
          cached: false
        });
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

  const totalLoaded = getModelTotalLoaded();
  emitProgress({
    percent: Math.min(99, Math.round((totalLoaded / FACE_API_TOTAL_BYTES) * 100)),
    loadedBytes: totalLoaded,
    totalBytes: FACE_API_TOTAL_BYTES,
    cached: false
  });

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
      if (faceapi.tf.getBackend && faceapi.tf.getBackend() !== 'webgl' && typeof faceapi.tf.setBackend === 'function') {
        await faceapi.tf.setBackend('webgl').catch(() => faceapi.tf.setBackend('cpu'));
      }
      if (typeof faceapi.tf.ready === 'function') {
        await faceapi.tf.ready();
      }
    } catch {
      try {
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

/**
 * Nạp nhanh tầng nhận diện khuôn mặt & 68 điểm mắt (~0.43 MB gzip).
 * Cho phép hiển thị camera & theo dõi nháy mắt EAR ngay lập tức trong khi ResNet-34 tải song song!
 */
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

/**
 * Nạp song song cả tầng detector (~0.43 MB gzip) lẫn ResNet-34 (~3.86 MB gzip) + warm-up WebGL.
 * Chỉ tải 1 lần duy nhất mỗi thiết bị (lưu bền vững trong Cache API `kttt-face-models-v1`).
 */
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
      emitProgress({
        percent: 100,
        loadedBytes: FACE_API_TOTAL_BYTES,
        totalBytes: FACE_API_TOTAL_BYTES,
        cached: lastProgressPayload.cached
      });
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
 * Tải trước âm thầm trong nền khi người dùng mở tab "Khuôn mặt AI" hoặc hộp thoại Tài khoản.
 * Bỏ qua nếu máy bật chế độ Tiết kiệm dữ liệu (Save-Data) hoặc mạng quá chậm (2g).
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
    loadFaceApi({ skipWarmup: false }).catch(() => {});
  };
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(kick, { timeout: 600 });
  } else {
    setTimeout(kick, 80);
  }
}

/**
 * Kiểm tra xem mô hình MediaPipe đã được lưu sẵn trên thiết bị chưa (0 tốn băng thông).
 */
export async function isMediaPipeCached() {
  const cache = await openFaceModelsCache();
  if (!cache) return false;
  try {
    const [taskHit, wasmHit] = await Promise.all([
      cache.match('/models/mediapipe/face_landmarker.task'),
      cache.match('/models/mediapipe_wasm/vision_wasm_internal.wasm')
    ]);
    return Boolean(taskHit && wasmHit);
  } catch {
    return false;
  }
}

export function isMediaPipeLoading() {
  return mediaPipeLoading;
}

/**
 * Nạp MediaPipe FaceLandmarker theo yêu cầu (tùy chọn hỗ trợ kính cận / nháy mắt tinh vi).
 * Không bao giờ chặn luồng khởi động camera chính vì gói WASM+Task nặng ~17 MB raw (~6.8 MB gzip).
 */
export async function loadMediaPipeLandmarker() {
  if (mediaPipeLandmarkerPromise) return mediaPipeLandmarkerPromise;
  mediaPipeLoading = true;
  mediaPipeLandmarkerPromise = (async () => {
    try {
      const visionPkg = await import('@mediapipe/tasks-vision');
      const { FilesetResolver, FaceLandmarker } = visionPkg;
      const vision = await FilesetResolver.forVisionTasks('/models/mediapipe_wasm');
      try {
        return await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: '/models/mediapipe/face_landmarker.task',
            delegate: 'GPU'
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true
        });
      } catch {
        return await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: '/models/mediapipe/face_landmarker.task',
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
  return mediaPipeLandmarkerPromise;
}

export function getBlinkScoreFromMediaPipe(result) {
  const cats = result?.faceBlendshapes?.[0]?.categories || [];
  const left = cats.find((c) => c.categoryName === 'eyeBlinkLeft')?.score ?? 0;
  const right = cats.find((c) => c.categoryName === 'eyeBlinkRight')?.score ?? 0;
  return (left + right) / 2;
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

/**
 * Phát hiện mặt & 68 điểm mắt sắc nét ở 224/256px (KHÔNG chạy ResNet-34).
 * Cân bằng tối ưu giữa tốc độ WebGL và độ chính xác mí mắt.
 */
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

export async function extractFaceDescriptor128(canvas, options = {}) {
  const faceapi = await loadFaceApi({ skipWarmup: true });
  const det = await faceapi
    .detectSingleFace(
      canvas,
      new faceapi.TinyFaceDetectorOptions({
        inputSize: options.inputSize || 224,
        scoreThreshold: options.scoreThreshold || 0.45
      })
    )
    .withFaceLandmarks()
    .withFaceDescriptor();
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

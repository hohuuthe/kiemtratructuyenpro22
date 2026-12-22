/**
 * Client Camera AI 2 tầng (Lazy-Load) cho hệ thống KTTT:
 * - Tầng 1: MediaPipe FaceLandmarker (nháy mắt thật 30–60 fps, tự fallback EAR 68 điểm nếu máy yếu)
 * - Tầng 2: @vladmandic/face-api (ResNet-34) trích vector 128 chiều từ khung 256×256
 *
 * Chỉ nạp model khi người dùng bấm mở camera -> 0 ms ảnh hưởng tốc độ tải trang bình thường.
 * Không lưu ảnh mặt thô; luôn tắt track camera triệt để khi đóng modal.
 */

let faceApiModulePromise = null;
let faceApiModelsReady = false;
let mediaPipeLandmarkerPromise = null;

export const FACE_CROP_SIZE = 256;
export const BLINK_OPEN_MAX = 0.30;
export const BLINK_CLOSED_MIN = 0.42;
export const EAR_CLOSED_MAX = 0.22;
export const EAR_OPEN_MIN = 0.25;

export function isCameraSupported() {
  return Boolean(
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === 'function'
  );
}

export async function loadFaceApi() {
  try {
    if (!faceApiModulePromise) {
      faceApiModulePromise = import('@vladmandic/face-api');
    }
    const faceapi = await faceApiModulePromise;
    if (!faceApiModelsReady) {
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri('/models/face_api'),
        faceapi.nets.faceLandmark68Net.loadFromUri('/models/face_api'),
        faceapi.nets.faceRecognitionNet.loadFromUri('/models/face_api')
      ]);
      faceApiModelsReady = true;
    }
    return faceapi;
  } catch (err) {
    faceApiModulePromise = null;
    faceApiModelsReady = false;
    throw err;
  }
}

export async function loadMediaPipeLandmarker() {
  if (mediaPipeLandmarkerPromise) return mediaPipeLandmarkerPromise;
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

export function captureCenterCropSquare(video, targetCanvas) {
  if (!video || !targetCanvas || !video.videoWidth || !video.videoHeight) return false;
  const side = Math.min(video.videoWidth, video.videoHeight);
  const sx = (video.videoWidth - side) / 2;
  const sy = (video.videoHeight - side) / 2;
  targetCanvas.width = FACE_CROP_SIZE;
  targetCanvas.height = FACE_CROP_SIZE;
  const ctx = targetCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(video, sx, sy, side, side, 0, 0, FACE_CROP_SIZE, FACE_CROP_SIZE);
  return true;
}

export function estimateBrightness(canvas) {
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 128;
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    let total = 0;
    let count = 0;
    // Lấy mẫu thưa để siêu nhanh
    for (let i = 0; i < data.length; i += 64) {
      total += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      count++;
    }
    return count > 0 ? total / count : 128;
  } catch {
    return 128;
  }
}

export async function extractFaceDescriptor128(canvas, options = {}) {
  const faceapi = await loadFaceApi();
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

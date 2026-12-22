/**
 * Giao diện Modal Camera AI tốc độ cao (Đăng ký & Đăng nhập khuôn mặt) cho hệ thống KTTT.
 * - Thuần @vladmandic/face-api (~6.8 MB), bỏ MediaPipe để triệt tiêu xung đột 2 engine WebGL/WASM.
 * - Khởi chạy SONG SONG: Camera trước + Challenge + loadFaceApi (Cache API v3 + WebGL Warmup).
 * - Dual-Resolution: `128px` theo dõi chớp mắt & đa mặt (~60fps) + `192px` trích xuất vector 128-D.
 * - Speculative Pre-Blink Capture (có khóa GPU chống đụng độ WebGL) giúp xác thực gần như tức thì sau khi nháy mắt.
 * - Dual-Signal Blink Liveness (EAR phân vị 72% + độ tương phản vùng mắt & chuyển động sống lưới 8×8).
 * - Khung tròn lớn 256px (mobile) / 288px (desktop); luôn nổi trên cùng; tắt camera triệt để khi đóng.
 */
import {
  FACE_CROP_SIZE,
  FACE_EXTRACT_INPUT_SIZE,
  FACE_SCORE_THRESHOLD,
  FACE_TRACK_INPUT_SIZE,
  analyzeFaceFrame,
  captureFaceCropSquare,
  createDualSignalBlinkTracker,
  createEyeMotionAnalyzer,
  detectFriendlyDeviceLabel,
  estimateBrightness,
  extractFaceDescriptor128,
  formatFriendlyCameraError,
  getAverageEarFromLandmarks,
  getHeadPoseFrom68Landmarks,
  isCameraSupported,
  loadFaceApi,
  normalizedEuclidean,
  stopCameraStream
} from './face-auth-client.js';

let activeModalEl = null;
let activeStream = null;
let activeRafId = 0;
let activeTimeoutId = 0;
let activeClosed = false;
let activeRunToken = 0;

const MAX_SCAN_DURATION_MS = 45_000;
const BRIGHTNESS_CHECK_SIZE = 96;
const MIN_BRIGHTNESS_LUMA = 28;

let activeVisibilityHandler = null;
let activeKeydownHandler = null;
let previousBodyOverflow = null;

function cleanupActiveFaceModal() {
  activeClosed = true;
  activeRunToken += 1;
  if (activeVisibilityHandler) {
    document.removeEventListener('visibilitychange', activeVisibilityHandler);
    window.removeEventListener('pagehide', activeVisibilityHandler);
    activeVisibilityHandler = null;
  }
  if (activeKeydownHandler) {
    document.removeEventListener('keydown', activeKeydownHandler);
    activeKeydownHandler = null;
  }
  if (activeRafId) {
    cancelAnimationFrame(activeRafId);
    activeRafId = 0;
  }
  if (activeTimeoutId) {
    clearTimeout(activeTimeoutId);
    activeTimeoutId = 0;
  }
  if (activeStream) {
    stopCameraStream(activeStream);
    activeStream = null;
  }
  if (activeModalEl && activeModalEl.parentNode) {
    activeModalEl.parentNode.removeChild(activeModalEl);
  }
  activeModalEl = null;
  if (previousBodyOverflow !== null && typeof document !== 'undefined' && document.body) {
    document.body.style.overflow = previousBodyOverflow;
    previousBodyOverflow = null;
  }
}

function createModalShell({ title, subtitle, mode }) {
  cleanupActiveFaceModal();
  activeClosed = false;

  const overlay = document.createElement('div');
  overlay.id = 'face-ai-modal-overlay';
  // Cao hơn toàn bộ modal trong hệ thống (showModal: 999999, style.css: 10000000) để không bao giờ bị che khuất
  overlay.className = 'fixed inset-0 z-[20000000] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4 overflow-y-auto';
  overlay.style.zIndex = '20000000';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'face-ai-modal-title');
  overlay.innerHTML = `
    <div class="w-full max-w-md max-h-[calc(100dvh-1.25rem)] bg-white rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden my-auto">
      <div class="px-4 sm:px-5 py-3.5 sm:py-4 bg-gradient-to-r from-emerald-600 to-teal-700 text-white flex items-center justify-between gap-3 shrink-0">
        <div class="min-w-0">
          <h3 id="face-ai-modal-title" class="text-base sm:text-lg font-black leading-tight truncate"></h3>
          <p id="face-ai-modal-subtitle" class="text-xs text-emerald-100 mt-0.5 leading-snug"></p>
        </div>
        <button type="button" id="face-ai-close-btn" class="w-9 h-9 shrink-0 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center text-white text-lg font-bold cursor-pointer" aria-label="Đóng">✕</button>
      </div>
      <div class="p-3.5 sm:p-5 space-y-3 sm:space-y-3.5 overflow-y-auto flex-1">
        <div class="relative mx-auto w-64 h-64 sm:w-72 sm:h-72 max-w-[calc(100vw-3rem)] aspect-square rounded-full overflow-hidden bg-slate-900 border-4 border-emerald-500 shadow-inner shrink-0" id="face-ai-ring">
          <video id="face-ai-video" autoplay playsinline muted class="w-full h-full object-cover scale-x-[-1]"></video>
          <div id="face-ai-mini-progress" class="hidden absolute bottom-3 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full bg-slate-950/75 text-white text-[11px] font-bold tracking-tight whitespace-nowrap pointer-events-none">Đang tải: 0%</div>
          <div id="face-ai-loader" class="absolute inset-0 bg-slate-900/80 text-white flex flex-col items-center justify-center p-4 text-center gap-2">
            <div class="w-8 h-8 border-4 border-emerald-400 border-t-transparent rounded-full animate-spin"></div>
            <p id="face-ai-loader-text" class="text-xs font-bold tabular-nums">Đang tải: 0%</p>
            <div id="face-ai-loader-bar-wrap" class="w-32 h-1.5 bg-white/20 rounded-full overflow-hidden">
              <div id="face-ai-loader-bar" class="h-full bg-emerald-400 transition-all duration-150" style="width: 0%"></div>
            </div>
          </div>
        </div>

        <div id="face-ai-status-box" class="rounded-2xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-center">
          <p id="face-ai-status-text" class="text-sm font-bold text-emerald-900">Vui lòng chờ giây lát...</p>
          <p id="face-ai-hint-text" class="text-xs text-emerald-700 mt-0.5">Đưa khuôn mặt vào chính giữa khung tròn, đủ ánh sáng.</p>
        </div>

        <div id="face-ai-progress-wrap" class="${mode === 'enroll' ? '' : 'hidden'} space-y-1.5">
          <div class="flex justify-between text-xs font-bold text-slate-600">
            <span>Tiến độ thu thập mẫu</span>
            <span id="face-ai-progress-label">0 / 3</span>
          </div>
          <div class="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
            <div id="face-ai-progress-bar" class="h-full bg-emerald-500 transition-all duration-300" style="width: 0%"></div>
          </div>
        </div>

        ${mode === 'enroll' ? `
        <label id="face-ai-consent-wrap" class="flex items-start gap-2.5 p-3 rounded-2xl bg-slate-50 border border-slate-200 cursor-pointer">
          <input type="checkbox" id="face-ai-consent-checkbox" class="mt-0.5 w-4 h-4 shrink-0 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500">
          <span class="text-xs text-slate-700 leading-relaxed">
            Tôi đồng ý lưu <strong>vector số đặc trưng khuôn mặt</strong> (không lưu ảnh mặt thô) để đăng nhập trên các thiết bị khác. Tôi có thể xóa bất kỳ lúc nào.
          </span>
        </label>
        ` : ''}

        <div id="face-ai-error-box" class="hidden rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs font-semibold text-rose-700 text-center"></div>
      </div>
      <div class="px-3.5 sm:px-5 py-3 bg-white border-t border-slate-100 flex gap-2.5 shrink-0">
        <button type="button" id="face-ai-cancel-btn" class="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-sm cursor-pointer">Hủy</button>
        ${mode === 'enroll' ? `
        <button type="button" id="face-ai-start-enroll-btn" class="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm cursor-pointer disabled:opacity-50" disabled>Bắt đầu quét</button>
        ` : `
        <button type="button" id="face-ai-retry-btn" class="hidden flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm cursor-pointer">Thử lại</button>
        `}
      </div>
    </div>
  `;

  const mountTarget = document.fullscreenElement || document.body;
  previousBodyOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  mountTarget.appendChild(overlay);
  activeModalEl = overlay;

  activeVisibilityHandler = () => {
    if (document.visibilityState === 'hidden') {
      cleanupActiveFaceModal();
    }
  };
  document.addEventListener('visibilitychange', activeVisibilityHandler);
  window.addEventListener('pagehide', activeVisibilityHandler);

  activeKeydownHandler = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      cleanupActiveFaceModal();
    }
  };
  document.addEventListener('keydown', activeKeydownHandler);

  const titleEl = overlay.querySelector('#face-ai-modal-title');
  const subtitleEl = overlay.querySelector('#face-ai-modal-subtitle');
  if (titleEl) titleEl.textContent = String(title || '');
  if (subtitleEl) subtitleEl.textContent = String(subtitle || '');

  const setStatus = (main, hint = '', tone = 'emerald') => {
    const box = overlay.querySelector('#face-ai-status-box');
    const t = overlay.querySelector('#face-ai-status-text');
    const h = overlay.querySelector('#face-ai-hint-text');
    const ring = overlay.querySelector('#face-ai-ring');
    if (t) t.textContent = main;
    if (h) h.textContent = hint;
    if (box) {
      box.className = `rounded-2xl px-3.5 py-2.5 text-center border ${
        tone === 'amber'
          ? 'bg-amber-50 border-amber-200 text-amber-900'
          : tone === 'rose'
            ? 'bg-rose-50 border-rose-200 text-rose-900'
            : 'bg-emerald-50 border-emerald-200 text-emerald-900'
      }`;
    }
    if (ring) {
      ring.className = `relative mx-auto w-64 h-64 sm:w-72 sm:h-72 max-w-[calc(100vw-3rem)] aspect-square rounded-full overflow-hidden bg-slate-900 border-4 shadow-inner shrink-0 ${
        tone === 'amber' ? 'border-amber-400' : tone === 'rose' ? 'border-rose-500' : 'border-emerald-500'
      }`;
    }
  };

  const setError = (msg) => {
    const errBox = overlay.querySelector('#face-ai-error-box');
    if (!errBox) return;
    if (!msg) {
      errBox.classList.add('hidden');
      errBox.textContent = '';
    } else {
      errBox.textContent = msg;
      errBox.classList.remove('hidden');
    }
  };

  const setLoaderVisible = (visible, text) => {
    const loader = overlay.querySelector('#face-ai-loader');
    if (!loader) return;
    loader.classList.toggle('hidden', !visible);
    if (text) {
      const p = overlay.querySelector('#face-ai-loader-text');
      if (p) p.textContent = text;
    }
    if (!visible) {
      const barWrap = overlay.querySelector('#face-ai-loader-bar-wrap');
      barWrap?.classList.add('hidden');
      const mini = overlay.querySelector('#face-ai-mini-progress');
      mini?.classList.add('hidden');
    }
  };

  const setLoaderProgress = ({ percent = 0 } = {}) => {
    const barWrap = overlay.querySelector('#face-ai-loader-bar-wrap');
    const bar = overlay.querySelector('#face-ai-loader-bar');
    const p = overlay.querySelector('#face-ai-loader-text');
    const mini = overlay.querySelector('#face-ai-mini-progress');
    const loader = overlay.querySelector('#face-ai-loader');
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    const label = `Đang tải: ${pct}%`;

    if (barWrap && bar) {
      barWrap.classList.remove('hidden');
      bar.style.width = `${pct}%`;
    }
    if (p) p.textContent = label;

    if (mini) {
      const loaderHidden = loader?.classList.contains('hidden');
      if (pct >= 100 || !loaderHidden) {
        mini.classList.add('hidden');
      } else {
        mini.textContent = label;
        mini.classList.remove('hidden');
      }
    }
  };

  return { overlay, setStatus, setError, setLoaderVisible, setLoaderProgress };
}

async function openFrontCamera(videoEl) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: 'user',
      width: { ideal: 640, min: 320 },
      height: { ideal: 480, min: 240 }
    },
    audio: false
  });
  activeStream = stream;
  // Tương thích tuyệt đối Android Chrome, Capacitor WebView & iOS Safari
  videoEl.setAttribute('playsinline', '');
  videoEl.setAttribute('webkit-playsinline', '');
  videoEl.muted = true;
  videoEl.autoplay = true;
  videoEl.srcObject = stream;

  await new Promise((resolve, reject) => {
    if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      reject(new Error('Camera phản hồi quá chậm. Vui lòng thử lại hoặc dùng mật khẩu.'));
    }, 10_000);
    const done = () => {
      if (videoEl.videoWidth > 0) {
        clearTimeout(timer);
        videoEl.onloadedmetadata = null;
        videoEl.onloadeddata = null;
        resolve();
      }
    };
    videoEl.onloadedmetadata = done;
    videoEl.onloadeddata = done;
  });

  await videoEl.play().catch(() => {});
  return stream;
}

/**
 * Mở hộp thoại ĐĂNG KÝ KHUÔN MẶT (Chỉ cần nhìn thẳng & nháy mắt 1 lần — thuần @vladmandic/face-api + Dual-Resolution)
 */
export async function openFaceEnrollModal({ getAuthToken, onSuccess }) {
  if (!isCameraSupported()) {
    throw new Error('Trình duyệt hiện tại không hỗ trợ Camera AI hoặc chưa chạy trên HTTPS.');
  }
  const token = getAuthToken();
  if (!token) {
    throw new Error('Vui lòng đăng nhập trước khi đăng ký khuôn mặt.');
  }

  const { overlay, setStatus, setError, setLoaderVisible, setLoaderProgress } = createModalShell({
    title: 'Đăng ký khuôn mặt AI',
    subtitle: 'Nhìn thẳng & nháy mắt 1 lần • Không lưu ảnh thô',
    mode: 'enroll'
  });

  const videoEl = overlay.querySelector('#face-ai-video');
  const consentCheckbox = overlay.querySelector('#face-ai-consent-checkbox');
  const startBtn = overlay.querySelector('#face-ai-start-enroll-btn');
  const closeBtn = overlay.querySelector('#face-ai-close-btn');
  const cancelBtn = overlay.querySelector('#face-ai-cancel-btn');
  const progressBar = overlay.querySelector('#face-ai-progress-bar');
  const progressLabel = overlay.querySelector('#face-ai-progress-label');

  closeBtn?.addEventListener('click', cleanupActiveFaceModal);
  cancelBtn?.addEventListener('click', cleanupActiveFaceModal);
  consentCheckbox?.addEventListener('change', () => {
    if (startBtn) startBtn.disabled = !consentCheckbox.checked;
  });

  setLoaderVisible(true, 'Đang tải: 0%');
  setStatus('Đang chuẩn bị camera & mô hình AI...', 'Chỉ tải 1 lần đầu trên thiết bị này.');

  const challengeFetchedAtMs = Date.now();
  let challengePromise = fetch('/api/face/challenge', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token
    },
    body: JSON.stringify({ purpose: 'enroll' })
  })
    .then(async (r) => ({ ok: r.ok, json: await r.json().catch(() => ({})) }))
    .catch(() => null);

  let scanning = false;

  try {
    // Khởi chạy SONG SONG: Camera trước + nạp thuần @vladmandic/face-api (~6.8 MB) kèm WebGL Warmup
    await Promise.all([
      openFrontCamera(videoEl),
      loadFaceApi({
        onProgress: (info) => {
          if (!activeClosed) setLoaderProgress(info);
        }
      })
    ]);
    if (activeClosed) return;
    setLoaderVisible(false);
    setStatus('Sẵn sàng đăng ký', 'Tích chọn đồng ý bên dưới rồi bấm "Bắt đầu quét".');
  } catch (err) {
    setLoaderVisible(false);
    setError(formatFriendlyCameraError(err));
    setStatus('Không thể khởi động camera', 'Vui lòng kiểm tra quyền Camera trên thiết bị.', 'rose');
    return;
  }

  startBtn?.addEventListener('click', async () => {
    if (!consentCheckbox?.checked || scanning || activeClosed) return;
    scanning = true;
    startBtn.disabled = true;
    consentCheckbox.disabled = true;
    setError('');
    if (progressLabel) progressLabel.textContent = '0 / 3';
    if (progressBar) progressBar.style.width = '0%';

    try {
      const challengeIsFresh = Boolean(challengePromise && Date.now() - challengeFetchedAtMs < 60_000);
      let challengePayload = challengeIsFresh ? await challengePromise : null;
      challengePromise = null;
      if (!challengePayload?.ok || !challengePayload?.json?.challenge) {
        const challengeRes = await fetch('/api/face/challenge', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + token
          },
          body: JSON.stringify({ purpose: 'enroll' })
        });
        challengePayload = { ok: challengeRes.ok, json: await challengeRes.json().catch(() => ({})) };
      }
      if (!challengePayload.ok || !challengePayload.json?.challenge) {
        throw new Error(challengePayload.json?.error || 'Không tạo được phiên đăng ký khuôn mặt.');
      }

      // Pha 1: Nhìn thẳng + nháy mắt 1 lần để thu 3 khung hình sống rõ nét (không yêu cầu xoay/lắc đầu).
      // Song song tách sẵn vector mẫu 1 trong lúc người dùng nháy mắt (Speculative Pre-Capture có khóa WebGL).
      const sampleCanvases = [
        document.createElement('canvas'),
        document.createElement('canvas'),
        document.createElement('canvas')
      ];
      let enrollExtractBusy = false;
      let preSample1Promise = null;
      let preSample1CaptureId = 0;

      await new Promise((resolve, reject) => {
        const motionAnalyzer = createEyeMotionAnalyzer();
        const blinkTracker = createDualSignalBlinkTracker();
        let capturedCount = 0;
        let lastVideoTime = -1;
        let lastProcessedMs = 0;
        let processing = false;
        let finished = false;
        let faceLostFrames = 0;
        let sample1Ear = 0.25;
        let sample2CapturedAtMs = 0;
        let sample2VideoTime = -1;

        const finish = (err) => {
          if (finished) return;
          finished = true;
          if (activeRafId) {
            cancelAnimationFrame(activeRafId);
            activeRafId = 0;
          }
          if (activeTimeoutId) {
            clearTimeout(activeTimeoutId);
            activeTimeoutId = 0;
          }
          if (err) reject(err);
          else resolve();
        };

        if (activeTimeoutId) clearTimeout(activeTimeoutId);
        activeTimeoutId = setTimeout(() => {
          finish(new Error('Quá thời gian quét khuôn mặt. Vui lòng thử lại ở nơi đủ ánh sáng.'));
        }, MAX_SCAN_DURATION_MS);

        const updateProgress = (count) => {
          capturedCount = count;
          if (progressLabel) progressLabel.textContent = `${count} / 3`;
          if (progressBar) progressBar.style.width = `${Math.round((count / 3) * 100)}%`;
        };

        const resetEnrollCapture = () => {
          blinkTracker.reset();
          motionAnalyzer.reset();
          preSample1CaptureId += 1;
          preSample1Promise = null;
          sample2CapturedAtMs = 0;
          sample2VideoTime = -1;
          updateProgress(0);
        };

        const startPreExtractSample1 = () => {
          if (preSample1Promise || enrollExtractBusy) return;
          const myId = ++preSample1CaptureId;
          enrollExtractBusy = true;
          preSample1Promise = extractFaceDescriptor128(sampleCanvases[0], {
            inputSize: FACE_EXTRACT_INPUT_SIZE,
            scoreThreshold: 0.38
          })
            .then((ext) => (myId === preSample1CaptureId ? ext : null))
            .catch(() => null)
            .finally(() => {
              enrollExtractBusy = false;
            });
        };

        setStatus('Nhìn thẳng vào camera', 'Đưa khuôn mặt vào chính giữa khung tròn, đủ ánh sáng.', 'emerald');

        const tick = async () => {
          if (finished || activeClosed) {
            finish();
            return;
          }

          // Tự đánh thức video nếu Android WebView tạm dừng autoplay
          if (videoEl.paused && videoEl.readyState >= 2) {
            videoEl.play().catch(() => {});
          }

          const nowMs = performance.now();
          if (!processing && !enrollExtractBusy && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
            // Chống kẹt Android WebView khi video.currentTime không nhích kịp từng frame
            const shouldProcessFrame =
              videoEl.currentTime !== lastVideoTime || nowMs - lastProcessedMs >= 180;

            if (shouldProcessFrame) {
              processing = true;
              lastVideoTime = videoEl.currentTime;
              lastProcessedMs = nowMs;

              try {
                const det = await analyzeFaceFrame(videoEl, {
                  withDescriptor: false,
                  inputSize: FACE_TRACK_INPUT_SIZE,
                  scoreThreshold: FACE_SCORE_THRESHOLD
                });
                if (finished || activeClosed) return;

                if (!det || det.count === 0) {
                  faceLostFrames += 1;
                  if (faceLostFrames >= 5) {
                    resetEnrollCapture();
                  }
                  setStatus('Chưa thấy rõ khuôn mặt', 'Giữ khuôn mặt chính diện trong khung tròn.', 'amber');
                } else if (det.count > 1) {
                  faceLostFrames = 0;
                  resetEnrollCapture();
                  setStatus('Chỉ để 1 khuôn mặt trong khung hình', 'Vui lòng nhờ người khác ra khỏi vùng camera.', 'amber');
                } else {
                  faceLostFrames = 0;
                  const pose = getHeadPoseFrom68Landmarks(
                    det.landmarks,
                    det.box,
                    videoEl.videoWidth,
                    videoEl.videoHeight
                  );
                  if (!pose) {
                    setStatus('Chưa thấy rõ khuôn mặt', 'Giữ mặt chính diện và đủ ánh sáng.', 'amber');
                  } else if (pose.tooFar) {
                    setStatus('Đưa mặt lại gần hơn chút', 'Giữ khuôn mặt rõ trong khung tròn.', 'amber');
                  } else if (!pose.centered) {
                    setStatus('Đưa khuôn mặt vào chính giữa khung tròn', 'Nhìn thẳng vào camera, đủ ánh sáng.', 'amber');
                  } else if (Math.abs(pose.yaw) > 0.28) {
                    setStatus('Nhìn thẳng vào camera', 'Chỉ cần nhìn thẳng, không cần xoay đầu.', 'amber');
                  } else {
                    const currentCanvas = sampleCanvases[Math.min(capturedCount, 2)];
                    if (!captureFaceCropSquare(videoEl, det.box, currentCanvas, FACE_CROP_SIZE)) {
                      // bỏ qua frame chưa sẵn sàng
                    } else if (estimateBrightness(currentCanvas, true) < MIN_BRIGHTNESS_LUMA) {
                      setStatus('Ánh sáng hơi yếu', 'Vui lòng đứng nơi sáng hơn hoặc tăng độ sáng màn hình.', 'amber');
                    } else {
                      const ear = getAverageEarFromLandmarks(det.landmarks);

                      if (capturedCount === 0) {
                        const { eyeContrast, liveMotion } = motionAnalyzer.measure(videoEl, det.box, det.landmarks);
                        const res = blinkTracker.update({ ear, eyeContrast, liveMotion, nowMs });
                        sample1Ear = ear;
                        if (res.shouldPreCapture || res.state === 'wait_blink') {
                          updateProgress(1);
                          startPreExtractSample1();
                          setStatus(
                            'Đã lấy mẫu 1/3 — Hãy NHÁY MẮT 1 lần',
                            'Nhìn thẳng và chớp mắt tự nhiên (không cần lắc đầu).',
                            'amber'
                          );
                        } else {
                          setStatus('Đang căn chỉnh khuôn mặt...', 'Nhìn thẳng vào camera trong giây lát.', 'emerald');
                        }
                      } else if (capturedCount === 1) {
                        const { eyeContrast, liveMotion } = motionAnalyzer.measure(videoEl, det.box, det.landmarks);
                        const res = blinkTracker.update({ ear, eyeContrast, liveMotion, nowMs });
                        if (res.state === 'closing') {
                          setStatus('Tốt lắm! Mở mắt ra...', 'Đang hoàn tất lấy mẫu tự động.', 'emerald');
                        } else if (res.blinked) {
                          updateProgress(2);
                          sample2CapturedAtMs = nowMs;
                          sample2VideoTime = videoEl.currentTime;
                          setStatus('Đã lấy mẫu 2/3 — Giữ nguyên giây lát...', 'Nhìn thẳng để hoàn tất mẫu cuối cùng.', 'emerald');
                        } else {
                          setStatus(
                            'Đã lấy mẫu 1/3 — Hãy NHÁY MẮT 1 lần',
                            'Nhìn thẳng và chớp mắt tự nhiên (không cần lắc đầu).',
                            'amber'
                          );
                        }
                      } else {
                        const elapsedSinceSample2 = nowMs - sample2CapturedAtMs;
                        const hasNewFrame = videoEl.currentTime !== sample2VideoTime || elapsedSinceSample2 >= 220;
                        const eyesCleanlyOpen = ear >= Math.max(0.15, sample1Ear * 0.85) || elapsedSinceSample2 >= 450;
                        if (elapsedSinceSample2 >= 140 && hasNewFrame && eyesCleanlyOpen) {
                          updateProgress(3);
                          finish();
                          return;
                        }
                      }
                    }
                  }
                }
              } catch (loopErr) {
                finish(loopErr);
                return;
              } finally {
                processing = false;
              }
            }
          }

          if (!finished && !activeClosed) {
            activeRafId = requestAnimationFrame(tick);
          }
        };

        activeRafId = requestAnimationFrame(tick);
      });

      if (activeClosed) return;

      // Pha 2: Dùng ngay vector mẫu 1 đã trích xuất sẵn khi nháy mắt + trích xuất tuần tự mẫu 2 & 3
      const capturedVectors = [];
      for (let i = 0; i < 3; i++) {
        if (activeClosed) return;
        setLoaderVisible(true, `Đang phân tích mẫu ${i + 1}/3...`);
        setStatus('Đang xử lý khuôn mặt AI...', 'Vui lòng chờ giây lát.');
        await new Promise((r) => setTimeout(r, 10));
        if (activeClosed) return;
        const onFallback = () => {
          if (!activeClosed) {
            setLoaderVisible(true, `Đang phân tích mẫu ${i + 1}/3 (tối ưu)...`);
          }
        };
        let extracted = i === 0 && preSample1Promise ? await preSample1Promise : null;
        if (activeClosed) return;
        if (!extracted) {
          extracted = await extractFaceDescriptor128(sampleCanvases[i], {
            inputSize: FACE_EXTRACT_INPUT_SIZE,
            scoreThreshold: 0.38,
            onFallback
          });
        }
        if (!extracted) {
          extracted = await extractFaceDescriptor128(sampleCanvases[i], {
            inputSize: 256,
            scoreThreshold: 0.30,
            onFallback
          });
        }
        if (!extracted) {
          throw new Error(`Mẫu ${i + 1}/3 chưa đủ rõ nét. Vui lòng giữ chắc điện thoại, đủ ánh sáng và thử lại.`);
        }
        const tooSimilarToPrev = capturedVectors.some((v) => normalizedEuclidean(v, extracted.descriptor) < 0.0005);
        const differentPerson = capturedVectors.some((v) => normalizedEuclidean(v, extracted.descriptor) > 0.50);
        if (tooSimilarToPrev) {
          throw new Error('Khung hình camera đang bị đứng hình. Vui lòng chớp mắt tự nhiên và giữ camera hoạt động bình thường rồi thử lại.');
        }
        if (differentPerson) {
          throw new Error('Khuôn mặt không đồng nhất giữa các mẫu. Vui lòng đảm bảo chỉ có bạn trong khung hình.');
        }
        capturedVectors.push(extracted.descriptor);
      }

      if (activeClosed) return;
      setLoaderVisible(true, 'Đang xác minh và lưu bảo mật...');

      const enrollRes = await fetch('/api/face/enroll', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token
        },
        body: JSON.stringify({
          challenge: challengePayload.json.challenge,
          consent: true,
          device_label: detectFriendlyDeviceLabel(),
          vectors: capturedVectors
        })
      });
      const enrollJson = await enrollRes.json().catch(() => ({}));
      if (!enrollRes.ok) {
        throw new Error(enrollJson.error || 'Không thể lưu dữ liệu khuôn mặt.');
      }

      cleanupActiveFaceModal();
      if (typeof onSuccess === 'function') onSuccess(enrollJson);
    } catch (err) {
      if (activeClosed) return;
      setLoaderVisible(false);
      setError(err?.message || 'Đăng ký khuôn mặt thất bại.');
      setStatus('Chưa hoàn tất đăng ký', 'Bạn có thể điều chỉnh ánh sáng và thử lại.', 'rose');
      if (startBtn) startBtn.disabled = false;
      if (consentCheckbox) consentCheckbox.disabled = false;
    } finally {
      scanning = false;
    }
  });
}

/**
 * Mở hộp thoại ĐĂNG NHẬP KHUÔN MẶT AI
 * (Thuần @vladmandic/face-api + Dual-Resolution + Speculative Pre-Blink Capture + Dual-Signal Blink Liveness)
 */
export async function openFaceLoginModal({ username = '', persistent = true, onSuccess }) {
  if (!isCameraSupported()) {
    throw new Error('Trình duyệt hiện tại không hỗ trợ Camera AI hoặc chưa chạy trên HTTPS.');
  }

  const trimmedUsername = String(username || '').trim();
  const modeLabel = trimmedUsername
    ? `Xác thực 1:1 cho @${trimmedUsername}`
    : 'Học sinh / Giáo viên quét trực tiếp (Admin nhập tên đăng nhập trước)';

  const { overlay, setStatus, setError, setLoaderVisible, setLoaderProgress } = createModalShell({
    title: 'Đăng nhập bằng khuôn mặt AI',
    subtitle: modeLabel,
    mode: 'login'
  });

  const videoEl = overlay.querySelector('#face-ai-video');
  const closeBtn = overlay.querySelector('#face-ai-close-btn');
  const cancelBtn = overlay.querySelector('#face-ai-cancel-btn');
  const retryBtn = overlay.querySelector('#face-ai-retry-btn');

  closeBtn?.addEventListener('click', cleanupActiveFaceModal);
  cancelBtn?.addEventListener('click', cleanupActiveFaceModal);

  const runLoginScan = async () => {
    const runToken = ++activeRunToken;
    const isStale = () => activeClosed || runToken !== activeRunToken;

    if (activeRafId) {
      cancelAnimationFrame(activeRafId);
      activeRafId = 0;
    }
    if (activeTimeoutId) {
      clearTimeout(activeTimeoutId);
      activeTimeoutId = 0;
    }

    setError('');
    retryBtn?.classList.add('hidden');
    setLoaderVisible(true, 'Đang tải: 0%');
    setStatus('Đang chuẩn bị camera...', 'Vui lòng giữ điện thoại / máy tính ổn định.');

    try {
      // Khởi chạy SONG SONG: Challenge + Camera trước + nạp thuần @vladmandic/face-api (Cache API v3 + WebGL Warmup)
      const challengePromise = fetch('/api/face/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose: 'login', username: trimmedUsername })
      }).then(async (r) => ({ ok: r.ok, json: await r.json().catch(() => ({})) }));

      const cameraPromise = activeStream ? Promise.resolve(activeStream) : openFrontCamera(videoEl);

      const modelsPromise = loadFaceApi({
        onProgress: (info) => {
          if (!isStale()) setLoaderProgress(info);
        }
      });

      const [challengeRes] = await Promise.all([
        challengePromise,
        cameraPromise,
        modelsPromise
      ]);
      if (isStale()) return;

      const challengeJson = challengeRes.json || {};
      if (!challengeRes.ok || !challengeJson.challenge) {
        throw new Error(challengeJson.error || 'Tính năng đăng nhập khuôn mặt hiện chưa sẵn sàng.');
      }

      setLoaderVisible(false);

      const canvas1 = document.createElement('canvas');
      const canvas2 = document.createElement('canvas');
      const brightCanvas = document.createElement('canvas');
      const motionAnalyzer = createEyeMotionAnalyzer();
      const blinkTracker = createDualSignalBlinkTracker();

      let done = false;
      let lastVideoTime = -1;
      let lastProcessedMs = 0;
      let processing = false;
      let extractBusy = false;
      let preBlinkPromise = null;
      let preBlinkFatalError = null;
      let preBlinkCaptureId = 0;
      let hasCanvas1 = false;
      let faceLostFrames = 0;

      if (activeTimeoutId) clearTimeout(activeTimeoutId);
      activeTimeoutId = setTimeout(() => {
        if (isStale() || done) return;
        done = true;
        setStatus('Hết thời gian chờ quét', 'Vui lòng bấm Thử lại hoặc đăng nhập bằng mật khẩu.', 'amber');
        setError('Chưa phát hiện thao tác nháy mắt trong 45 giây.');
        retryBtn?.classList.remove('hidden');
      }, MAX_SCAN_DURATION_MS);

      setStatus('Nhìn thẳng vào camera', 'Đưa khuôn mặt vào chính giữa khung tròn.', 'emerald');

      const resetBlinkFlow = () => {
        blinkTracker.reset();
        motionAnalyzer.reset();
        // Luôn vô hiệu hóa token cũ kể cả khi extractBusy đang chạy để loại bỏ triệt để kết quả cũ nếu đổi người/đa mặt
        preBlinkCaptureId += 1;
        preBlinkPromise = null;
        preBlinkFatalError = null;
        hasCanvas1 = false;
      };

      const startSpeculativePreBlink = (box) => {
        if (preBlinkPromise || extractBusy) return;
        if (!captureFaceCropSquare(videoEl, box, canvas1, FACE_CROP_SIZE)) return;
        hasCanvas1 = true;
        preBlinkFatalError = null;
        const myCaptureId = ++preBlinkCaptureId;
        extractBusy = true;
        preBlinkPromise = extractFaceDescriptor128(canvas1, {
          inputSize: FACE_EXTRACT_INPUT_SIZE,
          scoreThreshold: 0.38
        })
          .then((ext) => (myCaptureId === preBlinkCaptureId && ext ? ext : null))
          .catch((err) => {
            if (myCaptureId === preBlinkCaptureId) {
              preBlinkFatalError = err || new Error('Không thể trích xuất khuôn mặt.');
            }
            return null;
          })
          .finally(() => {
            extractBusy = false;
          });
      };

      const finishWithVectors = async () => {
        done = true;
        if (activeTimeoutId) {
          clearTimeout(activeTimeoutId);
          activeTimeoutId = 0;
        }
        setLoaderVisible(true, 'Đang xác minh khuôn mặt...');
        setStatus('Đang kiểm tra bảo mật...', 'Vui lòng giữ nguyên trong giây lát.');

        const onFallback = () => {
          if (!isStale()) {
            setLoaderVisible(true, 'Đang xác minh khuôn mặt (tối ưu)...');
          }
        };

        let ext1 = preBlinkPromise ? await preBlinkPromise : null;
        if (isStale()) return;

        if (!ext1 && preBlinkFatalError) {
          throw preBlinkFatalError;
        }

        if (!ext1 && hasCanvas1) {
          ext1 = await extractFaceDescriptor128(canvas1, {
            inputSize: FACE_EXTRACT_INPUT_SIZE,
            scoreThreshold: 0.38,
            onFallback
          });
        }
        if (!ext1 && hasCanvas1) {
          ext1 = await extractFaceDescriptor128(canvas1, {
            inputSize: 256,
            scoreThreshold: 0.30,
            onFallback
          });
        }
        if (isStale()) return;

        let ext2 = await extractFaceDescriptor128(canvas2, {
          inputSize: FACE_EXTRACT_INPUT_SIZE,
          scoreThreshold: 0.38,
          onFallback
        });
        if (!ext2) {
          ext2 = await extractFaceDescriptor128(canvas2, {
            inputSize: 256,
            scoreThreshold: 0.30,
            onFallback
          });
        }
        if (isStale()) return;

        if (!ext1 || !ext2) {
          throw new Error('Không trích xuất đủ nét khuôn mặt. Vui lòng tăng ánh sáng và thử lại.');
        }

        const loginRes = await fetch('/api/face/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            challenge: challengeJson.challenge,
            username: trimmedUsername,
            persistent: Boolean(persistent),
            vector_1: ext1.descriptor,
            vector_2: ext2.descriptor
          })
        });
        const loginJson = await loginRes.json().catch(() => ({}));
        if (isStale()) return;
        if (!loginRes.ok || !loginJson.token || !loginJson.data) {
          throw new Error(loginJson.error || 'Không nhận diện được khuôn mặt khớp.');
        }

        cleanupActiveFaceModal();
        if (typeof onSuccess === 'function') {
          await onSuccess(loginJson);
        }
      };

      const tick = async () => {
        if (isStale() || done) return;

        // Tự động đánh thức luồng video nếu Android WebView tạm dừng autoplay
        if (videoEl.paused && videoEl.readyState >= 2) {
          videoEl.play().catch(() => {});
        }

        // Không chồng lệnh WebGL khi trích xuất Pre-Blink v1 đang chạy
        if (!processing && !extractBusy && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
          const nowMs = performance.now();
          // Chống kẹt Android WebView khi video.currentTime không nhích kịp từng frame
          const shouldProcessFrame =
            videoEl.currentTime !== lastVideoTime || nowMs - lastProcessedMs >= 180;

          if (shouldProcessFrame) {
            processing = true;
            lastVideoTime = videoEl.currentTime;
            lastProcessedMs = nowMs;

            try {
              const det = await analyzeFaceFrame(videoEl, {
                withDescriptor: false,
                inputSize: FACE_TRACK_INPUT_SIZE,
                scoreThreshold: FACE_SCORE_THRESHOLD
              });
              if (isStale() || done) return;

              if (!det || det.count === 0) {
                faceLostFrames += 1;
                if (faceLostFrames >= 4) {
                  resetBlinkFlow();
                }
                setStatus('Đưa khuôn mặt vào khung tròn', 'Giữ mặt chính diện và đủ ánh sáng.', 'amber');
              } else if (det.count > 1) {
                faceLostFrames = 0;
                resetBlinkFlow();
                setStatus('Chỉ để 1 khuôn mặt trong khung hình', 'Vui lòng nhờ người khác ra khỏi vùng camera.', 'amber');
              } else {
                faceLostFrames = 0;
                const pose = getHeadPoseFrom68Landmarks(
                  det.landmarks,
                  det.box,
                  videoEl.videoWidth,
                  videoEl.videoHeight
                );

                if (pose?.tooFar) {
                  setStatus('Đưa mặt lại gần hơn chút', 'Giữ khuôn mặt rõ trong khung tròn.', 'amber');
                } else if (pose && !pose.centered) {
                  setStatus('Đưa khuôn mặt vào chính giữa khung tròn', 'Giữ mặt chính diện và đủ ánh sáng.', 'amber');
                } else if (pose && Math.abs(pose.yaw) > 0.28) {
                  setStatus('Nhìn thẳng vào camera', 'Giữ mặt chính diện để nhận diện chính xác nhất.', 'amber');
                } else if (
                  captureFaceCropSquare(videoEl, det.box, brightCanvas, BRIGHTNESS_CHECK_SIZE) &&
                  estimateBrightness(brightCanvas, true) < MIN_BRIGHTNESS_LUMA
                ) {
                  setStatus('Ánh sáng hơi yếu', 'Vui lòng đứng nơi sáng hơn rồi nháy mắt.', 'amber');
                } else {
                  const ear = getAverageEarFromLandmarks(det.landmarks);
                  const { eyeContrast, liveMotion } = motionAnalyzer.measure(videoEl, det.box, det.landmarks);
                  const res = blinkTracker.update({
                    ear,
                    eyeContrast,
                    liveMotion,
                    nowMs
                  });

                  // Speculative Pre-Blink: trích xuất sẵn vector v1 trong lúc người dùng đọc hướng dẫn nháy mắt
                  if (res.shouldPreCapture) {
                    setStatus('Hãy NHÁY MẮT 1 lần', 'Chớp mắt tự nhiên rồi mở ra để xác thực người thật.', 'amber');
                    startSpeculativePreBlink(det.box);
                  } else if (res.state === 'calibrating') {
                    setStatus('Đang căn chỉnh khuôn mặt...', 'Nhìn thẳng vào camera trong giây lát.', 'emerald');
                  } else if (res.state === 'wait_blink') {
                    if (!hasCanvas1) startSpeculativePreBlink(det.box);
                    setStatus('Hãy NHÁY MẮT 1 lần', 'Chớp mắt tự nhiên rồi mở ra để xác thực người thật.', 'amber');
                  } else if (res.state === 'closing') {
                    setStatus('Tốt lắm! Mở mắt ra...', 'Đang hoàn tất xác thực.', 'emerald');
                  } else if (res.blinked) {
                    if (captureFaceCropSquare(videoEl, det.box, canvas2, FACE_CROP_SIZE)) {
                      await finishWithVectors();
                      return;
                    }
                  }
                }
              }
            } catch (loopErr) {
              if (!isStale()) {
                done = true;
                setLoaderVisible(false);
                setError(loopErr?.message || 'Xác thực khuôn mặt thất bại.');
                setStatus('Chưa thể đăng nhập bằng khuôn mặt', 'Bạn có thể thử lại hoặc dùng mật khẩu.', 'rose');
                retryBtn?.classList.remove('hidden');
              }
              return;
            } finally {
              processing = false;
            }
          }
        }

        if (!isStale() && !done) {
          activeRafId = requestAnimationFrame(tick);
        }
      };

      activeRafId = requestAnimationFrame(tick);
    } catch (err) {
      if (isStale()) return;
      setLoaderVisible(false);
      setError(formatFriendlyCameraError(err));
      setStatus('Không thể đăng nhập bằng khuôn mặt', 'Vui lòng thử lại hoặc đăng nhập bằng mật khẩu.', 'rose');
      retryBtn?.classList.remove('hidden');
    }
  };

  retryBtn?.addEventListener('click', () => {
    void runLoginScan();
  });

  await runLoginScan();
}

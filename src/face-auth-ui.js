/**
 * Giao diện Modal Camera AI chuyên nghiệp (Đăng ký & Đăng nhập khuôn mặt) cho hệ thống KTTT.
 * - Khởi chạy SONG SONG: Camera trước + Challenge + trọn bộ MediaPipe (bộ dò chính) + face-api (định danh 128-D).
 * - Hiển thị tiến trình siêu gọn `Đang tải: XX%`; lần sau mở từ Cache API `kttt-face-models-v3` gần như tức thì.
 * - Chống kẹt trên Android Chrome / Capacitor WebView: tự retry play(), không khóa cứng theo `video.currentTime`,
 *   MediaPipe chạy độc lập để không tranh chấp GPU với ResNet-34, fallback EAR tự hiệu chuẩn nếu máy cũ không hỗ trợ WASM.
 * - Khung tròn lớn 256px (mobile) / 288px (desktop); luôn nổi trên cùng; tắt camera triệt để khi đóng.
 */
import {
  BLINK_CLOSED_MIN,
  BLINK_OPEN_MAX,
  FACE_ALIGNED_SIZE,
  FACE_CROP_SIZE,
  FACE_PROBE_SIZE,
  captureAlignedFaceFromMediaPipe,
  captureCenterCropSquare,
  computeAdaptiveEarThresholds,
  detectFaceLandmarksFast,
  detectFriendlyDeviceLabel,
  estimateBrightness,
  extractDescriptorFromAligned150,
  extractFaceDescriptor128,
  formatFriendlyCameraError,
  getAverageEarFromLandmarks,
  getBlinkScoreFromMediaPipe,
  getHeadPoseFromMediaPipe,
  isCameraSupported,
  loadFullFaceLoginModels,
  normalizedEuclidean,
  stopCameraStream
} from './face-auth-client.js';

let activeModalEl = null;
let activeStream = null;
let activeRafId = 0;
let activeTimeoutId = 0;
let activeClosed = false;
// Giữ timestamp MediaPipe đơn điệu tăng toàn cục khi dùng chung 1 instance giữa Đăng ký & Đăng nhập
let lastMediaPipeTs = 0;

const MAX_SCAN_DURATION_MS = 45_000;

let activeVisibilityHandler = null;
let activeKeydownHandler = null;
let previousBodyOverflow = null;

function cleanupActiveFaceModal() {
  activeClosed = true;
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
 * Mở hộp thoại ĐĂNG KÝ KHUÔN MẶT (3 mẫu đa góc nhìn)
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
    subtitle: 'Dùng trên mọi thiết bị có camera • Không lưu ảnh thô',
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

  let activeLandmarker = null;
  let scanning = false;

  try {
    // Khởi chạy SONG SONG: Camera trước + trọn bộ MediaPipe (bộ dò góc chính) + face-api (định danh 128-D)
    const [, modelsResult] = await Promise.all([
      openFrontCamera(videoEl),
      loadFullFaceLoginModels({
        onProgress: (info) => {
          if (!activeClosed) setLoaderProgress(info);
        }
      })
    ]);
    if (activeClosed) return;
    activeLandmarker = modelsResult?.landmarker || null;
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

    const prompts = [
      { label: 'Mẫu 1/3: Nhìn thẳng vào camera', hint: 'Giữ nguyên khuôn mặt chính giữa khung tròn.' },
      { label: 'Mẫu 2/3: Hơi xoay mặt sang trái nhẹ', hint: 'Xoay nhẹ khoảng 10–15°, vẫn nhìn rõ mặt.' },
      { label: 'Mẫu 3/3: Hơi xoay mặt sang phải nhẹ', hint: 'Xoay nhẹ về phía ngược lại, đủ ánh sáng.' }
    ];

    try {
      let challengePayload = challengePromise ? await challengePromise : null;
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

      // Tách hoàn toàn 2 pha giống hệt luồng Đăng nhập nhanh:
      // Pha 1: MediaPipe (hoặc detector nhẹ dự phòng) CHỈ chụp nhanh 3 khung hình đạt chuẩn góc & ánh sáng (<5ms/frame)
      // Pha 2: Chạy ResNet-34 TUẦN TỰ sau khi chụp xong để tuyệt đối không tranh chấp WebGL/GPU trên Android!
      const sampleCanvases = [
        document.createElement('canvas'),
        document.createElement('canvas'),
        document.createElement('canvas')
      ];
      const alignedCanvases = [
        document.createElement('canvas'),
        document.createElement('canvas'),
        document.createElement('canvas')
      ];
      const alignedReady = [false, false, false];
      const probeCanvas = document.createElement('canvas');
      let capturedCount = 0;

      await new Promise((resolve, reject) => {
        let lastVideoTime = -1;
        let lastProcessedMs = 0;
        let cooldownUntilMs = 0;
        let stepStartedAtMs = Date.now();
        let stableFrames = 0;
        let baselineYaw = 0;
        let sample2Yaw = 0;
        let processing = false;
        let finished = false;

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

        setStatus(prompts[0].label, prompts[0].hint, 'emerald');

        const commitCapturedCanvas = (yawValue) => {
          const idx = capturedCount;
          if (idx === 0) baselineYaw = yawValue;
          else if (idx === 1) sample2Yaw = yawValue;
          capturedCount += 1;
          stableFrames = 0;
          if (progressLabel) progressLabel.textContent = `${capturedCount} / 3`;
          if (progressBar) progressBar.style.width = `${Math.round((capturedCount / 3) * 100)}%`;

          if (capturedCount >= 3) {
            finish();
            return true;
          }
          setStatus(`✅ Đã ghi nhận mẫu ${capturedCount}/3`, prompts[capturedCount].label, 'emerald');
          cooldownUntilMs = performance.now() + 450;
          stepStartedAtMs = Date.now() + 450;
          return false;
        };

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
          if (!processing && nowMs >= cooldownUntilMs && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
            // Chống kẹt Android WebView khi video.currentTime không nhích kịp từng frame
            const shouldProcessFrame =
              videoEl.currentTime !== lastVideoTime || nowMs - lastProcessedMs >= 180;

            if (shouldProcessFrame) {
              processing = true;
              lastVideoTime = videoEl.currentTime;
              lastProcessedMs = nowMs;
              const idx = capturedCount;
              const stepElapsedMs = Date.now() - stepStartedAtMs;

              try {
                if (activeLandmarker) {
                  const ts = Math.max(Math.round(nowMs), lastMediaPipeTs + 1);
                  lastMediaPipeTs = ts;
                  const result = activeLandmarker.detectForVideo(videoEl, ts);
                  const pose = getHeadPoseFromMediaPipe(result);

                  if (!pose) {
                    stableFrames = 0;
                    setStatus('Chưa thấy rõ khuôn mặt', prompts[idx].hint, 'amber');
                  } else if (pose.tooFar) {
                    stableFrames = 0;
                    setStatus('Đưa mặt lại gần hơn chút', 'Giữ khuôn mặt rõ trong khung tròn.', 'amber');
                  } else if (!pose.centered) {
                    stableFrames = 0;
                    setStatus('Đưa khuôn mặt vào chính giữa khung tròn', prompts[idx].hint, 'amber');
                  } else {
                    let angleMatched = false;
                    if (idx === 0) {
                      angleMatched = Math.abs(pose.yaw) <= 0.18 || stepElapsedMs >= 1600;
                    } else if (idx === 1) {
                      // Chấp nhận xoay nhẹ sang bất kỳ bên nào để không kẹt do gương camera trước
                      angleMatched = Math.abs(pose.yaw - baselineYaw) >= 0.08 || stepElapsedMs >= 2000;
                    } else {
                      const movedFromSample2 = Math.abs(pose.yaw - sample2Yaw) >= 0.10;
                      const oppositeSide = (pose.yaw - baselineYaw) * (sample2Yaw - baselineYaw) <= 0.002;
                      angleMatched = (movedFromSample2 && oppositeSide) || stepElapsedMs >= 2000;
                    }

                    if (!angleMatched) {
                      stableFrames = 0;
                      setStatus(prompts[idx].label, prompts[idx].hint, 'emerald');
                    } else {
                      stableFrames += 1;
                      if (stableFrames >= 2) {
                        const targetCanvas = sampleCanvases[idx];
                        if (!captureCenterCropSquare(videoEl, targetCanvas, FACE_CROP_SIZE)) {
                          stableFrames = 0;
                          cooldownUntilMs = performance.now() + 140;
                        } else if (estimateBrightness(targetCanvas, true) < 28) {
                          stableFrames = 0;
                          setStatus('Ánh sáng hơi yếu', 'Vui lòng tăng độ sáng màn hình hoặc đứng nơi sáng hơn.', 'amber');
                          cooldownUntilMs = performance.now() + 240;
                        } else {
                          // Cắt sẵn ảnh dLib 150×150 từ 478 điểm MediaPipe để pha 2 bỏ qua hoàn toàn TinyFaceDetector + Landmark68
                          alignedReady[idx] = captureAlignedFaceFromMediaPipe(
                            videoEl,
                            result.faceLandmarks[0],
                            alignedCanvases[idx],
                            FACE_ALIGNED_SIZE
                          );
                          if (commitCapturedCanvas(pose.yaw)) {
                            return;
                          }
                        }
                      }
                    }
                  }
                } else {
                  // Dự phòng cho thiết bị quá cũ không khởi tạo được MediaPipe WASM (vẫn KHÔNG gọi ResNet-34 trong vòng lặp!)
                  if (captureCenterCropSquare(videoEl, probeCanvas, FACE_PROBE_SIZE)) {
                    if (estimateBrightness(probeCanvas, true) < 28) {
                      setStatus('Ánh sáng hơi yếu', 'Vui lòng tăng độ sáng màn hình hoặc đứng nơi sáng hơn.', 'amber');
                      cooldownUntilMs = performance.now() + 240;
                    } else {
                      const det = await detectFaceLandmarksFast(probeCanvas, { inputSize: 224, scoreThreshold: 0.38 });
                      if (!det) {
                        setStatus('Chưa thấy rõ khuôn mặt', prompts[idx].hint, 'amber');
                        cooldownUntilMs = performance.now() + 160;
                      } else if (captureCenterCropSquare(videoEl, sampleCanvases[idx], FACE_CROP_SIZE)) {
                        if (commitCapturedCanvas(0)) {
                          return;
                        }
                        cooldownUntilMs = performance.now() + 850;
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

      // Pha 2: Trích xuất tuần tự 3 vector 128-D (yield 1 frame để GPU xả xong MediaPipe và sơn UI ngay)
      const capturedVectors = [];
      for (let i = 0; i < 3; i++) {
        if (activeClosed) return;
        setLoaderVisible(true, `Đang phân tích mẫu ${i + 1}/3...`);
        setStatus('Đang xử lý khuôn mặt AI...', 'Vui lòng chờ giây lát.');
        await new Promise((r) => setTimeout(r, 40));
        if (activeClosed) return;
        const onFallback = () => {
          if (!activeClosed) {
            setLoaderVisible(true, `Đang phân tích mẫu ${i + 1}/3 (tối ưu)...`);
          }
        };
        let extracted = null;
        if (alignedReady[i]) {
          // Đường dẫn NHANH: chỉ chạy ResNet-34 trực tiếp trên ảnh 150×150 đã căn chỉnh dLib từ MediaPipe
          extracted = await extractDescriptorFromAligned150(alignedCanvases[i], { onFallback });
        }
        if (!extracted) {
          extracted = await extractFaceDescriptor128(sampleCanvases[i], {
            inputSize: 224,
            scoreThreshold: 0.38,
            onFallback
          });
        }
        if (!extracted) {
          // Dự phòng 1 lần với độ phân giải 320 cho góc nghiêng nhẹ
          extracted = await extractFaceDescriptor128(sampleCanvases[i], {
            inputSize: 320,
            scoreThreshold: 0.30,
            onFallback
          });
        }
        if (!extracted) {
          throw new Error(`Mẫu ${i + 1}/3 chưa đủ rõ nét. Vui lòng giữ chắc điện thoại, đủ ánh sáng và thử lại.`);
        }
        const tooSimilarToPrev = capturedVectors.some((v) => normalizedEuclidean(v, extracted.descriptor) < 0.002);
        const differentPerson = capturedVectors.some((v) => normalizedEuclidean(v, extracted.descriptor) > 0.50);
        if (tooSimilarToPrev) {
          throw new Error('Các mẫu quá giống nhau. Vui lòng xoay nhẹ đầu khi chụp mẫu 2 và mẫu 3.');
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
 * Mở hộp thoại ĐĂNG NHẬP KHUÔN MẶT AI (MediaPipe Primary + Cache API v3 + chống kẹt Android)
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
    setError('');
    retryBtn?.classList.add('hidden');
    setLoaderVisible(true, 'Đang tải: 0%');
    setStatus('Đang chuẩn bị camera...', 'Vui lòng giữ điện thoại / máy tính ổn định.');

    try {
      // Khởi chạy SONG SONG: Challenge + Camera trước + Trọn bộ MediaPipe & face-api (Cache-First v3)
      const challengePromise = fetch('/api/face/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose: 'login', username: trimmedUsername })
      }).then(async (r) => ({ ok: r.ok, json: await r.json().catch(() => ({})) }));

      const cameraPromise = activeStream ? Promise.resolve(activeStream) : openFrontCamera(videoEl);

      const modelsPromise = loadFullFaceLoginModels({
        onProgress: (info) => {
          if (!activeClosed) setLoaderProgress(info);
        }
      });

      const [challengeRes, , modelsResult] = await Promise.all([
        challengePromise,
        cameraPromise,
        modelsPromise
      ]);
      if (activeClosed) return;

      const challengeJson = challengeRes.json || {};
      if (!challengeRes.ok || !challengeJson.challenge) {
        throw new Error(challengeJson.error || 'Tính năng đăng nhập khuôn mặt hiện chưa sẵn sàng.');
      }

      const activeLandmarker = modelsResult?.landmarker || null;
      setLoaderVisible(false);

      const canvas1 = document.createElement('canvas');
      const canvas2 = document.createElement('canvas');
      const aligned1 = document.createElement('canvas');
      const aligned2 = document.createElement('canvas');
      let aligned1Ready = false;
      let aligned2Ready = false;
      const probeCanvas = document.createElement('canvas');

      let step = 'wait_open_1'; // wait_open_1 -> wait_blink -> wait_open_2 -> done
      let blinkClosedSeenAt = 0;
      let lastVideoTime = -1;
      let lastProcessedMs = 0;
      const startedAt = Date.now();
      let processing = false;
      const baselineSamples = [];
      let adaptiveEar = null;

      if (activeTimeoutId) clearTimeout(activeTimeoutId);
      activeTimeoutId = setTimeout(() => {
        if (activeClosed || step === 'done') return;
        step = 'done';
        setStatus('Hết thời gian chờ quét', 'Vui lòng bấm Thử lại hoặc đăng nhập bằng mật khẩu.', 'amber');
        setError('Chưa phát hiện thao tác nháy mắt trong 45 giây.');
        retryBtn?.classList.remove('hidden');
      }, MAX_SCAN_DURATION_MS);

      setStatus('Nhìn thẳng vào camera', 'Đưa khuôn mặt vào chính giữa khung tròn.', 'emerald');

      const finishWithVectors = async () => {
        step = 'done';
        if (activeTimeoutId) {
          clearTimeout(activeTimeoutId);
          activeTimeoutId = 0;
        }
        setLoaderVisible(true, 'Đang xác minh khuôn mặt...');
        setStatus('Đang kiểm tra bảo mật...', 'Vui lòng giữ nguyên trong giây lát.');

        // Trích xuất tuần tự 2 vector sau khi nháy mắt xong để tuyệt đối không tranh chấp GPU
        await new Promise((r) => setTimeout(r, 40));
        if (activeClosed) return;
        const onFallback = () => {
          if (!activeClosed) {
            setLoaderVisible(true, 'Đang xác minh khuôn mặt (tối ưu)...');
          }
        };
        const ext1 = aligned1Ready
          ? await extractDescriptorFromAligned150(aligned1, { onFallback })
          : await extractFaceDescriptor128(canvas1, { inputSize: 224, scoreThreshold: 0.38, onFallback });
        const ext2 = aligned2Ready
          ? await extractDescriptorFromAligned150(aligned2, { onFallback })
          : await extractFaceDescriptor128(canvas2, { inputSize: 224, scoreThreshold: 0.38, onFallback });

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
        if (!loginRes.ok || !loginJson.token || !loginJson.data) {
          throw new Error(loginJson.error || 'Không nhận diện được khuôn mặt khớp.');
        }

        cleanupActiveFaceModal();
        if (typeof onSuccess === 'function') {
          await onSuccess(loginJson);
        }
      };

      const tick = async () => {
        if (activeClosed || step === 'done') return;

        // Tự động đánh thức luồng video nếu Android WebView tạm dừng autoplay
        if (videoEl.paused && videoEl.readyState >= 2) {
          videoEl.play().catch(() => {});
        }

        if (!processing && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
          processing = true;
          try {
            const nowMs = performance.now();
            // Chống kẹt Android WebView khi video.currentTime không nhích kịp từng frame
            const shouldProcessFrame =
              videoEl.currentTime !== lastVideoTime || nowMs - lastProcessedMs >= 180;

            if (shouldProcessFrame) {
              lastVideoTime = videoEl.currentTime;
              lastProcessedMs = nowMs;

              if (activeLandmarker) {
                const ts = Math.max(Math.round(nowMs), lastMediaPipeTs + 1);
                lastMediaPipeTs = ts;
                const result = activeLandmarker.detectForVideo(videoEl, ts);
                const hasFace = Boolean(result?.faceLandmarks?.length > 0);
                if (!hasFace) {
                  setStatus('Đưa khuôn mặt vào khung tròn', 'Giữ mặt chính diện và đủ ánh sáng.', 'amber');
                } else {
                  const blink = getBlinkScoreFromMediaPipe(result);
                  if (step === 'wait_open_1') {
                    if (blink >= BLINK_OPEN_MAX) {
                      setStatus('Hãy mở mắt tự nhiên nhìn thẳng', 'Giữ mặt rõ trong khung tròn.', 'amber');
                    } else if (Date.now() - startedAt > 150) {
                      if (captureCenterCropSquare(videoEl, canvas1, FACE_CROP_SIZE)) {
                        if (estimateBrightness(canvas1, true) < 28) {
                          setStatus('Ánh sáng hơi yếu', 'Vui lòng đứng nơi sáng hơn rồi nháy mắt.', 'amber');
                        } else {
                          aligned1Ready = captureAlignedFaceFromMediaPipe(
                            videoEl,
                            result.faceLandmarks[0],
                            aligned1,
                            FACE_ALIGNED_SIZE
                          );
                          step = 'wait_blink';
                          setStatus('Hãy NHÁY MẮT 1 lần', 'Chớp mắt tự nhiên rồi mở ra để xác thực người thật.', 'amber');
                        }
                      }
                    }
                  } else if (step === 'wait_blink' && blink >= BLINK_CLOSED_MIN) {
                    blinkClosedSeenAt = Date.now();
                    step = 'wait_open_2';
                    setStatus('Tốt lắm! Mở mắt ra...', 'Đang hoàn tất xác thực.', 'emerald');
                  } else if (step === 'wait_open_2' && blink < BLINK_OPEN_MAX && Date.now() - blinkClosedSeenAt >= 60) {
                    if (captureCenterCropSquare(videoEl, canvas2, FACE_CROP_SIZE)) {
                      aligned2Ready = captureAlignedFaceFromMediaPipe(
                        videoEl,
                        result.faceLandmarks[0],
                        aligned2,
                        FACE_ALIGNED_SIZE
                      );
                      await finishWithVectors();
                      return;
                    }
                  }
                }
              } else {
                // Dự phòng khi thiết bị quá cũ không khởi tạo được MediaPipe WASM
                if (captureCenterCropSquare(videoEl, probeCanvas, FACE_PROBE_SIZE)) {
                  const det = await detectFaceLandmarksFast(probeCanvas, { inputSize: 224, scoreThreshold: 0.38 });
                  if (!det) {
                    setStatus('Đưa khuôn mặt vào khung tròn', 'Giữ mặt chính diện và đủ ánh sáng.', 'amber');
                  } else {
                    const ear = getAverageEarFromLandmarks(det.landmarks);
                    if (step === 'wait_open_1') {
                      if (estimateBrightness(probeCanvas, true) < 28) {
                        setStatus('Ánh sáng hơi yếu', 'Vui lòng đứng nơi sáng hơn rồi nhìn thẳng.', 'amber');
                      } else {
                        if (ear >= 0.14 && ear <= 0.45) {
                          baselineSamples.push(ear);
                        }
                        if (baselineSamples.length >= 3 && Date.now() - startedAt > 150) {
                          const sorted = [...baselineSamples].sort((a, b) => a - b);
                          adaptiveEar = computeAdaptiveEarThresholds(sorted[Math.floor(sorted.length / 2)]);
                          captureCenterCropSquare(videoEl, canvas1, FACE_CROP_SIZE);
                          step = 'wait_blink';
                          setStatus('Hãy NHÁY MẮT 1 lần', 'Chớp mắt tự nhiên rồi mở ra để xác thực người thật.', 'amber');
                        } else {
                          setStatus('Đang căn chỉnh khuôn mặt...', 'Giữ yên 1 giây trong khung tròn.', 'emerald');
                        }
                      }
                    } else if (step === 'wait_blink' && adaptiveEar) {
                      if (ear <= adaptiveEar.closedMax) {
                        blinkClosedSeenAt = Date.now();
                        step = 'wait_open_2';
                        setStatus('Tốt lắm! Mở mắt ra...', 'Đang hoàn tất xác thực.', 'emerald');
                      }
                    } else if (step === 'wait_open_2' && adaptiveEar) {
                      if (ear >= adaptiveEar.openMin && Date.now() - blinkClosedSeenAt >= 60) {
                        if (captureCenterCropSquare(videoEl, canvas2, FACE_CROP_SIZE)) {
                          await finishWithVectors();
                          return;
                        }
                      }
                    }
                  }
                }
              }
            }
          } catch (loopErr) {
            if (!activeClosed) {
              step = 'done';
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
        if (!activeClosed && step !== 'done') {
          activeRafId = requestAnimationFrame(tick);
        }
      };

      activeRafId = requestAnimationFrame(tick);
    } catch (err) {
      if (activeClosed) return;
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

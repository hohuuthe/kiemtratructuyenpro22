/**
 * Giao diện Modal Camera AI siêu tốc (Đăng ký & Đăng nhập khuôn mặt) cho hệ thống KTTT.
 * - Mở camera, tạo challenge và tải mô hình AI song song (không nối tiếp waterfall).
 * - Hiển thị tiến độ % tải thực tế ở lần đầu; các lần sau đọc từ Cache API <150ms.
 * - Mở nhận diện ngay khi tầng nhẹ (0.43 MB gzip) sẵn sàng; trích trước vector_1 trong lúc người dùng nháy mắt.
 * - MediaPipe (17 MB) KHÔNG chặn khởi động — chỉ nạp nếu đã có sẵn trong cache hoặc khi người dùng đeo kính bấm bật.
 * - Tương thích iOS Safari (playsinline muted autoplay), Android Chrome/WebView & PC; luôn tắt camera khi đóng.
 */
import {
  BLINK_CLOSED_MIN,
  BLINK_OPEN_MAX,
  EAR_CLOSED_MAX,
  EAR_OPEN_MIN,
  FACE_CROP_SIZE,
  FACE_PROBE_SIZE,
  captureCenterCropSquare,
  detectFaceLandmarksFast,
  detectFriendlyDeviceLabel,
  estimateBrightness,
  extractFaceDescriptor128,
  formatFriendlyCameraError,
  getAverageEarFromLandmarks,
  getBlinkScoreFromMediaPipe,
  isCameraSupported,
  isFaceRecognitionReady,
  isMediaPipeCached,
  isMediaPipeLoading,
  loadFaceApi,
  loadFaceDetectorFast,
  loadMediaPipeLandmarker,
  normalizedEuclidean,
  stopCameraStream
} from './face-auth-client.js';

let activeModalEl = null;
let activeStream = null;
let activeRafId = 0;
let activeTimeoutId = 0;
let activeBoostTimerId = 0;
let activeClosed = false;

const MAX_SCAN_DURATION_MS = 45_000;
const MEDIAPIPE_OFFER_DELAY_MS = 5_000;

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
  if (activeBoostTimerId) {
    clearTimeout(activeBoostTimerId);
    activeBoostTimerId = 0;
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
          ${mode === 'login' ? `
          <button type="button" id="face-ai-boost-btn" class="hidden mt-2 text-xs font-bold text-indigo-700 hover:text-indigo-900 underline cursor-pointer">
            Đeo kính / khó nháy mắt? Bật cảm biến mắt nâng cao
          </button>
          ` : ''}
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
      width: { ideal: 960, min: 480 },
      height: { ideal: 720, min: 360 }
    },
    audio: false
  });
  activeStream = stream;
  videoEl.srcObject = stream;
  await new Promise((resolve, reject) => {
    if (videoEl.readyState >= 2) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      reject(new Error('Camera phản hồi quá chậm. Vui lòng thử lại hoặc dùng mật khẩu.'));
    }, 10_000);
    videoEl.onloadedmetadata = () => {
      clearTimeout(timer);
      resolve();
    };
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

  try {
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
    if (!consentCheckbox?.checked) return;
    startBtn.disabled = true;
    consentCheckbox.disabled = true;
    setError('');

    const prompts = [
      { label: 'Mẫu 1/3: Nhìn thẳng vào camera', hint: 'Giữ nguyên khuôn mặt trong khung tròn.' },
      { label: 'Mẫu 2/3: Hơi xoay mặt sang trái nhẹ', hint: 'Xoay nhẹ khoảng 10–15°, vẫn nhìn rõ mặt.' },
      { label: 'Mẫu 3/3: Hơi xoay mặt sang phải nhẹ', hint: 'Giữ ánh sáng rõ và không che mặt.' }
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

      const workCanvas = document.createElement('canvas');
      const capturedVectors = [];

      const deadline = Date.now() + MAX_SCAN_DURATION_MS;
      while (capturedVectors.length < 3 && !activeClosed) {
        if (Date.now() > deadline) {
          throw new Error('Quá thời gian quét khuôn mặt. Vui lòng thử lại ở nơi đủ ánh sáng.');
        }

        const idx = capturedVectors.length;
        setStatus(prompts[idx].label, prompts[idx].hint, 'emerald');

        if (!captureCenterCropSquare(videoEl, workCanvas, FACE_CROP_SIZE)) {
          await new Promise((r) => setTimeout(r, 120));
          continue;
        }
        const brightness = estimateBrightness(workCanvas);
        if (brightness < 40) {
          setStatus('Ánh sáng hơi yếu', 'Vui lòng tăng độ sáng màn hình hoặc đứng nơi sáng hơn.', 'amber');
          await new Promise((r) => setTimeout(r, 220));
          continue;
        }

        const extracted = await extractFaceDescriptor128(workCanvas, { inputSize: 224, scoreThreshold: 0.5 });
        if (!extracted) {
          setStatus('Chưa thấy rõ khuôn mặt', prompts[idx].hint, 'amber');
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }

        // Kiểm tra mẫu mới khác nhẹ mẫu cũ (chống ảnh tĩnh) nhưng cùng 1 người
        const tooSimilarToPrev = capturedVectors.some((v) => normalizedEuclidean(v, extracted.descriptor) < 0.002);
        const differentPerson = capturedVectors.some((v) => normalizedEuclidean(v, extracted.descriptor) > 0.50);
        if (tooSimilarToPrev) {
          setStatus('Hãy xoay nhẹ đầu hoặc đổi góc chút xíu', prompts[idx].hint, 'amber');
          await new Promise((r) => setTimeout(r, 260));
          continue;
        }
        if (differentPerson) {
          setStatus('Khuôn mặt không đồng nhất', 'Vui lòng đảm bảo chỉ có bạn trong khung hình.', 'rose');
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }

        capturedVectors.push(extracted.descriptor);
        if (progressLabel) progressLabel.textContent = `${capturedVectors.length} / 3`;
        if (progressBar) progressBar.style.width = `${Math.round((capturedVectors.length / 3) * 100)}%`;

        if (capturedVectors.length < 3) {
          setStatus(`✅ Đã ghi nhận mẫu ${capturedVectors.length}/3`, 'Chuẩn bị góc tiếp theo...', 'emerald');
          await new Promise((r) => setTimeout(r, 420));
        }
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
    }
  });
}

/**
 * Mở hộp thoại ĐĂNG NHẬP KHUÔN MẶT AI siêu tốc:
 * - Khởi chạy song song: Challenge + Camera + Detector nhẹ (0.43 MB gzip).
 * - Không bao giờ chặn chờ MediaPipe (17 MB).
 * - Tự trích trước `vector_1` trong lúc người dùng đang nháy mắt để xác thực gần như tức thì.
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
  const boostBtn = overlay.querySelector('#face-ai-boost-btn');

  closeBtn?.addEventListener('click', cleanupActiveFaceModal);
  cancelBtn?.addEventListener('click', cleanupActiveFaceModal);

  let activeLandmarker = null;
  let boostClicked = false;

  const activateMediaPipeBoost = async (silent = false) => {
    if (activeLandmarker || isMediaPipeLoading() || activeClosed) return;
    if (!silent && boostBtn) {
      boostBtn.disabled = true;
      boostBtn.textContent = 'Đang bật cảm biến mắt nâng cao...';
    }
    const loaded = await loadMediaPipeLandmarker();
    if (activeClosed) return;
    if (loaded) {
      activeLandmarker = loaded;
      boostBtn?.classList.add('hidden');
      if (!silent) {
        setStatus('Đã bật cảm biến mắt nâng cao', 'Hãy nháy mắt tự nhiên 1 lần để đăng nhập.', 'emerald');
      }
    } else if (!silent && boostBtn) {
      boostBtn.disabled = false;
      boostBtn.textContent = 'Không bật được cảm biến nâng cao — tiếp tục quét';
    }
  };

  boostBtn?.addEventListener('click', () => {
    boostClicked = true;
    void activateMediaPipeBoost(false);
  });

  const runLoginScan = async () => {
    setError('');
    retryBtn?.classList.add('hidden');
    boostBtn?.classList.add('hidden');
    if (activeBoostTimerId) {
      clearTimeout(activeBoostTimerId);
      activeBoostTimerId = 0;
    }
    setLoaderVisible(true, 'Đang tải: 0%');
    setStatus('Đang chuẩn bị camera...', 'Vui lòng giữ điện thoại / máy tính ổn định.');

    try {
      // Khởi chạy SONG SONG cả 3 tác vụ để triệt tiêu độ trễ nối tiếp
      const challengePromise = fetch('/api/face/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose: 'login', username: trimmedUsername })
      }).then(async (r) => ({ ok: r.ok, json: await r.json().catch(() => ({})) }));

      const cameraPromise = activeStream ? Promise.resolve(activeStream) : openFrontCamera(videoEl);

      // Tải nền toàn bộ model (detector + ResNet-34); chờ tầng nhẹ (0.43 MB) xong là mở camera quét ngay
      const fullModelPromise = loadFaceApi({
        onProgress: (info) => {
          if (!activeClosed) setLoaderProgress(info);
        }
      });
      fullModelPromise.catch(() => {});

      const detectorPromise = loadFaceDetectorFast();

      const [challengeRes] = await Promise.all([challengePromise, cameraPromise, detectorPromise]);
      if (activeClosed) return;

      const challengeJson = challengeRes.json || {};
      if (!challengeRes.ok || !challengeJson.challenge) {
        throw new Error(challengeJson.error || 'Tính năng đăng nhập khuôn mặt hiện chưa sẵn sàng.');
      }

      // Nếu thiết bị đã cache sẵn MediaPipe thì gắn âm thầm (0 tốn băng thông)
      void isMediaPipeCached().then((cached) => {
        if (cached && !activeClosed && !activeLandmarker) {
          void activateMediaPipeBoost(true);
        }
      });

      setLoaderVisible(false);
      if (!isFaceRecognitionReady()) {
        const mini = overlay.querySelector('#face-ai-mini-progress');
        const currentLabel = overlay.querySelector('#face-ai-loader-text')?.textContent || 'Đang tải: 0%';
        if (mini) {
          mini.textContent = currentLabel;
          mini.classList.remove('hidden');
        }
      }

      const canvas1 = document.createElement('canvas');
      const canvas2 = document.createElement('canvas');
      const probeCanvas = document.createElement('canvas');

      let step = 'wait_open_1'; // wait_open_1 -> wait_blink -> wait_open_2 -> done
      let blinkClosedSeenAt = 0;
      let lastVideoTime = -1;
      let lastMediaPipeTs = 0;
      const startedAt = Date.now();
      let processing = false;
      let pendingExt1Promise = null;
      let preExtractScheduled = false;

      if (activeTimeoutId) clearTimeout(activeTimeoutId);
      activeTimeoutId = setTimeout(() => {
        if (activeClosed || step === 'done') return;
        step = 'done';
        boostBtn?.classList.add('hidden');
        setStatus('Hết thời gian chờ quét', 'Vui lòng bấm Thử lại hoặc đăng nhập bằng mật khẩu.', 'amber');
        setError('Chưa phát hiện thao tác nháy mắt trong 45 giây.');
        retryBtn?.classList.remove('hidden');
      }, MAX_SCAN_DURATION_MS);

      activeBoostTimerId = setTimeout(() => {
        if (activeClosed || step === 'done' || activeLandmarker || boostClicked) return;
        boostBtn?.classList.remove('hidden');
      }, MEDIAPIPE_OFFER_DELAY_MS);

      setStatus('Nhìn thẳng vào camera', 'Giữ mắt mở bình thường trong khung tròn.', 'emerald');

      const schedulePreExtract1 = () => {
        if (preExtractScheduled || activeClosed) return;
        preExtractScheduled = true;
        pendingExt1Promise = fullModelPromise
          .then(() => {
            if (activeClosed) return null;
            return extractFaceDescriptor128(canvas1, { inputSize: 224, scoreThreshold: 0.45 });
          })
          .catch(() => null);
      };

      const finishWithVectors = async () => {
        step = 'done';
        boostBtn?.classList.add('hidden');
        if (activeTimeoutId) {
          clearTimeout(activeTimeoutId);
          activeTimeoutId = 0;
        }
        if (activeBoostTimerId) {
          clearTimeout(activeBoostTimerId);
          activeBoostTimerId = 0;
        }
        setLoaderVisible(true, 'Đang xác minh khuôn mặt...');
        setStatus('Đang kiểm tra bảo mật...', 'Vui lòng giữ nguyên trong giây lát.');

        await fullModelPromise;

        // Tái sử dụng vector_1 đã trích trước trong lúc người dùng nháy mắt -> cắt đôi thời gian chờ!
        const ext1 =
          (pendingExt1Promise ? await pendingExt1Promise : null) ||
          (await extractFaceDescriptor128(canvas1, { inputSize: 224, scoreThreshold: 0.45 }));
        const ext2 = await extractFaceDescriptor128(canvas2, { inputSize: 224, scoreThreshold: 0.45 });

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
        if (!processing && videoEl.readyState >= 2) {
          processing = true;
          try {
            const nowMs = performance.now();
            if (videoEl.currentTime !== lastVideoTime) {
              lastVideoTime = videoEl.currentTime;

              if (activeLandmarker) {
                const ts = Math.max(nowMs, lastMediaPipeTs + 1);
                lastMediaPipeTs = ts;
                const result = activeLandmarker.detectForVideo(videoEl, ts);
                const hasFace = Boolean(result?.faceLandmarks?.length > 0);
                if (!hasFace) {
                  setStatus('Đưa khuôn mặt vào khung tròn', 'Giữ mặt chính diện và đủ ánh sáng.', 'amber');
                } else {
                  const blink = getBlinkScoreFromMediaPipe(result);
                  if (step === 'wait_open_1' && blink < BLINK_OPEN_MAX && Date.now() - startedAt > 250) {
                    if (captureCenterCropSquare(videoEl, canvas1, FACE_CROP_SIZE)) {
                      if (estimateBrightness(canvas1) < 38) {
                        setStatus('Ánh sáng hơi yếu', 'Vui lòng đứng nơi sáng hơn rồi nháy mắt.', 'amber');
                      } else {
                        step = 'wait_blink';
                        setStatus('Hãy NHÁY MẮT 1 lần 😉', 'Chớp mắt tự nhiên rồi mở ra để xác thực người thật.', 'amber');
                        schedulePreExtract1();
                      }
                    }
                  } else if (step === 'wait_blink' && blink >= BLINK_CLOSED_MIN) {
                    blinkClosedSeenAt = Date.now();
                    step = 'wait_open_2';
                    setStatus('Tốt lắm! Mở mắt ra...', 'Đang hoàn tất xác thực.', 'emerald');
                  } else if (step === 'wait_open_2' && blink < BLINK_OPEN_MAX && Date.now() - blinkClosedSeenAt > 100) {
                    if (captureCenterCropSquare(videoEl, canvas2, FACE_CROP_SIZE)) {
                      await finishWithVectors();
                      return;
                    }
                  }
                }
              } else {
                // Luồng mặc định siêu nhanh: chỉ chạy TinyFaceDetector + Landmark68 (~0.43 MB gzip, không chạy ResNet-34 mỗi frame)
                if (captureCenterCropSquare(videoEl, probeCanvas, FACE_PROBE_SIZE)) {
                  const det = await detectFaceLandmarksFast(probeCanvas, { inputSize: 160, scoreThreshold: 0.45 });
                  if (!det) {
                    setStatus('Đưa khuôn mặt vào khung tròn', 'Chưa nhận thấy rõ khuôn mặt.', 'amber');
                  } else {
                    const ear = getAverageEarFromLandmarks(det.landmarks);
                    if (step === 'wait_open_1' && ear > EAR_OPEN_MIN && Date.now() - startedAt > 250) {
                      if (captureCenterCropSquare(videoEl, canvas1, FACE_CROP_SIZE)) {
                        if (estimateBrightness(canvas1) < 38) {
                          setStatus('Ánh sáng hơi yếu', 'Vui lòng đứng nơi sáng hơn rồi nháy mắt.', 'amber');
                        } else {
                          step = 'wait_blink';
                          setStatus('Hãy NHÁY MẮT 1 lần 😉', 'Chớp mắt tự nhiên rồi mở ra để xác thực người thật.', 'amber');
                          schedulePreExtract1();
                        }
                      }
                    } else if (step === 'wait_blink' && ear < EAR_CLOSED_MAX) {
                      blinkClosedSeenAt = Date.now();
                      step = 'wait_open_2';
                      setStatus('Tốt lắm! Mở mắt ra...', 'Đang hoàn tất xác thực.', 'emerald');
                    } else if (step === 'wait_open_2' && ear > EAR_OPEN_MIN && Date.now() - blinkClosedSeenAt > 100) {
                      if (captureCenterCropSquare(videoEl, canvas2, FACE_CROP_SIZE)) {
                        await finishWithVectors();
                        return;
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
              boostBtn?.classList.add('hidden');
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
      boostBtn?.classList.add('hidden');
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

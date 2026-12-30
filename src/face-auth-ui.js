/**
 * Giao diện Modal Camera AI tốc độ cao (Đăng ký & Đăng nhập khuôn mặt) cho hệ thống KTTT.
 * - Thuần @vladmandic/face-api (~6.4 MiB với TinyLandmark68), không dùng MediaPipe.
 * - Khởi chạy SONG SONG: Camera trước + Challenge (hoặc dùng challenge đã prefetch) + loadFaceApi (Cache API v3 + WebGL Warmup).
 * - Tracking `160px` + Direct `150×150` GPU ROI Blit (bỏ dò mặt lần 2) + Composite `96×48` Sampler (1 lần GPU readback/frame).
 * - Đăng nhập 2 tầng:
 *   • Tầng 1 Instant Passive Fast-Pass (0-blink) khi ánh sáng & khung hình sắc nét đạt chuẩn siêu chặt.
 *   • Tầng 2 Blink Fallback tự động (`HTTP 428` kèm `nextChallenge` 0-RTT, không trừ lượt thử sai) nếu ánh sáng biên/ngược sáng/nghi ảnh phẳng.
 * - Đăng ký: nhìn thẳng & nháy mắt 1 lần (không yêu cầu xoay/lắc đầu) + lấy mẫu theo điểm chất lượng sắc nét.
 * - Khung tròn lớn 256px (mobile) / 288px (desktop); luôn nổi trên cùng; tắt camera triệt để khi đóng.
 */
import {
  FACE_CROP_SIZE,
  FACE_DESCRIPTOR_ROI_SIZE,
  FACE_EXTRACT_INPUT_SIZE,
  FACE_SCORE_THRESHOLD,
  FACE_TRACK_INPUT_SIZE,
  analyzeFaceFrame,
  blitAlignedBoxToSquareCanvas,
  captureFaceCropSquare,
  createCompositeFaceSampler,
  createDualSignalBlinkTracker,
  createEyeMotionAnalyzer,
  detectFriendlyDeviceLabel,
  estimateBrightness,
  extractDescriptorFromAlignedBox,
  extractDescriptorWithFullLandmarks,
  extractFaceDescriptor128,
  formatFriendlyCameraError,
  getAverageEarFromLandmarks,
  getHeadPoseFrom68Landmarks,
  isCameraSupported,
  isFullLandmark68Ready,
  loadFaceApi,
  loadFullLandmark68Model,
  normalizedEuclidean,
  scoreFaceFrameQuality,
  stopCameraStream
} from './face-auth-client.js';

let activeModalEl = null;
let activeStream = null;
let activeRafId = 0;
let activeTimeoutId = 0;
let activeClosed = false;
let activeRunToken = 0;

const MAX_SCAN_DURATION_MS = 45_000;
const MIN_BRIGHTNESS_LUMA = 28;
const PASSIVE_WINDOW_MAX_MS = 2_200;
const PASSIVE_MIN_SPAN_MS = 105;
const PASSIVE_TARGET_SPAN_MS = 180;
const PASSIVE_MIN_PROBE_GAP_MS = 55;
const CHALLENGE_PREFETCH_TTL_MS = 60_000;
const ENROLL_TARGET_SAMPLES = 5;
const ENROLL_PASSIVE_WINDOW_MAX_MS = 3_200;
const ENROLL_PASSIVE_MIN_SPAN_MS = 450;
const ENROLL_PASSIVE_MIN_PROBE_GAP_MS = 115;
const ENROLL_PASSIVE_MIN_MOTION = 0.22;
const ENROLL_PASSIVE_MIN_LUMA_STD = 9.0;
const ENROLL_PASSIVE_MAX_CLIPPED = 0.20;
const ENROLL_PASSIVE_MAX_YAW = 0.24;
const ENROLL_PASSIVE_MAX_ROLL = 0.18;
const ENROLL_MAX_ROLL = 0.24;
const ENROLL_PASSIVE_MIN_SHARPNESS = 3.5;
const ENROLL_PASSIVE_MIN_SCORE = 0.52;
const ENROLL_MAX_PASSIVE_OUTLIER_STREAK = 3;

let prefetchedLoginChallenge = null; // { username, fetchedAtMs, promise }
let prefetchedEnrollChallenge = null; // { token, fetchedAtMs, promise }
let activeVisibilityHandler = null;
let activeKeydownHandler = null;
let previousBodyOverflow = null;

/**
 * Chủ động tải trước challenge đăng nhập khi người dùng mở tab khuôn mặt để giảm 1 RTT.
 */
export function prefetchFaceLoginChallenge(username = '') {
  if (typeof fetch !== 'function') return;
  const trimmed = String(username || '').trim();
  const now = Date.now();
  if (
    prefetchedLoginChallenge &&
    prefetchedLoginChallenge.username === trimmed &&
    now - prefetchedLoginChallenge.fetchedAtMs < CHALLENGE_PREFETCH_TTL_MS
  ) {
    return;
  }
  const promise = fetch('/api/face/challenge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ purpose: 'login', username: trimmed })
  })
    .then(async (r) => ({ ok: r.ok, json: await r.json().catch(() => ({})) }))
    .catch(() => null);
  prefetchedLoginChallenge = { username: trimmed, fetchedAtMs: now, promise };
}

function consumePrefetchedLoginChallenge(username = '') {
  const trimmed = String(username || '').trim();
  if (!prefetchedLoginChallenge) return null;
  const entry = prefetchedLoginChallenge;
  prefetchedLoginChallenge = null;
  if (
    entry.username === trimmed &&
    Date.now() - entry.fetchedAtMs < CHALLENGE_PREFETCH_TTL_MS
  ) {
    return entry.promise;
  }
  return null;
}

/**
 * Chủ động tải trước challenge đăng ký khi người dùng chưa đăng ký mở mục Tài khoản để giảm 1 RTT.
 */
export function prefetchFaceEnrollChallenge(token = '') {
  if (typeof fetch !== 'function') return;
  const trimmed = String(token || '').trim();
  if (!trimmed) return;
  const now = Date.now();
  if (
    prefetchedEnrollChallenge &&
    prefetchedEnrollChallenge.token === trimmed &&
    now - prefetchedEnrollChallenge.fetchedAtMs < CHALLENGE_PREFETCH_TTL_MS
  ) {
    return;
  }
  const promise = fetch('/api/face/challenge', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + trimmed
    },
    body: JSON.stringify({ purpose: 'enroll' })
  })
    .then(async (r) => ({ ok: r.ok, json: await r.json().catch(() => ({})) }))
    .catch(() => null);
  prefetchedEnrollChallenge = { token: trimmed, fetchedAtMs: now, promise };
}

function consumePrefetchedEnrollChallenge(token = '') {
  const trimmed = String(token || '').trim();
  if (!prefetchedEnrollChallenge) return null;
  const entry = prefetchedEnrollChallenge;
  prefetchedEnrollChallenge = null;
  if (
    trimmed &&
    entry.token === trimmed &&
    Date.now() - entry.fetchedAtMs < CHALLENGE_PREFETCH_TTL_MS
  ) {
    return { promise: entry.promise, fetchedAtMs: entry.fetchedAtMs };
  }
  return null;
}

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
            <span id="face-ai-progress-label">0 / ${ENROLL_TARGET_SAMPLES}</span>
          </div>
          <div class="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
            <div id="face-ai-progress-bar" class="h-full bg-emerald-500 transition-all duration-300" style="width: 0%"></div>
          </div>
        </div>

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

async function openFrontCamera(videoEl, expectedRunToken) {
  const isCancelled = () =>
    activeClosed || (expectedRunToken !== undefined && expectedRunToken !== activeRunToken);
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: 'user',
      width: { ideal: 640, min: 320 },
      height: { ideal: 480, min: 240 }
    },
    audio: false
  });
  if (isCancelled()) {
    stopCameraStream(stream);
    throw new Error('Đã hủy mở camera.');
  }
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

  if (isCancelled()) {
    stopCameraStream(stream);
    if (activeStream === stream) activeStream = null;
    throw new Error('Đã hủy mở camera.');
  }

  await videoEl.play().catch(() => {});
  return stream;
}

function avgArray(values) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

function maxArray(values) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  let m = -Infinity;
  for (let i = 0; i < values.length; i++) {
    if (values[i] > m) m = values[i];
  }
  return Number.isFinite(m) ? m : 0;
}

/**
 * Mở hộp thoại ĐĂNG KÝ KHUÔN MẶT
 * - Dùng chung nền tảng tốc độ cao của đăng nhập (Direct 150×150 ROI Blit + Composite 96×48 Sampler + Prefetch Challenge).
 * - Tầng 1 Instant Passive Fast-Pass: trích xuất trực tiếp 5 mẫu siêu nét song song ngay khi nhìn thẳng (0s chờ pha 2, không bắt nháy mắt)
 *   khi ánh sáng, độ nét, độ tương phản 3D và vi chuyển động tự nhiên đạt chuẩn siêu chặt.
 * - Tầng 2 Blink Fallback tự động: giữ nguyên camera & mẫu đã lấy nếu điều kiện ánh sáng biên/nghi ảnh phẳng, chuyển mượt sang nháy mắt 1 lần
 *   (kèm trích xuất nền Mẫu 1 & Mẫu 2 ngay trong lúc chờ).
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
    subtitle: 'Nhìn thẳng để đăng ký nhanh • Không lưu ảnh thô',
    mode: 'enroll'
  });
  const modalRunToken = activeRunToken;
  const isModalStale = () => activeClosed || modalRunToken !== activeRunToken;

  const videoEl = overlay.querySelector('#face-ai-video');
  const startBtn = overlay.querySelector('#face-ai-start-enroll-btn');
  const closeBtn = overlay.querySelector('#face-ai-close-btn');
  const cancelBtn = overlay.querySelector('#face-ai-cancel-btn');
  const progressBar = overlay.querySelector('#face-ai-progress-bar');
  const progressLabel = overlay.querySelector('#face-ai-progress-label');

  closeBtn?.addEventListener('click', cleanupActiveFaceModal);
  cancelBtn?.addEventListener('click', cleanupActiveFaceModal);

  setLoaderVisible(true, 'Đang tải: 0%');
  setStatus('Đang chuẩn bị camera & mô hình AI...', 'Chỉ tải 1 lần đầu trên thiết bị này.');

  const prefetchedEnroll = consumePrefetchedEnrollChallenge(token);
  const challengeFetchedAtMs = prefetchedEnroll ? prefetchedEnroll.fetchedAtMs : Date.now();
  let challengePromise =
    prefetchedEnroll?.promise ||
    fetch('/api/face/challenge', {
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
    await Promise.all([
      openFrontCamera(videoEl, modalRunToken),
      loadFaceApi({
        onProgress: (info) => {
          if (!isModalStale()) setLoaderProgress(info);
        }
      }).then((api) => {
        if (!isModalStale()) void loadFullLandmark68Model();
        return api;
      })
    ]);
    if (isModalStale()) return;
    setLoaderVisible(false);
    if (startBtn) startBtn.disabled = false;
    setStatus('Sẵn sàng đăng ký', 'Bấm "Bắt đầu quét" để thu thập khuôn mặt.');
  } catch (err) {
    if (isModalStale()) return;
    setLoaderVisible(false);
    setError(formatFriendlyCameraError(err));
    setStatus('Không thể khởi động camera', 'Vui lòng kiểm tra quyền Camera trên thiết bị.', 'rose');
    return;
  }

  startBtn?.addEventListener('click', async () => {
    if (scanning || isModalStale()) return;
    scanning = true;
    startBtn.disabled = true;
    setError('');
    if (progressLabel) progressLabel.textContent = `0 / ${ENROLL_TARGET_SAMPLES}`;
    if (progressBar) progressBar.style.width = '0%';

    try {
      const challengeIsFresh = Boolean(challengePromise && Date.now() - challengeFetchedAtMs < CHALLENGE_PREFETCH_TTL_MS);
      let challengePayload = challengeIsFresh ? await challengePromise : null;
      if (isModalStale()) return;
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

      // Lưu ảnh vuông crop & ROI 150×150 để dự phòng cho nhánh nháy mắt (Tầng 2).
      const sampleCanvases = Array.from({ length: ENROLL_TARGET_SAMPLES }, () => document.createElement('canvas'));
      const roiCanvases = Array.from({ length: ENROLL_TARGET_SAMPLES }, () => document.createElement('canvas'));
      const sampleMeta = Array(ENROLL_TARGET_SAMPLES).fill(null); // { hasRoi, quality }
      let enrollExtractBusy = false;
      let preSample1Promise = null;
      let preSample1CaptureId = 0;
      let preSample2Promise = null;
      let preSample2CaptureId = 0;
      let fastPassVectors = null;

      await new Promise((resolve, reject) => {
        const compositeSampler = createCompositeFaceSampler();
        const blinkTracker = createDualSignalBlinkTracker();
        let enrollPhase = 'passive'; // 'passive' -> 'blink'
        let capturedCount = 0;
        let lastVideoTime = -1;
        let lastProcessedMs = 0;
        let processing = false;
        let finished = false;
        let faceLostFrames = 0;
        let sample1Ear = 0.25;
        let lastTailCaptureMs = 0;
        let lastTailVideoTime = -1;
        let bestTailSampleQuality = -Infinity;

        // Dữ liệu Tầng 1 Passive Fast-Pass (siết ngưỡng cao hơn đăng nhập vì ghi mẫu chuẩn vĩnh viễn)
        let passiveStartMs = 0;
        let passiveFrameCount = 0;
        let passiveProbes = []; // [{ descriptor, quality, ts }]
        let passiveMotion = [];
        let passiveLumaStd = [];
        let passiveClipped = [];
        let passiveOutlierStreak = 0;
        let lastPassiveExtractMs = 0;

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
          if (progressLabel) progressLabel.textContent = `${count} / ${ENROLL_TARGET_SAMPLES}`;
          if (progressBar) progressBar.style.width = `${Math.round((count / ENROLL_TARGET_SAMPLES) * 100)}%`;
        };

        const resetPassiveState = () => {
          passiveStartMs = 0;
          passiveFrameCount = 0;
          passiveProbes = [];
          passiveMotion = [];
          passiveLumaStd = [];
          passiveClipped = [];
          passiveOutlierStreak = 0;
          lastPassiveExtractMs = 0;
          fastPassVectors = null;
        };

        const resetEnrollCapture = () => {
          blinkTracker.reset();
          compositeSampler.reset();
          resetPassiveState();
          preSample1CaptureId += 1;
          preSample1Promise = null;
          preSample2CaptureId += 1;
          preSample2Promise = null;
          lastTailCaptureMs = 0;
          lastTailVideoTime = -1;
          bestTailSampleQuality = -Infinity;
          sampleMeta.fill(null);
          updateProgress(0);
        };

        const startPreExtractSample1 = (detBox, alignedBox) => {
          if (preSample1Promise || enrollExtractBusy) return;
          const myId = ++preSample1CaptureId;
          enrollExtractBusy = true;
          const fastTask =
            detBox || alignedBox
              ? extractDescriptorWithFullLandmarks(videoEl, detBox, alignedBox)
              : Promise.resolve(null);
          preSample1Promise = fastTask
            .then((ext) => {
              if (myId !== preSample1CaptureId) return null;
              if (ext) return ext;
              return extractFaceDescriptor128(sampleCanvases[0], {
                inputSize: FACE_EXTRACT_INPUT_SIZE,
                scoreThreshold: 0.38,
                useFullLandmarks: true
              });
            })
            .then((ext) => (myId === preSample1CaptureId ? ext : null))
            .catch(() => null)
            .finally(() => {
              enrollExtractBusy = false;
            });
        };

        const startPreExtractSample2 = (detBox, alignedBox) => {
          if (preSample2Promise || enrollExtractBusy) return;
          const myId = ++preSample2CaptureId;
          enrollExtractBusy = true;
          const fastTask =
            detBox || alignedBox
              ? extractDescriptorWithFullLandmarks(videoEl, detBox, alignedBox)
              : Promise.resolve(null);
          preSample2Promise = fastTask
            .then((ext) => {
              if (myId !== preSample2CaptureId) return null;
              if (ext) return ext;
              return extractFaceDescriptor128(sampleCanvases[1], {
                inputSize: FACE_EXTRACT_INPUT_SIZE,
                scoreThreshold: 0.38,
                useFullLandmarks: true
              });
            })
            .then((ext) => (myId === preSample2CaptureId ? ext : null))
            .catch(() => null)
            .finally(() => {
              enrollExtractBusy = false;
            });
        };

        const promoteBestPassiveAsSample1 = () => {
          if (passiveProbes.length === 0) return false;
          const best = [...passiveProbes].sort((a, b) => b.quality - a.quality)[0];
          if (!best?.descriptor) return false;
          preSample1CaptureId += 1;
          preSample1Promise = Promise.resolve({ descriptor: best.descriptor });
          if (!sampleMeta[0]) {
            sampleMeta[0] = { hasRoi: false, quality: best.quality };
          }
          updateProgress(1);
          return true;
        };

        setStatus('Nhìn thẳng vào camera', 'Đưa khuôn mặt vào chính giữa khung tròn để đăng ký nhanh.', 'emerald');

        const tick = async () => {
          if (finished || isModalStale()) {
            finish();
            return;
          }

          if (videoEl.paused && videoEl.readyState >= 2) {
            videoEl.play().catch(() => {});
          }

          const nowMs = performance.now();
          if (!processing && !enrollExtractBusy && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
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
                if (finished || isModalStale()) return;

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
                  } else if (Math.abs(pose.roll || 0) > ENROLL_MAX_ROLL) {
                    setStatus('Giữ thẳng đầu, không nghiêng', 'Căn hai mắt ngang nhau để mẫu nhận diện chính xác nhất.', 'amber');
                  } else {
                    const stats = compositeSampler.measure(videoEl, det.box, det.landmarks);
                    const meanLuma = stats.meanLuma;
                    if (meanLuma < MIN_BRIGHTNESS_LUMA) {
                      setStatus('Ánh sáng hơi yếu', 'Vui lòng đứng nơi sáng hơn hoặc tăng độ sáng màn hình.', 'amber');
                    } else if (stats.clippedRatio > 0.30) {
                      setStatus('Ánh sáng hơi chói', 'Vui lòng tránh nguồn sáng chiếu thẳng vào mặt hoặc camera.', 'amber');
                    } else {
                      const ear = getAverageEarFromLandmarks(det.landmarks);
                      const quality = scoreFaceFrameQuality({
                        score: det.score,
                        sharpness: stats.sharpness,
                        lumaStd: stats.lumaStd,
                        clippedRatio: stats.clippedRatio,
                        yaw: pose.yaw,
                        faceWidthRatio: pose.faceWidthRatio
                      });
                      const slot = Math.min(capturedCount, ENROLL_TARGET_SAMPLES - 1);

                      if (enrollPhase === 'passive') {
                        if (!passiveStartMs) passiveStartMs = nowMs;
                        passiveFrameCount += 1;
                        // Bỏ khung đầu tiên (prevGrid chưa khởi tạo), vẫn ghi cả liveMotion === 0 để bắt ảnh tĩnh
                        if (passiveFrameCount >= 2) passiveMotion.push(stats.liveMotion);
                        passiveLumaStd.push(stats.lumaStd);
                        passiveClipped.push(stats.clippedRatio);
                        if (passiveProbes.length === 0) sample1Ear = ear;

                        // Nuôi bộ theo dõi chớp mắt song song để chấp nhận ngay nếu người dùng tự chớp mắt sớm
                        const passiveBlinkRes = blinkTracker.update({
                          ear,
                          eyeContrast: stats.eyeContrast,
                          liveMotion: stats.liveMotion,
                          noseYNorm: stats.noseYNorm,
                          nowMs
                        });

                        if (passiveBlinkRes.blinked && passiveProbes.length >= 1) {
                          promoteBestPassiveAsSample1();
                          captureFaceCropSquare(videoEl, det.box, sampleCanvases[1], FACE_CROP_SIZE);
                          const hasRoi = Boolean(
                            det.alignedBox &&
                            blitAlignedBoxToSquareCanvas(videoEl, det.alignedBox, roiCanvases[1], FACE_DESCRIPTOR_ROI_SIZE)
                          );
                          sampleMeta[1] = { hasRoi, quality };
                          updateProgress(2);
                          lastTailCaptureMs = nowMs;
                          lastTailVideoTime = videoEl.currentTime;
                          bestTailSampleQuality = -Infinity;
                          enrollPhase = 'blink';
                          startPreExtractSample2(det.box, det.alignedBox);
                          setStatus(`Đã lấy mẫu 2/${ENROLL_TARGET_SAMPLES} — Giữ nguyên giây lát...`, 'Nhìn thẳng để hoàn tất các mẫu còn lại.', 'emerald');
                        } else {
                          // Trích xuất trực tiếp bằng 68 điểm mốc đầy đủ (fallback TinyLandmark68) trên khung hình sắc nét, thẳng đầu
                          const sharpFrontalFrame =
                            det.alignedBox &&
                            Math.abs(pose.yaw) <= ENROLL_PASSIVE_MAX_YAW &&
                            Math.abs(pose.roll || 0) <= ENROLL_PASSIVE_MAX_ROLL &&
                            stats.sharpness >= ENROLL_PASSIVE_MIN_SHARPNESS &&
                            det.score >= ENROLL_PASSIVE_MIN_SCORE &&
                            stats.clippedRatio <= ENROLL_PASSIVE_MAX_CLIPPED;
                          const currentProbeSpan =
                            passiveProbes.length >= 2
                              ? passiveProbes[passiveProbes.length - 1].ts - passiveProbes[0].ts
                              : 0;
                          const needsMoreSpan =
                            passiveProbes.length >= ENROLL_TARGET_SAMPLES && currentProbeSpan < ENROLL_PASSIVE_MIN_SPAN_MS;
                          if (
                            sharpFrontalFrame &&
                            (passiveProbes.length < ENROLL_TARGET_SAMPLES || needsMoreSpan) &&
                            nowMs - lastPassiveExtractMs >= ENROLL_PASSIVE_MIN_PROBE_GAP_MS
                          ) {
                            lastPassiveExtractMs = nowMs;
                            const ext = await extractDescriptorWithFullLandmarks(videoEl, det.box, det.alignedBox).catch(() => null);
                            if (finished || isModalStale()) return;
                            if (ext?.descriptor) {
                              const compareAgainst = needsMoreSpan ? passiveProbes.slice(0, ENROLL_TARGET_SAMPLES - 1) : passiveProbes;
                              const tooSimilar = compareAgainst.some((p) => normalizedEuclidean(p.descriptor, ext.descriptor) < 0.0005);
                              const inconsistent = compareAgainst.some((p) => normalizedEuclidean(p.descriptor, ext.descriptor) > 0.42);
                              if (inconsistent) {
                                passiveOutlierStreak += 1;
                                if (passiveOutlierStreak >= ENROLL_MAX_PASSIVE_OUTLIER_STREAK) {
                                  resetEnrollCapture();
                                }
                              } else if (!tooSimilar) {
                                passiveOutlierStreak = 0;
                                if (passiveProbes.length === 0) {
                                  captureFaceCropSquare(videoEl, det.box, sampleCanvases[0], FACE_CROP_SIZE);
                                  const hasRoi = Boolean(
                                    blitAlignedBoxToSquareCanvas(videoEl, det.alignedBox, roiCanvases[0], FACE_DESCRIPTOR_ROI_SIZE)
                                  );
                                  sampleMeta[0] = { hasRoi, quality };
                                }
                                if (needsMoreSpan) {
                                  passiveProbes[passiveProbes.length - 1] = {
                                    descriptor: ext.descriptor,
                                    quality,
                                    ts: nowMs
                                  };
                                } else {
                                  passiveProbes.push({
                                    descriptor: ext.descriptor,
                                    quality,
                                    ts: nowMs
                                  });
                                }
                                updateProgress(Math.min(ENROLL_TARGET_SAMPLES - 1, passiveProbes.length));
                              }
                            }
                          }

                          const elapsedPassive = passiveStartMs ? nowMs - passiveStartMs : 0;
                          const probeSpan =
                            passiveProbes.length >= 2
                              ? passiveProbes[passiveProbes.length - 1].ts - passiveProbes[0].ts
                              : 0;
                          const avgMotion = avgArray(passiveMotion);
                          const avgLumaStd = avgArray(passiveLumaStd);
                          const recentClipped = maxArray(passiveClipped.slice(-3));
                          const passiveReady =
                            passiveProbes.length >= ENROLL_TARGET_SAMPLES &&
                            probeSpan >= ENROLL_PASSIVE_MIN_SPAN_MS &&
                            avgMotion >= ENROLL_PASSIVE_MIN_MOTION &&
                            avgLumaStd >= ENROLL_PASSIVE_MIN_LUMA_STD &&
                            recentClipped <= ENROLL_PASSIVE_MAX_CLIPPED;

                          if (passiveReady) {
                            fastPassVectors = passiveProbes.slice(0, ENROLL_TARGET_SAMPLES).map((p) => p.descriptor);
                            updateProgress(ENROLL_TARGET_SAMPLES);
                            finish();
                            return;
                          } else if (elapsedPassive >= ENROLL_PASSIVE_WINDOW_MAX_MS) {
                            // Điều kiện ánh sáng biên / vi chuyển động thấp -> chuyển mượt sang nháy mắt 1 lần trên cùng stream camera
                            enrollPhase = 'blink';
                            blinkTracker.reset();
                            if (promoteBestPassiveAsSample1()) {
                              setStatus(
                                `Đã lấy mẫu 1/${ENROLL_TARGET_SAMPLES} — Hãy NHÁY MẮT 1 lần`,
                                'Nhìn thẳng và chớp mắt tự nhiên (không cần lắc đầu).',
                                'amber'
                              );
                            } else {
                              setStatus('Đang căn chỉnh khuôn mặt...', 'Nhìn thẳng vào camera trong giây lát.', 'emerald');
                            }
                          } else if (passiveProbes.length >= ENROLL_TARGET_SAMPLES) {
                            setStatus('Đang xác thực người thật...', 'Nhìn thẳng hoặc chớp mắt tự nhiên để hoàn tất.', 'emerald');
                          } else {
                            setStatus('Đang quét nhanh khuôn mặt...', `Nhìn thẳng vào camera trong giây lát (${passiveProbes.length}/${ENROLL_TARGET_SAMPLES}).`, 'emerald');
                          }
                        }
                      } else if (capturedCount === 0) {
                        const res = blinkTracker.update({
                          ear,
                          eyeContrast: stats.eyeContrast,
                          liveMotion: stats.liveMotion,
                          noseYNorm: stats.noseYNorm,
                          nowMs
                        });
                        sample1Ear = ear;
                        if (res.shouldPreCapture || res.state === 'wait_blink') {
                          captureFaceCropSquare(videoEl, det.box, sampleCanvases[0], FACE_CROP_SIZE);
                          const hasRoi = Boolean(
                            det.alignedBox &&
                            blitAlignedBoxToSquareCanvas(videoEl, det.alignedBox, roiCanvases[0], FACE_DESCRIPTOR_ROI_SIZE)
                          );
                          sampleMeta[0] = { hasRoi, quality };
                          updateProgress(1);
                          startPreExtractSample1(det.box, det.alignedBox);
                          setStatus(
                            `Đã lấy mẫu 1/${ENROLL_TARGET_SAMPLES} — Hãy NHÁY MẮT 1 lần`,
                            'Nhìn thẳng và chớp mắt tự nhiên (không cần lắc đầu).',
                            'amber'
                          );
                        } else {
                          setStatus('Đang căn chỉnh khuôn mặt...', 'Nhìn thẳng vào camera trong giây lát.', 'emerald');
                        }
                      } else if (capturedCount === 1) {
                        const res = blinkTracker.update({
                          ear,
                          eyeContrast: stats.eyeContrast,
                          liveMotion: stats.liveMotion,
                          noseYNorm: stats.noseYNorm,
                          nowMs
                        });
                        if (res.state === 'closing') {
                          setStatus('Tốt lắm! Mở mắt ra...', 'Đang hoàn tất lấy mẫu tự động.', 'emerald');
                        } else if (res.blinked) {
                          captureFaceCropSquare(videoEl, det.box, sampleCanvases[1], FACE_CROP_SIZE);
                          const hasRoi = Boolean(
                            det.alignedBox &&
                            blitAlignedBoxToSquareCanvas(videoEl, det.alignedBox, roiCanvases[1], FACE_DESCRIPTOR_ROI_SIZE)
                          );
                          sampleMeta[1] = { hasRoi, quality };
                          updateProgress(2);
                          lastTailCaptureMs = nowMs;
                          lastTailVideoTime = videoEl.currentTime;
                          bestTailSampleQuality = -Infinity;
                          startPreExtractSample2(det.box, det.alignedBox);
                          setStatus(`Đã lấy mẫu 2/${ENROLL_TARGET_SAMPLES} — Giữ nguyên giây lát...`, 'Nhìn thẳng để hoàn tất các mẫu còn lại.', 'emerald');
                        } else {
                          setStatus(
                            `Đã lấy mẫu 1/${ENROLL_TARGET_SAMPLES} — Hãy NHÁY MẮT 1 lần`,
                            'Nhìn thẳng và chớp mắt tự nhiên (không cần lắc đầu).',
                            'amber'
                          );
                        }
                      } else {
                        const elapsedSincePrev = nowMs - lastTailCaptureMs;
                        const hasNewFrame = videoEl.currentTime !== lastTailVideoTime || elapsedSincePrev >= 220;
                        const eyesCleanlyOpen = ear >= Math.max(0.15, sample1Ear * 0.85) || elapsedSincePrev >= 450;
                        if (quality >= bestTailSampleQuality || !sampleMeta[slot]) {
                          bestTailSampleQuality = quality;
                          captureFaceCropSquare(videoEl, det.box, sampleCanvases[slot], FACE_CROP_SIZE);
                          const hasRoi = Boolean(
                            det.alignedBox &&
                            blitAlignedBoxToSquareCanvas(videoEl, det.alignedBox, roiCanvases[slot], FACE_DESCRIPTOR_ROI_SIZE)
                          );
                          sampleMeta[slot] = { hasRoi, quality };
                        }
                        if (elapsedSincePrev >= 120 && hasNewFrame && eyesCleanlyOpen && sampleMeta[slot]) {
                          const nextCount = slot + 1;
                          updateProgress(nextCount);
                          if (nextCount >= ENROLL_TARGET_SAMPLES) {
                            finish();
                            return;
                          }
                          bestTailSampleQuality = -Infinity;
                          lastTailCaptureMs = nowMs;
                          lastTailVideoTime = videoEl.currentTime;
                          setStatus(
                            `Đã lấy mẫu ${nextCount}/${ENROLL_TARGET_SAMPLES} — Giữ nguyên giây lát...`,
                            'Nhìn thẳng để hoàn tất các mẫu còn lại.',
                            'emerald'
                          );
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

          if (!finished && !isModalStale()) {
            activeRafId = requestAnimationFrame(tick);
          }
        };

        activeRafId = requestAnimationFrame(tick);
      });

      if (isModalStale()) return;

      // Pha 2: Nếu Fast-Pass Tầng 1 đã đủ ENROLL_TARGET_SAMPLES vector chuẩn sắc nét -> gửi ngay (0ms chờ)!
      // Ngược lại (Tầng 2 nháy mắt): tái sử dụng Mẫu 1/2 đã trích xuất nền, chỉ fallback cho mẫu còn thiếu.
      let capturedVectors = [];
      if (Array.isArray(fastPassVectors) && fastPassVectors.length === ENROLL_TARGET_SAMPLES) {
        capturedVectors = fastPassVectors;
      } else {
        for (let i = 0; i < ENROLL_TARGET_SAMPLES; i++) {
          if (isModalStale()) return;
          const pendingPreExtract =
            i === 0 ? preSample1Promise : i === 1 ? preSample2Promise : null;
          let extracted = pendingPreExtract ? await pendingPreExtract : null;
          if (isModalStale()) return;
          if (extracted && capturedVectors.some((v) => normalizedEuclidean(v, extracted.descriptor) > 0.42)) {
            extracted = null;
          }

          if (!extracted) {
            setLoaderVisible(true, `Đang phân tích mẫu ${i + 1}/${ENROLL_TARGET_SAMPLES}...`);
            setStatus('Đang xử lý khuôn mặt AI...', 'Vui lòng chờ giây lát.');
            await new Promise((r) => setTimeout(r, 10));
            if (isModalStale()) return;
          }

          const onFallback = () => {
            if (!isModalStale()) {
              setLoaderVisible(true, `Đang phân tích mẫu ${i + 1}/${ENROLL_TARGET_SAMPLES} (tối ưu)...`);
            }
          };
          let triedStandardFull = false;
          if (!extracted && isFullLandmark68Ready()) {
            triedStandardFull = true;
            extracted = await extractFaceDescriptor128(sampleCanvases[i], {
              inputSize: FACE_EXTRACT_INPUT_SIZE,
              scoreThreshold: 0.38,
              useFullLandmarks: true,
              onFallback
            }).catch(() => null);
            if (extracted && capturedVectors.some((v) => normalizedEuclidean(v, extracted.descriptor) > 0.42)) {
              extracted = null;
            }
          }
          if (!extracted && sampleMeta[i]?.hasRoi) {
            extracted = await extractDescriptorFromAlignedBox(
              roiCanvases[i],
              { x: 0, y: 0, width: FACE_DESCRIPTOR_ROI_SIZE, height: FACE_DESCRIPTOR_ROI_SIZE },
              { onFallback }
            ).catch(() => null);
            if (extracted && capturedVectors.some((v) => normalizedEuclidean(v, extracted.descriptor) > 0.42)) {
              extracted = null;
            }
          }
          if (!extracted && !triedStandardFull) {
            extracted = await extractFaceDescriptor128(sampleCanvases[i], {
              inputSize: FACE_EXTRACT_INPUT_SIZE,
              scoreThreshold: 0.38,
              useFullLandmarks: true,
              onFallback
            });
          }
          if (!extracted) {
            extracted = await extractFaceDescriptor128(sampleCanvases[i], {
              inputSize: 256,
              scoreThreshold: 0.35,
              useFullLandmarks: true,
              onFallback
            });
          }
          if (!extracted) {
            throw new Error(`Mẫu ${i + 1}/${ENROLL_TARGET_SAMPLES} chưa đủ rõ nét. Vui lòng giữ chắc điện thoại, đủ ánh sáng và thử lại.`);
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
      }

      if (isModalStale()) return;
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
          vectors: capturedVectors,
          roiSize: FACE_DESCRIPTOR_ROI_SIZE
        })
      });
      const enrollJson = await enrollRes.json().catch(() => ({}));
      if (isModalStale()) return;
      if (!enrollRes.ok) {
        throw new Error(enrollJson.error || 'Không thể lưu dữ liệu khuôn mặt.');
      }

      cleanupActiveFaceModal();
      if (typeof onSuccess === 'function') onSuccess(enrollJson);
    } catch (err) {
      if (isModalStale()) return;
      setLoaderVisible(false);
      setError(err?.message || 'Đăng ký khuôn mặt thất bại.');
      setStatus('Chưa hoàn tất đăng ký', 'Bạn có thể điều chỉnh ánh sáng và thử lại.', 'rose');
      if (startBtn) startBtn.disabled = false;
    } finally {
      scanning = false;
    }
  });
}

/**
 * Mở hộp thoại ĐĂNG NHẬP KHUÔN MẶT AI
 * - Tầng 1: Nhận diện tức thì không cần nháy mắt (Passive Fast-Pass, ngưỡng siêu chặt).
 * - Tầng 2: Tự chuyển sang nháy mắt 1 lần khi server trả `HTTP 428` (kèm `nextChallenge` 0-RTT, không trừ lượt sai)
 *   hoặc khi ánh sáng/độ nét chưa đủ chuẩn Fast-Pass.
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
      const prefetched = consumePrefetchedLoginChallenge(trimmedUsername);
      const challengePromise =
        prefetched ||
        fetch('/api/face/challenge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ purpose: 'login', username: trimmedUsername })
        }).then(async (r) => ({ ok: r.ok, json: await r.json().catch(() => ({})) }));

      const cameraPromise = activeStream ? Promise.resolve(activeStream) : openFrontCamera(videoEl, runToken);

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

      let activeChallenge = challengeRes?.ok ? challengeRes?.json?.challenge : '';
      if (!activeChallenge) {
        const retryChal = await fetch('/api/face/challenge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ purpose: 'login', username: trimmedUsername })
        }).then(async (r) => ({ ok: r.ok, json: await r.json().catch(() => ({})) }));
        if (isStale()) return;
        activeChallenge = retryChal?.ok ? retryChal?.json?.challenge : '';
        if (!activeChallenge) {
          throw new Error(retryChal?.json?.error || challengeRes?.json?.error || 'Tính năng đăng nhập khuôn mặt hiện chưa sẵn sàng.');
        }
      }

      setLoaderVisible(false);

      const canvas1 = document.createElement('canvas');
      const canvas2 = document.createElement('canvas');
      const postRoiCanvas = document.createElement('canvas');
      const compositeSampler = createCompositeFaceSampler();
      const motionAnalyzer = createEyeMotionAnalyzer();
      const blinkTracker = createDualSignalBlinkTracker();

      let done = false;
      let submitting = false;
      let loginPhase = 'passive'; // 'passive' -> 'blink'
      let lastVideoTime = -1;
      let lastProcessedMs = 0;
      let processing = false;
      let extractBusy = false;
      let preBlinkPromise = null;
      let preBlinkFatalError = null;
      let preBlinkCaptureId = 0;
      let hasCanvas1 = false;
      let hasPostRoi = false;
      let faceLostFrames = 0;

      // Dữ liệu Tầng 1 Passive Fast-Pass
      let passiveStartMs = 0;
      let passiveFrameCount = 0;
      let passiveProbes = []; // [{ descriptor, quality, ts }]
      let passiveMotion = [];
      let passiveLumaStd = [];
      let passiveClipped = [];
      let minNoseX = Infinity;
      let maxNoseX = -Infinity;
      let minNoseY = Infinity;
      let maxNoseY = -Infinity;
      let lastPassiveExtractMs = 0;

      if (activeTimeoutId) clearTimeout(activeTimeoutId);
      activeTimeoutId = setTimeout(() => {
        if (isStale() || done) return;
        done = true;
        setStatus('Hết thời gian chờ quét', 'Vui lòng bấm Thử lại hoặc đăng nhập bằng mật khẩu.', 'amber');
        setError('Chưa hoàn tất xác thực khuôn mặt trong 45 giây.');
        retryBtn?.classList.remove('hidden');
      }, MAX_SCAN_DURATION_MS);

      setStatus('Nhìn thẳng vào camera', 'Đưa khuôn mặt vào chính giữa khung tròn để nhận diện nhanh.', 'emerald');

      const resetPassiveBuffer = () => {
        passiveStartMs = 0;
        passiveFrameCount = 0;
        passiveProbes = [];
        passiveMotion = [];
        passiveLumaStd = [];
        passiveClipped = [];
        minNoseX = Infinity;
        maxNoseX = -Infinity;
        minNoseY = Infinity;
        maxNoseY = -Infinity;
        lastPassiveExtractMs = 0;
      };

      const resetBlinkFlow = () => {
        blinkTracker.reset();
        compositeSampler.reset();
        motionAnalyzer.reset();
        // Luôn vô hiệu hóa token cũ kể cả khi extractBusy đang chạy để loại bỏ triệt để kết quả cũ nếu đổi người/đa mặt
        preBlinkCaptureId += 1;
        preBlinkPromise = null;
        preBlinkFatalError = null;
        hasCanvas1 = false;
      };

      const switchToBlinkPhase = (hintText = 'Chớp mắt tự nhiên rồi mở ra để xác nhận người thật.') => {
        loginPhase = 'blink';
        blinkTracker.reset();
        setLoaderVisible(false);
        setStatus('Hãy NHÁY MẮT 1 lần', hintText, 'amber');
      };

      const startSpeculativePreBlink = (box, alignedBox) => {
        if (preBlinkPromise || extractBusy) return;
        if (!captureFaceCropSquare(videoEl, box, canvas1, FACE_CROP_SIZE)) return;
        hasCanvas1 = true;
        preBlinkFatalError = null;
        const myCaptureId = ++preBlinkCaptureId;
        extractBusy = true;
        const fastTask = alignedBox
          ? extractDescriptorFromAlignedBox(videoEl, alignedBox)
          : Promise.resolve(null);
        preBlinkPromise = fastTask
          .then((ext) => {
            if (myCaptureId !== preBlinkCaptureId) return null;
            if (ext) return ext;
            return extractFaceDescriptor128(canvas1, {
              inputSize: FACE_EXTRACT_INPUT_SIZE,
              scoreThreshold: 0.38
            });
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

      const submitPassiveAttempt = async () => {
        if (submitting || done || isStale()) return;
        submitting = true;
        const sorted = [...passiveProbes]
          .sort((a, b) => b.quality - a.quality)
          .slice(0, 3);
        const vectors = sorted.map((p) => p.descriptor);
        const durationMs = Math.round(
          Math.max(
            0,
            sorted.reduce((mx, p) => Math.max(mx, p.ts), 0) -
              sorted.reduce((mn, p) => Math.min(mn, p.ts), Infinity)
          )
        );
        const avgMotion = avgArray(passiveMotion);
        const lumaStd = avgArray(passiveLumaStd);
        const clippedRatio = maxArray(passiveClipped.slice(-3));
        const poseDelta = Math.max(
          Number.isFinite(maxNoseX - minNoseX) ? maxNoseX - minNoseX : 0,
          Number.isFinite(maxNoseY - minNoseY) ? maxNoseY - minNoseY : 0
        );

        try {
          setStatus('Đang xác thực nhanh...', 'Giữ nguyên gương mặt trong giây lát.', 'emerald');
          const loginRes = await fetch('/api/face/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              challenge: activeChallenge,
              username: trimmedUsername,
              persistent: Boolean(persistent),
              vectors,
              liveness: {
                mode: 'passive',
                blinkCount: 0,
                durationMs,
                avgMotion,
                lumaStd,
                clippedRatio,
                poseDelta
              }
            })
          });
          const loginJson = await loginRes.json().catch(() => ({}));
          if (isStale()) return;

          // Server yêu cầu nâng cấp lên nháy mắt (HTTP 428) — giữ nguyên camera & dùng nextChallenge 0-RTT!
          if (loginRes.status === 428 && loginJson?.requireBlink && loginJson?.nextChallenge) {
            activeChallenge = String(loginJson.nextChallenge);
            switchToBlinkPhase('Vui lòng nháy mắt 1 lần để xác nhận người thật.');
            return;
          }

          if (!loginRes.ok || !loginJson.token || !loginJson.data) {
            throw new Error(loginJson.error || 'Không nhận diện được khuôn mặt khớp.');
          }

          done = true;
          if (activeTimeoutId) {
            clearTimeout(activeTimeoutId);
            activeTimeoutId = 0;
          }
          cleanupActiveFaceModal();
          if (typeof onSuccess === 'function') {
            await onSuccess(loginJson);
          }
        } catch (err) {
          if (isStale()) return;
          done = true;
          if (activeTimeoutId) {
            clearTimeout(activeTimeoutId);
            activeTimeoutId = 0;
          }
          setLoaderVisible(false);
          setError(err?.message || 'Không nhận diện được khuôn mặt khớp.');
          setStatus('Chưa thể đăng nhập bằng khuôn mặt', 'Bạn có thể thử lại hoặc dùng mật khẩu.', 'rose');
          retryBtn?.classList.remove('hidden');
        } finally {
          submitting = false;
        }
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

        if (!ext1 && passiveProbes.length > 0) {
          const topPassive = [...passiveProbes].sort((a, b) => b.quality - a.quality)[0];
          if (topPassive?.descriptor) {
            ext1 = { descriptor: topPassive.descriptor };
          }
        }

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
            scoreThreshold: 0.35,
            onFallback
          });
        }
        if (isStale()) return;

        let ext2 = hasPostRoi
          ? await extractDescriptorFromAlignedBox(
              postRoiCanvas,
              { x: 0, y: 0, width: FACE_DESCRIPTOR_ROI_SIZE, height: FACE_DESCRIPTOR_ROI_SIZE },
              { onFallback }
            ).catch(() => null)
          : null;
        if (isStale()) return;
        if (!ext2) {
          ext2 = await extractFaceDescriptor128(canvas2, {
            inputSize: FACE_EXTRACT_INPUT_SIZE,
            scoreThreshold: 0.38,
            onFallback
          });
        }
        if (!ext2) {
          ext2 = await extractFaceDescriptor128(canvas2, {
            inputSize: 256,
            scoreThreshold: 0.35,
            onFallback
          });
        }
        if (isStale()) return;

        if (!ext1 || !ext2) {
          throw new Error('Không trích xuất đủ nét khuôn mặt. Vui lòng tăng ánh sáng và thử lại.');
        }

        const vectors = [ext2.descriptor, ext1.descriptor];
        const extraPassive = [...passiveProbes]
          .sort((a, b) => b.quality - a.quality)
          .find((p) => {
            const d1 = normalizedEuclidean(p.descriptor, ext1.descriptor);
            const d2 = normalizedEuclidean(p.descriptor, ext2.descriptor);
            return d1 >= 0.0005 && d2 >= 0.0005 && d1 <= 0.48 && d2 <= 0.48;
          });
        if (extraPassive?.descriptor && vectors.length < 3) {
          vectors.push(extraPassive.descriptor);
        }

        const loginRes = await fetch('/api/face/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            challenge: activeChallenge,
            username: trimmedUsername,
            persistent: Boolean(persistent),
            vectors,
            vector_1: ext1.descriptor,
            vector_2: ext2.descriptor,
            liveness: {
              mode: 'blink',
              blinkCount: 1
            }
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

        if (videoEl.paused && videoEl.readyState >= 2) {
          videoEl.play().catch(() => {});
        }

        if (!processing && !extractBusy && !submitting && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
          const nowMs = performance.now();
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
                  resetPassiveBuffer();
                }
                setStatus('Đưa khuôn mặt vào khung tròn', 'Giữ mặt chính diện và đủ ánh sáng.', 'amber');
              } else if (det.count > 1) {
                faceLostFrames = 0;
                resetBlinkFlow();
                resetPassiveBuffer();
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
                } else {
                  const stats = compositeSampler.measure(videoEl, det.box, det.landmarks);
                  const meanLuma = stats.meanLuma;
                  if (meanLuma < MIN_BRIGHTNESS_LUMA) {
                    setStatus('Ánh sáng hơi yếu', 'Vui lòng đứng nơi sáng hơn rồi nhìn thẳng.', 'amber');
                  } else if (loginPhase === 'passive') {
                    if (!passiveStartMs) passiveStartMs = nowMs;
                    passiveFrameCount += 1;
                    const quality = scoreFaceFrameQuality({
                      score: det.score,
                      sharpness: stats.sharpness,
                      lumaStd: stats.lumaStd,
                      clippedRatio: stats.clippedRatio,
                      yaw: pose?.yaw ?? 0,
                      faceWidthRatio: pose?.faceWidthRatio ?? 0.3
                    });
                    // Bỏ qua khung đầu tiên (prevGrid chưa khởi tạo), nhưng ghi nhận cả liveMotion === 0 để bắt ảnh tĩnh
                    if (passiveFrameCount >= 2) passiveMotion.push(stats.liveMotion);
                    passiveLumaStd.push(stats.lumaStd);
                    passiveClipped.push(stats.clippedRatio);
                    if (Number.isFinite(stats.noseXNorm)) {
                      if (stats.noseXNorm < minNoseX) minNoseX = stats.noseXNorm;
                      if (stats.noseXNorm > maxNoseX) maxNoseX = stats.noseXNorm;
                    }
                    if (Number.isFinite(stats.noseYNorm)) {
                      if (stats.noseYNorm < minNoseY) minNoseY = stats.noseYNorm;
                      if (stats.noseYNorm > maxNoseY) maxNoseY = stats.noseYNorm;
                    }

                    // Vẫn nuôi bộ theo dõi chớp mắt song song để nếu người dùng tự chớp sớm thì dùng được ngay
                    const ear = getAverageEarFromLandmarks(det.landmarks);
                    const passiveBlinkRes = blinkTracker.update({
                      ear,
                      eyeContrast: stats.eyeContrast,
                      liveMotion: stats.liveMotion,
                      noseYNorm: stats.noseYNorm,
                      nowMs
                    });

                    // Nếu người dùng đã tự chớp mắt ngay trong pha đầu (khi đã có mẫu trước nháy mắt), xác thực ngay không bắt chớp lại!
                    if (passiveBlinkRes.blinked && (passiveProbes.length > 0 || hasCanvas1)) {
                      if (captureFaceCropSquare(videoEl, det.box, canvas2, FACE_CROP_SIZE)) {
                        hasPostRoi = Boolean(
                          det.alignedBox &&
                          blitAlignedBoxToSquareCanvas(videoEl, det.alignedBox, postRoiCanvas, FACE_DESCRIPTOR_ROI_SIZE)
                        );
                        await finishWithVectors();
                        return;
                      }
                    }

                    // Trích xuất trực tiếp ROI 150×150 không cần dò mặt lần 2
                    if (
                      det.alignedBox &&
                      passiveProbes.length < 3 &&
                      nowMs - lastPassiveExtractMs >= PASSIVE_MIN_PROBE_GAP_MS
                    ) {
                      lastPassiveExtractMs = nowMs;
                      const ext = await extractDescriptorFromAlignedBox(videoEl, det.alignedBox).catch(() => null);
                      if (isStale() || done) return;
                      if (ext?.descriptor) {
                        passiveProbes.push({
                          descriptor: ext.descriptor,
                          quality,
                          ts: nowMs
                        });
                        if (!hasCanvas1) {
                          captureFaceCropSquare(videoEl, det.box, canvas1, FACE_CROP_SIZE);
                          hasCanvas1 = true;
                        }
                      }
                    }

                    const elapsedPassive = nowMs - passiveStartMs;
                    const probeSpan =
                      passiveProbes.length >= 2
                        ? passiveProbes[passiveProbes.length - 1].ts - passiveProbes[0].ts
                        : 0;
                    const avgMotion = avgArray(passiveMotion);
                    const avgLumaStd = avgArray(passiveLumaStd);
                    // Dùng 3 khung gần nhất cho clippedRatio để 1 khung auto-exposure chói thoáng qua không khóa Fast-Pass suốt 2.2s
                    const recentClipped = maxArray(passiveClipped.slice(-3));
                    const passiveReady =
                      passiveProbes.length >= 2 &&
                      probeSpan >= PASSIVE_MIN_SPAN_MS &&
                      (passiveProbes.length >= 3 || probeSpan >= PASSIVE_TARGET_SPAN_MS) &&
                      avgMotion >= 0.22 &&
                      avgLumaStd >= 9.0 &&
                      recentClipped <= 0.20;

                    if (passiveReady) {
                      await submitPassiveAttempt();
                      if (isStale() || done) return;
                    } else if (elapsedPassive >= PASSIVE_WINDOW_MAX_MS) {
                      switchToBlinkPhase('Chớp mắt tự nhiên rồi mở ra để xác nhận người thật.');
                    } else {
                      setStatus('Đang nhận diện nhanh...', 'Nhìn thẳng vào camera trong giây lát.', 'emerald');
                    }
                  } else {
                    const ear = getAverageEarFromLandmarks(det.landmarks);
                    const res = blinkTracker.update({
                      ear,
                      eyeContrast: stats.eyeContrast,
                      liveMotion: stats.liveMotion,
                      noseYNorm: stats.noseYNorm,
                      nowMs
                    });

                    // Speculative Pre-Blink: trích xuất sẵn vector v1 trong lúc người dùng đọc hướng dẫn nháy mắt
                    if (res.shouldPreCapture) {
                      setStatus('Hãy NHÁY MẮT 1 lần', 'Chớp mắt tự nhiên rồi mở ra để xác thực người thật.', 'amber');
                      startSpeculativePreBlink(det.box, det.alignedBox);
                    } else if (res.state === 'calibrating') {
                      setStatus('Đang căn chỉnh khuôn mặt...', 'Nhìn thẳng vào camera trong giây lát.', 'emerald');
                    } else if (res.state === 'wait_blink') {
                      if (!hasCanvas1) startSpeculativePreBlink(det.box, det.alignedBox);
                      setStatus('Hãy NHÁY MẮT 1 lần', 'Chớp mắt tự nhiên rồi mở ra để xác thực người thật.', 'amber');
                    } else if (res.state === 'closing') {
                      setStatus('Tốt lắm! Mở mắt ra...', 'Đang hoàn tất xác thực.', 'emerald');
                    } else if (res.blinked) {
                      if (captureFaceCropSquare(videoEl, det.box, canvas2, FACE_CROP_SIZE)) {
                        hasPostRoi = Boolean(
                          det.alignedBox &&
                          blitAlignedBoxToSquareCanvas(videoEl, det.alignedBox, postRoiCanvas, FACE_DESCRIPTOR_ROI_SIZE)
                        );
                        await finishWithVectors();
                        return;
                      }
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

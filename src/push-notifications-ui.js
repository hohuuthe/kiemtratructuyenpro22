// =========================================================================
// NOTIFICATION CENTER & WEB PUSH COMPOSER UI
// Hỗ trợ đầy đủ: Bật/Tắt thông báo đẩy, Gửi thử thiết bị, Hộp thư thông báo,
// Đồng bộ App Badge ngoài màn hình chính, & Gửi thông báo hàng loạt (Admin/GV)
// =========================================================================

import { App } from '@capacitor/app';
import {
  isWebPushSupported,
  isIosDevice,
  isStandalonePwa,
  getBrowserPushPermission,
  fetchPushPublicKeyStatus,
  getCurrentDeviceSubscription,
  registerPushSubscriptionForUser,
  unsubscribePushForCurrentDevice,
  syncPushSubscriptionIfGranted,
  saveSubscriptionToServer,
  syncAppBadgeToSw,
  requestPendingNotifClickFromSw,
  fetchPushSubscriptionsOverview,
  fetchNotificationsInbox,
  fetchAdminDbNotifications,
  markNotificationRead,
  deleteNotificationsAdmin,
  dispatchChunkedWebPush,
  getAuthToken,
  saveAndroidFcmTokenToServer,
  deleteAndroidFcmTokenFromServer
} from './utils/webPushClient';
import {
  isNativeAndroidApk,
  checkAndroidNotificationPermission,
  requestAndroidNotificationPermission,
  openAndroidNotificationSettings,
  showAndroidLocalNotification,
  checkAndroidBackgroundPushCapabilities,
  syncAndroidBackgroundNotificationSession,
  clearAndroidBackgroundNotificationSession,
  openAndroidBatteryOptimizationSettings,
  requestAndroidBatteryOptimizationToggle,
  initAndRegisterAndroidFcm
} from './utils/androidNativeBridge';

function isAndroidDeviceBrowser() {
  try {
    return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '');
  } catch {
    return false;
  }
}

const ANDROID_BATTERY_GUIDE_BRANDS = [
  {
    key: 'general',
    label: 'Chung',
    subtitle: 'Android gốc / Pixel / Motorola',
    steps: [
      'Mở <strong>Cài đặt</strong> trên điện thoại → chọn <strong>Ứng dụng</strong> → <strong>Xem tất cả ứng dụng</strong>.',
      'Tìm và chạm vào <strong>Kiểm Tra TT</strong> (nếu dùng web, chọn <strong>Chrome</strong> hoặc trình duyệt đang dùng).',
      'Chọn mục <strong>Pin</strong> (Battery) → chuyển sang <strong>Không hạn chế</strong> (Unrestricted).',
      'Quay lại <strong>Cài đặt → Pin</strong> và đảm bảo <strong>Trình tiết kiệm pin</strong> đang tắt.'
    ]
  },
  {
    key: 'samsung',
    label: 'Samsung',
    subtitle: 'Giao diện One UI',
    steps: [
      'Mở <strong>Cài đặt</strong> → <strong>Ứng dụng</strong> → chọn <strong>Kiểm Tra TT</strong> (hoặc <strong>Chrome</strong>).',
      'Chạm mục <strong>Pin</strong> → chọn <strong>Không hạn chế</strong>.',
      'Quay lại <strong>Cài đặt → Chăm sóc thiết bị → Pin → Giới hạn sử dụng nền</strong>.',
      'Chọn <strong>Ứng dụng không bao giờ ngủ</strong> → bấm dấu <strong>+</strong> để thêm <strong>Kiểm Tra TT</strong> (hoặc <strong>Chrome</strong>).'
    ]
  },
  {
    key: 'xiaomi',
    label: 'Xiaomi',
    subtitle: 'Redmi / POCO (MIUI / HyperOS)',
    steps: [
      'Mở <strong>Cài đặt</strong> → <strong>Ứng dụng</strong> → <strong>Quản lý ứng dụng</strong> → chọn <strong>Kiểm Tra TT</strong> (hoặc <strong>Chrome</strong>).',
      'Chọn <strong>Tiết kiệm pin</strong> (Battery saver) → chọn <strong>Không hạn chế</strong> (No restrictions).',
      'Bật thêm công tắc <strong>Tự khởi chạy nền</strong> (Autostart) nếu máy có hiển thị mục này.',
      'Vào <strong>Cài đặt → Pin</strong> → tắt <strong>Tiết kiệm pin</strong> toàn máy để không bị giữ thông báo.'
    ]
  },
  {
    key: 'oppo',
    label: 'Oppo / Realme',
    subtitle: 'Giao diện ColorOS / Realme UI',
    steps: [
      'Mở <strong>Cài đặt</strong> → <strong>Ứng dụng</strong> → <strong>Quản lý ứng dụng</strong> → chọn <strong>Kiểm Tra TT</strong> (hoặc <strong>Chrome</strong>).',
      'Chọn <strong>Mức sử dụng pin</strong> → bật <strong>Cho phép hoạt động nền</strong> (Allow background activity).',
      'Bật thêm <strong>Cho phép tự khởi chạy</strong> (Auto-launch) để hệ thống không tự tắt dịch vụ thông báo.',
      'Vào <strong>Cài đặt → Pin</strong> → tắt <strong>Chế độ tiết kiệm pin</strong>.'
    ]
  },
  {
    key: 'vivo',
    label: 'Vivo / iQOO',
    subtitle: 'Giao diện Funtouch OS',
    steps: [
      'Mở <strong>Cài đặt</strong> → <strong>Ứng dụng</strong> → <strong>Xem tất cả ứng dụng</strong> → chọn <strong>Kiểm Tra TT</strong> (hoặc <strong>Chrome</strong>).',
      'Chọn <strong>Pin</strong> → chọn <strong>Không hạn chế</strong> (hoặc bật <strong>Mức tiêu thụ pin nền cao</strong>).',
      'Trong mục <strong>Quyền</strong> hoặc <strong>Quản lý quyền</strong>, bật <strong>Tự khởi động</strong> cho ứng dụng.',
      'Vào <strong>Cài đặt → Pin</strong> → tắt <strong>Chế độ tiết kiệm pin</strong> toàn máy.'
    ]
  }
];

function detectAndroidGuideBrand() {
  try {
    const ua = String((typeof navigator !== 'undefined' && navigator.userAgent) || '').toLowerCase();
    if (/samsung|sm-|gt-|sch-|shv-/.test(ua)) return 'samsung';
    if (/xiaomi|redmi|poco|miui|hyperos|\bmi\s/.test(ua)) return 'xiaomi';
    if (/oppo|realme|rmx|cph|oneplus/.test(ua)) return 'oppo';
    if (/vivo|iqoo/.test(ua)) return 'vivo';
  } catch {}
  return 'general';
}

const ANDROID_NOTIFIED_IDS_KEY = 'kttt_android_notified_ids_v1';
const ANDROID_FCM_TOKEN_STORAGE_KEY = 'kttt_android_fcm_token_v1';

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNotifTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });
  } catch {
    return String(iso);
  }
}

function formatTargetBadge(targetType, targetValue) {
  switch (targetType) {
    case 'all':
      return '🌐 Toàn hệ thống';
    case 'role':
      if (targetValue === 'student') return '🎓 Học sinh';
      if (targetValue === 'teacher') return '👩‍🏫 Giáo viên';
      if (targetValue === 'admin') return '🛡️ Quản trị viên';
      return `👥 Nhóm ${targetValue || ''}`;
    case 'lop':
      return `🏫 Lớp ${targetValue || ''}`;
    case 'lop_list':
      return `🏫 Nhiều lớp: ${targetValue || ''}`;
    case 'donvi':
      return `🏢 Đơn vị ${targetValue || ''}`;
    case 'user':
      return `👤 Cá nhân (${targetValue || ''})`;
    case 'self':
      return '🧪 Thử nghiệm cá nhân';
    case 'explicit':
      return '🎯 Thiết bị chỉ định';
    default:
      return '🔔 Thông báo';
  }
}

const NOTIFICATION_GLYPHS = {
  alert: {
    label: 'Cảnh báo / Quan trọng',
    cls: 'bg-rose-50 text-rose-600 border-rose-200',
    svg: '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>'
  },
  test: {
    label: 'Kiểm thử thiết bị',
    cls: 'bg-indigo-50 text-indigo-600 border-indigo-200',
    svg: '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>'
  },
  calendar: {
    label: 'Lịch & Sự kiện',
    cls: 'bg-indigo-50 text-indigo-600 border-indigo-200',
    svg: '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>'
  },
  exam: {
    label: 'Đề thi & Kiểm tra',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    svg: '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 15l2 2 4-4"/></svg>'
  },
  result: {
    label: 'Điểm số & Kết quả',
    cls: 'bg-amber-50 text-amber-700 border-amber-200',
    svg: '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="6"/><path d="M15.477 12.89L17 22l-5-3-5 3 1.523-9.11"/></svg>'
  },
  study: {
    label: 'Tài liệu & Ôn tập',
    cls: 'bg-sky-50 text-sky-700 border-sky-200',
    svg: '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>'
  },
  update: {
    label: 'Cập nhật hệ thống',
    cls: 'bg-violet-50 text-violet-700 border-violet-200',
    svg: '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.912 5.813a2 2 0 0 0 1.275 1.275L21 12l-5.813 1.912a2 2 0 0 0-1.275 1.275L12 21l-1.912-5.813a2 2 0 0 0-1.275-1.275L3 12l5.813-1.912a2 2 0 0 0 1.275-1.275L12 3z"/></svg>'
  },
  speaker: {
    label: 'Thông báo chung',
    cls: 'bg-teal-50 text-teal-700 border-teal-200',
    svg: '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>'
  },
  bell: {
    label: 'Nhắc nhở & Thông báo',
    cls: 'bg-slate-100 text-slate-700 border-slate-200',
    svg: '<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>'
  }
};

function matchNotificationCategory(text) {
  const normalized = String(text || '').toLowerCase();
  if (!normalized) return null;

  if (/(thử nghiệm|gửi thử|kiểm tra thông báo|\btest\b)/i.test(normalized)) {
    return 'test';
  }
  if (/(khẩn|cảnh báo|nghiêm trọng|bảo trì|sự cố|lỗi hệ thống|hết hạn|quá hạn|hạn chót|deadline|tạm ngưng|tạm dừng|vi phạm|quan trọng)/i.test(normalized)) {
    return 'alert';
  }
  if (/(lịch thi|lịch học|lịch họp|lịch kiểm tra|thời khóa biểu|\btkb\b|ca thi|giờ thi|ngày thi|khai giảng|bế giảng|nghỉ lễ|nghỉ học|nhắc lịch|sự kiện|cuộc họp|\bhọp\b)/i.test(normalized)) {
    return 'calendar';
  }
  if (/(điểm thi|điểm số|bảng điểm|kết quả|chấm bài|chấm điểm|xếp hạng|khen thưởng|chúc mừng|thành tích|vinh danh|giải thưởng|công bố điểm)/i.test(normalized)) {
    return 'result';
  }
  if (/(đề thi|bài thi|phòng thi|kỳ thi|thi thử|giữa kỳ|cuối kỳ|kiểm tra|mở đề|làm bài|trắc nghiệm|tự luận|nộp bài|mã đề)/i.test(normalized)) {
    return 'exam';
  }
  if (/(tài liệu|đề cương|ôn tập|bài giảng|bài tập|học liệu|giáo trình|tham khảo|\bslide\b|\bpdf\b)/i.test(normalized)) {
    return 'study';
  }
  if (/(cập nhật|phiên bản|nâng cấp|tính năng mới|ra mắt)/i.test(normalized)) {
    return 'update';
  }
  if (/(nhắc nhở|nhắn nhủ|nhắc\b|chú ý)/i.test(normalized)) {
    return 'bell';
  }
  if (/(thông báo|phát thanh|công văn|kế hoạch|triển khai|quy định|nội quy|toàn trường|toàn hệ thống)/i.test(normalized)) {
    return 'speaker';
  }
  return null;
}

function renderNotificationTitleIcon(item) {
  let category = null;
  if (item?.targetType === 'self') {
    category = 'test';
  } else {
    category =
      matchNotificationCategory(item?.title) ||
      matchNotificationCategory(item?.body) ||
      (item?.targetType === 'all' || item?.targetType === 'donvi' ? 'speaker' : 'bell');
  }
  const glyph = NOTIFICATION_GLYPHS[category] || NOTIFICATION_GLYPHS.bell;
  const unreadDot = !item?.isRead
    ? '<span class="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-600 ring-1 ring-white"></span>'
    : '';
  return `<span class="relative inline-flex items-center justify-center w-5 h-5 rounded-md border ${glyph.cls} shrink-0 mt-[0.5px]" title="${escapeHtml(glyph.label)}" aria-hidden="true">${glyph.svg}${unreadDot}</span>`;
}

function playSoftNotificationChime() {
  try {
    // Không phát âm thanh làm phiền khi học sinh đang trong phòng thi
    if (typeof window.appVersionManager?.isStudentExamInProgress === 'function' &&
        window.appVersionManager.isStudentExamInProgress()) {
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [880, 1174.66];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.24);
    });
    setTimeout(() => {
      try { ctx.close(); } catch (_) {}
    }, 600);
  } catch {
    // Ignore autoplay restriction
  }
}

class PushNotificationController {
  constructor() {
    this.isOpen = false;
    this.showDeviceStatusPanel = false;
    this.activeTab = 'inbox'; // 'inbox' | 'compose'
    this.highlightNotifId = '';
    this.isLoading = false;
    this.isTogglingPush = false;
    this.isSendingPush = false;
    this.isTestingSelf = false;
    this.sendProgress = null;
    this.lastSendReport = null;

    this.vapidStatus = null;
    this.deviceSubscribed = false;
    this.deviceEndpoint = '';
    this.overview = null;
    this.notifications = [];
    this.unreadCount = 0;
    this.selectedNotificationIds = new Set();
    this.isDeletingNotifications = false;
    this.pendingDeleteConfirm = false;

    this.dbNotifications = [];
    this.dbTotal = 0;
    this.dbTotalAll = 0;
    this.dbPage = 1;
    this.dbPageSize = 25;
    this.dbTotalPages = 1;
    this.dbSearchQuery = '';
    this.dbTargetTypeFilter = '';
    this.dbIsLoading = false;
    this.dbHasLoadedOnce = false;
    this.dbError = '';
    this.selectedDbNotificationIds = new Set();
    this.pendingDbDeleteConfirm = false;

    this.isNativeAndroid = isNativeAndroidApk();
    this.nativeNotifPermission = {
      daCapQuyen: false,
      trangThai: 'prompt',
      sdkInt: 0
    };
    this.androidBgCaps = {
      coFcmNative: false,
      khongHanChePin: true,
      coDongBoNenJob: true,
      sdkInt: 0
    };
    this.androidFcmToken = '';
    try {
      this.androidFcmToken = localStorage.getItem(ANDROID_FCM_TOKEN_STORAGE_KEY) || '';
    } catch {}
    this.isRequestingNativeNotif = false;
    this.isRequestingBatteryOptimization = false;
    this.showBatteryGuide = false;
    this.batteryGuideBrand = detectAndroidGuideBrand();
    this.isTestingNativeNotif = false;
    this.nativePollTimer = null;
    this.foregroundPollTimer = null;
    this.hasLoadedInboxOnce = false;
    this.knownUnreadIds = new Set();
    this.lastChimeAtMs = 0;
    this.lastInboxPollAtMs = 0;

    this.composeState = {
      targetType: 'all',
      targetValue: '',
      title: '',
      body: '',
      urgency: 'high'
    };

    this.init();
  }

  init() {
    window.openNotificationCenterModal = (opts) => this.openModal(opts);
    window.closeNotificationCenterModal = () => this.closeModal();
    window.onPushAuthStateChanged = () => this.handleAuthStateChanged();
    window.pushNotificationController = this;

    this.attachServiceWorkerListeners();
    this.attachForegroundInboxSync();
    this.attachNativeAndroidListeners();
    this.checkInitialNotificationIntent();

    // Refresh initial state if session already exists
    setTimeout(() => {
      void this.handleAuthStateChanged();
    }, 600);
  }

  triggerNotificationChimeSafe() {
    const now = Date.now();
    if (now - this.lastChimeAtMs < 2500) return;
    this.lastChimeAtMs = now;
    playSoftNotificationChime();
  }

  attachForegroundInboxSync() {
    if (typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !this.isLoggedIn()) return;
      if (
        typeof window.appVersionManager?.isStudentExamInProgress === 'function' &&
        window.appVersionManager.isStudentExamInProgress()
      ) {
        return;
      }
      const now = Date.now();
      if (now - this.lastInboxPollAtMs >= 15_000) {
        void this.refreshInbox();
      }
    });

    if (!this.foregroundPollTimer) {
      this.foregroundPollTimer = setInterval(() => {
        if (document.visibilityState !== 'visible' || !this.isLoggedIn()) return;
        if (
          typeof window.appVersionManager?.isStudentExamInProgress === 'function' &&
          window.appVersionManager.isStudentExamInProgress()
        ) {
          return;
        }
        void this.refreshInbox();
      }, 60_000);
    }
  }

  attachNativeAndroidListeners() {
    if (!this.isNativeAndroid) return;

    void this.syncNativeAndroidNotifPermission();

    try {
      void App.addListener('appStateChange', ({ isActive }) => {
        if (!isActive) return;
        void this.syncNativeAndroidNotifPermission();
        if (this.isLoggedIn()) {
          void this.refreshInbox();
        }
      });
    } catch {
      // Ignore listener setup error on unsupported runtime
    }

    if (!this.nativePollTimer) {
      this.nativePollTimer = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        if (!this.isLoggedIn()) return;
        if (
          typeof window.appVersionManager?.isStudentExamInProgress === 'function' &&
          window.appVersionManager.isStudentExamInProgress()
        ) {
          return;
        }
        void this.refreshInbox();
      }, 90_000);
    }
  }

  async syncNativeAndroidNotifPermission() {
    if (!this.isNativeAndroid) return this.nativeNotifPermission;
    const [status, caps] = await Promise.all([
      checkAndroidNotificationPermission(),
      checkAndroidBackgroundPushCapabilities()
    ]);
    this.nativeNotifPermission = status;
    this.androidBgCaps = caps;
    this.deviceSubscribed = Boolean(status.daCapQuyen);
    this.updateHeaderIndicators();
    if (status.daCapQuyen && this.isLoggedIn()) {
      void this.ensureAndroidBackgroundDeliveryActive();
    }
    if (this.isOpen) {
      this.renderModal();
    }
    return status;
  }

  getCurrentTenantPrefixForNative() {
    try {
      const slug = typeof window.getCurrentTenantSlug === 'function' ? window.getCurrentTenantSlug() : '';
      return slug ? `/${String(slug).replace(/^\/+|\/+$/g, '')}` : '';
    } catch {
      return '';
    }
  }

  getLocalSeenNotificationIds() {
    try {
      const raw = localStorage.getItem(ANDROID_NOTIFIED_IDS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(String).filter(Boolean).slice(-100) : [];
    } catch {
      return [];
    }
  }

  async ensureAndroidBackgroundDeliveryActive(extraSeenIds = []) {
    if (!this.isNativeAndroid || !this.isLoggedIn()) return;
    const authToken = getAuthToken();
    if (!authToken) return;

    const mergedSeen = Array.from(
      new Set([...this.getLocalSeenNotificationIds(), ...(extraSeenIds || []).map(String)])
    ).filter(Boolean).slice(-100);

    // 1. Luôn kích hoạt Android Native JobScheduler chạy nền cấp OS (hoạt động cả khi đóng app, tắt màn hình & sau khởi động lại)
    await syncAndroidBackgroundNotificationSession({
      authToken,
      tenantPrefix: this.getCurrentTenantPrefixForNative(),
      seenIds: mergedSeen
    });

    // 2. Nếu APK có tích hợp Firebase (google-services.json), đăng ký FCM token cấp OS để nhận push tức thì 0–2s khi app tắt hoàn toàn
    if (this.nativeNotifPermission?.daCapQuyen) {
      const fcmRes = await initAndRegisterAndroidFcm({
        onToken: async (token) => {
          this.androidFcmToken = token;
          try {
            localStorage.setItem(ANDROID_FCM_TOKEN_STORAGE_KEY, token);
          } catch {}
          if (this.isLoggedIn()) {
            await saveAndroidFcmTokenToServer(token);
            await this.refreshDeviceState();
          }
        },
        onForegroundNotification: (notification) => {
          const inExam =
            typeof window.appVersionManager?.isStudentExamInProgress === 'function' &&
            window.appVersionManager.isStudentExamInProgress();
          const notifId = String(notification?.data?.notifId || notification?.data?.id || '');
          if (notifId) {
            try {
              const seen = new Set(this.getLocalSeenNotificationIds());
              seen.add(notifId);
              localStorage.setItem(ANDROID_NOTIFIED_IDS_KEY, JSON.stringify(Array.from(seen).slice(-100)));
            } catch {}
          }
          if (!inExam) {
            void showAndroidLocalNotification({
              tieuDe: notification?.title || notification?.data?.title || 'Thông báo mới',
              noiDung: notification?.body || notification?.data?.body || 'Bạn có thông báo mới trong hệ thống.'
            });
          }
          if (this.isLoggedIn()) {
            void this.refreshInbox();
          }
        },
        onNotificationAction: (action) => {
          const notifId = String(action?.notification?.data?.notifId || action?.notification?.data?.id || '');
          this.openModal({ tab: 'inbox', highlightNotifId: notifId });
        }
      });

      if (fcmRes.supported && this.androidFcmToken) {
        await saveAndroidFcmTokenToServer(this.androidFcmToken);
      }
    }
  }

  notifyNewInboxItemsOnAndroid(items) {
    if (!this.isNativeAndroid || !this.nativeNotifPermission?.daCapQuyen) return;
    if (!Array.isArray(items) || items.length === 0) return;
    if (
      typeof window.appVersionManager?.isStudentExamInProgress === 'function' &&
      window.appVersionManager.isStudentExamInProgress()
    ) {
      return;
    }

    try {
      const raw = localStorage.getItem(ANDROID_NOTIFIED_IDS_KEY);
      if (raw === null) {
        // Lần đồng bộ đầu tiên sau cài đặt: ghi nhận các thông báo cũ để tránh báo dồn
        const initialIds = items.map((item) => String(item.id || '')).filter(Boolean).slice(0, 100);
        localStorage.setItem(ANDROID_NOTIFIED_IDS_KEY, JSON.stringify(initialIds));
        return;
      }

      const parsed = JSON.parse(raw);
      const seen = new Set(Array.isArray(parsed) ? parsed.map(String) : []);
      const newlyArrived = [];

      for (const item of items) {
        const id = String(item?.id || '');
        if (!id) continue;
        if (!seen.has(id)) {
          seen.add(id);
          if (!item.isRead) {
            newlyArrived.push(item);
          }
        }
      }

      if (newlyArrived.length > 0) {
        const merged = [...Array.from(seen)].slice(-100);
        localStorage.setItem(ANDROID_NOTIFIED_IDS_KEY, JSON.stringify(merged));
        newlyArrived.slice(0, 3).forEach((item, idx) => {
          const numericId = Math.abs(
            Array.from(String(item.id || idx)).reduce((acc, ch) => ((acc * 31) + ch.charCodeAt(0)) | 0, 17)
          ) || (2000 + idx);
          void showAndroidLocalNotification({
            id: numericId,
            tieuDe: item.title || 'Thông báo mới',
            noiDung: item.body || 'Bạn có thông báo mới trong hệ thống.'
          });
        });
      }
    } catch {
      // Ignore storage or notification errors
    }
  }

  isLoggedIn() {
    return Boolean(getAuthToken() && window.currentUser);
  }

  canComposePush() {
    return Boolean(window.isAdminLoggedIn || window.isTeacherLoggedIn);
  }

  isAdmin() {
    return Boolean(
      window.isAdminLoggedIn ||
      String(window.currentUser?.role || '').trim().toLowerCase() === 'admin'
    );
  }

  attachServiceWorkerListeners() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.addEventListener('message', async (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'PUSH_RECEIVED_SYNC') {
        if (this.isLoggedIn()) {
          await this.refreshInbox();
        }
        const title = msg.payload?.title || 'Thông báo mới';
        const body = msg.payload?.body || '';
        const inExam =
          typeof window.appVersionManager?.isStudentExamInProgress === 'function' &&
          window.appVersionManager.isStudentExamInProgress();
        if (!inExam && typeof window.showToast === 'function') {
          window.showToast(`🔔 ${title}${body ? ': ' + body : ''}`, 'info');
        }
        return;
      }

      if (msg.type === 'PUSH_RECEIVED_CHIME') {
        this.triggerNotificationChimeSafe();
        return;
      }

      if (msg.type === 'OPEN_NOTIFICATION_CENTER') {
        this.openModal({ tab: 'inbox', highlightNotifId: msg.notifId || '' });
        return;
      }

      if (msg.type === 'PUSH_SUBSCRIPTION_CHANGED' && msg.subscription && this.isLoggedIn()) {
        await saveSubscriptionToServer(msg.subscription);
        await this.refreshDeviceState();
      }
    });
  }

  checkInitialNotificationIntent() {
    try {
      const url = new URL(window.location.href);
      const shouldOpen = url.searchParams.get('open_notifications') === '1';
      const notifId = url.searchParams.get('notif_id') || '';
      if (shouldOpen) {
        url.searchParams.delete('open_notifications');
        url.searchParams.delete('notif_id');
        window.history.replaceState(window.history.state, '', url.toString());
        setTimeout(() => {
          this.openModal({ tab: 'inbox', highlightNotifId: notifId });
        }, 700);
      } else {
        setTimeout(() => {
          void requestPendingNotifClickFromSw();
        }, 900);
      }
    } catch {
      // Ignore URL parse error
    }
  }

  async handleAuthStateChanged() {
    if (!this.isLoggedIn()) {
      this.notifications = [];
      this.unreadCount = 0;
      this.hasLoadedInboxOnce = false;
      this.knownUnreadIds.clear();
      this.selectedNotificationIds.clear();
      this.pendingDeleteConfirm = false;
      this.dbNotifications = [];
      this.dbTotal = 0;
      this.dbTotalAll = 0;
      this.dbPage = 1;
      this.dbTotalPages = 1;
      this.dbHasLoadedOnce = false;
      this.dbError = '';
      this.selectedDbNotificationIds.clear();
      this.pendingDbDeleteConfirm = false;
      this.overview = null;
      this.deviceEndpoint = '';
      if (this.isNativeAndroid) {
        await clearAndroidBackgroundNotificationSession();
        if (this.androidFcmToken) {
          void deleteAndroidFcmTokenFromServer(this.androidFcmToken);
        }
        await this.syncNativeAndroidNotifPermission();
      } else {
        this.deviceSubscribed = false;
        this.updateHeaderIndicators();
      }
      await syncAppBadgeToSw(0);
      if (this.isOpen) this.renderModal();
      return;
    }

    // Set sensible default target for teacher vs admin
    this.composeState.targetType = this.isAdmin() ? 'all' : 'role';
    this.composeState.targetValue = this.isAdmin() ? '' : 'student';

    // Silently re-sync subscription if user already granted Notification permission
    if (!this.isNativeAndroid) {
      try {
        await syncPushSubscriptionIfGranted();
      } catch (_) {}
    }

    await Promise.allSettled([
      this.refreshDeviceState(),
      this.refreshInbox()
    ]);

    if (this.isNativeAndroid) {
      const seenIds = (this.notifications || []).map((n) => String(n?.id || '')).filter(Boolean);
      await this.ensureAndroidBackgroundDeliveryActive(seenIds);
    }

    if (this.isOpen) this.renderModal();
  }

  async refreshDeviceState() {
    const [vapidStatus, currentSub, overviewRes, nativePerm, bgCaps] = await Promise.all([
      fetchPushPublicKeyStatus(),
      this.isNativeAndroid ? Promise.resolve(null) : getCurrentDeviceSubscription(),
      this.isLoggedIn() ? fetchPushSubscriptionsOverview() : Promise.resolve({ ok: false }),
      this.isNativeAndroid ? checkAndroidNotificationPermission() : Promise.resolve(null),
      this.isNativeAndroid ? checkAndroidBackgroundPushCapabilities() : Promise.resolve(null)
    ]);

    this.vapidStatus = vapidStatus;
    this.overview = overviewRes.ok ? overviewRes.data : null;

    if (this.isNativeAndroid && nativePerm) {
      this.nativeNotifPermission = nativePerm;
      if (bgCaps) this.androidBgCaps = bgCaps;
      this.deviceEndpoint = this.androidFcmToken ? `fcm://${this.androidFcmToken}` : '';
      this.deviceSubscribed = Boolean(nativePerm.daCapQuyen);
    } else if (currentSub) {
      const myEndpoints = Array.isArray(this.overview?.myEndpoints) ? this.overview.myEndpoints : [];
      this.deviceEndpoint = currentSub.endpoint;
      this.deviceSubscribed = myEndpoints.length > 0
        ? myEndpoints.includes(currentSub.endpoint)
        : getBrowserPushPermission() === 'granted';
    } else {
      this.deviceEndpoint = '';
      this.deviceSubscribed = false;
    }

    this.updateHeaderIndicators();
  }

  async refreshInbox() {
    if (!this.isLoggedIn()) {
      this.notifications = [];
      this.unreadCount = 0;
      this.hasLoadedInboxOnce = false;
      this.knownUnreadIds.clear();
      this.updateHeaderIndicators();
      return;
    }
    this.lastInboxPollAtMs = Date.now();
    const res = await fetchNotificationsInbox();
    if (res.ok) {
      const incomingUnread = (res.items || []).filter((n) => !n?.isRead && n?.id);
      if (this.hasLoadedInboxOnce && !this.isNativeAndroid) {
        const hasBrandNewUnread = incomingUnread.some((n) => !this.knownUnreadIds.has(String(n.id)));
        if (hasBrandNewUnread && document.visibilityState === 'visible') {
          this.triggerNotificationChimeSafe();
        }
      }
      this.hasLoadedInboxOnce = true;
      this.knownUnreadIds = new Set(incomingUnread.map((n) => String(n.id)));

      this.notifications = res.items;
      this.unreadCount = res.unreadCount;
      this.pruneSelectedNotificationIds();
      this.updateHeaderIndicators();
      await syncAppBadgeToSw(this.unreadCount);
      this.notifyNewInboxItemsOnAndroid(res.items);
      if (this.isNativeAndroid) {
        const ids = (res.items || []).map((n) => String(n?.id || '')).filter(Boolean);
        void syncAndroidBackgroundNotificationSession({
          authToken: getAuthToken(),
          tenantPrefix: this.getCurrentTenantPrefixForNative(),
          seenIds: ids
        });
      }
    }
  }

  updateHeaderIndicators() {
    const headerBadge = document.getElementById('push-notif-badge');
    const sidebarBadge = document.getElementById('sidebar-push-notif-badge');
    const headerDot = document.getElementById('push-notif-dot');

    const countText = this.unreadCount > 99 ? '99+' : String(this.unreadCount);
    if (headerBadge) {
      if (this.unreadCount > 0) {
        headerBadge.textContent = countText;
        headerBadge.classList.remove('hidden');
      } else {
        headerBadge.classList.add('hidden');
      }
    }
    if (sidebarBadge) {
      if (this.unreadCount > 0) {
        sidebarBadge.textContent = countText;
        sidebarBadge.classList.remove('hidden');
      } else {
        sidebarBadge.classList.add('hidden');
      }
    }
    if (headerDot) {
      if (this.deviceSubscribed && this.unreadCount === 0) {
        headerDot.classList.remove('hidden');
      } else {
        headerDot.classList.add('hidden');
      }
    }
  }

  ensureModalRoot() {
    let root = document.getElementById('push-notification-modal-root');
    const activeFs =
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement;
    const parent = activeFs || document.body;
    if (!root) {
      root = document.createElement('div');
      root.id = 'push-notification-modal-root';
      parent.appendChild(root);
    } else if (root.parentElement !== parent) {
      parent.appendChild(root);
    }
    return root;
  }

  async openModal(options = {}) {
    if (options.tab === 'db_admin' && this.isAdmin()) {
      this.activeTab = 'db_admin';
    } else if (options.tab === 'compose' && this.canComposePush()) {
      this.activeTab = 'compose';
    } else if (options.tab === 'inbox') {
      this.activeTab = 'inbox';
    } else if (this.activeTab === 'db_admin' && !this.isAdmin()) {
      this.activeTab = 'inbox';
    }
    if (options.highlightNotifId) {
      this.highlightNotifId = String(options.highlightNotifId);
    }

    this.isOpen = true;
    this.isLoading = true;
    this.renderModal();

    const tasks = [
      this.refreshDeviceState(),
      this.refreshInbox()
    ];
    if (this.activeTab === 'db_admin' && this.isAdmin()) {
      tasks.push(this.refreshAdminDbNotifications());
    }
    await Promise.allSettled(tasks);

    // Auto mark highlighted notification as read
    if (this.highlightNotifId && this.isLoggedIn()) {
      const matched = this.notifications.find((n) => n.id === this.highlightNotifId && !n.isRead);
      if (matched) {
        const res = await markNotificationRead({ notificationId: this.highlightNotifId });
        if (res.ok) {
          this.notifications = res.items;
          this.unreadCount = res.unreadCount;
          this.updateHeaderIndicators();
          await syncAppBadgeToSw(this.unreadCount);
        }
      }
    }

    this.isLoading = false;
    this.renderModal();
  }

  closeModal() {
    this.isOpen = false;
    this.showDeviceStatusPanel = false;
    this.showBatteryGuide = false;
    this.highlightNotifId = '';
    this.selectedNotificationIds.clear();
    this.pendingDeleteConfirm = false;
    this.selectedDbNotificationIds.clear();
    this.pendingDbDeleteConfirm = false;
    const root = document.getElementById('push-notification-modal-root');
    if (root) root.innerHTML = '';
  }

  toggleDeviceStatusPanel() {
    this.showDeviceStatusPanel = !this.showDeviceStatusPanel;
    this.renderModal();
  }

  toggleBatteryGuide() {
    this.showBatteryGuide = !this.showBatteryGuide;
    this.renderModal();
  }

  openBatteryGuide() {
    this.showDeviceStatusPanel = true;
    this.showBatteryGuide = true;
    this.renderModal();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const el = document.getElementById('push-android-battery-guide-panel');
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }
  }

  selectBatteryGuideBrand(brandKey) {
    const valid = ANDROID_BATTERY_GUIDE_BRANDS.some((b) => b.key === brandKey);
    if (!valid) return;
    this.batteryGuideBrand = brandKey;
    this.showBatteryGuide = true;
    this.renderModal();
  }

  switchTab(tab) {
    if (tab === 'compose' && !this.canComposePush()) return;
    if (tab === 'db_admin' && !this.isAdmin()) return;
    this.activeTab = tab;
    this.renderModal();
    if (tab === 'db_admin' && this.isAdmin()) {
      void this.refreshAdminDbNotifications();
    }
  }

  async handleEnablePush() {
    if (this.isTogglingPush) return;
    this.isTogglingPush = true;
    this.renderModal();
    try {
      const res = await registerPushSubscriptionForUser({ requestPermission: true });
      if (res.ok) {
        if (typeof window.showToast === 'function') {
          window.showToast('🔔 Đã bật thông báo đẩy thành công trên thiết bị này!', 'success');
        }
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast(res.error || 'Không thể bật thông báo đẩy.', 'error');
        }
      }
      await this.refreshDeviceState();
    } finally {
      this.isTogglingPush = false;
      this.renderModal();
    }
  }

  async handleDisablePush() {
    if (this.isTogglingPush) return;
    this.isTogglingPush = true;
    this.renderModal();
    try {
      const res = await unsubscribePushForCurrentDevice();
      if (res.ok) {
        if (typeof window.showToast === 'function') {
          window.showToast('🔕 Đã tắt thông báo đẩy trên thiết bị này.', 'info');
        }
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast(res.error || 'Không thể tắt thông báo đẩy.', 'error');
        }
      }
      await this.refreshDeviceState();
    } finally {
      this.isTogglingPush = false;
      this.renderModal();
    }
  }

  async handleSendSelfTest() {
    if (this.isTestingSelf) return;
    this.isTestingSelf = true;
    this.renderModal();
    try {
      const summary = await dispatchChunkedWebPush({
        title: 'Kiểm tra thông báo đẩy thành công',
        body: `Thiết bị của ${window.currentUser?.full_name || window.currentUser?.username || 'bạn'} đã sẵn sàng nhận thông báo ngay cả khi tắt màn hình.`,
        targetType: 'self',
        tag: 'self-test-' + Date.now(),
        urgency: 'high'
      });

      if (summary.ok && summary.sent > 0) {
        if (typeof window.showToast === 'function') {
          window.showToast(`✅ Đã gửi thử thành công tới ${summary.sent} thiết bị của bạn!`, 'success');
        }
        await this.refreshInbox();
      } else if (summary.ok && summary.totalDevices === 0) {
        if (typeof window.showToast === 'function') {
          window.showToast('⚠️ Thiết bị chưa được đăng ký nhận thông báo. Hãy bấm "Bật thông báo đẩy" trước.', 'warning');
        }
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast(summary.error || 'Gửi thử thông báo đẩy thất bại.', 'error');
        }
      }
    } finally {
      this.isTestingSelf = false;
      this.renderModal();
    }
  }

  async handleRequestAndroidNotifPermission() {
    if (!this.isNativeAndroid || this.isRequestingNativeNotif) return;
    this.isRequestingNativeNotif = true;
    this.renderModal();
    try {
      const res = await requestAndroidNotificationPermission();
      this.nativeNotifPermission = res;
      this.deviceSubscribed = Boolean(res.daCapQuyen);
      this.updateHeaderIndicators();

      if (res.daCapQuyen) {
        if (typeof window.showToast === 'function') {
          window.showToast('✅ Đã bật chế độ nhận thông báo cho ứng dụng Android!', 'success');
        }
        void showAndroidLocalNotification({
          id: 9002,
          tieuDe: 'Đã bật thông báo thành công',
          noiDung: 'Ứng dụng Kiểm Tra Trực Tuyến sẽ gửi thông báo lịch thi, điểm số và tin quan trọng cho bạn.'
        });
      } else if (res.daMoCaiDat) {
        if (typeof window.showToast === 'function') {
          window.showToast('⚙️ Hãy gạt bật "Cho phép thông báo" trong màn hình Cài đặt vừa mở rồi quay lại ứng dụng.', 'info');
        }
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast('⚠️ Bạn chưa cho phép nhận thông báo. Nhấn lại nút kích hoạt hoặc mở Cài đặt thông báo để bật.', 'warning');
        }
      }
    } catch {
      if (typeof window.showToast === 'function') {
        window.showToast('Không thể mở hộp thoại xin quyền. Đang mở Cài đặt thông báo của máy...', 'warning');
      }
      await openAndroidNotificationSettings();
    } finally {
      this.isRequestingNativeNotif = false;
      await this.syncNativeAndroidNotifPermission();
      this.renderModal();
    }
  }

  async handleOpenAndroidNotifSettings() {
    if (!this.isNativeAndroid) return;
    const opened = await openAndroidNotificationSettings();
    if (opened && typeof window.showToast === 'function') {
      window.showToast('⚙️ Hãy bật mục "Hiển thị thông báo" rồi quay lại ứng dụng.', 'info');
    }
  }

  async handleToggleAndroidBatteryOptimization() {
    if (this.isRequestingBatteryOptimization) return;

    if (!this.isNativeAndroid) {
      this.showDeviceStatusPanel = true;
      this.showBatteryGuide = true;
      this.renderModal();
      if (typeof window.showToast === 'function') {
        window.showToast(
          '🔋 Đã mở hướng dẫn tắt tiết kiệm pin Android ngay bên dưới. Hộp thoại tự động chỉ mở trong ứng dụng Android APK.',
          'info'
        );
      }
      return;
    }

    this.isRequestingBatteryOptimization = true;
    this.renderModal();
    try {
      const wasUnrestricted = this.androidBgCaps?.khongHanChePin !== false;
      const res = await requestAndroidBatteryOptimizationToggle({
        preferDialog: !wasUnrestricted
      });

      await this.syncNativeAndroidNotifPermission();
      const isNowUnrestricted = this.androidBgCaps?.khongHanChePin !== false;

      if (typeof window.showToast === 'function') {
        if (!wasUnrestricted && isNowUnrestricted) {
          window.showToast('✅ Đã tắt chế độ tiết kiệm pin cho ứng dụng! Thiết bị sẽ nhận thông báo đẩy ổn định nhất.', 'success');
        } else if (res?.mode === 'request_dialog' && !isNowUnrestricted) {
          window.showToast('⚠️ Bạn chưa cho phép tắt tiết kiệm pin. Hãy nhấn bật lại và chọn "Cho phép / Không hạn chế".', 'warning');
        } else if (res?.ok) {
          window.showToast(
            isNowUnrestricted
              ? '⚙️ Trong màn hình Cài đặt vừa mở, hãy chọn mục "Pin" để bật/tắt chế độ tiết kiệm pin theo nhu cầu.'
              : '🔋 Hãy chọn "Kiểm Tra TT" → "Không hạn chế (Unrestricted)" rồi quay lại ứng dụng.',
            'info'
          );
        } else {
          window.showToast('❌ Không thể mở hộp thoại tắt tiết kiệm pin trên thiết bị này.', 'error');
        }
      }
    } finally {
      this.isRequestingBatteryOptimization = false;
      this.renderModal();
    }
  }

  async handleOpenAndroidBatterySettings() {
    await this.handleToggleAndroidBatteryOptimization();
  }

  async handleSendAndroidNativeTest() {
    if (!this.isNativeAndroid || this.isTestingNativeNotif) return;
    this.isTestingNativeNotif = true;
    this.renderModal();
    try {
      const perm = await this.syncNativeAndroidNotifPermission();
      if (!perm.daCapQuyen) {
        await this.handleRequestAndroidNotifPermission();
        return;
      }
      // Nếu đã đăng ký FCM thực trên máy chủ, gửi thử end-to-end qua FCM HTTP v1 để kiểm chứng luồng đẩy khi tắt màn hình
      if (this.isLoggedIn() && this.androidFcmToken && this.vapidStatus?.fcmReadyToSend) {
        const summary = await dispatchChunkedWebPush({
          title: 'Kiểm tra thông báo đẩy Android (FCM)',
          body: 'Thiết bị Android APK đã sẵn sàng nhận thông báo ngay cả khi đóng ứng dụng và tắt màn hình!',
          targetType: 'self',
          tag: 'android-fcm-test-' + Date.now(),
          urgency: 'high'
        });
        if (summary.ok && summary.sent > 0) {
          if (typeof window.showToast === 'function') {
            window.showToast('✅ Đã gửi thử qua máy chủ đẩy (FCM) thành công!', 'success');
          }
          await this.refreshInbox();
          return;
        }
      }
      const res = await showAndroidLocalNotification({
        id: Math.floor(Date.now() % 100000),
        tieuDe: 'Kiểm tra thông báo Android thành công',
        noiDung: 'Ứng dụng Kiểm Tra Trực Tuyến đã sẵn sàng nhận thông báo có âm thanh & rung trên máy này.'
      });
      if (res.ok) {
        if (typeof window.showToast === 'function') {
          window.showToast('✅ Đã gửi thông báo thử nghiệm lên thanh trạng thái Android!', 'success');
        }
      } else if (typeof window.showToast === 'function') {
        window.showToast(res.error || 'Không thể gửi thông báo thử nghiệm.', 'error');
      }
    } finally {
      this.isTestingNativeNotif = false;
      this.renderModal();
    }
  }

  async handleMarkRead(notificationId) {
    const res = await markNotificationRead({ notificationId });
    if (res.ok) {
      this.notifications = res.items;
      this.unreadCount = res.unreadCount;
      this.updateHeaderIndicators();
      await syncAppBadgeToSw(this.unreadCount);
      this.renderModal();
    }
  }

  async handleMarkAllRead() {
    const res = await markNotificationRead({ markAll: true });
    if (res.ok) {
      this.notifications = res.items;
      this.unreadCount = res.unreadCount;
      this.updateHeaderIndicators();
      await syncAppBadgeToSw(this.unreadCount);
      if (typeof window.showToast === 'function') {
        window.showToast('✅ Đã đánh dấu tất cả thông báo là đã đọc.', 'success');
      }
      this.renderModal();
    }
  }

  pruneSelectedNotificationIds() {
    const validIds = new Set((this.notifications || []).map((n) => String(n.id)));
    for (const id of Array.from(this.selectedNotificationIds)) {
      if (!validIds.has(id)) {
        this.selectedNotificationIds.delete(id);
      }
    }
    if (this.selectedNotificationIds.size === 0) {
      this.pendingDeleteConfirm = false;
    }
  }

  toggleSelectNotification(notificationId) {
    if (!this.isAdmin() || this.isDeletingNotifications) return;
    const id = String(notificationId || '').trim();
    if (!id) return;
    if (this.selectedNotificationIds.has(id)) {
      this.selectedNotificationIds.delete(id);
    } else {
      this.selectedNotificationIds.add(id);
    }
    if (this.selectedNotificationIds.size === 0) {
      this.pendingDeleteConfirm = false;
    }
    this.renderModal();
  }

  toggleSelectAllNotifications() {
    if (!this.isAdmin() || this.isDeletingNotifications) return;
    const allIds = (this.notifications || []).map((n) => String(n.id)).filter(Boolean);
    const allSelected = allIds.length > 0 && allIds.every((id) => this.selectedNotificationIds.has(id));
    if (allSelected) {
      this.selectedNotificationIds.clear();
      this.pendingDeleteConfirm = false;
    } else {
      allIds.forEach((id) => this.selectedNotificationIds.add(id));
    }
    this.renderModal();
  }

  clearNotificationSelection() {
    if (this.isDeletingNotifications) return;
    this.selectedNotificationIds.clear();
    this.pendingDeleteConfirm = false;
    this.renderModal();
  }

  requestDeleteSelectedNotifications() {
    if (!this.isAdmin() || this.isDeletingNotifications) return;
    if (this.selectedNotificationIds.size === 0) return;
    this.pendingDeleteConfirm = true;
    this.renderModal();
  }

  cancelDeleteSelectedNotifications() {
    if (this.isDeletingNotifications) return;
    this.pendingDeleteConfirm = false;
    this.renderModal();
  }

  async confirmDeleteSelectedNotifications() {
    if (!this.isAdmin() || this.isDeletingNotifications) return;
    const idsToDelete = Array.from(this.selectedNotificationIds);
    if (idsToDelete.length === 0) return;

    this.isDeletingNotifications = true;
    this.renderModal();
    try {
      const res = await deleteNotificationsAdmin(idsToDelete);
      if (res.ok) {
        this.notifications = res.items;
        this.unreadCount = res.unreadCount;
        this.selectedNotificationIds.clear();
        idsToDelete.forEach((id) => this.selectedDbNotificationIds.delete(id));
        this.pendingDeleteConfirm = false;
        this.updateHeaderIndicators();
        await syncAppBadgeToSw(this.unreadCount);
        if (this.dbHasLoadedOnce) {
          void this.refreshAdminDbNotifications();
        }
        if (typeof window.showToast === 'function') {
          window.showToast(`🗑️ Đã xóa ${res.deletedCount || idsToDelete.length} tin nhắn thông báo.`, 'success');
        }
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast(res.error || 'Không thể xóa tin nhắn thông báo.', 'error');
        }
      }
    } finally {
      this.isDeletingNotifications = false;
      this.renderModal();
    }
  }

  async refreshAdminDbNotifications() {
    if (!this.isAdmin() || !this.isLoggedIn()) return;
    this.dbIsLoading = true;
    this.dbError = '';
    if (this.isOpen && this.activeTab === 'db_admin') {
      this.renderModal();
    }
    try {
      const res = await fetchAdminDbNotifications({
        page: this.dbPage,
        pageSize: this.dbPageSize,
        q: this.dbSearchQuery,
        targetType: this.dbTargetTypeFilter
      });
      if (res.ok) {
        this.dbNotifications = res.items;
        this.dbTotal = res.total;
        this.dbTotalAll = res.totalAll;
        this.dbPage = res.page;
        this.dbPageSize = res.pageSize;
        this.dbTotalPages = res.totalPages;
        this.dbHasLoadedOnce = true;
      } else {
        this.dbError = res.error || 'Không thể tải danh sách thông báo từ CSDL.';
      }
    } finally {
      this.dbIsLoading = false;
      if (this.isOpen) {
        this.renderModal();
      }
    }
  }

  submitDbSearch(event) {
    if (event) event.preventDefault();
    if (!this.isAdmin()) return;
    const inputEl = document.getElementById('push-db-search-input');
    this.dbSearchQuery = String(inputEl?.value ?? this.dbSearchQuery).trim();
    this.dbPage = 1;
    void this.refreshAdminDbNotifications();
  }

  resetDbFilters() {
    if (!this.isAdmin()) return;
    this.dbSearchQuery = '';
    this.dbTargetTypeFilter = '';
    this.dbPage = 1;
    void this.refreshAdminDbNotifications();
  }

  setDbTargetFilter(val) {
    if (!this.isAdmin()) return;
    this.dbTargetTypeFilter = String(val || '').trim();
    this.dbPage = 1;
    void this.refreshAdminDbNotifications();
  }

  setDbPageSize(val) {
    if (!this.isAdmin()) return;
    const parsed = Number(val || 25) || 25;
    this.dbPageSize = Math.max(10, Math.min(100, Math.floor(parsed)));
    this.dbPage = 1;
    void this.refreshAdminDbNotifications();
  }

  goToDbPage(page) {
    if (!this.isAdmin() || this.dbIsLoading) return;
    const target = Math.max(1, Math.min(this.dbTotalPages || 1, Math.floor(Number(page || 1) || 1)));
    if (target === this.dbPage) return;
    this.dbPage = target;
    void this.refreshAdminDbNotifications();
  }

  toggleSelectDbNotification(notificationId) {
    if (!this.isAdmin() || this.isDeletingNotifications) return;
    const id = String(notificationId || '').trim();
    if (!id) return;
    if (this.selectedDbNotificationIds.has(id)) {
      this.selectedDbNotificationIds.delete(id);
    } else {
      this.selectedDbNotificationIds.add(id);
    }
    if (this.selectedDbNotificationIds.size === 0) {
      this.pendingDbDeleteConfirm = false;
    }
    this.renderModal();
  }

  toggleSelectAllDbPage() {
    if (!this.isAdmin() || this.isDeletingNotifications) return;
    const pageIds = (this.dbNotifications || []).map((n) => String(n.id)).filter(Boolean);
    const allPageSelected = pageIds.length > 0 && pageIds.every((id) => this.selectedDbNotificationIds.has(id));
    if (allPageSelected) {
      pageIds.forEach((id) => this.selectedDbNotificationIds.delete(id));
      if (this.selectedDbNotificationIds.size === 0) {
        this.pendingDbDeleteConfirm = false;
      }
    } else {
      pageIds.forEach((id) => this.selectedDbNotificationIds.add(id));
    }
    this.renderModal();
  }

  clearDbSelection() {
    if (this.isDeletingNotifications) return;
    this.selectedDbNotificationIds.clear();
    this.pendingDbDeleteConfirm = false;
    this.renderModal();
  }

  requestDeleteSelectedDbNotifications() {
    if (!this.isAdmin() || this.isDeletingNotifications) return;
    if (this.selectedDbNotificationIds.size === 0) return;
    this.pendingDbDeleteConfirm = true;
    this.renderModal();
  }

  cancelDeleteSelectedDbNotifications() {
    if (this.isDeletingNotifications) return;
    this.pendingDbDeleteConfirm = false;
    this.renderModal();
  }

  async confirmDeleteSelectedDbNotifications() {
    if (!this.isAdmin() || this.isDeletingNotifications) return;
    const idsToDelete = Array.from(this.selectedDbNotificationIds);
    if (idsToDelete.length === 0) return;

    this.isDeletingNotifications = true;
    this.renderModal();
    try {
      const res = await deleteNotificationsAdmin(idsToDelete);
      if (res.ok) {
        this.notifications = res.items;
        this.unreadCount = res.unreadCount;
        this.selectedDbNotificationIds.clear();
        idsToDelete.forEach((id) => this.selectedNotificationIds.delete(id));
        this.pendingDbDeleteConfirm = false;
        this.updateHeaderIndicators();
        await syncAppBadgeToSw(this.unreadCount);
        await this.refreshAdminDbNotifications();
        if (typeof window.showToast === 'function') {
          window.showToast(`🗑️ Đã xóa vĩnh viễn ${res.deletedCount || idsToDelete.length} thông báo khỏi CSDL.`, 'success');
        }
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast(res.error || 'Không thể xóa thông báo khỏi CSDL.', 'error');
        }
      }
    } finally {
      this.isDeletingNotifications = false;
      this.renderModal();
    }
  }

  updateComposeField(field, value) {
    this.composeState[field] = value;
    if (field === 'targetType') {
      if (value === 'role') {
        this.composeState.targetValue = 'student';
      } else if (value === 'lop') {
        const firstClass = this.overview?.audienceSummary?.classes?.[0]?.name || '';
        this.composeState.targetValue = firstClass;
      } else if (value === 'donvi') {
        const firstDonvi = this.overview?.audienceSummary?.donvis?.[0]?.name || '';
        this.composeState.targetValue = firstDonvi;
      } else {
        this.composeState.targetValue = '';
      }
      this.renderModal();
    }
  }

  getEstimatedTargetDevices() {
    const summary = this.overview?.audienceSummary;
    if (!summary) return 0;
    const { targetType, targetValue } = this.composeState;
    if (targetType === 'self') return Number(this.overview?.myDevicesCount || 0);
    if (targetType === 'all') return Number(summary.totalDevices || 0);
    if (targetType === 'role') {
      if (targetValue === 'student') return Number(summary.studentDevices || 0);
      if (targetValue === 'teacher') return Number(summary.teacherDevices || 0);
      if (targetValue === 'admin') return Number(summary.adminDevices || 0);
      return 0;
    }
    if (targetType === 'lop') {
      const found = (summary.classes || []).find((c) => c.name === targetValue);
      return found ? Number(found.devices || 0) : 0;
    }
    if (targetType === 'donvi') {
      const found = (summary.donvis || []).find((d) => d.name === targetValue);
      return found ? Number(found.devices || 0) : 0;
    }
    return 0;
  }

  async handleSubmitBroadcast(event) {
    if (event) event.preventDefault();
    if (this.isSendingPush) return;

    const titleEl = document.getElementById('push-compose-title');
    const bodyEl = document.getElementById('push-compose-body');
    const title = String(titleEl?.value ?? this.composeState.title).trim();
    const body = String(bodyEl?.value ?? this.composeState.body).trim();
    this.composeState.title = title;
    this.composeState.body = body;

    if (!title || !body) {
      if (typeof window.showToast === 'function') {
        window.showToast('Vui lòng nhập đầy đủ tiêu đề và nội dung thông báo.', 'error');
      }
      return;
    }

    if ((this.composeState.targetType === 'lop' || this.composeState.targetType === 'donvi') && !this.composeState.targetValue) {
      if (typeof window.showToast === 'function') {
        window.showToast('Vui lòng chọn lớp hoặc đơn vị nhận thông báo.', 'error');
      }
      return;
    }

    this.isSendingPush = true;
    this.sendProgress = { sent: 0, failed: 0, expiredCount: 0, processed: 0, totalDevices: this.getEstimatedTargetDevices() };
    this.lastSendReport = null;
    this.renderModal();

    try {
      const result = await dispatchChunkedWebPush({
        title,
        body,
        targetType: this.composeState.targetType,
        targetValue: this.composeState.targetValue,
        urgency: this.composeState.urgency,
        tag: 'broadcast-' + Date.now(),
        onProgress: (progress) => {
          this.sendProgress = progress;
          this.renderModal();
        }
      });

      this.lastSendReport = result;
      if (result.ok) {
        this.composeState.title = '';
        this.composeState.body = '';
        if (typeof window.showToast === 'function') {
          window.showToast(
            result.totalDevices > 0
              ? `✅ Đã gửi thông báo đẩy tới ${result.sent}/${result.totalDevices} thiết bị!`
              : '✅ Đã lưu thông báo vào hộp thư hệ thống (chưa có thiết bị nào đăng ký Push trong nhóm này).',
            'success'
          );
        }
        await Promise.allSettled([this.refreshInbox(), this.refreshDeviceState()]);
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast(result.error || 'Không thể gửi thông báo đẩy.', 'error');
        }
      }
    } finally {
      this.isSendingPush = false;
      this.sendProgress = null;
      this.renderModal();
    }
  }

  renderNativeAndroidPromptBanner() {
    if (!this.isNativeAndroid) return '';
    if (this.nativeNotifPermission?.daCapQuyen) {
      if (this.androidBgCaps?.khongHanChePin !== false) return '';
      return `
        <div class="p-3 sm:p-3.5 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-xs">
          <div class="space-y-0.5 min-w-0">
            <p class="text-xs sm:text-sm font-black text-amber-950">
              🔋 Máy đang bật tiết kiệm pin cho ứng dụng
            </p>
            <p class="text-[11px] sm:text-xs text-amber-800 leading-snug">
              Tắt tối ưu hóa pin giúp hệ thống không tạm dừng thông báo đẩy khi tắt màn hình hoặc đóng ứng dụng.
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 shrink-0">
            <button type="button" onclick="window.pushNotificationController.handleToggleAndroidBatteryOptimization()" ${this.isRequestingBatteryOptimization ? 'disabled' : ''} class="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-bold text-xs shadow-sm transition cursor-pointer">
              ${this.isRequestingBatteryOptimization ? '⏳ Đang mở...' : '🔋 Tắt tiết kiệm pin'}
            </button>
            <button type="button" onclick="window.pushNotificationController.openBatteryGuide()" class="px-2.5 py-2 rounded-xl bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 font-bold text-xs transition cursor-pointer">
              📖 Hướng dẫn
            </button>
            <button type="button" onclick="window.pushNotificationController.toggleDeviceStatusPanel()" class="px-2.5 py-2 rounded-xl bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 font-bold text-xs transition cursor-pointer">
              📲 Trạng thái
            </button>
          </div>
        </div>
      `;
    }
    const isDenied = this.nativeNotifPermission?.trangThai === 'denied';
    return `
      <div class="p-3 sm:p-3.5 rounded-2xl ${isDenied ? 'bg-rose-50 border-rose-200' : 'bg-amber-50 border-amber-200'} border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-xs">
        <div class="space-y-0.5 min-w-0">
          <p class="text-xs sm:text-sm font-black ${isDenied ? 'text-rose-900' : 'text-amber-950'}">
            ${isDenied ? '🚫 Quyền nhận thông báo đang bị tắt trên Android' : '🔔 Chưa bật quyền nhận thông báo cho ứng dụng'}
          </p>
          <p class="text-[11px] sm:text-xs ${isDenied ? 'text-rose-800' : 'text-amber-800'} leading-snug">
            ${isDenied
              ? 'Nhấn nút bên dưới để mở thẳng trang Cài đặt thông báo của ứng dụng trên Android và gạt bật.'
              : 'Kích hoạt quyền nhận thông báo để không bỏ lỡ lịch thi, kết quả và tin quan trọng từ nhà trường.'}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-1.5 shrink-0">
          <button type="button" onclick="window.pushNotificationController.handleRequestAndroidNotifPermission()" ${this.isRequestingNativeNotif ? 'disabled' : ''} class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold text-xs shadow-sm transition cursor-pointer">
            ${this.isRequestingNativeNotif ? '⏳ Đang yêu cầu...' : (isDenied ? '🔔 Mở bật thông báo' : '🔔 Kích hoạt nhận thông báo')}
          </button>
          <button type="button" onclick="window.pushNotificationController.handleOpenAndroidNotifSettings()" class="px-2.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-bold text-xs transition cursor-pointer" title="Mở Cài đặt thông báo của Android">
            ⚙️ Cài đặt
          </button>
        </div>
      </div>
    `;
  }

  renderAndroidBatteryGuide() {
    const activeBrand = ANDROID_BATTERY_GUIDE_BRANDS.find((b) => b.key === this.batteryGuideBrand) || ANDROID_BATTERY_GUIDE_BRANDS[0];
    const tabsHtml = ANDROID_BATTERY_GUIDE_BRANDS.map((brand) => {
      const isActive = brand.key === activeBrand.key;
      return `
        <button
          type="button"
          onclick="window.pushNotificationController.selectBatteryGuideBrand('${brand.key}')"
          aria-pressed="${isActive ? 'true' : 'false'}"
          class="px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer border whitespace-nowrap ${isActive ? 'bg-amber-600 text-white border-amber-600 shadow-xs' : 'bg-white text-slate-700 border-amber-200 hover:bg-amber-100/70'}"
        >
          ${escapeHtml(brand.label)}
        </button>
      `;
    }).join('');

    const stepsHtml = activeBrand.steps.map((step, idx) => `
      <li class="flex items-start gap-2">
        <span class="w-4.5 h-4.5 rounded-full bg-amber-600 text-white text-[10px] font-black flex items-center justify-center shrink-0 mt-0.5">${idx + 1}</span>
        <span class="text-[11px] text-slate-700 leading-relaxed">${step}</span>
      </li>
    `).join('');

    return `
      <div id="push-android-battery-guide-panel" class="mt-2.5 p-3 rounded-xl bg-white border border-amber-200/90 space-y-2.5 shadow-2xs">
        <div class="flex items-start justify-between gap-2">
          <div class="space-y-0.5 min-w-0">
            <p class="text-[11.5px] sm:text-xs font-black text-slate-900">
              📖 Hướng dẫn bỏ hạn chế pin trên điện thoại Android
            </p>
            <p class="text-[10.5px] text-slate-600 leading-snug">
              Chọn hãng điện thoại để làm theo từng bước, giúp máy không tự ngắt thông báo khi tắt màn hình hoặc đóng ứng dụng.
            </p>
          </div>
          <button
            type="button"
            onclick="window.pushNotificationController.toggleBatteryGuide()"
            class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 text-[10.5px] font-bold transition cursor-pointer shrink-0"
            title="Thu gọn hướng dẫn"
          >
            Thu gọn
          </button>
        </div>

        <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Chọn hãng điện thoại Android">
          ${tabsHtml}
        </div>

        <div class="p-2.5 rounded-lg bg-amber-50/70 border border-amber-100 space-y-1.5">
          <p class="text-[11px] font-extrabold text-amber-950">
            ${escapeHtml(activeBrand.label)} <span class="font-semibold text-amber-800">— ${escapeHtml(activeBrand.subtitle)}</span>
          </p>
          <ol class="space-y-1.5">
            ${stepsHtml}
          </ol>
        </div>

        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-0.5">
          <p class="text-[10.5px] text-slate-600 leading-snug">
            <strong>💡 Lưu ý:</strong> Khi điện thoại bật <em>Chế độ tiết kiệm pin toàn máy</em> (biểu tượng pin vàng), Android vẫn có thể trì hoãn thông báo nền. Hãy tắt chế độ này để luôn nhận tin tức thì.
          </p>
          ${this.isNativeAndroid ? `
            <button
              type="button"
              onclick="window.pushNotificationController.handleToggleAndroidBatteryOptimization()"
              ${this.isRequestingBatteryOptimization ? 'disabled' : ''}
              class="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-[11px] font-bold transition cursor-pointer shrink-0 whitespace-nowrap"
            >
              ${this.isRequestingBatteryOptimization ? '⏳ Đang mở...' : '⚙️ Mở cài đặt pin'}
            </button>
          ` : ''}
        </div>
      </div>
    `;
  }

  renderAndroidBatteryOptimizationCard() {
    const isUnrestrictedNative = this.isNativeAndroid && this.androidBgCaps?.khongHanChePin !== false;
    const guideBtnHtml = `
      <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t ${isUnrestrictedNative ? 'border-emerald-200/80' : 'border-amber-200/70'}">
        <span class="text-[10.5px] font-semibold text-slate-600">
          Áp dụng cho Samsung, Xiaomi, Oppo, Realme, Vivo &amp; Android gốc
        </span>
        <button
          id="push-android-battery-guide-btn"
          type="button"
          onclick="window.pushNotificationController.toggleBatteryGuide()"
          aria-expanded="${this.showBatteryGuide ? 'true' : 'false'}"
          aria-controls="push-android-battery-guide-panel"
          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100/70 text-amber-900 border border-amber-300 text-[11px] font-bold transition cursor-pointer shrink-0 whitespace-nowrap"
        >
          ${this.showBatteryGuide ? '▲ Thu gọn hướng dẫn' : '📖 Hướng dẫn tắt tiết kiệm pin'}
        </button>
      </div>
    `;

    if (this.isNativeAndroid) {
      const batteryUnrestricted = this.androidBgCaps?.khongHanChePin !== false;
      const busy = this.isRequestingBatteryOptimization;
      const cardTone = batteryUnrestricted
        ? 'bg-emerald-50/80 border-emerald-200'
        : 'bg-amber-50/90 border-amber-300';
      const badgeHtml = batteryUnrestricted
        ? `<span class="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">✅ Đã tắt tiết kiệm pin (Không hạn chế)</span>`
        : `<span class="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-amber-100 text-amber-900 border border-amber-200">⚠️ Đang bật tiết kiệm pin</span>`;

      return `
        <div class="p-3 rounded-xl border ${cardTone} space-y-2.5">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div class="space-y-1 min-w-0">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-xs sm:text-[13px] font-black text-slate-900">🔋 Tắt tiết kiệm pin cho ứng dụng</span>
                ${badgeHtml}
              </div>
              <p class="text-[11px] text-slate-700 leading-relaxed">
                ${batteryUnrestricted
                  ? 'Ứng dụng đã được phép chạy không hạn chế pin. Bấm công tắc bên cạnh nếu muốn mở lại cài đặt pin hệ thống Android để điều chỉnh.'
                  : 'Bật công tắc bên cạnh để mở hộp thoại hệ thống Android cho phép tắt tiết kiệm pin, giúp nhận thông báo đẩy nhanh và ổn định nhất.'}
              </p>
            </div>
            <div class="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
              <button
                id="push-android-battery-toggle-btn"
                type="button"
                role="switch"
                aria-checked="${batteryUnrestricted ? 'true' : 'false'}"
                aria-label="Tắt tiết kiệm pin cho ứng dụng trên Android"
                ${busy ? 'disabled' : ''}
                onclick="window.pushNotificationController.handleToggleAndroidBatteryOptimization()"
                class="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl border transition cursor-pointer disabled:opacity-60 ${batteryUnrestricted ? 'bg-white border-emerald-300 hover:bg-emerald-50 text-emerald-800' : 'bg-white border-amber-400 hover:bg-amber-50 text-amber-950 shadow-xs'}"
              >
                <span class="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${batteryUnrestricted ? 'bg-emerald-600' : 'bg-slate-300'}">
                  <span class="inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${batteryUnrestricted ? 'translate-x-4.5' : 'translate-x-0.5'}"></span>
                </span>
                <span class="text-[11px] font-extrabold whitespace-nowrap">
                  ${busy ? '⏳ Đang mở...' : (batteryUnrestricted ? 'Đã tắt • Cài đặt' : 'Bật để tắt')}
                </span>
              </button>
            </div>
          </div>
          ${guideBtnHtml}
          ${this.showBatteryGuide ? this.renderAndroidBatteryGuide() : ''}
        </div>
      `;
    }

    const onAndroidBrowser = isAndroidDeviceBrowser();
    return `
      <div class="p-3 rounded-xl border bg-amber-50/75 border-amber-200 space-y-2.5">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div class="space-y-1 min-w-0">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="text-xs sm:text-[13px] font-black text-slate-900">🔋 Tắt tiết kiệm pin ứng dụng (Android)</span>
              <span class="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-amber-100 text-amber-900 border border-amber-200">${onAndroidBrowser ? '🌐 Trình duyệt Android' : '📱 Áp dụng trên Android APK'}</span>
            </div>
            <p class="text-[11px] text-slate-700 leading-relaxed">
              ${onAndroidBrowser
                ? 'Nút bật này kích hoạt trực tiếp hộp thoại tắt tiết kiệm pin hệ thống khi mở bằng ứng dụng Android APK. Trên trình duyệt, hãy xem hướng dẫn từng bước bên dưới để đặt Không hạn chế pin.'
                : 'Trên điện thoại Android (ứng dụng APK), nút bật này sẽ mở trực tiếp hộp thoại hệ thống cho phép tắt tiết kiệm pin. Bạn cũng có thể xem hướng dẫn từng bước cho các hãng máy Android ngay bên dưới.'}
            </p>
          </div>
          <button
            id="push-android-battery-toggle-btn"
            type="button"
            role="switch"
            aria-checked="false"
            aria-label="Yêu cầu tắt tiết kiệm pin trên điện thoại Android"
            onclick="window.pushNotificationController.handleToggleAndroidBatteryOptimization()"
            class="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white hover:bg-amber-50 text-amber-900 transition cursor-pointer shrink-0"
          >
            <span class="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-slate-300">
              <span class="inline-block h-4 w-4 transform translate-x-0.5 rounded-full bg-white shadow"></span>
            </span>
            <span class="text-[11px] font-extrabold whitespace-nowrap">${onAndroidBrowser ? 'Xem cách tắt' : 'Android APK'}</span>
          </button>
        </div>
        ${guideBtnHtml}
        ${this.showBatteryGuide ? this.renderAndroidBatteryGuide() : ''}
      </div>
    `;
  }

  renderDeviceStatusSection() {
    if (this.isNativeAndroid) {
      const granted = Boolean(this.nativeNotifPermission?.daCapQuyen);
      const isDenied = this.nativeNotifPermission?.trangThai === 'denied';
      const hasRealtimeFcm = Boolean(this.androidBgCaps?.coFcmNative && this.androidFcmToken && this.vapidStatus?.fcmReadyToSend);

      const statusPill = granted
        ? hasRealtimeFcm
          ? `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">✅ Đã bật Push FCM tức thì (kể cả tắt app &amp; khóa màn hình)</span>`
          : `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">✅ Đã bật thông báo + chạy nền Android</span>`
        : isDenied
          ? `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700 border border-rose-200">🚫 Đang tắt quyền thông báo trên Android</span>`
          : `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">🔕 Chưa bật quyền thông báo trên Android</span>`;

      return `
        <div class="p-3.5 sm:p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div class="space-y-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-sm font-black text-slate-900">📲 Trạng thái thiết bị hiện tại (Android)</span>
                ${statusPill}
              </div>
              <p class="text-xs text-slate-600">
                ${granted
                  ? hasRealtimeFcm
                    ? 'Thiết bị đã kết nối Firebase Cloud Messaging (FCM) và dịch vụ chạy nền Android, nhận thông báo tức thì ngay cả khi thoát app hoặc tắt màn hình.'
                    : 'Ứng dụng đã bật quyền thông báo và dịch vụ đồng bộ nền Android cấp hệ điều hành để nhận tin ngay cả khi đóng ứng dụng hoặc khóa màn hình.'
                  : 'Hệ thống Android đang chưa cho phép ứng dụng gửi thông báo. Hãy nhấn kích hoạt để yêu cầu quyền ngay.'}
              </p>
            </div>
            <div class="flex flex-wrap items-center gap-2 shrink-0">
              ${!granted ? `
                <button type="button" onclick="window.pushNotificationController.handleRequestAndroidNotifPermission()" ${this.isRequestingNativeNotif ? 'disabled' : ''} class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold text-xs shadow-sm transition cursor-pointer">
                  ${this.isRequestingNativeNotif ? '⏳ Đang yêu cầu...' : '🔔 Yêu cầu bật thông báo'}
                </button>
              ` : `
                <button type="button" onclick="window.pushNotificationController.handleSendAndroidNativeTest()" ${this.isTestingNativeNotif ? 'disabled' : ''} class="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-bold text-xs shadow-sm transition cursor-pointer">
                  ${this.isTestingNativeNotif ? '⏳ Đang gửi...' : '🧪 Gửi thử thông báo'}
                </button>
              `}
              <button type="button" onclick="window.pushNotificationController.handleOpenAndroidNotifSettings()" class="px-3 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-bold text-xs transition cursor-pointer">
                ⚙️ Cài đặt thông báo máy
              </button>
            </div>
          </div>

          ${this.renderAndroidBatteryOptimizationCard()}

          <p class="text-[11px] text-slate-600 leading-relaxed">
            ⚙️ Nhấn <strong>Cài đặt thông báo máy</strong> và đảm bảo mục <strong>Hiển thị thông báo</strong> + kênh <strong>Thông báo Kiểm tra Trực tuyến</strong> đều đang bật để kết hợp cùng cài đặt không hạn chế pin ở trên.
          </p>
        </div>
      `;
    }

    const loggedIn = this.isLoggedIn();
    const supported = isWebPushSupported();
    const permission = getBrowserPushPermission();
    const vapidReady = Boolean(this.vapidStatus?.readyToSend);
    const iosNeedsInstall = isIosDevice() && !isStandalonePwa();

    if (!loggedIn) {
      return `
        <div class="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div class="text-sm text-amber-950">
            <p class="font-bold">🔐 Vui lòng đăng nhập để bật thông báo đẩy</p>
            <p class="text-xs text-amber-800 mt-0.5">Đăng nhập tài khoản Giáo viên, Học sinh hoặc Quản trị viên để nhận thông báo trực tiếp về điện thoại và xem hộp thư.</p>
          </div>
          <button type="button" onclick="closeNotificationCenterModal(); showAdminLoginModal();" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition cursor-pointer shrink-0">
            Đăng nhập ngay
          </button>
        </div>
      `;
    }

    let statusPill = '';
    if (!supported) {
      statusPill = `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-200 text-slate-700">Chưa hỗ trợ trên trình duyệt này</span>`;
    } else if (!vapidReady) {
      statusPill = `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">⚙️ Chờ cấu hình khóa VAPID trên máy chủ</span>`;
    } else if (permission === 'denied') {
      statusPill = `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700 border border-rose-200">🚫 Đang bị chặn quyền thông báo</span>`;
    } else if (this.deviceSubscribed) {
      statusPill = `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">✅ Đã bật thông báo đẩy (${Number(this.overview?.myDevicesCount || 1)} thiết bị)</span>`;
    } else {
      statusPill = `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-sky-100 text-sky-800 border border-sky-200">🔕 Chưa bật trên thiết bị này</span>`;
    }

    return `
      <div class="p-3.5 sm:p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div class="space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-black text-slate-900">📲 Trạng thái thiết bị hiện tại</span>
              ${statusPill}
            </div>
            <p class="text-xs text-slate-600">
              ${this.deviceSubscribed
                ? 'Thiết bị này sẽ nhận thông báo tức thì kể cả khi bạn đóng trình duyệt hoặc khóa màn hình.'
                : 'Bật thông báo đẩy để nhận lịch thi, kết quả và thông báo quan trọng ngay lập tức.'}
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-2 shrink-0">
            ${supported && vapidReady && !this.deviceSubscribed ? `
              <button type="button" onclick="window.pushNotificationController.handleEnablePush()" ${this.isTogglingPush ? 'disabled' : ''} class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold text-xs shadow-sm transition cursor-pointer">
                ${this.isTogglingPush ? '⏳ Đang kích hoạt...' : '🔔 Bật thông báo đẩy'}
              </button>
            ` : ''}
            ${supported && this.deviceSubscribed ? `
              <button type="button" onclick="window.pushNotificationController.handleSendSelfTest()" ${this.isTestingSelf ? 'disabled' : ''} class="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-bold text-xs shadow-sm transition cursor-pointer">
                ${this.isTestingSelf ? '⏳ Đang gửi thử...' : '🧪 Gửi thử'}
              </button>
              <button type="button" onclick="window.pushNotificationController.handleDisablePush()" ${this.isTogglingPush ? 'disabled' : ''} class="px-3 py-2 rounded-xl bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 font-bold text-xs transition cursor-pointer">
                ${this.isTogglingPush ? '⏳...' : '🔕 Tắt'}
              </button>
            ` : ''}
          </div>
        </div>

        ${iosNeedsInstall ? `
          <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
            <strong>🍏 Lưu ý cho iPhone / iPad (iOS 16.4+):</strong> Apple chỉ hỗ trợ thông báo đẩy khi đã cài ứng dụng ra Màn hình chính từ Safari. Hãy bấm nút <strong>Cài App</strong> và làm theo hướng dẫn 3 bước cho iOS.
          </div>
        ` : ''}

        ${!vapidReady && this.vapidStatus ? `
          <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
            <strong>⚙️ Máy chủ chưa hoàn tất cấu hình VAPID:</strong> ${escapeHtml(this.vapidStatus.message)}
            ${this.isAdmin() ? `<div class="mt-1 text-[11px] text-amber-800">Quản trị viên vui lòng thiết lập <code>VAPID_PUBLIC_KEY</code>, <code>VAPID_PRIVATE_KEY</code>, <code>VAPID_SUBJECT</code> trong Cloudflare Pages → Settings → Environment Variables rồi Redeploy.</div>` : ''}
          </div>
        ` : ''}

        ${permission === 'denied' ? `
          <div class="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 leading-relaxed">
            <strong>🚫 Quyền thông báo đang bị chặn:</strong> Hãy chạm vào biểu tượng ổ khóa (hoặc Cài đặt trang web) trên thanh địa chỉ trình duyệt → mục <strong>Thông báo</strong> → chọn <strong>Cho phép</strong>, sau đó tải lại trang.
          </div>
        ` : ''}

        ${this.renderAndroidBatteryOptimizationCard()}

        <p class="text-[11px] text-slate-600 leading-relaxed">
          💡 Nên cài ứng dụng ra màn hình chính bằng nút <strong>Cài App</strong> trên Chrome để Android tạo WebAPK chuẩn, kết hợp tắt tiết kiệm pin ở mục trên để luôn nhận thông báo khi khóa màn hình.
        </p>
      </div>
    `;
  }

  renderDeviceStatusToggleIcon() {
    let dotClass = 'bg-sky-300';
    let statusTitle = 'Trạng thái thiết bị: Chưa bật thông báo đẩy (Nhấn để cài đặt)';

    if (this.isNativeAndroid) {
      if (this.nativeNotifPermission?.daCapQuyen) {
        if (this.androidBgCaps?.khongHanChePin === false) {
          dotClass = 'bg-amber-400';
          statusTitle = 'Android APK: Đã bật thông báo (Đang bật tiết kiệm pin — Nhấn để tắt tiết kiệm pin)';
        } else {
          dotClass = 'bg-emerald-400';
          statusTitle = 'Android APK: Đã bật quyền nhận thông báo & tắt tiết kiệm pin';
        }
      } else if (this.nativeNotifPermission?.trangThai === 'denied') {
        dotClass = 'bg-rose-400';
        statusTitle = 'Android APK: Quyền thông báo đang bị tắt (Nhấn để bật lại)';
      } else {
        dotClass = 'bg-amber-400';
        statusTitle = 'Android APK: Chưa bật quyền nhận thông báo (Nhấn để kích hoạt)';
      }
    } else {
      const loggedIn = this.isLoggedIn();
      const supported = isWebPushSupported();
      const permission = getBrowserPushPermission();
      const vapidReady = Boolean(this.vapidStatus?.readyToSend);

      if (!loggedIn) {
        dotClass = 'bg-amber-300';
        statusTitle = 'Trạng thái thiết bị: Chưa đăng nhập (Nhấn để xem)';
      } else if (!supported) {
        dotClass = 'bg-slate-400';
        statusTitle = 'Trạng thái thiết bị: Trình duyệt chưa hỗ trợ Web Push (Nhấn để xem)';
      } else if (!vapidReady) {
        dotClass = 'bg-amber-400';
        statusTitle = 'Trạng thái thiết bị: Chờ cấu hình VAPID trên máy chủ (Nhấn để xem)';
      } else if (permission === 'denied') {
        dotClass = 'bg-rose-400';
        statusTitle = 'Trạng thái thiết bị: Quyền thông báo đang bị chặn (Nhấn để xem hướng dẫn)';
      } else if (this.deviceSubscribed) {
        dotClass = 'bg-emerald-400';
        statusTitle = `Trạng thái thiết bị: Đã bật thông báo đẩy (${Number(this.overview?.myDevicesCount || 1)} thiết bị) — Nhấn để gửi thử / tắt`;
      }
    }

    const activeClass = this.showDeviceStatusPanel
      ? 'bg-white/25 ring-2 ring-emerald-300/80 text-white'
      : 'bg-black/20 hover:bg-black/35 text-white/90 hover:text-white';

    return `
      <button
        id="push-device-status-toggle-btn"
        type="button"
        onclick="window.pushNotificationController.toggleDeviceStatusPanel()"
        class="relative w-9 h-9 rounded-full ${activeClass} flex items-center justify-center transition cursor-pointer shrink-0"
        title="${escapeHtml(statusTitle)}"
        aria-label="Trạng thái thiết bị hiện tại"
        aria-expanded="${this.showDeviceStatusPanel ? 'true' : 'false'}"
      >
        <svg class="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.1">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
        </svg>
        <span class="absolute top-1 right-1 w-2.5 h-2.5 rounded-full ${dotClass} ring-2 ring-emerald-900"></span>
      </button>
    `;
  }

  renderInboxTab() {
    if (!this.isLoggedIn()) {
      return `
        <div class="py-10 text-center space-y-3">
          <p class="text-slate-600 text-sm font-medium">Đăng nhập để xem lịch sử thông báo của bạn.</p>
          <button type="button" onclick="closeNotificationCenterModal(); showAdminLoginModal();" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition cursor-pointer">
            🔐 Đăng nhập ngay
          </button>
        </div>
      `;
    }

    if (this.isLoading) {
      return `
        <div class="py-10 text-center text-slate-500 text-sm">
          ⏳ Đang tải danh sách thông báo...
        </div>
      `;
    }

    if (!this.notifications.length) {
      return `
        <div class="py-10 text-center space-y-2">
          <div class="text-3xl">📭</div>
          <p class="text-sm font-bold text-slate-700">Chưa có thông báo nào</p>
          <p class="text-xs text-slate-500">Khi Quản trị viên hoặc Giáo viên gửi thông báo, nội dung sẽ hiển thị tại đây.</p>
        </div>
      `;
    }

    const isAdmin = this.isAdmin();
    this.pruneSelectedNotificationIds();
    const totalCount = this.notifications.length;
    const selectedCount = isAdmin ? this.selectedNotificationIds.size : 0;
    const allSelected = isAdmin && totalCount > 0 && selectedCount === totalCount;

    return `
      <div class="space-y-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div class="flex items-center gap-2">
            ${isAdmin ? `
              <label class="inline-flex items-center gap-1.5 cursor-pointer select-none text-[11px] font-bold text-slate-700 hover:text-emerald-800">
                <input
                  type="checkbox"
                  ${allSelected ? 'checked' : ''}
                  ${this.isDeletingNotifications ? 'disabled' : ''}
                  onchange="window.pushNotificationController.toggleSelectAllNotifications()"
                  class="w-3.5 h-3.5 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer accent-rose-600"
                >
                <span>Chọn tất cả</span>
              </label>
              <span class="text-slate-300">|</span>
            ` : ''}
            <span class="text-[11px] font-bold text-slate-600">
              ${totalCount} thông báo gần nhất ${this.unreadCount > 0 ? `(${this.unreadCount} chưa đọc)` : ''}
            </span>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            ${isAdmin && selectedCount > 0 ? `
              <button type="button" onclick="window.pushNotificationController.clearNotificationSelection()" ${this.isDeletingNotifications ? 'disabled' : ''} class="text-[11px] font-bold text-slate-500 hover:text-slate-700 hover:underline cursor-pointer disabled:opacity-50">
                Bỏ chọn
              </button>
              <button type="button" onclick="window.pushNotificationController.requestDeleteSelectedNotifications()" ${this.isDeletingNotifications ? 'disabled' : ''} class="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-[11px] font-bold shadow-xs transition cursor-pointer">
                🗑️ Xóa đã chọn (${selectedCount})
              </button>
            ` : ''}
            ${this.unreadCount > 0 ? `
              <button type="button" onclick="window.pushNotificationController.handleMarkAllRead()" class="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 hover:underline cursor-pointer">
                ✓ Đánh dấu tất cả đã đọc
              </button>
            ` : ''}
          </div>
        </div>

        ${isAdmin && this.pendingDeleteConfirm && selectedCount > 0 ? `
          <div class="p-2.5 sm:p-3 rounded-xl bg-rose-50 border border-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-xs">
            <p class="text-xs font-bold text-rose-900">
              ⚠️ Xác nhận xóa vĩnh viễn <span class="underline">${selectedCount} tin nhắn</span> đã chọn khỏi hộp thư hệ thống?
            </p>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" onclick="window.pushNotificationController.cancelDeleteSelectedNotifications()" ${this.isDeletingNotifications ? 'disabled' : ''} class="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-bold transition cursor-pointer disabled:opacity-50">
                Hủy
              </button>
              <button type="button" onclick="window.pushNotificationController.confirmDeleteSelectedNotifications()" ${this.isDeletingNotifications ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold shadow-xs transition cursor-pointer">
                ${this.isDeletingNotifications ? '⏳ Đang xóa...' : `✓ Xác nhận xóa (${selectedCount})`}
              </button>
            </div>
          </div>
        ` : ''}

        <div class="space-y-1.5">
          ${this.notifications.map((item) => {
            const itemId = String(item.id);
            const isSelected = isAdmin && this.selectedNotificationIds.has(itemId);
            const isHighlighted = this.highlightNotifId && item.id === this.highlightNotifId;
            const unreadClass = isSelected
              ? 'bg-rose-50/60 border-rose-300 ring-1 ring-rose-300'
              : !item.isRead
                ? 'bg-emerald-50/85 border-emerald-300 shadow-xs'
                : 'bg-white border-slate-200';
            const highlightClass = isHighlighted ? 'ring-2 ring-amber-400' : '';
            return `
              <div class="px-2.5 py-2 sm:px-3 sm:py-2 rounded-xl border ${unreadClass} ${highlightClass} transition">
                <div class="flex items-start justify-between gap-2">
                  <div class="flex items-start gap-2 min-w-0 flex-1">
                    ${isAdmin ? `
                      <input
                        type="checkbox"
                        ${isSelected ? 'checked' : ''}
                        ${this.isDeletingNotifications ? 'disabled' : ''}
                        onchange="window.pushNotificationController.toggleSelectNotification('${escapeHtml(itemId)}')"
                        aria-label="Chọn tin nhắn để xóa"
                        class="mt-0.5 w-4 h-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer accent-rose-600 shrink-0"
                      >
                    ` : ''}
                    <div class="min-w-0 flex-1">
                      <div class="flex items-start gap-1.5">
                        ${renderNotificationTitleIcon(item)}
                        <h4 class="text-[13px] sm:text-sm font-extrabold text-slate-900 leading-tight break-words min-w-0 flex-1">${escapeHtml(item.title)}</h4>
                      </div>
                      <p class="mt-0.5 text-xs sm:text-[13px] text-slate-700 whitespace-pre-line break-words leading-snug">${escapeHtml(item.body)}</p>
                    </div>
                  </div>
                  ${!item.isRead ? `
                    <button type="button" onclick="window.pushNotificationController.handleMarkRead('${escapeHtml(item.id)}')" class="shrink-0 px-2 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[10.5px] font-bold cursor-pointer">
                      Đã đọc
                    </button>
                  ` : ''}
                </div>
                <div class="mt-1.5 pt-1 border-t border-slate-200/60 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px] text-slate-500 leading-tight">
                  <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <span class="font-semibold text-slate-700">👤 ${escapeHtml(item.senderName)}</span>
                    <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">${escapeHtml(formatTargetBadge(item.targetType, item.targetValue))}</span>
                    ${this.canComposePush() && (item.sentCount > 0 || item.failedCount > 0) ? `
                      <span class="text-emerald-700 font-semibold">Gửi: ${item.sentCount}${item.failedCount > 0 ? ` • Lỗi: ${item.failedCount}` : ''}</span>
                    ` : ''}
                  </div>
                  <span class="shrink-0">🕒 ${escapeHtml(formatNotifTime(item.createdAt))}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  renderComposeTab() {
    const summary = this.overview?.audienceSummary || {};
    const isAdmin = this.isAdmin();
    const classes = Array.isArray(summary.classes) ? summary.classes : [];
    const donvis = Array.isArray(summary.donvis) ? summary.donvis : [];
    const estimatedDevices = this.getEstimatedTargetDevices();
    const pushReady = Boolean(
      this.vapidStatus?.anyChannelReady ||
      this.vapidStatus?.readyToSend ||
      this.vapidStatus?.fcmReadyToSend
    );

    return `
      <form onsubmit="window.pushNotificationController.handleSubmitBroadcast(event)" class="space-y-4">
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
          <div class="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
            <div class="text-lg font-black text-emerald-800">${Number(summary.totalDevices || 0)}</div>
            <div class="text-[11px] font-semibold text-emerald-700">Tổng thiết bị Push</div>
          </div>
          <div class="p-2.5 rounded-xl bg-sky-50 border border-sky-200">
            <div class="text-lg font-black text-sky-800">${Number(summary.studentDevices || 0)}</div>
            <div class="text-[11px] font-semibold text-sky-700">Thiết bị Học sinh</div>
          </div>
          <div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
            <div class="text-lg font-black text-amber-800">${Number(summary.teacherDevices || 0)}</div>
            <div class="text-[11px] font-semibold text-amber-700">Thiết bị Giáo viên</div>
          </div>
          <div class="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200">
            <div class="text-lg font-black text-indigo-800">${estimatedDevices}</div>
            <div class="text-[11px] font-semibold text-indigo-700">Sẽ gửi lần này</div>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1">Đối tượng nhận thông báo</label>
            <select onchange="window.pushNotificationController.updateComposeField('targetType', this.value)" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 focus:border-emerald-500 focus:outline-none">
              ${isAdmin ? `<option value="all" ${this.composeState.targetType === 'all' ? 'selected' : ''}>🌐 Toàn hệ thống</option>` : ''}
              <option value="role" ${this.composeState.targetType === 'role' ? 'selected' : ''}>${isAdmin ? '👥 Theo vai trò (Học sinh / Giáo viên / Admin)' : '🎓 Toàn bộ Học sinh thuộc phạm vi phụ trách'}</option>
              <option value="lop" ${this.composeState.targetType === 'lop' ? 'selected' : ''}>🏫 Theo Lớp cụ thể</option>
              ${isAdmin ? `<option value="donvi" ${this.composeState.targetType === 'donvi' ? 'selected' : ''}>🏢 Theo Đơn vị</option>` : ''}
              <option value="self" ${this.composeState.targetType === 'self' ? 'selected' : ''}>🧪 Chỉ thiết bị của tôi (Kiểm thử)</option>
            </select>
          </div>

          <div>
            ${this.composeState.targetType === 'role' && isAdmin ? `
              <label class="block text-xs font-bold text-slate-700 mb-1">Chọn vai trò</label>
              <select onchange="window.pushNotificationController.updateComposeField('targetValue', this.value); window.pushNotificationController.renderModal();" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 focus:border-emerald-500 focus:outline-none">
                <option value="student" ${this.composeState.targetValue === 'student' ? 'selected' : ''}>🎓 Học sinh (${Number(summary.studentDevices || 0)} thiết bị)</option>
                <option value="teacher" ${this.composeState.targetValue === 'teacher' ? 'selected' : ''}>👩‍🏫 Giáo viên (${Number(summary.teacherDevices || 0)} thiết bị)</option>
                <option value="admin" ${this.composeState.targetValue === 'admin' ? 'selected' : ''}>🛡️ Quản trị viên (${Number(summary.adminDevices || 0)} thiết bị)</option>
              </select>
            ` : this.composeState.targetType === 'lop' ? `
              <label class="block text-xs font-bold text-slate-700 mb-1">Chọn lớp</label>
              ${classes.length > 0 ? `
                <select onchange="window.pushNotificationController.updateComposeField('targetValue', this.value); window.pushNotificationController.renderModal();" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 focus:border-emerald-500 focus:outline-none">
                  ${classes.map((c) => `<option value="${escapeHtml(c.name)}" ${this.composeState.targetValue === c.name ? 'selected' : ''}>Lớp ${escapeHtml(c.name)} (${c.devices} thiết bị)</option>`).join('')}
                </select>
              ` : `
                <input type="text" value="${escapeHtml(this.composeState.targetValue)}" oninput="window.pushNotificationController.updateComposeField('targetValue', this.value)" placeholder="Nhập tên lớp (VD: 12A1)" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-800 focus:border-emerald-500 focus:outline-none">
              `}
            ` : this.composeState.targetType === 'donvi' && isAdmin ? `
              <label class="block text-xs font-bold text-slate-700 mb-1">Chọn đơn vị</label>
              ${donvis.length > 0 ? `
                <select onchange="window.pushNotificationController.updateComposeField('targetValue', this.value); window.pushNotificationController.renderModal();" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 focus:border-emerald-500 focus:outline-none">
                  ${donvis.map((d) => `<option value="${escapeHtml(d.name)}" ${this.composeState.targetValue === d.name ? 'selected' : ''}>${escapeHtml(d.name)} (${d.devices} thiết bị)</option>`).join('')}
                </select>
              ` : `
                <input type="text" value="${escapeHtml(this.composeState.targetValue)}" oninput="window.pushNotificationController.updateComposeField('targetValue', this.value)" placeholder="Nhập tên đơn vị" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-800 focus:border-emerald-500 focus:outline-none">
              `}
            ` : `
              <label class="block text-xs font-bold text-slate-700 mb-1">Độ ưu tiên gửi (Android/iOS)</label>
              <select onchange="window.pushNotificationController.updateComposeField('urgency', this.value)" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 focus:border-emerald-500 focus:outline-none">
                <option value="high" ${this.composeState.urgency === 'high' ? 'selected' : ''}>⚡ Cao (Đánh thức màn hình ngay)</option>
                <option value="normal" ${this.composeState.urgency === 'normal' ? 'selected' : ''}>📩 Bình thường</option>
              </select>
            `}
          </div>
        </div>

        <div>
          <label for="push-compose-title" class="block text-xs font-bold text-slate-700 mb-1">Tiêu đề thông báo <span class="text-rose-500">*</span></label>
          <input id="push-compose-title" type="text" maxlength="120" required value="${escapeHtml(this.composeState.title)}" oninput="window.pushNotificationController.composeState.title = this.value" placeholder="VD: Thông báo mở đề kiểm tra giữa kỳ môn Toán" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-900 focus:border-emerald-500 focus:outline-none">
        </div>

        <div>
          <label for="push-compose-body" class="block text-xs font-bold text-slate-700 mb-1">Nội dung thông báo <span class="text-rose-500">*</span></label>
          <textarea id="push-compose-body" rows="3" maxlength="500" required oninput="window.pushNotificationController.composeState.body = this.value" placeholder="Nhập nội dung ngắn gọn, rõ ràng hiển thị trên màn hình khóa của học sinh/giáo viên..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:border-emerald-500 focus:outline-none">${escapeHtml(this.composeState.body)}</textarea>
        </div>

        ${this.sendProgress ? `
          <div class="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-900 space-y-1.5">
            <div class="flex items-center justify-between font-bold">
              <span>🚀 Đang gửi theo từng đợt (25 thiết bị/đợt)...</span>
              <span>${this.sendProgress.processed}/${Math.max(this.sendProgress.totalDevices, this.sendProgress.processed)}</span>
            </div>
            <div class="w-full h-2 rounded-full bg-indigo-200 overflow-hidden">
              <div class="h-full bg-indigo-600 transition-all" style="width:${this.sendProgress.totalDevices > 0 ? Math.min(100, Math.round((this.sendProgress.processed / this.sendProgress.totalDevices) * 100)) : 100}%"></div>
            </div>
          </div>
        ` : ''}

        ${this.lastSendReport ? `
          <div class="p-3.5 rounded-xl border text-xs ${this.lastSendReport.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-rose-50 border-rose-200 text-rose-900'}">
            ${this.lastSendReport.ok ? `
              <p class="font-black">✅ Hoàn tất gửi thông báo!</p>
              <p class="mt-1">Thành công: <strong>${this.lastSendReport.sent}</strong> • Thất bại: <strong>${this.lastSendReport.failed}</strong> • Tự động dọn thiết bị hết hạn: <strong>${this.lastSendReport.expiredCount}</strong> (Tổng thiết bị mục tiêu: ${this.lastSendReport.totalDevices}).</p>
            ` : `
              <p class="font-black">❌ Không thể gửi thông báo đẩy</p>
              <p class="mt-1">${escapeHtml(this.lastSendReport.error || 'Đã xảy ra lỗi.')}</p>
            `}
          </div>
        ` : ''}

        <div class="flex items-center justify-end gap-2 pt-1">
          <button type="submit" ${this.isSendingPush || !pushReady ? 'disabled' : ''} class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-50 text-white font-black text-sm shadow-md transition cursor-pointer flex items-center gap-2">
            <span>${this.isSendingPush ? '⏳ Đang gửi thông báo...' : '📢 Gửi thông báo đẩy ngay'}</span>
          </button>
        </div>
      </form>
    `;
  }

  renderDbAdminTab() {
    if (!this.isLoggedIn() || !this.isAdmin()) {
      return `
        <div class="py-10 text-center text-sm text-rose-700 font-bold">
          🛡️ Chỉ Quản trị viên mới có quyền quản lý thông báo trong cơ sở dữ liệu.
        </div>
      `;
    }

    const pageItems = Array.isArray(this.dbNotifications) ? this.dbNotifications : [];
    const pageIds = pageItems.map((n) => String(n.id)).filter(Boolean);
    const selectedCount = this.selectedDbNotificationIds.size;
    const pageSelectedCount = pageIds.filter((id) => this.selectedDbNotificationIds.has(id)).length;
    const allPageSelected = pageIds.length > 0 && pageSelectedCount === pageIds.length;
    const hasFilter = Boolean(this.dbSearchQuery || this.dbTargetTypeFilter);

    return `
      <div class="space-y-2.5">
        <!-- Summary + Search/Filter -->
        <div class="p-2.5 sm:p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="font-black text-slate-900">🗄️ Kho thông báo trong CSDL</span>
              <span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold border border-emerald-200">
                Tổng CSDL: ${this.dbTotalAll}
              </span>
              ${hasFilter ? `
                <span class="px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 font-bold border border-sky-200">
                  Khớp lọc: ${this.dbTotal}
                </span>
              ` : ''}
            </div>
            <div class="flex items-center gap-1.5">
              <label class="text-[11px] font-semibold text-slate-600" for="push-db-pagesize-select">Hiển thị:</label>
              <select
                id="push-db-pagesize-select"
                onchange="window.pushNotificationController.setDbPageSize(this.value)"
                class="px-2 py-1 rounded-lg border border-slate-300 bg-white text-[11px] font-bold text-slate-700 focus:border-emerald-500 focus:outline-none"
              >
                <option value="20" ${this.dbPageSize === 20 ? 'selected' : ''}>20 / trang</option>
                <option value="25" ${this.dbPageSize === 25 ? 'selected' : ''}>25 / trang</option>
                <option value="50" ${this.dbPageSize === 50 ? 'selected' : ''}>50 / trang</option>
                <option value="100" ${this.dbPageSize === 100 ? 'selected' : ''}>100 / trang</option>
              </select>
            </div>
          </div>

          <form onsubmit="window.pushNotificationController.submitDbSearch(event)" class="grid grid-cols-1 sm:grid-cols-12 gap-1.5">
            <input
              id="push-db-search-input"
              type="text"
              value="${escapeHtml(this.dbSearchQuery)}"
              oninput="window.pushNotificationController.dbSearchQuery = this.value"
              placeholder="Tìm tiêu đề, nội dung, người gửi, lớp, ID..."
              class="sm:col-span-6 px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:border-emerald-500 focus:outline-none"
            >
            <select
              onchange="window.pushNotificationController.setDbTargetFilter(this.value)"
              class="sm:col-span-4 px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 focus:border-emerald-500 focus:outline-none"
            >
              <option value="" ${this.dbTargetTypeFilter === '' ? 'selected' : ''}>Tất cả đối tượng gửi</option>
              <option value="all" ${this.dbTargetTypeFilter === 'all' ? 'selected' : ''}>🌐 Toàn hệ thống (all)</option>
              <option value="role" ${this.dbTargetTypeFilter === 'role' ? 'selected' : ''}>👥 Theo vai trò (role)</option>
              <option value="lop" ${this.dbTargetTypeFilter === 'lop' ? 'selected' : ''}>🏫 Theo lớp (lop)</option>
              <option value="lop_list" ${this.dbTargetTypeFilter === 'lop_list' ? 'selected' : ''}>🏫 Nhắc đề nhiều lớp (lop_list)</option>
              <option value="donvi" ${this.dbTargetTypeFilter === 'donvi' ? 'selected' : ''}>🏢 Theo đơn vị (donvi)</option>
              <option value="user" ${this.dbTargetTypeFilter === 'user' ? 'selected' : ''}>👤 Cá nhân học sinh (user)</option>
              <option value="self" ${this.dbTargetTypeFilter === 'self' ? 'selected' : ''}>🧪 Thử nghiệm (self)</option>
              <option value="explicit" ${this.dbTargetTypeFilter === 'explicit' ? 'selected' : ''}>🎯 Chỉ định (explicit)</option>
            </select>
            <div class="sm:col-span-2 flex items-center gap-1">
              <button type="submit" class="flex-1 py-1.5 px-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition cursor-pointer">
                Tìm
              </button>
              ${hasFilter ? `
                <button type="button" onclick="window.pushNotificationController.resetDbFilters()" class="py-1.5 px-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-bold transition cursor-pointer" title="Xóa bộ lọc">
                  ✕
                </button>
              ` : ''}
            </div>
          </form>
        </div>

        <!-- Bulk Selection Toolbar -->
        <div class="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div class="flex items-center gap-2">
            <label class="inline-flex items-center gap-1.5 cursor-pointer select-none text-[11px] font-bold text-slate-700 hover:text-emerald-800">
              <input
                type="checkbox"
                ${allPageSelected ? 'checked' : ''}
                ${this.isDeletingNotifications || pageItems.length === 0 ? 'disabled' : ''}
                onchange="window.pushNotificationController.toggleSelectAllDbPage()"
                class="w-3.5 h-3.5 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer accent-rose-600"
              >
              <span>Chọn trang này (${pageItems.length})</span>
            </label>
            ${selectedCount > 0 ? `
              <span class="text-[11px] font-extrabold text-rose-700">• Đã chọn ${selectedCount}</span>
            ` : ''}
          </div>
          <div class="flex flex-wrap items-center gap-2">
            ${selectedCount > 0 ? `
              <button type="button" onclick="window.pushNotificationController.clearDbSelection()" ${this.isDeletingNotifications ? 'disabled' : ''} class="text-[11px] font-bold text-slate-500 hover:text-slate-700 hover:underline cursor-pointer disabled:opacity-50">
                Bỏ chọn
              </button>
              <button type="button" onclick="window.pushNotificationController.requestDeleteSelectedDbNotifications()" ${this.isDeletingNotifications ? 'disabled' : ''} class="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-[11px] font-bold shadow-xs transition cursor-pointer">
                🗑️ Xóa khỏi CSDL (${selectedCount})
              </button>
            ` : ''}
          </div>
        </div>

        ${this.pendingDbDeleteConfirm && selectedCount > 0 ? `
          <div class="p-2.5 sm:p-3 rounded-xl bg-rose-50 border border-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-xs">
            <p class="text-xs font-bold text-rose-900">
              ⚠️ Xác nhận xóa vĩnh viễn <span class="underline">${selectedCount} thông báo</span> khỏi cơ sở dữ liệu (<code>push_notifications</code> &amp; lịch sử đã đọc)? Thao tác này không thể hoàn tác.
            </p>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" onclick="window.pushNotificationController.cancelDeleteSelectedDbNotifications()" ${this.isDeletingNotifications ? 'disabled' : ''} class="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-bold transition cursor-pointer disabled:opacity-50">
                Hủy
              </button>
              <button type="button" onclick="window.pushNotificationController.confirmDeleteSelectedDbNotifications()" ${this.isDeletingNotifications ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold shadow-xs transition cursor-pointer">
                ${this.isDeletingNotifications ? '⏳ Đang xóa...' : `✓ Xóa vĩnh viễn (${selectedCount})`}
              </button>
            </div>
          </div>
        ` : ''}

        ${this.dbError ? `
          <div class="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800">
            ❌ ${escapeHtml(this.dbError)}
          </div>
        ` : ''}

        ${this.dbIsLoading ? `
          <div class="py-10 text-center text-slate-500 text-sm">
            ⏳ Đang truy vấn bảng <code>push_notifications</code> trong CSDL...
          </div>
        ` : pageItems.length === 0 ? `
          <div class="py-8 text-center space-y-1.5 bg-slate-50 rounded-2xl border border-slate-200">
            <div class="text-2xl">📭</div>
            <p class="text-sm font-bold text-slate-700">Không có thông báo nào trong CSDL khớp bộ lọc</p>
            ${hasFilter ? `<button type="button" onclick="window.pushNotificationController.resetDbFilters()" class="mt-1 px-3 py-1 rounded-lg bg-white border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer">Xem toàn bộ</button>` : ''}
          </div>
        ` : `
          <div class="space-y-1.5">
            ${pageItems.map((item) => {
              const itemId = String(item.id);
              const isSelected = this.selectedDbNotificationIds.has(itemId);
              return `
                <div class="px-2.5 py-2 sm:px-3 rounded-xl border ${isSelected ? 'bg-rose-50/70 border-rose-300 ring-1 ring-rose-300' : 'bg-white border-slate-200'} transition">
                  <div class="flex items-start gap-2">
                    <input
                      type="checkbox"
                      ${isSelected ? 'checked' : ''}
                      ${this.isDeletingNotifications ? 'disabled' : ''}
                      onchange="window.pushNotificationController.toggleSelectDbNotification('${escapeHtml(itemId)}')"
                      aria-label="Chọn thông báo CSDL để xóa"
                      class="mt-0.5 w-4 h-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer accent-rose-600 shrink-0"
                    >
                    <div class="min-w-0 flex-1">
                      <div class="flex items-start justify-between gap-2">
                        <div class="flex items-start gap-1.5 min-w-0 flex-1">
                          ${renderNotificationTitleIcon(item)}
                          <h4 class="text-[13px] font-extrabold text-slate-900 leading-tight break-words min-w-0 flex-1">${escapeHtml(item.title)}</h4>
                        </div>
                        <span class="text-[10px] font-mono text-slate-400 shrink-0" title="${escapeHtml(itemId)}">${escapeHtml(itemId.slice(0, 14))}${itemId.length > 14 ? '…' : ''}</span>
                      </div>
                      <p class="mt-0.5 text-xs text-slate-700 whitespace-pre-line break-words leading-snug line-clamp-2">${escapeHtml(item.body)}</p>
                      <div class="mt-1.5 pt-1 border-t border-slate-200/60 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px] text-slate-500 leading-tight">
                        <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span class="font-semibold text-slate-700">👤 ${escapeHtml(item.senderName)}</span>
                          <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">${escapeHtml(formatTargetBadge(item.targetType, item.targetValue))}</span>
                          <span class="text-emerald-700 font-semibold">Gửi: ${Number(item.sentCount || 0)}${Number(item.failedCount || 0) > 0 ? ` • Lỗi: ${item.failedCount}` : ''}</span>
                          <span class="text-sky-700 font-semibold">Đã đọc: ${Number(item.readCount || 0)}</span>
                        </div>
                        <span class="shrink-0">🕒 ${escapeHtml(formatNotifTime(item.createdAt))}</span>
                      </div>
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}

        ${this.dbTotalPages > 1 ? `
          <div class="flex items-center justify-between gap-2 pt-1 text-xs">
            <button type="button" onclick="window.pushNotificationController.goToDbPage(${this.dbPage - 1})" ${this.dbPage <= 1 || this.dbIsLoading ? 'disabled' : ''} class="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 disabled:opacity-45 border border-slate-300 font-bold text-slate-700 cursor-pointer">
              ← Trước
            </button>
            <span class="font-bold text-slate-600">
              Trang ${this.dbPage} / ${this.dbTotalPages} (${this.dbTotal} bản ghi)
            </span>
            <button type="button" onclick="window.pushNotificationController.goToDbPage(${this.dbPage + 1})" ${this.dbPage >= this.dbTotalPages || this.dbIsLoading ? 'disabled' : ''} class="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 disabled:opacity-45 border border-slate-300 font-bold text-slate-700 cursor-pointer">
              Sau →
            </button>
          </div>
        ` : ''}
      </div>
    `;
  }

  renderModal() {
    if (!this.isOpen) return;
    const root = this.ensureModalRoot();
    const canCompose = this.canComposePush();
    const isAdmin = this.isAdmin();

    root.innerHTML = `
      <div class="fixed inset-0 z-[9999998] flex items-stretch sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4 overflow-y-auto" role="dialog" aria-modal="true" aria-label="Trung tâm thông báo đẩy">
        <div class="bg-white rounded-none sm:rounded-3xl shadow-2xl w-full h-[100dvh] sm:h-auto max-h-[100dvh] sm:max-h-[92vh] sm:max-w-2xl flex flex-col overflow-hidden border-0 sm:border border-slate-200 sm:my-auto">
          <!-- Header -->
          <div class="bg-gradient-to-r from-emerald-900 via-emerald-800 to-teal-800 px-3 py-2.5 sm:px-4 sm:py-3.5 text-white flex items-center justify-between gap-2.5 shrink-0">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-9 h-9 rounded-xl bg-white/15 border border-white/20 flex items-center justify-center text-lg shrink-0">🔔</div>
              <div class="min-w-0">
                <h3 class="text-base sm:text-lg font-black tracking-tight truncate">Trung tâm thông báo đẩy</h3>
              </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              ${this.renderDeviceStatusToggleIcon()}
              <button type="button" onclick="closeNotificationCenterModal()" class="w-9 h-9 rounded-full bg-black/20 hover:bg-black/40 text-white flex items-center justify-center transition cursor-pointer shrink-0" title="Đóng">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12"/></svg>
              </button>
            </div>
          </div>

          ${canCompose ? `
            <div class="px-2.5 py-2 sm:px-4 sm:py-2.5 bg-slate-50 border-b border-slate-200 flex items-center gap-1.5 shrink-0">
              <button type="button" onclick="window.pushNotificationController.switchTab('inbox')" class="flex-1 py-1.5 px-2 rounded-xl text-xs sm:text-sm font-bold transition cursor-pointer truncate ${this.activeTab === 'inbox' ? 'bg-emerald-600 text-white shadow-sm' : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'}">
                📥 Hộp thư ${this.unreadCount > 0 ? `(${this.unreadCount})` : ''}
              </button>
              <button type="button" onclick="window.pushNotificationController.switchTab('compose')" class="flex-1 py-1.5 px-2 rounded-xl text-xs sm:text-sm font-bold transition cursor-pointer truncate ${this.activeTab === 'compose' ? 'bg-emerald-600 text-white shadow-sm' : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'}">
                📢 Gửi thông báo
              </button>
              ${isAdmin ? `
                <button type="button" onclick="window.pushNotificationController.switchTab('db_admin')" class="flex-1 py-1.5 px-2 rounded-xl text-xs sm:text-sm font-bold transition cursor-pointer truncate ${this.activeTab === 'db_admin' ? 'bg-emerald-600 text-white shadow-sm' : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'}">
                  🗄️ Quản lý CSDL
                </button>
              ` : ''}
            </div>
          ` : ''}

          <!-- Scrollable Content -->
          <div class="px-2.5 py-2 sm:px-4 sm:py-3 overflow-y-auto flex-1 space-y-2.5 custom-scrollbar">
            ${this.showDeviceStatusPanel
              ? this.renderDeviceStatusSection()
              : `
                ${this.renderNativeAndroidPromptBanner()}
                ${!this.isNativeAndroid || !this.nativeNotifPermission?.daCapQuyen || this.androidBgCaps?.khongHanChePin !== false ? `
                  <button
                    type="button"
                    onclick="window.pushNotificationController.openBatteryGuide()"
                    class="w-full px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100/80 border border-amber-200 flex items-center justify-between gap-2 text-left transition cursor-pointer"
                  >
                    <span class="text-[11.5px] font-bold text-amber-950 leading-snug">
                      🔋 Hướng dẫn tắt tiết kiệm pin Android để luôn nhận thông báo
                    </span>
                    <span class="text-[11px] font-extrabold text-amber-800 whitespace-nowrap shrink-0">
                      Xem →
                    </span>
                  </button>
                ` : ''}
              `}
            <div>
              ${this.activeTab === 'db_admin' && isAdmin
                ? this.renderDbAdminTab()
                : this.activeTab === 'compose' && canCompose
                  ? this.renderComposeTab()
                  : this.renderInboxTab()}
            </div>
          </div>

          <!-- Footer -->
          <div class="px-3 py-2 sm:px-4 sm:py-2.5 bg-slate-50 border-t border-slate-200 grid grid-cols-4 gap-2 shrink-0">
            <button type="button" onclick="closeNotificationCenterModal()" class="col-span-3 w-full py-2 px-3 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs sm:text-sm font-bold transition cursor-pointer text-center">
              Đóng
            </button>
            <button type="button" onclick="window.pushNotificationController.openModal({ tab: window.pushNotificationController.activeTab })" class="col-span-1 w-full py-2 px-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-xs sm:text-sm font-bold text-slate-700 transition cursor-pointer text-center whitespace-nowrap truncate" title="Làm mới">
              🔄 Làm mới
            </button>
          </div>
        </div>
      </div>
    `;
  }
}

if (typeof window !== 'undefined') {
  new PushNotificationController();
}

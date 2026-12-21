/**
 * Client-side Web Push Utility for PWA Android/iOS & Desktop.
 * Handles Service Worker readiness, VAPID public key lookup, subscription sync,
 * App Badge synchronization, and Cloudflare Pages Free-safe chunked push dispatch.
 */

export const CLOUDFLARE_FREE_SAFE_BATCH_SIZE = 25;
export const MAX_CONCURRENT_PUSH_BATCHES = 2;

export interface PushPublicKeyStatus {
  configured: boolean;
  readyToSend: boolean;
  publicKey: string | null;
  reasonCode: string;
  message: string;
  fcmConfigured?: boolean;
  fcmReadyToSend?: boolean;
  fcmReasonCode?: string;
  fcmMessage?: string;
  anyChannelReady?: boolean;
}

export interface PushDeviceRegistrationResult {
  ok: boolean;
  subscribed: boolean;
  endpoint?: string;
  myDevicesCount?: number;
  permission: NotificationPermission | 'unsupported';
  error?: string;
  reasonCode?: string;
}

export interface DispatchPushParams {
  title: string;
  body: string;
  targetType: 'all' | 'role' | 'lop' | 'donvi' | 'user' | 'self';
  targetValue?: string;
  url?: string;
  tag?: string;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  onProgress?: (progress: {
    sent: number;
    failed: number;
    expiredCount: number;
    processed: number;
    totalDevices: number;
  }) => void;
}

export interface DispatchPushSummary {
  ok: boolean;
  notificationId?: string;
  totalDevices: number;
  sent: number;
  failed: number;
  expiredCount: number;
  error?: string;
  reasonCode?: string;
}

export function getAuthToken(): string {
  try {
    const key =
      typeof (window as any).tenantStorageKey === 'function'
        ? (window as any).tenantStorageKey('auth_token')
        : 'auth_token';
    return localStorage.getItem(key) || localStorage.getItem('auth_token') || '';
  } catch {
    return '';
  }
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const normalized = String(base64String || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const padding = '='.repeat((4 - (normalized.length % 4)) % 4);
  const rawData = atob(normalized + padding);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function uint8ArraysEqual(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent || '') && !(window as any).MSStream;
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      (window.navigator as any)?.standalone === true
  );
}

export function isWebPushSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    window.isSecureContext !== false
  );
}

export function getBrowserPushPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export async function ensureServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    let reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg) {
      reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    }
    const readyReg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<ServiceWorkerRegistration | null>((resolve) => setTimeout(() => resolve(reg || null), 6000))
    ]);
    return readyReg || reg || null;
  } catch (err) {
    console.warn('[WebPush] Service Worker registration unavailable:', err);
    return null;
  }
}

export async function fetchPushPublicKeyStatus(): Promise<PushPublicKeyStatus> {
  try {
    const res = await fetch('/api/push-public-key', { cache: 'no-store' });
    const json = await res.json().catch(() => null);
    if (!json || typeof json !== 'object') {
      return {
        configured: false,
        readyToSend: false,
        publicKey: null,
        reasonCode: 'INVALID_RESPONSE',
        message: 'Không thể đọc trạng thái cấu hình Web Push từ máy chủ.'
      };
    }
    return {
      configured: Boolean(json.configured),
      readyToSend: Boolean(json.readyToSend),
      publicKey: json.publicKey ? String(json.publicKey) : null,
      reasonCode: String(json.reasonCode || 'UNKNOWN'),
      message: String(json.message || ''),
      fcmConfigured: Boolean(json.fcmConfigured),
      fcmReadyToSend: Boolean(json.fcmReadyToSend),
      fcmReasonCode: json.fcmReasonCode ? String(json.fcmReasonCode) : undefined,
      fcmMessage: json.fcmMessage ? String(json.fcmMessage) : undefined,
      anyChannelReady: Boolean(json.anyChannelReady ?? (json.readyToSend || json.fcmReadyToSend))
    };
  } catch (err: any) {
    return {
      configured: false,
      readyToSend: false,
      publicKey: null,
      reasonCode: 'NETWORK_ERROR',
      message: err?.message || 'Lỗi kết nối khi kiểm tra cấu hình thông báo đẩy.',
      fcmConfigured: false,
      fcmReadyToSend: false,
      anyChannelReady: false
    };
  }
}

export async function getCurrentDeviceSubscription(): Promise<PushSubscription | null> {
  if (!isWebPushSupported()) return null;
  const reg = await ensureServiceWorkerRegistration();
  if (!reg?.pushManager) return null;
  try {
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function saveSubscriptionToServer(subscriptionJson: PushSubscriptionJSON): Promise<{
  ok: boolean;
  myDevicesCount?: number;
  error?: string;
}> {
  const token = getAuthToken();
  if (!token) {
    return { ok: false, error: 'Vui lòng đăng nhập tài khoản trước khi bật thông báo đẩy.' };
  }
  try {
    const res = await fetch('/api/push-subscriptions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token
      },
      body: JSON.stringify({
        subscription: subscriptionJson,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : ''
      })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: json?.error || `Lỗi máy chủ (${res.status})` };
    }
    return {
      ok: true,
      myDevicesCount: Number(json?.data?.myDevicesCount || 1)
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Không thể lưu đăng ký thông báo lên máy chủ.' };
  }
}

export async function saveAndroidFcmTokenToServer(fcmToken: string): Promise<{
  ok: boolean;
  endpoint?: string;
  myDevicesCount?: number;
  error?: string;
}> {
  const token = getAuthToken();
  if (!token) {
    return { ok: false, error: 'Chưa đăng nhập.' };
  }
  const cleanFcm = String(fcmToken || '').trim();
  if (!cleanFcm) {
    return { ok: false, error: 'Thiếu FCM token.' };
  }
  try {
    const res = await fetch('/api/push-subscriptions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token
      },
      body: JSON.stringify({
        platform: 'android-fcm',
        fcmToken: cleanFcm,
        userAgent: typeof navigator !== 'undefined' ? `AndroidAPK ${navigator.userAgent}` : 'AndroidAPK'
      })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: json?.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      endpoint: String(json?.data?.endpoint || `fcm://${cleanFcm}`),
      myDevicesCount: Number(json?.data?.myDevicesCount || 1)
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Không thể đăng ký FCM token lên máy chủ.' };
  }
}

export async function deleteAndroidFcmTokenFromServer(fcmToken: string): Promise<boolean> {
  const token = getAuthToken();
  const cleanFcm = String(fcmToken || '').trim();
  if (!token || !cleanFcm) return false;
  try {
    await fetch('/api/push-subscriptions', {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token
      },
      body: JSON.stringify({ endpoint: `fcm://${cleanFcm}` })
    });
    return true;
  } catch {
    return false;
  }
}

export async function registerPushSubscriptionForUser(options?: {
  requestPermission?: boolean;
}): Promise<PushDeviceRegistrationResult> {
  const shouldRequestPermission = options?.requestPermission !== false;

  if (!isWebPushSupported()) {
    const iosHint =
      isIosDevice() && !isStandalonePwa()
        ? 'Trên iPhone/iPad: hãy mở bằng Safari → bấm Chia sẻ → "Thêm vào MH chính", sau đó mở App từ màn hình chính để bật thông báo đẩy.'
        : 'Trình duyệt hoặc thiết bị hiện tại chưa hỗ trợ Web Push (cần HTTPS và trình duyệt hiện đại).';
    return {
      ok: false,
      subscribed: false,
      permission: getBrowserPushPermission(),
      reasonCode: 'UNSUPPORTED',
      error: iosHint
    };
  }

  const token = getAuthToken();
  if (!token) {
    return {
      ok: false,
      subscribed: false,
      permission: getBrowserPushPermission(),
      reasonCode: 'UNAUTHENTICATED',
      error: 'Vui lòng đăng nhập tài khoản trước khi bật thông báo đẩy.'
    };
  }

  const vapidStatus = await fetchPushPublicKeyStatus();
  if (!vapidStatus.configured || !vapidStatus.publicKey) {
    return {
      ok: false,
      subscribed: false,
      permission: getBrowserPushPermission(),
      reasonCode: vapidStatus.reasonCode,
      error: vapidStatus.message || 'Máy chủ chưa cấu hình khóa VAPID.'
    };
  }

  let permission: NotificationPermission = Notification.permission;
  if (permission === 'default') {
    if (!shouldRequestPermission) {
      return {
        ok: false,
        subscribed: false,
        permission,
        reasonCode: 'PERMISSION_NOT_GRANTED',
        error: 'Người dùng chưa cấp quyền thông báo.'
      };
    }
    permission = await Notification.requestPermission();
  }

  if (permission !== 'granted') {
    return {
      ok: false,
      subscribed: false,
      permission,
      reasonCode: 'PERMISSION_DENIED',
      error:
        'Bạn đã chặn quyền Thông báo. Hãy bấm vào biểu tượng ổ khóa cạnh thanh địa chỉ (hoặc Cài đặt ứng dụng trên Android) để cho phép Thông báo rồi thử lại.'
    };
  }

  const reg = await ensureServiceWorkerRegistration();
  if (!reg?.pushManager) {
    return {
      ok: false,
      subscribed: false,
      permission,
      reasonCode: 'SW_UNAVAILABLE',
      error: 'Không thể khởi tạo Service Worker. Hãy tải lại trang và thử lại.'
    };
  }

  const appServerKeyBytes = urlBase64ToUint8Array(vapidStatus.publicKey);
  let subscription = await reg.pushManager.getSubscription();

  // If existing subscription uses a different VAPID key, unsubscribe and create a fresh one
  if (subscription?.options?.applicationServerKey) {
    const existingKeyBytes = new Uint8Array(subscription.options.applicationServerKey);
    if (!uint8ArraysEqual(existingKeyBytes, appServerKeyBytes)) {
      try {
        await subscription.unsubscribe();
      } catch {
        // Ignore unsubscribe error
      }
      subscription = null;
    }
  }

  if (!subscription) {
    try {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKeyBytes
      });
    } catch (err: any) {
      return {
        ok: false,
        subscribed: false,
        permission,
        reasonCode: 'SUBSCRIBE_FAILED',
        error: 'Không thể đăng ký Push với trình duyệt: ' + (err?.message || err)
      };
    }
  }

  const subJson = subscription.toJSON();
  const saved = await saveSubscriptionToServer(subJson);
  if (!saved.ok) {
    return {
      ok: false,
      subscribed: false,
      permission,
      reasonCode: 'SERVER_SAVE_FAILED',
      error: saved.error
    };
  }

  return {
    ok: true,
    subscribed: true,
    endpoint: subscription.endpoint,
    myDevicesCount: saved.myDevicesCount,
    permission
  };
}

export async function unsubscribePushForCurrentDevice(): Promise<{ ok: boolean; error?: string }> {
  try {
    const sub = await getCurrentDeviceSubscription();
    const token = getAuthToken();
    if (sub) {
      if (token) {
        await fetch('/api/push-subscriptions', {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + token
          },
          body: JSON.stringify({ endpoint: sub.endpoint })
        }).catch(() => {});
      }
      await sub.unsubscribe();
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Không thể tắt thông báo đẩy trên thiết bị này.' };
  }
}

export async function syncPushSubscriptionIfGranted(): Promise<PushDeviceRegistrationResult | null> {
  if (!isWebPushSupported()) return null;
  if (getBrowserPushPermission() !== 'granted') return null;
  if (!getAuthToken()) return null;
  return registerPushSubscriptionForUser({ requestPermission: false });
}

export async function syncAppBadgeToSw(count: number): Promise<void> {
  const normalized = Number.isFinite(Number(count)) && Number(count) > 0 ? Math.floor(Number(count)) : 0;
  try {
    if (normalized > 0 && typeof (navigator as any).setAppBadge === 'function') {
      await (navigator as any).setAppBadge(normalized);
    } else if (normalized === 0 && typeof (navigator as any).clearAppBadge === 'function') {
      await (navigator as any).clearAppBadge();
    }
  } catch {
    // Ignore unsupported platform
  }
  try {
    const reg = await ensureServiceWorkerRegistration();
    const target = navigator.serviceWorker?.controller || reg?.active;
    if (target) {
      target.postMessage({ type: 'SYNC_APP_BADGE', count: normalized });
    }
  } catch {
    // Ignore SW messaging error
  }
}

export async function requestPendingNotifClickFromSw(): Promise<void> {
  try {
    const reg = await ensureServiceWorkerRegistration();
    const target = navigator.serviceWorker?.controller || reg?.active;
    if (target) {
      target.postMessage({ type: 'CHECK_PENDING_NOTIF_CLICK' });
    }
  } catch {
    // Ignore
  }
}

export async function fetchPushSubscriptionsOverview(): Promise<{
  ok: boolean;
  data?: any;
  error?: string;
}> {
  const token = getAuthToken();
  if (!token) return { ok: false, error: 'Chưa đăng nhập.' };
  try {
    const res = await fetch('/api/push-subscriptions', {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store'
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: json?.error || `HTTP ${res.status}` };
    return { ok: true, data: json.data };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Lỗi kết nối.' };
  }
}

export async function fetchNotificationsInbox(): Promise<{
  ok: boolean;
  items: any[];
  unreadCount: number;
  error?: string;
}> {
  const token = getAuthToken();
  if (!token) return { ok: false, items: [], unreadCount: 0, error: 'Chưa đăng nhập.' };
  try {
    const res = await fetch('/api/notifications', {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store'
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, items: [], unreadCount: 0, error: json?.error || `HTTP ${res.status}` };
    return {
      ok: true,
      items: Array.isArray(json?.data?.items) ? json.data.items : [],
      unreadCount: Number(json?.data?.unreadCount || 0)
    };
  } catch (err: any) {
    return { ok: false, items: [], unreadCount: 0, error: err?.message || 'Lỗi kết nối.' };
  }
}

export async function markNotificationRead(params: {
  notificationId?: string;
  markAll?: boolean;
}): Promise<{ ok: boolean; items: any[]; unreadCount: number; error?: string }> {
  const token = getAuthToken();
  if (!token) return { ok: false, items: [], unreadCount: 0, error: 'Chưa đăng nhập.' };
  try {
    const res = await fetch('/api/notifications', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token
      },
      body: JSON.stringify(params)
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, items: [], unreadCount: 0, error: json?.error || `HTTP ${res.status}` };
    return {
      ok: true,
      items: Array.isArray(json?.data?.items) ? json.data.items : [],
      unreadCount: Number(json?.data?.unreadCount || 0)
    };
  } catch (err: any) {
    return { ok: false, items: [], unreadCount: 0, error: err?.message || 'Lỗi kết nối.' };
  }
}

export async function fetchAdminDbNotifications(params: {
  page?: number;
  pageSize?: number;
  q?: string;
  targetType?: string;
} = {}): Promise<{
  ok: boolean;
  items: any[];
  total: number;
  totalAll: number;
  page: number;
  pageSize: number;
  totalPages: number;
  error?: string;
}> {
  const token = getAuthToken();
  if (!token) {
    return {
      ok: false,
      items: [],
      total: 0,
      totalAll: 0,
      page: 1,
      pageSize: 25,
      totalPages: 1,
      error: 'Chưa đăng nhập.'
    };
  }
  try {
    const qs = new URLSearchParams({
      scope: 'admin_db',
      page: String(Math.max(1, Math.floor(Number(params.page || 1) || 1))),
      pageSize: String(Math.max(10, Math.min(100, Math.floor(Number(params.pageSize || 25) || 25))))
    });
    if (params.q && String(params.q).trim()) {
      qs.set('q', String(params.q).trim().slice(0, 120));
    }
    if (params.targetType && String(params.targetType).trim()) {
      qs.set('targetType', String(params.targetType).trim());
    }
    const res = await fetch(`/api/notifications?${qs.toString()}`, {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store'
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        items: [],
        total: 0,
        totalAll: 0,
        page: 1,
        pageSize: 25,
        totalPages: 1,
        error: json?.error || `HTTP ${res.status}`
      };
    }
    const d = json?.data || {};
    return {
      ok: true,
      items: Array.isArray(d.items) ? d.items : [],
      total: Number(d.total || 0),
      totalAll: Number(d.totalAll ?? d.total ?? 0),
      page: Number(d.page || 1),
      pageSize: Number(d.pageSize || 25),
      totalPages: Math.max(1, Number(d.totalPages || 1))
    };
  } catch (err: any) {
    return {
      ok: false,
      items: [],
      total: 0,
      totalAll: 0,
      page: 1,
      pageSize: 25,
      totalPages: 1,
      error: err?.message || 'Lỗi kết nối.'
    };
  }
}

export async function deleteNotificationsAdmin(ids: string[]): Promise<{
  ok: boolean;
  items: any[];
  unreadCount: number;
  deletedCount: number;
  error?: string;
}> {
  const token = getAuthToken();
  if (!token) {
    return { ok: false, items: [], unreadCount: 0, deletedCount: 0, error: 'Chưa đăng nhập.' };
  }
  const cleanIds = Array.from(
    new Set((Array.isArray(ids) ? ids : []).map((id) => String(id ?? '').trim()).filter(Boolean))
  );
  if (cleanIds.length === 0) {
    return {
      ok: false,
      items: [],
      unreadCount: 0,
      deletedCount: 0,
      error: 'Vui lòng chọn ít nhất một tin nhắn để xóa.'
    };
  }
  const MAX_IDS_PER_REQUEST = 100;
  let totalDeleted = 0;
  let latestItems: any[] = [];
  let latestUnreadCount = 0;

  try {
    for (let i = 0; i < cleanIds.length; i += MAX_IDS_PER_REQUEST) {
      const batch = cleanIds.slice(i, i + MAX_IDS_PER_REQUEST);
      const res = await fetch('/api/notifications', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token
        },
        body: JSON.stringify({ ids: batch })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          items: latestItems,
          unreadCount: latestUnreadCount,
          deletedCount: totalDeleted,
          error: json?.error || `HTTP ${res.status}`
        };
      }
      latestItems = Array.isArray(json?.data?.items) ? json.data.items : [];
      latestUnreadCount = Number(json?.data?.unreadCount || 0);
      totalDeleted += Number(json?.data?.deletedCount ?? batch.length);
    }

    return {
      ok: true,
      items: latestItems,
      unreadCount: latestUnreadCount,
      deletedCount: totalDeleted
    };
  } catch (err: any) {
    return {
      ok: false,
      items: latestItems,
      unreadCount: latestUnreadCount,
      deletedCount: totalDeleted,
      error: err?.message || 'Lỗi kết nối.'
    };
  }
}

/**
 * Dispatch Web Push notifications in Cloudflare-Free-safe batches of 25 devices.
 * Server resolves target subscriptions safely without exposing users' private p256dh/auth keys.
 */
export async function dispatchChunkedWebPush(params: DispatchPushParams): Promise<DispatchPushSummary> {
  const token = getAuthToken();
  if (!token) {
    return { ok: false, totalDevices: 0, sent: 0, failed: 0, expiredCount: 0, error: 'Vui lòng đăng nhập.' };
  }

  let notificationId = '';
  let offset = 0;
  let totalDevices = 0;
  let totalSent = 0;
  let totalFailed = 0;
  let totalExpired = 0;
  let totalProcessed = 0;

  while (true) {
    const res = await fetch('/api/send-push-notification', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token
      },
      keepalive: offset === 0 && params.targetType === 'self',
      body: JSON.stringify({
        title: params.title,
        body: params.body,
        targetType: params.targetType,
        targetValue: params.targetValue || '',
        url: params.url || '/?open_notifications=1',
        tag: params.tag || 'system-notif',
        urgency: params.urgency || 'high',
        notificationId: notificationId || undefined,
        offset,
        limit: CLOUDFLARE_FREE_SAFE_BATCH_SIZE
      })
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        notificationId: notificationId || undefined,
        totalDevices,
        sent: totalSent,
        failed: totalFailed,
        expiredCount: totalExpired,
        reasonCode: json?.reasonCode,
        error: json?.error || `Lỗi gửi thông báo đẩy (HTTP ${res.status})`
      };
    }

    const batchData = json?.data || {};
    if (!notificationId && batchData.notificationId) {
      notificationId = String(batchData.notificationId);
    }
    totalDevices = Number(batchData.totalDevices ?? totalDevices);
    totalSent += Number(batchData.sent ?? json?.sent ?? 0);
    totalFailed += Number(batchData.failed ?? json?.failed ?? 0);
    totalExpired += Number(batchData.expiredCount ?? (batchData.expiredEndpoints?.length || 0));
    totalProcessed += Number(batchData.processed ?? 0);

    if (typeof params.onProgress === 'function') {
      params.onProgress({
        sent: totalSent,
        failed: totalFailed,
        expiredCount: totalExpired,
        processed: totalProcessed,
        totalDevices
      });
    }

    if (!batchData.hasMore || Number(batchData.processed || 0) === 0) {
      break;
    }
    offset = Number(batchData.nextOffset || offset + CLOUDFLARE_FREE_SAFE_BATCH_SIZE);
  }

  return {
    ok: true,
    notificationId,
    totalDevices,
    sent: totalSent,
    failed: totalFailed,
    expiredCount: totalExpired
  };
}

/**
 * Helper for chunking explicit subscription arrays into Cloudflare-safe batches (max 25, concurrency 2).
 */
export function chunkSubscriptionsForCloudflare<T>(items: T[], batchSize = CLOUDFLARE_FREE_SAFE_BATCH_SIZE): T[][] {
  const safeSize = Math.max(1, Math.min(40, Math.floor(batchSize || CLOUDFLARE_FREE_SAFE_BATCH_SIZE)));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}

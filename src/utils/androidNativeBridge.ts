import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { PushNotifications, type Token, type PushNotificationSchema, type ActionPerformed } from '@capacitor/push-notifications';

declare const __ANDROID_VER_CODE__: number | undefined;
declare const __ANDROID_VER_NAME__: string | undefined;
declare const __APK_API_ORIGIN__: string | undefined;

export interface AndroidAppInfo {
  versionCode: number;
  versionName: string;
  packageName: string;
  coQuyenCaiDat: boolean;
}

export interface ApkDownloadProgressEvent {
  phanTram: number;
  daTaiBytes: number;
  tongBytes: number;
  trangThai?: 'downloading' | 'verified';
}

export interface ApkDownloadResult {
  daTaiXong: boolean;
  canCapQuyen: boolean;
  daMoTrinhCaiDat: boolean;
  sha256?: string;
}

export interface CapNhatApkPluginInterface {
  layThongTinUngDung(): Promise<AndroidAppInfo>;
  taiVaCaiDatApk(options: { url: string; sha256: string }): Promise<ApkDownloadResult>;
  moCaiDatQuyenNguonKhongXacDinh(): Promise<{ ok: boolean }>;
  moTrinhCaiDatApkDaTai(options?: { sha256?: string }): Promise<{ canCapQuyen: boolean; daMoTrinhCaiDat: boolean }>;
  donDepTepCapNhatCu(): Promise<{ daXoa: number }>;
  addListener(
    eventName: 'capNhatTienTrinh',
    listenerFunc: (event: ApkDownloadProgressEvent) => void
  ): Promise<PluginListenerHandle>;
}

export interface AndroidNotificationPermissionStatus {
  daCapQuyen: boolean;
  trangThai: 'granted' | 'denied' | 'prompt';
  sdkInt: number;
  daMoCaiDat?: boolean;
}

export interface AndroidBackgroundPushCapabilities {
  coFcmNative: boolean;
  khongHanChePin: boolean;
  coDongBoNenJob: boolean;
  sdkInt: number;
}

export interface AndroidBatteryOptimizationResult {
  ok: boolean;
  mode?: 'request_dialog' | 'system_settings' | 'app_details';
  khongHanChePin?: boolean;
}

export interface ThongBaoAmThanhPluginInterface {
  kiemTraQuyenThongBao(): Promise<AndroidNotificationPermissionStatus>;
  yeuCauQuyenThongBao(): Promise<AndroidNotificationPermissionStatus>;
  moCaiDatThongBaoHeThong(): Promise<{ ok: boolean }>;
  hienThiThongBaoLocal(options: {
    id?: number;
    tieuDe: string;
    noiDung: string;
  }): Promise<{ ok: boolean; id?: number }>;
  kiemTraHoTroPushNen(): Promise<AndroidBackgroundPushCapabilities>;
  dongBoPhienNhanThongBaoNen(options: {
    apiOrigin: string;
    authToken: string;
    tenantPrefix?: string;
    seenIds?: string[];
  }): Promise<{ ok: boolean; scheduled: boolean }>;
  xoaPhienNhanThongBaoNen(): Promise<{ ok: boolean }>;
  moCaiDatPinKhongHanChe(options?: {
    uuTienHopThoai?: boolean;
  }): Promise<AndroidBatteryOptimizationResult>;
  luuPhienDangNhap(options: {
    tenantKey?: string;
    authToken: string;
    username?: string;
    userProfileJson?: string;
  }): Promise<{ ok: boolean }>;
  docPhienDangNhap(options?: {
    tenantKey?: string;
  }): Promise<{
    hasSession: boolean;
    authToken: string;
    username: string;
    userProfileJson: string;
  }>;
  xoaPhienDangNhap(options?: {
    tenantKey?: string;
    keepUsername?: boolean;
  }): Promise<{ ok: boolean }>;
  phatChuongThongBao(): Promise<{ ok: boolean }>;
  luuTepVaoThuMucTaiXuong(options: {
    tenTep: string;
    base64: string;
    mimeType?: string;
  }): Promise<{ ok: boolean; duongDan: string; tenTep: string }>;
  inTrangHienTai(options?: { tieuDe?: string }): Promise<{ ok: boolean }>;
  moLienKetNgoai(options: { url: string }): Promise<{ ok: boolean }>;
}

export const CapNhatApk = registerPlugin<CapNhatApkPluginInterface>('CapNhatApk');
export const ThongBaoAmThanh = registerPlugin<ThongBaoAmThanhPluginInterface>('ThongBaoAmThanh');

export function isNativeAndroidApk(): boolean {
  try {
    return Boolean(Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android');
  } catch {
    return false;
  }
}

export function getBundledAndroidVersion(): { versionCode: number; versionName: string } {
  const code = typeof __ANDROID_VER_CODE__ !== 'undefined' ? Number(__ANDROID_VER_CODE__) : 1;
  const name = typeof __ANDROID_VER_NAME__ !== 'undefined' ? String(__ANDROID_VER_NAME__) : '1.0.0';
  return {
    versionCode: Number.isFinite(code) && code > 0 ? code : 1,
    versionName: name || '1.0.0'
  };
}

export function getConfiguredApkApiOrigin(): string {
  if (!isNativeAndroidApk()) return '';
  const configured =
    typeof __APK_API_ORIGIN__ !== 'undefined' && __APK_API_ORIGIN__
      ? String(__APK_API_ORIGIN__).trim()
      : '';
  const origin = configured || 'https://testpro.id.vn';
  return origin.replace(/\/+$/, '');
}

export function resolveApiUrlForCurrentRuntime(path: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const nativeOrigin = getConfiguredApkApiOrigin();
  if (nativeOrigin) {
    return `${nativeOrigin}${cleanPath}`;
  }
  return cleanPath;
}

export async function initNativeAndroidChrome(): Promise<void> {
  if (!isNativeAndroidApk()) return;
  try {
    await StatusBar.setOverlaysWebView({ overlay: false });
    await StatusBar.setBackgroundColor({ color: '#064e3b' });
    await StatusBar.setStyle({ style: Style.Dark });
  } catch {
    // Ignore on emulators or older Android builds
  }
}

export async function checkAndroidNotificationPermission(): Promise<AndroidNotificationPermissionStatus> {
  if (!isNativeAndroidApk()) {
    return { daCapQuyen: false, trangThai: 'denied', sdkInt: 0 };
  }
  try {
    const res = await ThongBaoAmThanh.kiemTraQuyenThongBao();
    return {
      daCapQuyen: Boolean(res?.daCapQuyen),
      trangThai: res?.trangThai || (res?.daCapQuyen ? 'granted' : 'prompt'),
      sdkInt: Number(res?.sdkInt || 0)
    };
  } catch {
    return { daCapQuyen: false, trangThai: 'prompt', sdkInt: 0 };
  }
}

export async function requestAndroidNotificationPermission(): Promise<AndroidNotificationPermissionStatus> {
  if (!isNativeAndroidApk()) {
    return { daCapQuyen: false, trangThai: 'denied', sdkInt: 0 };
  }
  const res = await ThongBaoAmThanh.yeuCauQuyenThongBao();
  return {
    daCapQuyen: Boolean(res?.daCapQuyen),
    trangThai: res?.trangThai || (res?.daCapQuyen ? 'granted' : 'denied'),
    sdkInt: Number(res?.sdkInt || 0),
    daMoCaiDat: Boolean(res?.daMoCaiDat)
  };
}

export async function openAndroidNotificationSettings(): Promise<boolean> {
  if (!isNativeAndroidApk()) return false;
  try {
    const res = await ThongBaoAmThanh.moCaiDatThongBaoHeThong();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function showAndroidLocalNotification(options: {
  id?: number;
  tieuDe: string;
  noiDung: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!isNativeAndroidApk()) {
    return { ok: false, error: 'Chỉ hỗ trợ trên ứng dụng Android APK.' };
  }
  try {
    const res = await ThongBaoAmThanh.hienThiThongBaoLocal(options);
    return { ok: Boolean(res?.ok) };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Không thể hiển thị thông báo trên Android.' };
  }
}

export async function checkAndroidBackgroundPushCapabilities(): Promise<AndroidBackgroundPushCapabilities> {
  if (!isNativeAndroidApk()) {
    return { coFcmNative: false, khongHanChePin: true, coDongBoNenJob: false, sdkInt: 0 };
  }
  try {
    const res = await ThongBaoAmThanh.kiemTraHoTroPushNen();
    return {
      coFcmNative: Boolean(res?.coFcmNative),
      khongHanChePin: res?.khongHanChePin !== false,
      coDongBoNenJob: res?.coDongBoNenJob !== false,
      sdkInt: Number(res?.sdkInt || 0)
    };
  } catch {
    return { coFcmNative: false, khongHanChePin: true, coDongBoNenJob: false, sdkInt: 0 };
  }
}

export async function syncAndroidBackgroundNotificationSession(options: {
  authToken: string;
  tenantPrefix?: string;
  seenIds?: string[];
}): Promise<boolean> {
  if (!isNativeAndroidApk()) return false;
  try {
    const apiOrigin = getConfiguredApkApiOrigin();
    const res = await ThongBaoAmThanh.dongBoPhienNhanThongBaoNen({
      apiOrigin,
      authToken: String(options.authToken || ''),
      tenantPrefix: String(options.tenantPrefix || ''),
      seenIds: Array.isArray(options.seenIds) ? options.seenIds.slice(-100) : []
    });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function clearAndroidBackgroundNotificationSession(): Promise<boolean> {
  if (!isNativeAndroidApk()) return false;
  try {
    const res = await ThongBaoAmThanh.xoaPhienNhanThongBaoNen();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function requestAndroidBatteryOptimizationToggle(options?: {
  preferDialog?: boolean;
}): Promise<AndroidBatteryOptimizationResult> {
  if (!isNativeAndroidApk()) {
    return { ok: false };
  }
  try {
    const res = await ThongBaoAmThanh.moCaiDatPinKhongHanChe({
      uuTienHopThoai: options?.preferDialog !== false
    });
    return {
      ok: Boolean(res?.ok),
      mode: res?.mode,
      khongHanChePin: typeof res?.khongHanChePin === 'boolean' ? res.khongHanChePin : undefined
    };
  } catch {
    return { ok: false };
  }
}

export async function openAndroidBatteryOptimizationSettings(): Promise<boolean> {
  const res = await requestAndroidBatteryOptimizationToggle({ preferDialog: true });
  return Boolean(res.ok);
}

export interface AndroidNativeSessionData {
  hasSession: boolean;
  authToken: string;
  username: string;
  userProfile: Record<string, any> | null;
}

export async function saveAndroidNativeSession(options: {
  tenantKey?: string;
  authToken: string;
  username?: string;
  userProfile?: Record<string, any> | null;
}): Promise<boolean> {
  if (!isNativeAndroidApk()) return false;
  try {
    const safeProfile = options.userProfile
      ? {
          id: options.userProfile.id || '',
          user_id: options.userProfile.user_id || options.userProfile.id || '',
          username: options.userProfile.username || options.username || '',
          role: options.userProfile.role || 'user',
          target_audience: options.userProfile.target_audience || 'Học sinh',
          full_name: options.userProfile.full_name || options.userProfile.username || '',
          donvi: options.userProfile.donvi || '',
          lop: options.userProfile.lop || '',
          is_vip: Boolean(options.userProfile.is_vip)
        }
      : null;
    const res = await ThongBaoAmThanh.luuPhienDangNhap({
      tenantKey: String(options.tenantKey || 'default'),
      authToken: String(options.authToken || ''),
      username: String(options.username || ''),
      userProfileJson: safeProfile ? JSON.stringify(safeProfile) : ''
    });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function loadAndroidNativeSession(tenantKey = 'default'): Promise<AndroidNativeSessionData | null> {
  if (!isNativeAndroidApk()) return null;
  try {
    const res = await ThongBaoAmThanh.docPhienDangNhap({
      tenantKey: String(tenantKey || 'default')
    });
    let userProfile: Record<string, any> | null = null;
    if (res?.userProfileJson) {
      try {
        const parsed = JSON.parse(res.userProfileJson);
        if (parsed && typeof parsed === 'object' && parsed.id) {
          userProfile = parsed;
        }
      } catch {
        userProfile = null;
      }
    }
    return {
      hasSession: Boolean(res?.hasSession && res?.authToken),
      authToken: String(res?.authToken || ''),
      username: String(res?.username || ''),
      userProfile
    };
  } catch {
    return null;
  }
}

export async function clearAndroidNativeSession(tenantKey = 'default', keepUsername = true): Promise<boolean> {
  if (!isNativeAndroidApk()) return false;
  try {
    const res = await ThongBaoAmThanh.xoaPhienDangNhap({
      tenantKey: String(tenantKey || 'default'),
      keepUsername
    });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

let fcmListenersInitialized = false;
let fcmCallbacks: {
  onToken?: (token: string) => void;
  onError?: (err: any) => void;
  onForegroundNotification?: (notification: PushNotificationSchema) => void;
  onNotificationAction?: (action: ActionPerformed) => void;
} = {};

export async function initAndRegisterAndroidFcm(callbacks: {
  onToken?: (token: string) => void;
  onError?: (err: any) => void;
  onForegroundNotification?: (notification: PushNotificationSchema) => void;
  onNotificationAction?: (action: ActionPerformed) => void;
}): Promise<{ supported: boolean; registered: boolean; error?: string }> {
  if (!isNativeAndroidApk()) {
    return { supported: false, registered: false };
  }

  fcmCallbacks = { ...fcmCallbacks, ...callbacks };

  const caps = await checkAndroidBackgroundPushCapabilities();
  if (!caps.coFcmNative) {
    return { supported: false, registered: false };
  }

  try {
    if (!fcmListenersInitialized) {
      fcmListenersInitialized = true;
      await PushNotifications.addListener('registration', (token: Token) => {
        if (token?.value && typeof fcmCallbacks.onToken === 'function') {
          fcmCallbacks.onToken(String(token.value));
        }
      });
      await PushNotifications.addListener('registrationError', (err: any) => {
        if (typeof fcmCallbacks.onError === 'function') {
          fcmCallbacks.onError(err);
        }
      });
      await PushNotifications.addListener('pushNotificationReceived', (notification: PushNotificationSchema) => {
        if (typeof fcmCallbacks.onForegroundNotification === 'function') {
          fcmCallbacks.onForegroundNotification(notification);
        }
      });
      await PushNotifications.addListener('pushNotificationActionPerformed', (action: ActionPerformed) => {
        if (typeof fcmCallbacks.onNotificationAction === 'function') {
          fcmCallbacks.onNotificationAction(action);
        }
      });
    }

    await PushNotifications.register();
    return { supported: true, registered: true };
  } catch (err: any) {
    return {
      supported: true,
      registered: false,
      error: err?.message || 'Không thể đăng ký Firebase Cloud Messaging.'
    };
  }
}

export async function playNativeNotificationSound(): Promise<boolean> {
  if (!isNativeAndroidApk()) return false;
  try {
    await ThongBaoAmThanh.phatChuongThongBao();
    return true;
  } catch {
    return false;
  }
}

export async function saveFileToAndroidDownloads(
  tenTep: string,
  base64: string,
  mimeType = 'application/octet-stream'
): Promise<{ ok: boolean; duongDan?: string; error?: string }> {
  if (!isNativeAndroidApk()) {
    return { ok: false, error: 'Chỉ hỗ trợ trên ứng dụng Android APK.' };
  }
  try {
    const res = await ThongBaoAmThanh.luuTepVaoThuMucTaiXuong({ tenTep, base64, mimeType });
    return { ok: Boolean(res?.ok), duongDan: res?.duongDan };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Không thể lưu tệp vào thư mục Download.' };
  }
}

export async function printCurrentPageNative(tieuDe = 'Kiem_Tra_Truc_Tuyen'): Promise<boolean> {
  if (!isNativeAndroidApk()) return false;
  try {
    await ThongBaoAmThanh.inTrangHienTai({ tieuDe });
    return true;
  } catch {
    return false;
  }
}

export async function openExternalLinkNative(url: string): Promise<boolean> {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (isNativeAndroidApk()) {
    try {
      await ThongBaoAmThanh.moLienKetNgoai({ url });
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    window.location.href = url;
    return true;
  } catch {
    return false;
  }
}

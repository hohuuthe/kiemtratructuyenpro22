import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';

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

export interface ThongBaoAmThanhPluginInterface {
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

import { App } from '@capacitor/app';
import type { PluginListenerHandle } from '@capacitor/core';
import {
  CapNhatApk,
  getBundledAndroidVersion,
  isNativeAndroidApk,
  resolveApiUrlForCurrentRuntime,
  type AndroidAppInfo,
  type ApkDownloadProgressEvent,
  type ApkDownloadResult
} from './androidNativeBridge';

export interface AndroidApkReleaseInfo {
  hasRelease: boolean;
  versionCode: number;
  versionName: string;
  apkUrl: string;
  sha256: string;
  fileSizeBytes: number;
  releaseNotes: string;
  mandatory: boolean;
  releaseTag: string;
  publishedAt: string;
}

export interface ApkUpdateCheckResult {
  status: 'update_available' | 'up_to_date' | 'no_release' | 'snoozed' | 'error';
  current?: AndroidAppInfo;
  release?: AndroidApkReleaseInfo;
  error?: string;
}

const SNOOZE_KEY = 'kttt_apk_update_snooze_until';
const SNOOZE_DURATION_MS = 4 * 60 * 60 * 1000; // 4 hours
const MIN_AUTO_CHECK_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

let lastAutoCheckAt = 0;
let appStateHandle: PluginListenerHandle | null = null;
let progressHandle: PluginListenerHandle | null = null;

export function formatApkBytes(bytes: number): string {
  const value = Number(bytes || 0);
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value < 1024 * 1024) {
    return `${(value / 1024).toFixed(0)} KB`;
  }
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export async function fetchLatestApkRelease(): Promise<{
  ok: boolean;
  data?: AndroidApkReleaseInfo;
  error?: string;
}> {
  try {
    const endpoint = resolveApiUrlForCurrentRuntime('/api/android-apk-version');
    const sep = endpoint.includes('?') ? '&' : '?';
    const res = await fetch(`${endpoint}${sep}t=${Date.now()}`, {
      method: 'GET',
      cache: 'no-store'
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || json.ok === false) {
      return {
        ok: false,
        error: json?.error || `Không thể kiểm tra bản cập nhật (HTTP ${res.status}).`
      };
    }
    return {
      ok: true,
      data: json.data as AndroidApkReleaseInfo
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Không thể kết nối máy chủ kiểm tra bản cập nhật APK.'
    };
  }
}

export async function getCurrentInstalledApkInfo(): Promise<AndroidAppInfo> {
  const bundled = getBundledAndroidVersion();
  if (!isNativeAndroidApk()) {
    return {
      versionCode: bundled.versionCode,
      versionName: bundled.versionName,
      packageName: 'vn.edu.kiemtratructuyen.android',
      coQuyenCaiDat: false
    };
  }
  try {
    const info = await CapNhatApk.layThongTinUngDung();
    return {
      versionCode: Number(info?.versionCode || bundled.versionCode),
      versionName: String(info?.versionName || bundled.versionName),
      packageName: String(info?.packageName || 'vn.edu.kiemtratructuyen.android'),
      coQuyenCaiDat: Boolean(info?.coQuyenCaiDat)
    };
  } catch {
    return {
      versionCode: bundled.versionCode,
      versionName: bundled.versionName,
      packageName: 'vn.edu.kiemtratructuyen.android',
      coQuyenCaiDat: false
    };
  }
}

export function snoozeApkUpdateForLater(): void {
  try {
    localStorage.setItem(SNOOZE_KEY, String(Date.now() + SNOOZE_DURATION_MS));
  } catch {
    // Ignore storage quota errors
  }
}

export function isApkUpdateSnoozed(): boolean {
  try {
    const until = Number(localStorage.getItem(SNOOZE_KEY) || 0);
    return Number.isFinite(until) && until > Date.now();
  } catch {
    return false;
  }
}

export async function checkForAndroidApkUpdate(options?: {
  manual?: boolean;
}): Promise<ApkUpdateCheckResult> {
  const manual = Boolean(options?.manual);
  if (!manual) {
    const now = Date.now();
    if (now - lastAutoCheckAt < MIN_AUTO_CHECK_INTERVAL_MS) {
      return { status: 'snoozed' };
    }
    lastAutoCheckAt = now;
  }

  const [current, serverRes] = await Promise.all([
    getCurrentInstalledApkInfo(),
    fetchLatestApkRelease()
  ]);

  if (!serverRes.ok || !serverRes.data) {
    return {
      status: 'error',
      current,
      error: serverRes.error || 'Lỗi kiểm tra phiên bản mới.'
    };
  }

  const release = serverRes.data;
  if (!release.hasRelease || !release.apkUrl || release.versionCode <= 0) {
    return { status: 'no_release', current, release };
  }

  if (current.versionCode >= release.versionCode) {
    // Đã ở bản mới nhất -> tự dọn dẹp file APK tạm cũ giải phóng bộ nhớ máy
    if (isNativeAndroidApk()) {
      try {
        await CapNhatApk.donDepTepCapNhatCu();
      } catch {
        // Non-blocking cleanup
      }
    }
    return { status: 'up_to_date', current, release };
  }

  if (!manual && !release.mandatory && isApkUpdateSnoozed()) {
    return { status: 'snoozed', current, release };
  }

  return {
    status: 'update_available',
    current,
    release
  };
}

export async function downloadAndInstallAndroidApk(
  release: AndroidApkReleaseInfo,
  onProgress?: (event: ApkDownloadProgressEvent) => void
): Promise<ApkDownloadResult> {
  if (!isNativeAndroidApk()) {
    throw new Error('Tính năng cài đặt tự động chỉ khả dụng trên ứng dụng Android APK.');
  }

  if (progressHandle) {
    try {
      await progressHandle.remove();
    } catch {
      // Ignore
    }
    progressHandle = null;
  }

  if (typeof onProgress === 'function') {
    progressHandle = await CapNhatApk.addListener('capNhatTienTrinh', (event) => {
      onProgress(event);
    });
  }

  try {
    return await CapNhatApk.taiVaCaiDatApk({
      url: release.apkUrl,
      sha256: release.sha256
    });
  } finally {
    if (progressHandle) {
      try {
        await progressHandle.remove();
      } catch {
        // Ignore
      }
      progressHandle = null;
    }
  }
}

export async function openUnknownSourcesPermissionSettings(): Promise<void> {
  if (!isNativeAndroidApk()) return;
  await CapNhatApk.moCaiDatQuyenNguonKhongXacDinh();
}

export async function resumeDownloadedApkInstall(sha256?: string): Promise<{
  canCapQuyen: boolean;
  daMoTrinhCaiDat: boolean;
}> {
  if (!isNativeAndroidApk()) {
    return { canCapQuyen: false, daMoTrinhCaiDat: false };
  }
  return CapNhatApk.moTrinhCaiDatApkDaTai(sha256 ? { sha256 } : {});
}

export async function registerAndroidResumeListener(onResume: () => void): Promise<void> {
  if (!isNativeAndroidApk()) return;
  if (appStateHandle) {
    try {
      await appStateHandle.remove();
    } catch {
      // Ignore
    }
    appStateHandle = null;
  }
  try {
    appStateHandle = await App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        onResume();
      }
    });
  } catch {
    // Ignore on non-native environments
  }
}

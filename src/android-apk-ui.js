// =========================================================================
// ANDROID NATIVE APK DOWNLOAD, QR CODE & IN-APP AUTO-UPDATE UI CONTROLLER
// Tích hợp trọn vẹn:
//  1. Tự động kiểm tra bản mới trên App Android APK (khi mở app & quay lại từ nền)
//  2. Hộp thoại cập nhật tiếng Việt: % tải, MB/MB, SHA-256, cấp quyền tự nối tiếp
//  3. Bảo vệ an toàn phòng thi: tuyệt đối không bật hộp thoại khi học sinh đang thi
//  4. Hộp thoại Tải file APK Android & Mã QR quét trực tiếp trên máy tính/điện thoại
// =========================================================================

import QRCode from 'qrcode';
import {
  isNativeAndroidApk,
  initNativeAndroidChrome,
  openExternalLinkNative,
  saveFileToAndroidDownloads,
  printCurrentPageNative,
  playNativeNotificationSound
} from './utils/androidNativeBridge';
import {
  fetchLatestApkRelease,
  getCurrentInstalledApkInfo,
  checkForAndroidApkUpdate,
  downloadAndInstallAndroidApk,
  openUnknownSourcesPermissionSettings,
  resumeDownloadedApkInstall,
  registerAndroidResumeListener,
  snoozeApkUpdateForLater,
  formatApkBytes
} from './utils/androidApkUpdater';

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPublishedDate(iso) {
  if (!iso) return '—';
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

function parseReleaseNotesLines(notes) {
  return String(notes || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);
}

function isStudentExamActive() {
  try {
    return (
      typeof window.appVersionManager?.isStudentExamInProgress === 'function' &&
      window.appVersionManager.isStudentExamInProgress()
    );
  } catch {
    return false;
  }
}

class AndroidApkController {
  constructor() {
    this.isNative = isNativeAndroidApk();
    this.currentAppInfo = null;
    this.latestRelease = null;

    // Download & QR modal state
    this.downloadModalOpen = false;
    this.downloadLoading = false;
    this.downloadError = '';
    this.qrDataUrl = '';
    this.isCheckingManual = false;

    // In-App Auto-Update modal state
    this.updateModalOpen = false;
    this.pendingUpdate = null; // { current, release }
    this.updatePhase = 'ready'; // 'ready' | 'downloading' | 'need_permission' | 'installing' | 'error'
    this.downloadProgress = { phanTram: 0, daTaiBytes: 0, tongBytes: 0 };
    this.updateError = '';
    this.awaitingPermissionSha256 = '';
    this.deferredExamCheckTimer = null;

    this.init();
  }

  init() {
    window.androidApkController = this;
    window.openAndroidApkModal = () => this.openDownloadModal();
    window.closeAndroidApkModal = () => this.closeDownloadModal();
    window.checkAndroidApkUpdateManual = () => this.runManualUpdateCheck();
    window.androidNativeTools = {
      isNativeAndroidApk,
      saveFileToAndroidDownloads,
      printCurrentPageNative,
      playNativeNotificationSound,
      openExternalLinkNative
    };

    if (this.isNative) {
      void initNativeAndroidChrome();
      void getCurrentInstalledApkInfo().then((info) => {
        if (info) {
          this.currentAppInfo = info;
          if (info.versionName && typeof window.updateDisplayedAppVersion === 'function') {
            window.updateDisplayedAppVersion(info.versionName);
          }
        }
      });
      void this.setupNativeAutoUpdateLifecycle();
    }
  }

  async setupNativeAutoUpdateLifecycle() {
    // Kiểm tra bản mới ngay sau khi giao diện khởi động xong
    window.setTimeout(() => {
      void this.runBackgroundUpdateCheck();
    }, 2200);

    // Lắng nghe sự kiện quay lại ứng dụng từ nền (hoặc từ màn hình Cài đặt cấp quyền)
    await registerAndroidResumeListener(() => {
      void this.handleNativeAppResumed();
    });
  }

  async handleNativeAppResumed() {
    if (this.awaitingPermissionSha256 && this.pendingUpdate) {
      try {
        const res = await resumeDownloadedApkInstall(this.awaitingPermissionSha256);
        if (res.daMoTrinhCaiDat) {
          this.awaitingPermissionSha256 = '';
          this.updatePhase = 'installing';
          this.updateError = '';
          this.renderUpdateModal();
          return;
        }
        if (res.canCapQuyen) {
          this.updatePhase = 'need_permission';
          this.renderUpdateModal();
          return;
        }
      } catch (err) {
        this.updatePhase = 'error';
        this.updateError = err?.message || 'Không thể tiếp tục cài đặt APK. Vui lòng thử lại.';
        this.renderUpdateModal();
        return;
      }
    }
    void this.runBackgroundUpdateCheck();
  }

  async runBackgroundUpdateCheck() {
    if (!this.isNative || this.updateModalOpen) return;
    const result = await checkForAndroidApkUpdate({ manual: false });
    if (result.current) this.currentAppInfo = result.current;
    if (result.release) this.latestRelease = result.release;

    if (result.status === 'update_available' && result.release) {
      this.pendingUpdate = { current: result.current, release: result.release };
      this.presentUpdateWhenSafe();
    }
  }

  presentUpdateWhenSafe() {
    if (!this.pendingUpdate) return;
    // Tuyệt đối không gián đoạn học sinh đang làm bài thi
    if (isStudentExamActive()) {
      if (this.deferredExamCheckTimer) window.clearTimeout(this.deferredExamCheckTimer);
      this.deferredExamCheckTimer = window.setTimeout(() => {
        this.presentUpdateWhenSafe();
      }, 15000);
      return;
    }
    this.updatePhase = 'ready';
    this.updateError = '';
    this.downloadProgress = { phanTram: 0, daTaiBytes: 0, tongBytes: 0 };
    this.updateModalOpen = true;
    this.renderUpdateModal();
  }

  async runManualUpdateCheck() {
    if (this.isCheckingManual) return;
    this.isCheckingManual = true;
    if (this.downloadModalOpen) this.renderDownloadModal();

    try {
      const result = await checkForAndroidApkUpdate({ manual: true });
      if (result.current) this.currentAppInfo = result.current;
      if (result.release) this.latestRelease = result.release;

      if (result.status === 'update_available' && result.release) {
        this.pendingUpdate = { current: result.current, release: result.release };
        this.updatePhase = 'ready';
        this.updateError = '';
        this.downloadProgress = { phanTram: 0, daTaiBytes: 0, tongBytes: 0 };
        this.closeDownloadModal();
        this.updateModalOpen = true;
        this.renderUpdateModal();
      } else if (result.status === 'up_to_date') {
        if (typeof window.showToast === 'function') {
          window.showToast(
            `Bạn đang sử dụng phiên bản mới nhất (v${result.current?.versionName || '1.0.0'}).`,
            'success'
          );
        }
      } else if (result.status === 'no_release') {
        if (typeof window.showToast === 'function') {
          window.showToast('Chưa có bản phát hành APK mới trên máy chủ.', 'info');
        }
      } else if (result.status === 'error') {
        if (typeof window.showToast === 'function') {
          window.showToast(result.error || 'Không thể kiểm tra bản cập nhật.', 'error');
        }
      }
    } finally {
      this.isCheckingManual = false;
      if (this.downloadModalOpen) this.renderDownloadModal();
    }
  }

  async handleStartNativeUpdate() {
    if (!this.pendingUpdate?.release || this.updatePhase === 'downloading') return;
    const { release } = this.pendingUpdate;
    this.updatePhase = 'downloading';
    this.updateError = '';
    this.downloadProgress = { phanTram: 0, daTaiBytes: 0, tongBytes: release.fileSizeBytes || 0 };
    this.renderUpdateModal();

    try {
      const res = await downloadAndInstallAndroidApk(release, (progress) => {
        this.downloadProgress = progress;
        this.updateProgressDomOnly();
      });

      if (res.canCapQuyen) {
        this.awaitingPermissionSha256 = res.sha256 || release.sha256;
        this.updatePhase = 'need_permission';
        this.renderUpdateModal();
        return;
      }

      this.awaitingPermissionSha256 = '';
      this.updatePhase = 'installing';
      this.renderUpdateModal();
    } catch (err) {
      this.updatePhase = 'error';
      this.updateError = err?.message || 'Tải hoặc xác thực bản cập nhật APK thất bại.';
      this.renderUpdateModal();
    }
  }

  async handleOpenPermissionSettings() {
    try {
      await openUnknownSourcesPermissionSettings();
    } catch (err) {
      this.updatePhase = 'error';
      this.updateError = err?.message || 'Không thể mở màn hình Cài đặt Android.';
      this.renderUpdateModal();
    }
  }

  handleSnoozeUpdate() {
    if (this.pendingUpdate?.release?.mandatory) return;
    snoozeApkUpdateForLater();
    this.closeUpdateModal();
  }

  closeUpdateModal() {
    this.updateModalOpen = false;
    const root = document.getElementById('android-apk-update-modal-root');
    if (root) root.innerHTML = '';
  }

  ensureRoot(id) {
    let root = document.getElementById(id);
    const activeFs =
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement;
    const parent = activeFs || document.body;
    if (!root) {
      root = document.createElement('div');
      root.id = id;
      parent.appendChild(root);
    } else if (root.parentElement !== parent) {
      parent.appendChild(root);
    }
    return root;
  }

  updateProgressDomOnly() {
    const pct = Math.max(0, Math.min(100, Number(this.downloadProgress?.phanTram || 0)));
    const bar = document.getElementById('android-apk-progress-bar');
    const pctText = document.getElementById('android-apk-progress-pct');
    const bytesText = document.getElementById('android-apk-progress-bytes');
    if (bar) bar.style.width = `${pct}%`;
    if (pctText) pctText.textContent = `${pct}%`;
    if (bytesText) {
      bytesText.textContent = `${formatApkBytes(this.downloadProgress.daTaiBytes)} / ${formatApkBytes(this.downloadProgress.tongBytes)}`;
    }
  }

  renderUpdateModal() {
    if (!this.updateModalOpen || !this.pendingUpdate?.release) return;
    const root = this.ensureRoot('android-apk-update-modal-root');
    const { current, release } = this.pendingUpdate;
    const notes = parseReleaseNotesLines(release.releaseNotes);
    const pct = Math.max(0, Math.min(100, Number(this.downloadProgress?.phanTram || 0)));

    root.innerHTML = `
      <div class="fixed inset-0 z-[9999999] flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-4 overflow-y-auto" role="dialog" aria-modal="true" aria-label="Cập nhật ứng dụng Android">
        <div class="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden border border-slate-200 my-auto">
          <div class="bg-gradient-to-r from-emerald-800 via-emerald-700 to-teal-700 px-5 py-4 text-white">
            <div class="flex items-center gap-3">
              <div class="w-11 h-11 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
                <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                  <polyline points="7 10 12 15 17 10"/>
                  <line x1="12" y1="15" x2="12" y2="3"/>
                </svg>
              </div>
              <div class="min-w-0">
                <h3 class="text-base font-black leading-tight">Đã có phiên bản Android mới</h3>
                <p class="text-xs text-emerald-100 mt-0.5">
                  v${escapeHtml(current?.versionName || '1.0.0')} → <strong class="text-white">v${escapeHtml(release.versionName)}</strong>
                  ${release.fileSizeBytes > 0 ? ` • ${escapeHtml(formatApkBytes(release.fileSizeBytes))}` : ''}
                </p>
              </div>
            </div>
          </div>

          <div class="p-5 space-y-4">
            ${release.mandatory ? `
              <div class="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-900">
                Đây là bản cập nhật quan trọng, vui lòng cập nhật để tiếp tục sử dụng ổn định.
              </div>
            ` : ''}

            ${notes.length > 0 ? `
              <div class="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1.5">
                <p class="text-xs font-extrabold text-slate-800 uppercase tracking-wide">Có gì mới trong phiên bản này</p>
                <ul class="space-y-1 text-xs text-slate-700 list-disc pl-4 leading-relaxed">
                  ${notes.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}
                </ul>
              </div>
            ` : ''}

            ${this.updatePhase === 'downloading' ? `
              <div class="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-2">
                <div class="flex items-center justify-between text-xs font-bold text-emerald-900">
                  <span>Đang tải bản cập nhật & kiểm chứng SHA-256...</span>
                  <span id="android-apk-progress-pct">${pct}%</span>
                </div>
                <div class="w-full h-2.5 rounded-full bg-emerald-200 overflow-hidden">
                  <div id="android-apk-progress-bar" class="h-full bg-emerald-600 transition-all duration-150" style="width:${pct}%"></div>
                </div>
                <div id="android-apk-progress-bytes" class="text-[11px] font-semibold text-emerald-700 text-right">
                  ${escapeHtml(formatApkBytes(this.downloadProgress.daTaiBytes))} / ${escapeHtml(formatApkBytes(this.downloadProgress.tongBytes))}
                </div>
              </div>
            ` : ''}

            ${this.updatePhase === 'need_permission' ? `
              <div class="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-2 leading-relaxed">
                <p class="font-extrabold">Cần bật quyền cài đặt bản cập nhật (1 lần duy nhất)</p>
                <p>Tệp APK đã tải xong và xác thực SHA-256 thành công. Hãy bấm <strong>Mở Cài đặt cấp quyền</strong>, bật mục <strong>Cho phép từ nguồn này</strong>, rồi bấm Quay lại — ứng dụng sẽ tự mở trình cài đặt ngay.</p>
              </div>
            ` : ''}

            ${this.updatePhase === 'installing' ? `
              <div class="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-semibold leading-relaxed">
                Trình cài đặt Android đã được mở. Hãy bấm <strong>Cập nhật / Cài đặt</strong> để hoàn tất nâng cấp (giữ nguyên toàn bộ dữ liệu đăng nhập).
              </div>
            ` : ''}

            ${this.updatePhase === 'error' ? `
              <div class="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-900 leading-relaxed">
                <p class="font-bold">Không thể hoàn tất cập nhật</p>
                <p class="mt-0.5">${escapeHtml(this.updateError)}</p>
              </div>
            ` : ''}

            <div class="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-1">
              ${!release.mandatory && this.updatePhase !== 'downloading' ? `
                <button type="button" onclick="window.androidApkController.handleSnoozeUpdate()" class="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer transition">
                  Để sau
                </button>
              ` : ''}

              ${this.updatePhase === 'need_permission' ? `
                <button type="button" onclick="window.androidApkController.handleOpenPermissionSettings()" class="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-xs shadow-sm cursor-pointer transition">
                  Mở Cài đặt cấp quyền
                </button>
              ` : this.updatePhase === 'downloading' ? `
                <button type="button" disabled class="px-4 py-2.5 rounded-xl bg-emerald-600/70 text-white font-extrabold text-xs cursor-not-allowed">
                  Đang tải xuống...
                </button>
              ` : `
                <button type="button" onclick="window.androidApkController.handleStartNativeUpdate()" class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white font-extrabold text-xs shadow-md cursor-pointer transition">
                  ${this.updatePhase === 'error' ? 'Thử cập nhật lại' : 'Cập nhật ngay'}
                </button>
              `}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  async openDownloadModal() {
    this.downloadModalOpen = true;
    this.downloadLoading = true;
    this.downloadError = '';
    this.qrDataUrl = '';
    this.renderDownloadModal();

    const [releaseRes, currentInfo] = await Promise.all([
      fetchLatestApkRelease(),
      getCurrentInstalledApkInfo()
    ]);

    this.currentAppInfo = currentInfo;

    if (releaseRes.ok && releaseRes.data) {
      this.latestRelease = releaseRes.data;
      if (releaseRes.data.hasRelease && releaseRes.data.apkUrl) {
        try {
          this.qrDataUrl = await QRCode.toDataURL(releaseRes.data.apkUrl, {
            width: 240,
            margin: 1,
            color: { dark: '#064e3b', light: '#ffffff' }
          });
        } catch {
          this.qrDataUrl = '';
        }
      }
    } else {
      this.downloadError = releaseRes.error || 'Không thể tải thông tin file APK.';
    }

    this.downloadLoading = false;
    this.renderDownloadModal();
  }

  closeDownloadModal() {
    this.downloadModalOpen = false;
    const root = document.getElementById('android-apk-download-modal-root');
    if (root) root.innerHTML = '';
  }

  async copyApkLink() {
    const url = this.latestRelease?.apkUrl || '';
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      if (typeof window.showToast === 'function') {
        window.showToast('Đã sao chép đường dẫn tải file APK!', 'success');
      }
    } catch {
      if (typeof window.showToast === 'function') {
        window.showToast('Không thể sao chép tự động, vui lòng giữ link để sao chép.', 'info');
      }
    }
  }

  async copySha256() {
    const hash = this.latestRelease?.sha256 || '';
    if (!hash) return;
    try {
      await navigator.clipboard.writeText(hash);
      if (typeof window.showToast === 'function') {
        window.showToast('Đã sao chép mã kiểm chứng SHA-256!', 'success');
      }
    } catch {
      // Ignore
    }
  }

  downloadApkNow() {
    const url = this.latestRelease?.apkUrl || '';
    if (!url) return;
    void openExternalLinkNative(url);
  }

  renderDownloadModal() {
    if (!this.downloadModalOpen) return;
    const root = this.ensureRoot('android-apk-download-modal-root');
    const rel = this.latestRelease;
    const notes = parseReleaseNotesLines(rel?.releaseNotes);

    let bodyHtml = '';
    if (this.downloadLoading) {
      bodyHtml = `
        <div class="py-12 text-center text-sm text-slate-500 font-medium">
          Đang tải thông tin phiên bản Android APK mới nhất...
        </div>
      `;
    } else if (this.downloadError) {
      bodyHtml = `
        <div class="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-sm text-rose-900 space-y-2">
          <p class="font-bold">Không thể tải thông tin bản phát hành APK</p>
          <p class="text-xs">${escapeHtml(this.downloadError)}</p>
        </div>
      `;
    } else if (!rel || !rel.hasRelease) {
      bodyHtml = `
        <div class="space-y-4">
          <div class="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs sm:text-sm text-amber-950 space-y-1.5 leading-relaxed">
            <p class="font-extrabold">Chưa có bản phát hành Android APK trên hệ thống</p>
            <p>Hệ thống đóng gói Android APK tự động (Capacitor + GitHub Actions + Neon Auto-Update) đã sẵn sàng. Khi Quản trị viên cấu hình GitHub Secrets và chạy workflow <strong>Build &amp; Phát hành Android Native APK</strong>, liên kết tải file <code>.apk</code> và mã QR sẽ tự động xuất hiện tại đây.</p>
          </div>
          <div class="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2 text-xs text-slate-700 leading-relaxed">
            <p class="font-extrabold text-slate-900">Danh sách GitHub Secrets cần cấu hình (làm 1 lần):</p>
            <ul class="list-disc pl-4 space-y-1">
              <li><code>ANDROID_KEYSTORE_BASE64</code> &amp; <code>ANDROID_KEYSTORE_PASSWORD</code> (khóa ký số cố định để cập nhật đè mượt mà)</li>
              <li><code>NEON_DATABASE_URL</code> (đồng bộ phiên bản mới &amp; SHA-256 tự động sau khi build)</li>
              <li><code>APK_PUBLIC_RELEASE_TOKEN</code> &amp; <code>APK_PUBLIC_REPO</code> (khuyến nghị nếu kho mã nguồn ở chế độ Private)</li>
              <li><code>FIREBASE_GOOGLE_SERVICES_JSON_BASE64</code> (tùy chọn nếu bật FCM Native)</li>
            </ul>
          </div>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="space-y-4">
          <!-- Main download & QR card -->
          <div class="p-4 rounded-2xl bg-gradient-to-br from-emerald-50 via-white to-teal-50 border border-emerald-200 flex flex-col sm:flex-row items-center gap-4">
            ${this.qrDataUrl ? `
              <div class="shrink-0 bg-white p-2.5 rounded-2xl border border-emerald-200 shadow-sm text-center">
                <img src="${this.qrDataUrl}" alt="Mã QR tải file APK Android" class="w-36 h-36 sm:w-40 sm:h-40 object-contain rounded-lg" />
                <p class="text-[10.5px] font-bold text-emerald-800 mt-1">Quét QR tải APK</p>
              </div>
            ` : ''}

            <div class="flex-1 min-w-0 space-y-2.5 text-center sm:text-left">
              <div class="flex flex-wrap items-center justify-center sm:justify-start gap-1.5">
                <span class="px-2.5 py-0.5 rounded-full bg-emerald-600 text-white text-xs font-extrabold">
                  v${escapeHtml(rel.versionName)} (Build #${rel.versionCode})
                </span>
                ${rel.fileSizeBytes > 0 ? `
                  <span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-xs font-bold border border-slate-200">
                    ${escapeHtml(formatApkBytes(rel.fileSizeBytes))}
                  </span>
                ` : ''}
                ${rel.mandatory ? `
                  <span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-xs font-bold border border-amber-200">
                    Bản quan trọng
                  </span>
                ` : ''}
              </div>

              <p class="text-xs text-slate-600">
                Phát hành: <strong class="text-slate-800">${escapeHtml(formatPublishedDate(rel.publishedAt))}</strong>
              </p>

              <div class="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-0.5">
                <button type="button" onclick="window.androidApkController.downloadApkNow()" class="px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white font-extrabold text-xs sm:text-sm shadow-md transition cursor-pointer inline-flex items-center gap-1.5">
                  <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                  Tải file APK ngay
                </button>
                <button type="button" onclick="window.androidApkController.copyApkLink()" class="px-3 py-2.5 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-bold text-xs transition cursor-pointer">
                  Sao chép link
                </button>
              </div>

              ${rel.sha256 ? `
                <div class="pt-1 flex items-center justify-center sm:justify-start gap-1.5 text-[11px] text-slate-500">
                  <span class="font-semibold">SHA-256:</span>
                  <code class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10.5px]">${escapeHtml(rel.sha256.slice(0, 16))}…${escapeHtml(rel.sha256.slice(-8))}</code>
                  <button type="button" onclick="window.androidApkController.copySha256()" class="text-emerald-700 hover:underline font-bold cursor-pointer">Chép</button>
                </div>
              ` : ''}
            </div>
          </div>

          ${notes.length > 0 ? `
            <div class="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1.5">
              <p class="text-xs font-extrabold text-slate-800 uppercase tracking-wide">Có gì mới trong phiên bản này</p>
              <ul class="space-y-1 text-xs text-slate-700 list-disc pl-4 leading-relaxed">
                ${notes.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}
              </ul>
            </div>
          ` : ''}

          <!-- 3-step Android APK installation guide -->
          <div class="p-3.5 rounded-2xl bg-white border border-slate-200 space-y-2">
            <p class="text-xs font-extrabold text-slate-900">Hướng dẫn cài đặt nhanh trên điện thoại Android (3 bước)</p>
            <ol class="space-y-1.5 text-xs text-slate-700 list-decimal pl-4 leading-relaxed">
              <li>Bấm nút <strong>Tải file APK ngay</strong> (hoặc quét mã QR bằng camera điện thoại).</li>
              <li>Mở tệp <code>.apk</code> vừa tải về. Nếu máy hỏi quyền cài đặt, bật <strong>Cho phép từ nguồn này</strong>.</li>
              <li>Nhấn <strong>Cài đặt</strong>. Từ các phiên bản sau, ứng dụng sẽ tự động thông báo và cập nhật ngay bên trong App mà không cần tải thủ công.</li>
            </ol>
          </div>
        </div>
      `;
    }

    root.innerHTML = `
      <div class="fixed inset-0 z-[9999998] flex items-stretch sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4 overflow-y-auto" role="dialog" aria-modal="true" aria-label="Tải ứng dụng Android APK">
        <div class="bg-white rounded-none sm:rounded-3xl shadow-2xl w-full h-[100dvh] sm:h-auto max-h-[100dvh] sm:max-h-[92vh] sm:max-w-xl flex flex-col overflow-hidden border-0 sm:border border-slate-200 sm:my-auto">
          <div class="bg-gradient-to-r from-emerald-900 via-emerald-800 to-teal-800 px-4 py-3.5 text-white flex items-center justify-between gap-3 shrink-0">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-9 h-9 rounded-xl bg-white/15 border border-white/20 flex items-center justify-center shrink-0">
                <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="5" y="2" width="14" height="20" rx="2" ry="2"/>
                  <line x1="12" y1="18" x2="12.01" y2="18"/>
                </svg>
              </div>
              <div class="min-w-0">
                <h3 class="text-base font-black tracking-tight truncate">Ứng dụng Android (File APK)</h3>
                <p class="text-[11px] text-emerald-100 truncate">Ký số chuẩn Release • Kiểm chứng SHA-256 • Tự cập nhật trong App</p>
              </div>
            </div>
            <button type="button" onclick="closeAndroidApkModal()" class="w-9 h-9 rounded-full bg-black/20 hover:bg-black/40 text-white flex items-center justify-center transition cursor-pointer shrink-0" title="Đóng">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
          </div>

          <div class="p-4 overflow-y-auto flex-1">
            ${this.isNative && this.currentAppInfo ? `
              <div class="mb-3 px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2 text-xs">
                <span class="text-emerald-900 font-semibold">
                  Đang chạy bản Android Native: <strong>v${escapeHtml(this.currentAppInfo.versionName)}</strong> (#${this.currentAppInfo.versionCode})
                </span>
                <button type="button" onclick="window.androidApkController.runManualUpdateCheck()" ${this.isCheckingManual ? 'disabled' : ''} class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold text-[11px] cursor-pointer shrink-0">
                  ${this.isCheckingManual ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật'}
                </button>
              </div>
            ` : ''}
            ${bodyHtml}
          </div>

          <div class="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
            <span class="text-[11px] text-slate-500">Hỗ trợ Android 8.0 – 15</span>
            <button type="button" onclick="closeAndroidApkModal()" class="px-4 py-1.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs transition cursor-pointer">
              Đóng
            </button>
          </div>
        </div>
      </div>
    `;
  }
}

let androidApkControllerInstance = null;
if (typeof window !== 'undefined') {
  androidApkControllerInstance = new AndroidApkController();
}

export default androidApkControllerInstance;

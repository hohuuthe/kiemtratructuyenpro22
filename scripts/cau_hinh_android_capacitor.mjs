#!/usr/bin/env node
/**
 * Script tự động cấu hình dự án Android Capacitor Native sau khi chạy `npx cap add android`.
 * Giữ kho Git sạch (không cần commit thư mục android/), tự động:
 *  1. Cập nhật versionCode & versionName trong android/app/build.gradle (+ google-services nếu có)
 *  2. Bổ sung quyền chuẩn Android 8–15 & FileProvider trong AndroidManifest.xml
 *  3. Tạo res/xml/file_paths.xml hỗ trợ chia sẻ URI cache APK an toàn
 *  4. Sinh 2 Plugin Java Native (CapNhatApkPlugin.java, ThongBaoAmThanhPlugin.java) & MainActivity.java
 *  5. Đồng bộ bộ biểu tượng (Launcher Icon) & màu nền #15803d của hệ thống
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function readCapacitorConfig(rootDir) {
  const cfgPath = path.join(rootDir, 'capacitor.config.json');
  if (!fs.existsSync(cfgPath)) {
    return {
      appId: 'vn.edu.kiemtratructuyen.android',
      appName: 'Kiểm Tra TT'
    };
  }
  return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function patchBuildGradle(androidDir, verCode, verName) {
  const appGradlePath = path.join(androidDir, 'app', 'build.gradle');
  if (!fs.existsSync(appGradlePath)) {
    throw new Error(`Không tìm thấy ${appGradlePath}. Hãy chạy "npx cap add android" trước.`);
  }

  let gradle = fs.readFileSync(appGradlePath, 'utf8');

  if (/\bversionCode\s+\d+/.test(gradle)) {
    gradle = gradle.replace(/\bversionCode\s+\d+/, `versionCode ${verCode}`);
  } else {
    gradle = gradle.replace(/defaultConfig\s*\{/, `defaultConfig {\n        versionCode ${verCode}`);
  }

  if (/\bversionName\s+["'][^"']*["']/.test(gradle)) {
    gradle = gradle.replace(/\bversionName\s+["'][^"']*["']/, `versionName "${verName}"`);
  } else {
    gradle = gradle.replace(/defaultConfig\s*\{/, `defaultConfig {\n        versionName "${verName}"`);
  }

  const googleServicesJson = path.join(androidDir, 'app', 'google-services.json');
  if (fs.existsSync(googleServicesJson)) {
    if (!gradle.includes('com.google.gms.google-services')) {
      gradle += `\napply plugin: 'com.google.gms.google-services'\n`;
    }
    const rootGradlePath = path.join(androidDir, 'build.gradle');
    if (fs.existsSync(rootGradlePath)) {
      let rootGradle = fs.readFileSync(rootGradlePath, 'utf8');
      if (!rootGradle.includes('com.google.gms:google-services')) {
        rootGradle = rootGradle.replace(
          /dependencies\s*\{/,
          `dependencies {\n        classpath 'com.google.gms:google-services:4.4.2'`
        );
        fs.writeFileSync(rootGradlePath, rootGradle, 'utf8');
      }
    }
    console.log('[Android Config] Đã phát hiện google-services.json -> kích hoạt FCM Google Services.');
  }

  fs.writeFileSync(appGradlePath, gradle, 'utf8');
  console.log(`[Android Config] Đã cập nhật build.gradle (versionCode=${verCode}, versionName=${verName}).`);
}

function patchAndroidManifest(androidDir) {
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Không tìm thấy ${manifestPath}.`);
  }

  let manifest = fs.readFileSync(manifestPath, 'utf8');

  const permissions = [
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
    '<uses-permission android:name="android.permission.VIBRATE" />',
    '<uses-permission android:name="android.permission.USE_BIOMETRIC" />',
    '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
    '<uses-permission android:name="android.permission.CAMERA" />',
    '<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />',
    '<uses-feature android:name="android.hardware.camera" android:required="false" />'
  ];

  const missingPermissions = permissions.filter((line) => {
    const match = line.match(/android:name="([^"]+)"/);
    return match && !manifest.includes(match[1]);
  });

  if (missingPermissions.length > 0) {
    manifest = manifest.replace(
      /<application\b/,
      `    ${missingPermissions.join('\n    ')}\n\n    <application`
    );
  }

  if (!manifest.includes('androidx.core.content.FileProvider')) {
    const providerBlock = `
        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="\${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths" />
        </provider>`;
    manifest = manifest.replace('</application>', `${providerBlock}\n    </application>`);
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('[Android Config] Đã cập nhật AndroidManifest.xml (quyền & FileProvider).');
}

function writeFilePathsXml(androidDir) {
  const xmlDir = path.join(androidDir, 'app', 'src', 'main', 'res', 'xml');
  ensureDir(xmlDir);
  const xmlContent = `<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-files-path name="my_images" path="." />
    <cache-path name="apk_updates" path="apk_updates/" />
    <files-path name="app_files" path="." />
</paths>
`;
  fs.writeFileSync(path.join(xmlDir, 'file_paths.xml'), xmlContent, 'utf8');
  console.log('[Android Config] Đã ghi res/xml/file_paths.xml.');
}

function buildCapNhatApkPluginJava(packageName) {
  return `package ${packageName};

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "CapNhatApk")
public class CapNhatApkPlugin extends Plugin {
    private static final String APK_CACHE_SUBDIR = "apk_updates";
    private static final String APK_FILE_NAME = "kiemtratructuyen_update.apk";
    private static final int MAX_REDIRECTS = 6;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    private boolean isTrustedApkUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            Uri uri = Uri.parse(rawUrl.trim());
            if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
            String host = uri.getHost();
            if (host == null) return false;
            String lower = host.toLowerCase(Locale.ROOT);
            return lower.equals("github.com")
                || lower.equals("objects.githubusercontent.com")
                || lower.equals("release-assets.githubusercontent.com")
                || lower.endsWith(".githubusercontent.com")
                || lower.equals("testpro.id.vn")
                || lower.endsWith(".pages.dev");
        } catch (Exception e) {
            return false;
        }
    }

    private File getApkCacheFile() {
        File dir = new File(getContext().getCacheDir(), APK_CACHE_SUBDIR);
        if (!dir.exists()) {
            dir.mkdirs();
        }
        return new File(dir, APK_FILE_NAME);
    }

    private boolean canInstallPackages() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return getContext().getPackageManager().canRequestPackageInstalls();
        }
        return true;
    }

    private String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private String computeFileSha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new BufferedInputStream(new FileInputStream(file))) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) {
                digest.update(buf, 0, n);
            }
        }
        return bytesToHex(digest.digest());
    }

    private void launchApkInstaller(File apkFile) {
        Context ctx = getContext();
        Uri apkUri = FileProvider.getUriForFile(
            ctx,
            ctx.getPackageName() + ".fileprovider",
            apkFile
        );
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(intent);
    }

    @PluginMethod
    public void layThongTinUngDung(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();
            PackageInfo info = pm.getPackageInfo(ctx.getPackageName(), 0);
            long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.getLongVersionCode()
                : info.versionCode;

            JSObject ret = new JSObject();
            ret.put("versionCode", versionCode);
            ret.put("versionName", info.versionName != null ? info.versionName : "1.0.0");
            ret.put("packageName", ctx.getPackageName());
            ret.put("coQuyenCaiDat", canInstallPackages());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Không thể đọc thông tin phiên bản ứng dụng: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void taiVaCaiDatApk(PluginCall call) {
        final String apkUrl = call.getString("url", "");
        final String expectedSha256 = call.getString("sha256", "").trim().toLowerCase(Locale.ROOT);

        if (!isTrustedApkUrl(apkUrl)) {
            call.reject("Liên kết tải bản cập nhật APK không hợp lệ hoặc không đáng tin cậy.");
            return;
        }
        if (!expectedSha256.matches("^[a-f0-9]{64}$")) {
            call.reject("Thiếu mã kiểm chứng toàn vẹn SHA-256 hợp lệ.");
            return;
        }

        executor.execute(() -> {
            File targetFile = getApkCacheFile();
            File tempFile = new File(targetFile.getParentFile(), APK_FILE_NAME + ".part");
            HttpURLConnection conn = null;
            try {
                String currentUrl = apkUrl;
                int redirectCount = 0;

                while (true) {
                    if (!isTrustedApkUrl(currentUrl)) {
                        throw new SecurityException("Đích chuyển hướng tải APK không thuộc tên miền tin cậy.");
                    }
                    URL u = new URL(currentUrl);
                    conn = (HttpURLConnection) u.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(60000);
                    conn.setRequestProperty("User-Agent", "KiemTraTrucTuyen-Android-Updater");
                    int code = conn.getResponseCode();

                    if (code == HttpURLConnection.HTTP_MOVED_PERM
                        || code == HttpURLConnection.HTTP_MOVED_TEMP
                        || code == HttpURLConnection.HTTP_SEE_OTHER
                        || code == 307
                        || code == 308) {
                        if (++redirectCount > MAX_REDIRECTS) {
                            throw new Exception("Quá nhiều lần chuyển hướng khi tải bản cập nhật.");
                        }
                        String nextLocation = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (nextLocation == null || nextLocation.isEmpty()) {
                            throw new Exception("Máy chủ chuyển hướng không hợp lệ.");
                        }
                        currentUrl = new URL(u, nextLocation).toString();
                        continue;
                    }

                    if (code != HttpURLConnection.HTTP_OK) {
                        throw new Exception("Máy chủ trả về mã lỗi HTTP " + code + " khi tải APK.");
                    }
                    break;
                }

                long totalBytes = conn.getContentLengthLong();
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long downloaded = 0L;
                long lastEmitAt = 0L;
                int lastPercent = -1;

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(tempFile)) {
                    byte[] buffer = new byte[16384];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                        downloaded += read;

                        int percent = totalBytes > 0
                            ? (int) Math.min(100, Math.round((downloaded * 100.0) / totalBytes))
                            : 0;
                        long now = System.currentTimeMillis();
                        if (percent != lastPercent || (now - lastEmitAt) >= 180) {
                            lastPercent = percent;
                            lastEmitAt = now;
                            JSObject progress = new JSObject();
                            progress.put("phanTram", percent);
                            progress.put("daTaiBytes", downloaded);
                            progress.put("tongBytes", Math.max(totalBytes, downloaded));
                            progress.put("trangThai", "downloading");
                            notifyListeners("capNhatTienTrinh", progress);
                        }
                    }
                    out.flush();
                }

                String actualSha256 = bytesToHex(digest.digest());
                if (!actualSha256.equals(expectedSha256)) {
                    tempFile.delete();
                    call.reject("Kiểm chứng SHA-256 thất bại! Tệp tải về không khớp với bản phát hành gốc.");
                    return;
                }

                if (targetFile.exists()) {
                    targetFile.delete();
                }
                if (!tempFile.renameTo(targetFile)) {
                    throw new Exception("Không thể lưu tệp cập nhật vào bộ nhớ đệm.");
                }

                JSObject doneProgress = new JSObject();
                doneProgress.put("phanTram", 100);
                doneProgress.put("daTaiBytes", downloaded);
                doneProgress.put("tongBytes", Math.max(totalBytes, downloaded));
                doneProgress.put("trangThai", "verified");
                notifyListeners("capNhatTienTrinh", doneProgress);

                if (!canInstallPackages()) {
                    JSObject res = new JSObject();
                    res.put("daTaiXong", true);
                    res.put("canCapQuyen", true);
                    res.put("daMoTrinhCaiDat", false);
                    res.put("sha256", actualSha256);
                    call.resolve(res);
                    return;
                }

                launchApkInstaller(targetFile);
                JSObject res = new JSObject();
                res.put("daTaiXong", true);
                res.put("canCapQuyen", false);
                res.put("daMoTrinhCaiDat", true);
                res.put("sha256", actualSha256);
                call.resolve(res);
            } catch (Exception e) {
                if (tempFile.exists()) {
                    tempFile.delete();
                }
                call.reject("Tải bản cập nhật thất bại: " + e.getMessage(), e);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void moCaiDatQuyenNguonKhongXacDinh(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName())
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            JSObject res = new JSObject();
            res.put("ok", true);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Không thể mở cài đặt quyền cài đặt ứng dụng: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void moTrinhCaiDatApkDaTai(PluginCall call) {
        final String expectedSha256 = call.getString("sha256", "").trim().toLowerCase(Locale.ROOT);
        executor.execute(() -> {
            try {
                File apkFile = getApkCacheFile();
                if (!apkFile.exists() || apkFile.length() == 0) {
                    call.reject("Không tìm thấy tệp APK đã tải. Vui lòng bấm Cập nhật lại.");
                    return;
                }
                if (!expectedSha256.isEmpty()) {
                    String actual = computeFileSha256(apkFile);
                    if (!actual.equals(expectedSha256)) {
                        apkFile.delete();
                        call.reject("Tệp APK lưu tạm không khớp mã SHA-256. Vui lòng tải lại.");
                        return;
                    }
                }
                if (!canInstallPackages()) {
                    JSObject res = new JSObject();
                    res.put("canCapQuyen", true);
                    res.put("daMoTrinhCaiDat", false);
                    call.resolve(res);
                    return;
                }
                launchApkInstaller(apkFile);
                JSObject res = new JSObject();
                res.put("canCapQuyen", false);
                res.put("daMoTrinhCaiDat", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Không thể mở trình cài đặt APK: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void donDepTepCapNhatCu(PluginCall call) {
        try {
            File dir = new File(getContext().getCacheDir(), APK_CACHE_SUBDIR);
            int deleted = 0;
            if (dir.exists() && dir.isDirectory()) {
                File[] files = dir.listFiles();
                if (files != null) {
                    for (File f : files) {
                        if (f.isFile() && f.delete()) {
                            deleted++;
                        }
                    }
                }
            }
            JSObject res = new JSObject();
            res.put("daXoa", deleted);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Không thể dọn dẹp tệp cập nhật cũ: " + e.getMessage(), e);
        }
    }
}
`;
}

function buildThongBaoAmThanhPluginJava(packageName) {
  return `package ${packageName};

import android.Manifest;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

@CapacitorPlugin(
    name = "ThongBaoAmThanh",
    permissions = {
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class ThongBaoAmThanhPlugin extends Plugin {
    public static final String CHANNEL_ID = "kttt_thong_bao_quan_trong";
    private static final String PREFS_NAME = "kttt_app_prefs";
    private static final String KEY_NOTIF_ASKED = "da_xin_quyen_thong_bao";

    @Override
    public void load() {
        super.load();
        createHighPriorityChannel();
    }

    private void createHighPriorityChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        try {
            NotificationManager manager = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return;
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Thông báo Kiểm tra Trực tuyến",
                NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("Nhận thông báo lịch thi, kết quả và tin nhắn khẩn cấp từ hệ thống.");
            channel.enableVibration(true);
            channel.setVibrationPattern(new long[]{0, 220, 120, 220});
            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            AudioAttributes audioAttrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
            channel.setSound(soundUri, audioAttrs);
            manager.createNotificationChannel(channel);
        } catch (Exception ignored) {
        }
    }

    private boolean isNotificationPermissionGranted() {
        Context ctx = getContext();
        boolean systemEnabled = NotificationManagerCompat.from(ctx).areNotificationsEnabled();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            boolean runtimeGranted = ContextCompat.checkSelfPermission(
                ctx,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED;
            return runtimeGranted && systemEnabled;
        }
        return systemEnabled;
    }

    private void openSystemNotificationSettingsInternal() {
        Context ctx = getContext();
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
        } else {
            intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + ctx.getPackageName()));
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(intent);
    }

    @PluginMethod
    public void kiemTraQuyenThongBao(PluginCall call) {
        try {
            boolean granted = isNotificationPermissionGranted();
            String status;
            if (granted) {
                status = "granted";
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                boolean askedBefore = prefs.getBoolean(KEY_NOTIF_ASKED, false);
                Activity act = getActivity();
                boolean canRationale = act != null && ActivityCompat.shouldShowRequestPermissionRationale(
                    act,
                    Manifest.permission.POST_NOTIFICATIONS
                );
                status = (askedBefore && !canRationale) ? "denied" : "prompt";
            } else {
                status = "denied";
            }

            JSObject res = new JSObject();
            res.put("daCapQuyen", granted);
            res.put("trangThai", status);
            res.put("sdkInt", Build.VERSION.SDK_INT);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Không thể kiểm tra quyền thông báo: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void yeuCauQuyenThongBao(PluginCall call) {
        try {
            createHighPriorityChannel();
            if (isNotificationPermissionGranted()) {
                JSObject res = new JSObject();
                res.put("daCapQuyen", true);
                res.put("trangThai", "granted");
                res.put("daMoCaiDat", false);
                call.resolve(res);
                return;
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                Context ctx = getContext();
                boolean runtimeGranted = ContextCompat.checkSelfPermission(
                    ctx,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED;

                if (runtimeGranted) {
                    // Quyền runtime đã cấp nhưng người dùng tắt thông báo trong Cài đặt máy
                    openSystemNotificationSettingsInternal();
                    JSObject res = new JSObject();
                    res.put("daCapQuyen", false);
                    res.put("trangThai", "denied");
                    res.put("daMoCaiDat", true);
                    call.resolve(res);
                    return;
                }

                SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                boolean askedBefore = prefs.getBoolean(KEY_NOTIF_ASKED, false);
                Activity act = getActivity();
                boolean canShowDialog = !askedBefore
                    || (act != null && ActivityCompat.shouldShowRequestPermissionRationale(
                        act,
                        Manifest.permission.POST_NOTIFICATIONS
                    ));

                if (!canShowDialog) {
                    // Android đã chặn hiện lại hộp thoại xin quyền -> mở thẳng Cài đặt thông báo của app
                    openSystemNotificationSettingsInternal();
                    JSObject res = new JSObject();
                    res.put("daCapQuyen", false);
                    res.put("trangThai", "denied");
                    res.put("daMoCaiDat", true);
                    call.resolve(res);
                    return;
                }

                prefs.edit().putBoolean(KEY_NOTIF_ASKED, true).apply();
                requestPermissionForAlias("notifications", call, "xuLyKetQuaQuyenThongBao");
                return;
            }

            // Android 12 trở xuống: mở thẳng cài đặt thông báo của ứng dụng
            openSystemNotificationSettingsInternal();
            JSObject res = new JSObject();
            res.put("daCapQuyen", false);
            res.put("trangThai", "denied");
            res.put("daMoCaiDat", true);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Không thể yêu cầu quyền thông báo: " + e.getMessage(), e);
        }
    }

    @PermissionCallback
    private void xuLyKetQuaQuyenThongBao(PluginCall call) {
        boolean granted = getPermissionState("notifications") == PermissionState.GRANTED
            && isNotificationPermissionGranted();
        JSObject res = new JSObject();
        res.put("daCapQuyen", granted);
        res.put("trangThai", granted ? "granted" : "denied");
        res.put("daMoCaiDat", false);
        call.resolve(res);
    }

    @PluginMethod
    public void moCaiDatThongBaoHeThong(PluginCall call) {
        try {
            openSystemNotificationSettingsInternal();
            JSObject res = new JSObject();
            res.put("ok", true);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Không thể mở Cài đặt thông báo của ứng dụng: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void hienThiThongBaoLocal(PluginCall call) {
        try {
            createHighPriorityChannel();
            if (!isNotificationPermissionGranted()) {
                call.reject("Ứng dụng chưa được cấp quyền hiển thị thông báo trên Android.");
                return;
            }

            Context ctx = getContext();
            String tieuDe = call.getString("tieuDe", "Thông báo Kiểm tra Trực tuyến");
            String noiDung = call.getString("noiDung", "Bạn có thông báo mới từ hệ thống.");
            int notifId = call.getInt("id", (int) (System.currentTimeMillis() % 1000000));

            Intent launchIntent = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
            if (launchIntent == null) {
                launchIntent = new Intent(ctx, MainActivity.class);
            }
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
            PendingIntent pendingIntent = PendingIntent.getActivity(ctx, notifId, launchIntent, pendingFlags);

            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(ctx.getApplicationInfo().icon)
                .setContentTitle(tieuDe)
                .setContentText(noiDung)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(noiDung))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent);

            NotificationManagerCompat.from(ctx).notify(notifId, builder.build());

            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("id", notifId);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Không thể hiển thị thông báo hệ thống: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void phatChuongThongBao(PluginCall call) {
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            Ringtone r = RingtoneManager.getRingtone(getContext(), uri);
            if (r != null) {
                r.play();
            }
            JSObject res = new JSObject();
            res.put("ok", true);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Không thể phát chuông thông báo: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void luuTepVaoThuMucTaiXuong(PluginCall call) {
        String rawName = call.getString("tenTep", "tai_lieu_kttt.bin");
        String base64 = call.getString("base64", "");
        String mimeType = call.getString("mimeType", "application/octet-stream");

        if (base64 == null || base64.isEmpty()) {
            call.reject("Dữ liệu tệp rỗng.");
            return;
        }

        String safeName = rawName.replaceAll("[^a-zA-Z0-9._-]", "_");
        if (safeName.isEmpty() || safeName.startsWith(".")) {
            safeName = "kttt_" + System.currentTimeMillis() + ".bin";
        }

        try {
            String cleanBase64 = base64.contains(",") ? base64.substring(base64.indexOf(",") + 1) : base64;
            byte[] data = Base64.decode(cleanBase64, Base64.DEFAULT);
            String savedPath;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/KiemTraTrucTuyen");

                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) {
                    throw new Exception("Không thể tạo tệp trong thư mục Download.");
                }
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) throw new Exception("Không thể mở luồng ghi tệp.");
                    out.write(data);
                    out.flush();
                }
                savedPath = "Download/KiemTraTrucTuyen/" + safeName;
            } else {
                File dir = new File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                    "KiemTraTrucTuyen"
                );
                if (!dir.exists()) dir.mkdirs();
                File outFile = new File(dir, safeName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(data);
                    fos.flush();
                }
                savedPath = outFile.getAbsolutePath();
            }

            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("duongDan", savedPath);
            res.put("tenTep", safeName);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Lưu tệp vào thư mục Download thất bại: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void inTrangHienTai(PluginCall call) {
        final String tieuDe = call.getString("tieuDe", "Kiem_Tra_Truc_Tuyen");
        getActivity().runOnUiThread(() -> {
            try {
                WebView webView = getBridge().getWebView();
                PrintManager printManager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                if (webView == null || printManager == null) {
                    call.reject("Thiết bị không hỗ trợ dịch vụ in.");
                    return;
                }
                PrintDocumentAdapter adapter = webView.createPrintDocumentAdapter(tieuDe);
                printManager.print(tieuDe, adapter, new PrintAttributes.Builder().build());
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Không thể mở trình in Android: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void moLienKetNgoai(PluginCall call) {
        String url = call.getString("url", "").trim();
        if (!(url.startsWith("https://") || url.startsWith("http://"))) {
            call.reject("Liên kết ngoài phải bắt đầu bằng https:// hoặc http://");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject res = new JSObject();
            res.put("ok", true);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Không thể mở trình duyệt ngoài: " + e.getMessage(), e);
        }
    }
}
`;
}

function buildMainActivityJava(packageName) {
  return `package ${packageName};

import android.Manifest;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.PermissionRequest;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

public class MainActivity extends BridgeActivity {
    private static final int HEADER_STATUS_BAR_COLOR = Color.parseColor("#064E3B");
    private static final int REQ_POST_NOTIFICATIONS = 9001;
    private static final String PREFS_NAME = "kttt_app_prefs";
    private static final String KEY_NOTIF_ASKED = "da_xin_quyen_thong_bao";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CapNhatApkPlugin.class);
        registerPlugin(ThongBaoAmThanhPlugin.class);
        super.onCreate(savedInstanceState);

        applySafeSystemBarInsets();
        requestNotificationPermissionOnFirstLaunch();

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            webView.setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    runOnUiThread(() -> {
                        try {
                            request.grant(request.getResources());
                        } catch (Exception ignored) {
                            request.deny();
                        }
                    });
                }
            });
        }
    }

    private void requestNotificationPermissionOnFirstLaunch() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED) {
            return;
        }
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (prefs.getBoolean(KEY_NOTIF_ASKED, false)) {
            return;
        }
        prefs.edit().putBoolean(KEY_NOTIF_ASKED, true).apply();
        ActivityCompat.requestPermissions(
            this,
            new String[]{ Manifest.permission.POST_NOTIFICATIONS },
            REQ_POST_NOTIFICATIONS
        );
    }

    private void applySafeSystemBarInsets() {
        Window window = getWindow();
        if (window == null) return;

        // Tránh nội dung bị thanh trạng thái (đồng hồ, pin, tai thỏ) đè lên trên Android 8–15+
        WindowCompat.setDecorFitsSystemWindows(window, true);
        window.setStatusBarColor(HEADER_STATUS_BAR_COLOR);
        window.setNavigationBarColor(HEADER_STATUS_BAR_COLOR);

        View decorView = window.getDecorView();
        WindowInsetsControllerCompat insetsController = WindowCompat.getInsetsController(window, decorView);
        if (insetsController != null) {
            // false = chữ/icon trắng nổi bật trên nền xanh đậm #064E3B
            insetsController.setAppearanceLightStatusBars(false);
            insetsController.setAppearanceLightNavigationBars(false);
        }

        View contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            contentView.setBackgroundColor(HEADER_STATUS_BAR_COLOR);
            ViewCompat.setOnApplyWindowInsetsListener(contentView, (view, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                int bottom = Math.max(bars.bottom, ime.bottom);
                view.setPadding(bars.left, bars.top, bars.right, bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(contentView);
        }
    }
}
`;
}

function writeJavaPlugins(androidDir, appId) {
  const pkgPath = path.join(androidDir, 'app', 'src', 'main', 'java', ...appId.split('.'));
  ensureDir(pkgPath);
  fs.writeFileSync(path.join(pkgPath, 'CapNhatApkPlugin.java'), buildCapNhatApkPluginJava(appId), 'utf8');
  fs.writeFileSync(path.join(pkgPath, 'ThongBaoAmThanhPlugin.java'), buildThongBaoAmThanhPluginJava(appId), 'utf8');
  fs.writeFileSync(path.join(pkgPath, 'MainActivity.java'), buildMainActivityJava(appId), 'utf8');
  console.log(`[Android Config] Đã sinh CapNhatApkPlugin.java, ThongBaoAmThanhPlugin.java & MainActivity.java tại ${pkgPath}.`);
}

function syncLauncherIcons(rootDir, androidDir) {
  const icon512 = path.join(rootDir, 'public', 'pwa-512x512.png');
  const icon192 = path.join(rootDir, 'public', 'pwa-192x192.png');
  const sourceIcon = fs.existsSync(icon512) ? icon512 : (fs.existsSync(icon192) ? icon192 : null);

  const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
  const valuesDir = path.join(resDir, 'values');
  ensureDir(valuesDir);

  fs.writeFileSync(
    path.join(valuesDir, 'ic_launcher_background.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#15803D</color>\n</resources>\n`,
    'utf8'
  );

  if (!sourceIcon) {
    console.warn('[Android Config] Không tìm thấy public/pwa-512x512.png hoặc pwa-192x192.png; giữ icon mặc định.');
    return;
  }

  const densities = ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi'];
  for (const density of densities) {
    const targetDir = path.join(resDir, density);
    ensureDir(targetDir);
    fs.copyFileSync(sourceIcon, path.join(targetDir, 'ic_launcher.png'));
    fs.copyFileSync(sourceIcon, path.join(targetDir, 'ic_launcher_round.png'));
    fs.copyFileSync(sourceIcon, path.join(targetDir, 'ic_launcher_foreground.png'));
  }
  console.log('[Android Config] Đã đồng bộ bộ icon ứng dụng vào res/mipmap-* và màu nền #15803D.');
}

export function configureAndroidCapacitorProject(options = {}) {
  const rootDir = options.rootDir || ROOT_DIR;
  const androidDir = options.androidDir || process.env.ANDROID_DIR || path.join(rootDir, 'android');
  const cfg = readCapacitorConfig(rootDir);
  const appId = String(options.appId || cfg.appId || 'vn.edu.kiemtratructuyen.android');
  const verCode = Number(options.verCode ?? process.env.VER_CODE ?? process.env.VITE_ANDROID_VER_CODE ?? 1);
  const verName = String(options.verName ?? process.env.VER_NAME ?? process.env.VITE_ANDROID_VER_NAME ?? `1.0.${verCode}`);

  if (!Number.isInteger(verCode) || verCode < 1) {
    throw new Error(`VER_CODE không hợp lệ: ${verCode}`);
  }
  if (!fs.existsSync(androidDir)) {
    throw new Error(`Thư mục Android không tồn tại: ${androidDir}. Hãy chạy "npx cap add android" trước.`);
  }

  patchBuildGradle(androidDir, verCode, verName);
  patchAndroidManifest(androidDir);
  writeFilePathsXml(androidDir);
  writeJavaPlugins(androidDir, appId);
  syncLauncherIcons(rootDir, androidDir);

  return { appId, verCode, verName, androidDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const info = configureAndroidCapacitorProject();
    console.log(`[Android Config] Hoàn tất cấu hình Android Native (${info.appId} v${info.verName} #${info.verCode}).`);
  } catch (err) {
    console.error('[Android Config] Lỗi:', err?.message || err);
    process.exit(1);
  }
}

# Kế hoạch & Hướng dẫn Chi tiết: Đóng gói App Android Native APK (Capacitor 7) + Tự động Build & Cập nhật qua GitHub Releases

Tài liệu này tổng hợp đầy đủ **kiến trúc, công nghệ, cấu hình mã nguồn, quy trình CI/CD GitHub Actions và cơ chế tự động cập nhật (In-App Auto-Update)** đúng như hệ thống **Quản lý Phòng bộ môn – CSVC** đang vận hành thực tế. Bạn có thể dùng làm cẩm nang chuẩn để áp dụng lại cho bất kỳ ứng dụng Web (React / Vite / Vue / Next) nào muốn đóng gói thành file **Android Native APK** chuyên nghiệp, miễn phí 100% hạ tầng phát hành.

---

## 1. Tổng quan Kiến trúc & Luồng hoạt động

```mermaid
flowchart TD
    A["Lập trình viên: git push origin main"] --> B["GitHub Actions (Ubuntu + Node 22 + JDK 21)"]
    B --> C["Build Web Bundle (Vite -> dist/)<br/>Nhúng VITE_ANDROID_VER_CODE & VER_NAME"]
    C --> D["npx cap add android + Script cấu hình Native<br/>(Manifest, FileProvider, Biometric, FCM, 2 Java Plugins)"]
    D --> E["Gradle assembleRelease -> APK thô"]
    E --> F["zipalign + apksigner (Release Keystore)<br/>Kiểm định chứng chỉ ký số"]
    F --> G1["GitHub Releases (Kho công khai)<br/>Lưu file .apk tải không cần đăng nhập"]
    F --> G2["Tính SHA-256 & kích thước file"]
    G1 --> H["Script phat_hanh_apk_supabase.mjs<br/>Cập nhật JSON metadata (~300 bytes) vào PostgreSQL"]
    G2 --> H
    H --> I["Điện thoại Android mở App"]
    I --> J["Gọi RPC ham_lay_phien_ban_android()"]
    J --> K{"server.version_code ><br/>app.versionCode?"}
    K -- "Không" --> L["Dọn file APK tạm cũ & dùng bình thường"]
    K -- "Có" --> M["Hiện Hộp thoại Cập nhật tiếng Việt<br/>(Ghi chú bản mới + Tùy chọn Bắt buộc)"]
    M --> N["CapNhatApkPlugin.java tải streaming từ GitHub<br/>Bắn sự kiện % & bytes về UI"]
    N --> O["Kiểm chứng SHA-256 tệp tải về"]
    O --> P{"Đã cấp quyền cài đặt<br/>nguồn không xác định?"}
    P -- "Chưa" --> Q["Mở Cài đặt Android -> Quay lại app tự cài tiếp"]
    P -- "Rồi" --> R["FileProvider + Intent ACTION_VIEW<br/>Mở trình cài đặt đè phiên bản mới"]
```

### Điểm mạnh cốt lõi của kiến trúc này
1. **Kho mã nguồn luôn sạch sẽ**: Không commit thư mục `android/` nặng hàng chục MB vào Git; toàn bộ project Android được sinh tự động sạch sẽ trong mỗi lần chạy CI bằng `npx cap add android` + script Node (`scripts/cau_hinh_android_capacitor.mjs`).
2. **Chi phí phát hành 0 đồng (tối ưu tuyệt đối cho Free Tier)**:
   - File `.apk` (10–30 MB) lưu trên **GitHub Releases** (miễn phí dung lượng & băng thông tải không giới hạn).
   - **Supabase PostgreSQL** chỉ lưu duy nhất ~300 byte JSON metadata (`version_code`, `version_name`, `apk_url`, `sha256`, `ghi_chu`, `bat_buoc`), tuyệt đối không tốn Supabase Storage hay Egress.
3. **Bảo mật & toàn vẹn tuyệt đối**:
   - APK được ký bằng **Release Keystore cố định** (giữ nguyên chữ ký số giữa mọi phiên bản để Android cho phép cập nhật đè mà không mất dữ liệu đăng nhập).
   - Trước khi mở trình cài đặt, plugin Java **kiểm chứng hàm băm SHA-256** của tệp APK tải về khớp 100% với bản phát hành trên máy chủ.
4. **Trải nghiệm như ứng dụng trên CH Play**:
   - Tự kiểm tra bản mới lúc mở app và khi quay lại từ nền.
   - Hiển thị ghi chú *"Có gì mới trong phiên bản này"* bằng tiếng Việt có dấu (đọc tự động từ tệp `GHI_CHU_CAP_NHAT_APK.txt`).
   - Thanh tiến trình tải `%` & `MB/MB` theo thời gian thực; tự động nối tiếp cài đặt ngay sau khi người dùng cấp quyền nguồn không xác định.

---

## 2. Ngăn xếp Công nghệ sử dụng (Tech Stack)

| Thành phần | Công nghệ / Thư viện | Vai trò trong hệ thống |
|---|---|---|
| **Web App lõi** | React + TypeScript + Vite | Biên dịch gói tĩnh `dist/` nhúng vào WebView của APK |
| **Bridge Native** | **Capacitor 7** (`@capacitor/core`, `@capacitor/android`, `@capacitor/cli` `^7.6.11`) | Đóng gói Web App thành Android Native APK và gọi mã Java/Kotlin |
| **Plugin Capacitor chính thức** | `@capacitor/app`, `@capacitor/status-bar`, `@capacitor/push-notifications`, `@capacitor/filesystem`, `@capacitor/share` | Bắt sự kiện quay lại từ nền (`appStateChange`), thanh trạng thái, thông báo đẩy FCM, chia sẻ tệp |
| **Sinh trắc học Native** | `@capgo/capacitor-native-biometric` (`^7.6.0`) | Mở khóa bằng Vân tay / Sinh trắc học phần cứng Android |
| **Custom Java Plugin #1** | `CapNhatApkPlugin.java` | Đọc `versionCode`, tải APK streaming + phát `%`, kiểm tra SHA-256, xin quyền cài đặt, mở `FileProvider` |
| **Custom Java Plugin #2** | `ThongBaoAmThanhPlugin.java` | Tạo kênh chuông Android ưu tiên cao, phát chuông nội bộ, in trang Native, lưu trực tiếp Excel/PDF vào `Download/` |
| **Môi trường Build CI** | **GitHub Actions** (`ubuntu-latest`), **Node.js 22**, **JDK 21 (Eclipse Temurin)**, **Android SDK / Gradle 8** | Biên dịch Release APK hoàn toàn tự động trên đám mây (không cần cài Android Studio trên máy cá nhân) |
| **Ký số & Tối ưu APK** | Android `build-tools`: `zipalign` + `apksigner` | Căn chỉnh 4-byte (`zipalign -p -f 4`) và ký chuẩn APK Signature Scheme v2/v3 |
| **Phân phối file APK** | **GitHub Releases** + `gh` CLI (hỗ trợ kho Public riêng khi kho code là Private) | Lưu trữ và cung cấp link tải HTTPS trực tiếp không yêu cầu đăng nhập GitHub |
| **Quản lý phiên bản (Manifest)** | **Supabase PostgreSQL** (`cau_hinh_he_thong` + RPC `ham_lay_phien_ban_android()`) | Lưu metadata bản mới nhất & trả về cho app Android kiểm tra siêu nhẹ |
| **Thông báo đẩy Native** | **Firebase Cloud Messaging (FCM)** (`google-services.json`) | Nhận thông báo đẩy ngay cả khi đóng hẳn ứng dụng Android |

---

## 3. Kế hoạch Chuẩn bị Hạ tầng & GitHub Secrets (Làm 1 lần duy nhất)

### Bước 3.1. Tạo khóa ký phát hành Android (`release.keystore`)
> [!CAUTION]
> **Cực kỳ quan trọng:** Hãy sao lưu tệp `.keystore` và mật khẩu ở nơi an toàn (Google Drive cá nhân / USB). Nếu mất khóa ký này, mọi bản APK build bằng khóa mới sẽ **không thể cập nhật đè** lên máy người dùng đã cài bản cũ (bắt buộc phải gỡ cài đặt app cũ).

Chạy lệnh sau trên máy tính có cài JDK (hoặc Git Bash / PowerShell):
```bash
keytool -genkeypair -v \
  -keystore ql_phong_bm_release.keystore \
  -alias qlphongbm \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000 \
  -storetype PKCS12
```
Sau đó mã hóa tệp `.keystore` sang chuỗi Base64 1 dòng để dán vào GitHub Secrets:
- **PowerShell (Windows):**
  ```powershell
  [Convert]::ToBase64String([IO.File]::ReadAllBytes("ql_phong_bm_release.keystore")) | Set-Clipboard
  ```
- **macOS / Linux:**
  ```bash
  base64 -w 0 ql_phong_bm_release.keystore
  ```

### Bước 3.2. Tạo kho GitHub công khai chứa file APK (Khuyến nghị khi repo code là Private)
Nếu kho mã nguồn chính là **Private**, điện thoại của người dùng sẽ gặp lỗi `404` khi tải trực tiếp link GitHub Releases từ kho Private. Cách xử lý chuẩn:
1. Tạo 1 kho GitHub **Public** trống chỉ dùng để phát hành file APK (ví dụ: `username/TenApp_APK`).
2. Tạo **Fine-grained Personal Access Token** trên GitHub chỉ cấp quyền `Contents: Read and write` cho duy nhất kho Public đó, lưu vào Secret `APK_PUBLIC_RELEASE_TOKEN`.
3. Workflow CI sẽ tự động đẩy bản phát hành lên **cả kho nội bộ lẫn kho công khai**, và ghi link kho công khai vào Supabase để mọi điện thoại tải trực tiếp không cần đăng nhập.

### Bước 3.3. Cấu hình Firebase Cloud Messaging (Nếu dùng thông báo đẩy Native)
1. Vào [Firebase Console](https://console.firebase.google.com/) → thêm ứng dụng Android với đúng `appId` (ví dụ `vn.edu.qlphongbomon.android`).
2. Tải tệp `google-services.json`, mã hóa Base64 tương tự Bước 3.1 và lưu vào Secret `FIREBASE_GOOGLE_SERVICES_JSON_BASE64`.

### Bước 3.4. Danh sách GitHub Secrets cần khai báo
Vào **GitHub Repo → Settings → Secrets and variables → Actions → New repository secret**:

| Tên Secret | Bắt buộc | Mô tả |
|---|---|---|
| `ANDROID_KEYSTORE_BASE64` | Có | Chuỗi Base64 của tệp `.keystore` |
| `ANDROID_KEYSTORE_PASSWORD` | Có | Mật khẩu Keystore & Key Alias |
| `VITE_SUPABASE_URL` | Có | URL dự án Supabase (nhúng vào Web Bundle trong APK) |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Có | Anon / Publishable Key của Supabase |
| `SUPABASE_DB_URL` | Có | Chuỗi kết nối PostgreSQL (`postgresql://...`) để cập nhật metadata bản mới nhất |
| `APK_PUBLIC_RELEASE_TOKEN` | Khuyến nghị | GitHub Token đẩy bản phát hành APK sang kho Public |
| `FIREBASE_GOOGLE_SERVICES_JSON_BASE64` | Tùy chọn | Chuỗi Base64 của tệp `google-services.json` (kích hoạt FCM) |

---

## 4. Cấu trúc Mã nguồn & Cấu hình Cốt lõi

### 4.1. Cài đặt gói thư viện Capacitor
```bash
npm install @capacitor/core @capacitor/android @capacitor/app @capacitor/status-bar @capacitor/push-notifications @capacitor/filesystem @capacitor/share @capgo/capacitor-native-biometric
npm install -D @capacitor/cli
```

### 4.2. Tệp cấu hình `capacitor.config.json`
```json
{
  "appId": "vn.edu.qlphongbomon.android",
  "appName": "QL Phòng BM",
  "webDir": "dist",
  "server": {
    "androidScheme": "https",
    "allowNavigation": ["bomon.pages.dev", "*.supabase.co"]
  },
  "android": {
    "allowMixedContent": false,
    "backgroundColor": "#DCFCE7",
    "captureInput": false,
    "webContentsDebuggingEnabled": false
  },
  "plugins": {
    "StatusBar": {
      "overlaysWebView": false,
      "style": "DARK",
      "backgroundColor": "#DCFCE7"
    },
    "PushNotifications": {
      "presentationOptions": ["badge", "sound", "alert"]
    }
  }
}
```
> [!TIP]
> Tham số `"androidScheme": "https"` rất quan trọng: nó giúp WebView chạy ở gốc `https://localhost` thay vì `http://`, đảm bảo hoạt động ổn định với Cookie bảo mật, Web Crypto API, Camera (`getUserMedia`) và gọi HTTPS không lỗi Mixed Content.

### 4.3. Nhúng phiên bản vào Vite lúc Build (`vite.config.ts`)
Trong `vite.config.ts`, định nghĩa hằng số biên dịch để app luôn biết chính xác `versionCode` và `versionName` của chính mình ngay cả trước khi plugin Java phản hồi:
```ts
define: {
  __ANDROID_VER_CODE__: JSON.stringify(Number(process.env.VITE_ANDROID_VER_CODE || 1)),
  __ANDROID_VER_NAME__: JSON.stringify(process.env.VITE_ANDROID_VER_NAME || '1.0.0'),
}
```

### 4.4. Tệp ghi chú phát hành tiếng Việt (`GHI_CHU_CAP_NHAT_APK.txt`)
Đặt ở thư mục gốc dự án. Mỗi lần chuẩn bị phát hành bản mới, chỉ cần thêm 1–3 gạch đầu dòng mới nhất lên **đầu tệp** bằng tiếng Việt có dấu. Workflow CI sẽ tự động lấy tối đa 5 dòng đầu tiên đưa vào:
- Nội dung **GitHub Release Notes**
- Hộp thoại **"Có gì mới trong phiên bản này"** hiển thị trực tiếp trên điện thoại người dùng.

---

## 5. Tự động hóa Cấu hình Android Native & Plugin Java (`scripts/cau_hinh_android_capacitor.mjs`)

Sau khi CI chạy `npx cap add android`, script Node.js này tự động cấu hình toàn bộ lớp Native Android mà không cần chỉnh tay trong Android Studio:

1. **Cập nhật `android/app/build.gradle`**:
   - Ghi đè `versionCode` và `versionName` đúng theo biến môi trường `VER_CODE`, `VER_NAME` từ CI.
   - Bổ sung plugin Google Services (`com.google.gms.google-services`) tự động nếu phát hiện có `android/app/google-services.json`.
2. **Bổ sung quyền vào `AndroidManifest.xml`**:
   - `INTERNET`: kết nối API & tải bản cập nhật.
   - `POST_NOTIFICATIONS`: quyền gửi thông báo trên Android 13+.
   - `VIBRATE`: rung khi có thông báo quan trọng.
   - `USE_BIOMETRIC`: xác thực vân tay / khuôn mặt phần cứng.
   - `REQUEST_INSTALL_PACKAGES`: **bắt buộc** để app được phép gọi trình cài đặt APK nâng cấp chính mình trên Android 8+.
   - `CAMERA` (`required="false"`): quét mã QR / nhận diện khuôn mặt trong WebView.
   - `WRITE_EXTERNAL_STORAGE` (`maxSdkVersion="28"`): lưu tệp Excel/PDF trên Android 9 trở xuống (Android 10+ dùng `MediaStore` không cần quyền).
3. **Cấu hình `FileProvider` (`res/xml/file_paths.xml`)**:
   - Khai báo `<cache-path name="apk_updates" path="apk_updates/" />` để Android 7–15 cho phép truyền URI tệp `.apk` từ thư mục cache nội bộ sang trình cài đặt hệ thống mà không bị lỗi `FileUriExposedException`.
4. **Sinh 2 Plugin Java Native và đăng ký trong `MainActivity.java`**:
   - **`CapNhatApkPlugin.java`** (`@CapacitorPlugin(name = "CapNhatApk")`):
     - `layThongTinUngDung()`: trả về `versionCode`, `versionName`, `packageName`, `coQuyenCaiDat` (`getPackageManager().canRequestPackageInstalls()`).
     - `taiVaCaiDatApk({ url, sha256 })`: tải tệp APK trên luồng nền (`HttpURLConnection`, hỗ trợ redirect GitHub Releases) vào `cache/apk_updates/app_update.apk`, vừa tải vừa tính `MessageDigest.getInstance("SHA-256")` và phát sự kiện `capNhatTienTrinh` (`phanTram`, `daTaiBytes`, `tongBytes`) về React. Sau khi tải xong: đối chiếu SHA-256 → nếu sai thì xóa tệp và báo lỗi; nếu đúng kiểm tra `canRequestPackageInstalls()` → mở trình cài đặt bằng `FileProvider.getUriForFile(...)` + `Intent.ACTION_VIEW` (`application/vnd.android.package-archive`).
     - `moCaiDatQuyenNguonKhongXacDinh()`: mở thẳng trang Cài đặt `Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES` của riêng ứng dụng.
     - `moTrinhCaiDatApkDaTai()`: gọi lại trình cài đặt ngay khi người dùng vừa bật quyền quay trở về app (không cần tải lại file APK).
     - `donDepTepCapNhatCu()`: tự xóa tệp `.apk` cũ trong cache sau khi nâng cấp xong để giải phóng bộ nhớ máy.
   - **`ThongBaoAmThanhPlugin.java`** (`@CapacitorPlugin(name = "ThongBaoAmThanh")`):
     - Tạo kênh thông báo `IMPORTANCE_HIGH` có chuông + rung; lưu tệp Excel/PDF trực tiếp vào `Download/<TenApp>/` qua `MediaStore`; in trang Native (`PrintManager`); mở liên kết ngoài.
   - **`MainActivity.java`**:
     - Gọi `registerPlugin(CapNhatApkPlugin.class)` và `registerPlugin(ThongBaoAmThanhPlugin.class)` trước `super.onCreate(...)`.
     - Ghi đè `WebChromeClient.onPermissionRequest` để cấp quyền Camera cho WebView khi người dùng đã cấp quyền ở mức hệ điều hành.
5. **Tạo bộ icon ứng dụng (Adaptive Icon / Launcher mipmap)**:
   - Tự động copy/render icon ứng dụng chuẩn các mật độ `mdpi / hdpi / xhdpi / xxhdpi / xxxhdpi`.

---

## 6. Quy trình CI/CD trên GitHub Actions (`.github/workflows/build_android_capacitor_apk.yml`)

Workflow kích hoạt tự động mỗi khi có `push` lên nhánh `main` (có thể lọc `paths:` để chỉ build lại APK khi mã nguồn app thay đổi) hoặc chạy thủ công qua `workflow_dispatch` (cho phép nhập tay `version_name`, `version_code`, `ghi_chu`, `bat_buoc`).

### 10 bước chuẩn trong Workflow
1. **Checkout mã nguồn** (`actions/checkout@v4`).
2. **Kiểm tra Secrets & tính phiên bản tự động**:
   - `VER_CODE = GITHUB_RUN_NUMBER` (luôn tăng dần tự động 1, 2, 3... đảm bảo Android luôn nhận diện là bản mới hơn).
   - `VER_NAME = 1.0.${VER_CODE}`.
   - Đọc tối đa 5 dòng đầu của `GHI_CHU_CAP_NHAT_APK.txt` làm `GHI_CHU`.
3. **Cài đặt Node.js 22 & JDK 21 (Temurin)**.
4. **Build gói giao diện Web**: `npm ci && npm run build` (truyền `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_ORIGIN`, `VITE_ANDROID_VER_CODE`, `VITE_ANDROID_VER_NAME`).
5. **Khởi tạo & đồng bộ Android Capacitor**:
   - `npx cap add android`
   - Giải mã `FIREBASE_GOOGLE_SERVICES_JSON_BASE64` → `android/app/google-services.json` (nếu có)
   - `node scripts/cau_hinh_android_capacitor.mjs`
   - `npx cap sync android`
6. **Biên dịch Release APK bằng Gradle**:
   - `cd android && ./gradlew assembleRelease --no-daemon`
7. **Căn chỉnh & Ký số Release APK**:
   - Giải mã `ANDROID_KEYSTORE_BASE64` ra tệp tạm `.keystore`
   - `zipalign -p -f 4 <raw.apk> aligned.apk`
   - `apksigner sign --ks ... --ks-key-alias ... --out App_vX.Y.Z.apk aligned.apk`
   - `apksigner verify --verbose --print-certs App_vX.Y.Z.apk`
   - Xóa ngay tệp `.keystore` tạm khỏi runner.
8. **Upload lên GitHub Actions Artifacts** (`actions/upload-artifact@v4`, lưu 90 ngày).
9. **Phát hành lên GitHub Releases** (`gh release create`):
   - Đẩy lên kho hiện tại và đẩy đồng bộ sang kho Public (`APK_PUBLIC_REPO`) nếu có `APK_PUBLIC_RELEASE_TOKEN`.
10. **Cập nhật Metadata tự cập nhật vào Supabase (`scripts/phat_hanh_apk_supabase.mjs`)**:
    - Tính `SHA-256` & kích thước bytes của file APK vừa ký.
    - Đảm bảo hàm RPC `public.ham_lay_phien_ban_android()` tồn tại (quyền `security definer`, cấp `execute` cho `anon, authenticated`).
    - Ghi JSON metadata (`version_code`, `version_name`, `apk_url`, `sha256`, `kich_thuoc_bytes`, `ghi_chu`, `bat_buoc`, `ngay_phat_hanh`, `release_tag`) vào bảng `public.cau_hinh_he_thong` với khóa `apk_phien_ban_moi_nhat`.

---

## 7. Cơ chế Tự động Kiểm tra & Cập nhật trong App Android (Frontend)

### 7.1. Hook quản lý vòng đời cập nhật (`src/tien_ich/cap_nhat_android_apk.ts`)
- **Phát hiện môi trường Native**: dùng `Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'` để chỉ kích hoạt trên App Android APK (không chạy nhầm trên trình duyệt Web/iOS).
- **Thời điểm tự kiểm tra**:
  1. Ngay khi vừa mở ứng dụng APK.
  2. Mỗi khi người dùng đưa app từ nền trở lại (`App.addListener('appStateChange')`) với khoảng giãn cách tối thiểu **5 phút** (tiết kiệm băng thông).
  3. Khi người dùng bấm nút **Kiểm tra cập nhật** thủ công.
- **So sánh phiên bản**:
  - Đọc `versionCode` hiện tại từ `CapNhatApk.layThongTinUngDung()`.
  - Gọi `POST /rest/v1/rpc/ham_lay_phien_ban_android` (nhẹ, không cần đăng nhập, `cache: 'no-store'`).
  - Nếu `may_chu.version_code > hien_tai.versionCode`:
    - Nếu `bat_buoc === true` hoặc người dùng chưa bấm *"Để sau"* (trì hoãn 4 giờ) → bật **Hộp thoại cập nhật APK**.
  - Nếu `hien_tai.versionCode >= may_chu.version_code` → tự gọi `CapNhatApk.donDepTepCapNhatCu()`.
- **Luồng tải & tự nối tiếp sau khi cấp quyền**:
  1. Người dùng bấm **Cập nhật ngay** → gọi `CapNhatApk.taiVaCaiDatApk({ url, sha256 })`.
  2. Lắng nghe sự kiện `capNhatTienTrinh` để cập nhật thanh `%` và dung lượng `daTaiBytes / tongBytes`.
  3. Nếu Android chưa bật quyền *"Cài đặt ứng dụng không xác định"*, hộp thoại hiển thị nút **Mở Cài đặt cấp quyền** (`moCaiDatQuyenNguonKhongXacDinh()`).
  4. Khi người dùng gạt bật quyền và bấm Quay lại ứng dụng, listener `appStateChange` phát hiện `isActive === true` → tự động gọi `moTrinhCaiDatApkDaTai()` mở ngay màn hình bấm **Cài đặt** của Android!

### 7.2. Giao diện người dùng
- **Hộp thoại cập nhật (`src/thanh_phan/hop_thoai_cap_nhat_apk.tsx`)**:
  - Hiển thị số phiên bản cũ → phiên bản mới, dung lượng tải (MB), danh sách gạch đầu dòng tiếng Việt *"Có gì mới trong phiên bản này"*.
  - Thanh tiến trình `%` mượt mà khi đang tải.
  - Nếu `bat_buoc === true`: ẩn nút *"Để sau"* để buộc người dùng nâng cấp lên bản vá bảo mật.
- **Trang Tải file APK & Mã QR (`src/phan_he/tai_file_apk.tsx`)**:
  - Cho phép người dùng trên máy tính hoặc trình duyệt điện thoại quét **mã QR** hoặc bấm 1 chạm tải thẳng tệp `.apk` mới nhất từ GitHub Releases, kèm hướng dẫn cài đặt từng bước.

---

## 8. Checklist Kiểm soát Rủi ro & Lỗi thường gặp

| Vấn đề / Lỗi thường gặp | Nguyên nhân | Cách phòng tránh đã áp dụng |
|---|---|---|
| Cài đè báo **"Ứng dụng chưa được cài đặt / Xung đột gói"** | Ký APK bằng Keystore khác hoặc ký bằng Debug Key | Luôn dùng duy nhất 1 `ANDROID_KEYSTORE_BASE64` cố định cho mọi bản phát hành |
| Bấm Cập nhật nhưng tải báo lỗi `404` | Kho GitHub chứa Release đang để chế độ Private | Đẩy song song bản phát hành APK sang 1 kho GitHub **Public** riêng (`APK_PUBLIC_REPO`) |
| Tải xong APK nhưng không bật màn hình cài đặt trên Android 8–15 | Thiếu quyền `REQUEST_INSTALL_PACKAGES` hoặc thiếu `FileProvider` | Khai báo đủ cả 2 trong `cau_hinh_android_capacitor.mjs` và xử lý luồng `canRequestPackageInstalls()` |
| Android không nhận là bản mới hơn | Quên tăng `versionCode` (số nguyên) | Gắn tự động `VER_CODE = GITHUB_RUN_NUMBER` (tăng đơn điệu tuyệt đối) |
| Tệp tải về bị lỗi mạng / hỏng giữa chừng | Không kiểm tra toàn vẹn tệp | Bắt buộc kiểm chứng **SHA-256** ngay trong `CapNhatApkPlugin.java` trước khi gọi trình cài đặt |
| Tốn dung lượng / băng thông Supabase Free | Tải tệp `.apk` lên Supabase Storage | Lưu tệp `.apk` trên **GitHub Releases**, Supabase chỉ lưu 300 byte JSON metadata |

---

## 9. Tham chiếu Tệp Mẫu Thực tế trong Dự án này

Bạn có thể mở trực tiếp các tệp đang chạy ổn định trong kho mã nguồn này để sao chép và tùy biến cho dự án mới:
- Workflow CI/CD: [build_android_capacitor_apk.yml](file:///d:/ANTI/.github/workflows/build_android_capacitor_apk.yml)
- Cấu hình Capacitor: [capacitor.config.json](file:///d:/ANTI/capacitor.config.json)
- Script cấu hình Android & 2 Plugin Java: [cau_hinh_android_capacitor.mjs](file:///d:/ANTI/scripts/cau_hinh_android_capacitor.mjs)
- Script cập nhật phiên bản lên Supabase: [phat_hanh_apk_supabase.mjs](file:///d:/ANTI/scripts/phat_hanh_apk_supabase.mjs)
- Hook tự cập nhật trong App: [cap_nhat_android_apk.ts](file:///d:/ANTI/src/tien_ich/cap_nhat_android_apk.ts)
- Tiện ích Native Android (Chuông, Lưu file, In): [android_native.ts](file:///d:/ANTI/src/tien_ich/android_native.ts)
- Sinh trắc học Android Native: [sinh_trac_android_native.ts](file:///d:/ANTI/src/tien_ich/sinh_trac_android_native.ts)
- Hộp thoại cập nhật APK: [hop_thoai_cap_nhat_apk.tsx](file:///d:/ANTI/src/thanh_phan/hop_thoai_cap_nhat_apk.tsx)
- Trang tải APK & Mã QR: [tai_file_apk.tsx](file:///d:/ANTI/src/phan_he/tai_file_apk.tsx)
- Ghi chú phát hành tiếng Việt: [GHI_CHU_CAP_NHAT_APK.txt](file:///d:/ANTI/GHI_CHU_CAP_NHAT_APK.txt)

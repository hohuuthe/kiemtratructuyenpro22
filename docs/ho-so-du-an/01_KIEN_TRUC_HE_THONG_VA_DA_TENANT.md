# TẬP 01: KIẾN TRÚC HỆ THỐNG VÀ MÔ HÌNH ĐA TENANT (MULTI-TENANCY)

> **Chuẩn tham chiếu:** arc42 (Context, Building Blocks, Runtime & Deployment Views) & C4 Model (Levels 1–3).

---

## 1. KIẾN TRÚC TỔNG THỂ THEO MÔ HÌNH C4

### 1.1. Cấp độ 1: Sơ đồ Ngữ cảnh Hệ thống (System Context)

Hệ thống KTTT vận hành theo mô hình **Hybrid Edge-Serverless** kết hợp trình duyệt Web/PWA và ứng dụng Android Native, giao tiếp với các dịch vụ nền tảng bên ngoài thông qua lớp backend có kiểm soát chặt chẽ.

```mermaid
flowchart TB
    subgraph Actors["Tác nhân sử dụng"]
        Admin["Quản trị viên (Admin)"]
        Teacher["Giáo viên / Giáo viên VIP"]
        Student["Học sinh (PWA / Web / Android APK)"]
        Contestant["Thí sinh tự do (Chế độ Cuộc thi)"]
        Cron["GitHub Actions Cron Scheduler"]
    end

    subgraph KTTT["Hệ thống Kiểm tra Trực tuyến Pro (KTTT)"]
        Core["Web SPA + Cloudflare Pages Edge API<br/>(hoặc Express Node server.ts)"]
        BoardWorker["Cloudflare Worker + Durable Object<br/>(kiemtratructuyen-board-realtime)"]
    end

    subgraph External["Hệ thống & Hạ tầng bên ngoài"]
        Neon[("Neon Serverless PostgreSQL<br/>(Nhiều DB tách biệt theo Tenant)")]
        R2[("Cloudflare R2 Object Storage<br/>(Ảnh câu hỏi, bài làm, banner)")]
        Gemini["Google Gemini AI API<br/>(Chấm tự luận)"]
        PushServices["Web Push Services (Browser Push)<br/>& Google FCM HTTP v1 (Android)"]
        GitHub["GitHub Releases<br/>(Phân phối file Android APK OTA)"]
    end

    Admin & Teacher & Student & Contestant -->|HTTPS / WSS| Core
    Student & Teacher -->|WebSocket WSS qua /api/board/realtime| BoardWorker
    Cron -->|HTTPS POST + PUSH_CRON_SECRET| Core

    Core -->|HTTP/SQL qua neon-adapter| Neon
    Core -->|S3 API SigV4| R2
    Core -->|Server-side Proxy| Gemini
    Core -->|VAPID JWT + Encrypted Payload / OAuth2 FCM| PushServices
    PushServices -->|Thông báo nền| Student
    Student -->|Tải & xác minh SHA-256 APK| GitHub
```

### 1.2. Cấp độ 2: Kiến trúc Container và Dual-Runtime

Một đặc điểm kiến trúc cốt lõi của dự án là khả năng chạy song song trên **hai môi trường thực thi (Dual-Runtime)** nhưng chia sẻ chung logic nghiệp vụ từ `src/*`:

| Lớp thành phần | Môi trường Production (Cloudflare Edge) | Môi trường Dev / Self-host Node.js |
|---|---|---|
| **Static Assets & SPA** | Cloudflare Pages CDN (`dist/`) | Express static + Vite Middlewares (`server.ts` trên port `3000`) |
| **API Gateway & Logic** | `functions/api/*.ts` + `functions/_middleware.ts` (đầy đủ 100% phân hệ) | `server.ts` (Express 4 chạy các luồng lõi, tài khoản, đề/thi, push, APK, tài liệu, R2 & route tải SQL) |
| **Cầu nối Realtime Bảng** | Service Binding `env.BOARD_REALTIME` trỏ tới Worker `kiemtratructuyen-board-realtime` | Không triển khai `/api/board/*`, `/api/qr-cards`, `/api/contest/*` trên `server.ts` (chỉ chạy ở Cloudflare Edge) |
| **Database Driver Shim** | `functions/api/neon-adapter.ts` (`@neondatabase/serverless` HTTP/Pool) | `src/neon-adapter.ts` + `AsyncLocalStorage` (`tenantStorage`) trong `server.ts` |
| **Push Crypto Runtime** | WebCrypto thuần (`functions/_lib/webPushEdge.ts` & `fcmEdge.ts`) — không phụ thuộc `node:fs`/`net` | Gọi trực tiếp hàm Pages Handler qua adapter `callPushPagesHandler` trong `server.ts` |

---

## 2. CƠ CHẾ TƯƠNG THÍCH CSDL (`neon-adapter.ts`)

Để bảo đảm mã truy vấn SQL chạy đồng nhất giữa môi trường cũ (tư duy SQLite/Cloudflare D1 dùng placeholder `?`) và PostgreSQL Serverless (Neon dùng `$1, $2, ...`), toàn bộ hệ thống sử dụng bộ chuyển đổi **`neon-adapter.ts`** (`functions/api/neon-adapter.ts` và `src/neon-adapter.ts`):

1. **Chuyển đổi tham số thông minh**: Phân tích cú pháp SQL để đổi `?` thành `$1, $2, ...`, **bỏ qua các dấu `?` nằm trong chuỗi literal `'...'`, chuỗi dollar-quoted `$tag$...$tag$` hoặc chú thích SQL** để không làm hỏng câu lệnh PL/pgSQL hay dữ liệu chữ.
2. **Tái tạo giao diện D1 (`prepare().bind().first() / all() / run()` và `batch()` / `exec()`)**:
   - Cho phép viết truy vấn chuẩn bị (prepared statements) gọn nhẹ chống SQL Injection.
   - Trả về cấu trúc `{ results, success, meta: { changes } }` nhất quán ở cả Edge lẫn Node.
3. **Chuẩn hóa chuỗi kết nối (`normalizeDatabaseUrl`)**: Làm sạch khoảng trắng/ngoặc kép dư thừa và bảo toàn tham số SSL khi kết nối tới Neon.

---

## 3. KIẾN TRÚC ĐA TENANT (MULTI-TENANCY) VÀ CÁCH LY DỮ LIỆU

Hệ thống cho phép nhiều trường học/đơn vị (tenant) sử dụng chung một bản triển khai Web/API nhưng **tách biệt hoàn toàn cơ sở dữ liệu vật lý ở Neon**.

### 3.1. Sơ đồ phân giải Tenant (`src/tenant-host-map.ts`)

```mermaid
flowchart TD
    Req["HTTP Request đi vào Server / Pages Middleware"] --> Step1{"Kiểm tra URL Path<br/>có dạng /:slug/api/... ?"}
    Step1 -->|Có| SlugLookup["Chuẩn hóa slug -> tìm binding<br/>NEON_DATABASE_URL_<SLUG>"]
    Step1 -->|Không| Step2{"Kiểm tra Host Header<br/>trong TENANT_HOST_MAP ?"}
    Step2 -->|Khớp custom domain| HostLookup["Lấy slug từ JSON env TENANT_HOST_MAP<br/>-> binding NEON_DATABASE_URL_<SLUG>"]
    Step2 -->|Không| Step3{"Host thuộc Default Host?<br/>(testpro.id.vn, localhost, *.pages.dev, APP_URL)"}
    Step3 -->|Có| DefaultDB["Dùng binding mặc định<br/>NEON_DATABASE_URL / DATABASE_URL"]
    Step3 -->|Không| Reject["TỪ CHỐI (Fail-Closed)<br/>Không fallback về DB mặc định"]

    SlugLookup -->|Không tìm thấy biến env| Error503["Trả HTTP 503<br/>TENANT_DATABASE_NOT_CONFIGURED"]
    HostLookup -->|Không tìm thấy biến env| Error503
    SlugLookup & HostLookup -->|Tìm thấy| RouteCtx["Gắn kết nối vào Context /<br/>AsyncLocalStorage (exactOnly: true)"]
```

### 3.2. Các quy tắc an ninh Multi-Tenant bất biến
1. **Không tin thông tin định danh từ Client**: `functions/_middleware.ts`, `functions/api/neon-adapter.ts` và `server.ts` **bỏ qua hoàn toàn** header `X-Tenant-Slug`, `Referer` hay tham số `?tenant=` khi quyết định chuỗi kết nối DB. Chỉ `Host` thực tế của request hoặc đường dẫn `/<slug>/api/*` mới có thẩm quyền định tuyến.
2. **Chính sách `exactOnly: true`**: Khi một tên miền riêng (`TENANT_HOST_MAP`) hoặc tiền tố `/<slug>/api/` đã được nhận diện thuộc về tenant `X`, nếu thiếu biến môi trường `NEON_DATABASE_URL_X`, hệ thống **lập tức báo lỗi 503** thay vì âm thầm rơi về cơ sở dữ liệu mặc định (`fail-safe`).
3. **Cách ly Cache & Schema Guard**: Mọi cache in-memory trong runtime Edge (như `initializedPushDbKeys`, `qrSchemaReady`, `initializedApkDbKeys`, `securedContestClaimsDatabases`) đều sử dụng `String(db.connectionUrl)` làm khóa phân tách, bảo đảm schema/secret của tenant này không bao giờ bị lẫn sang tenant khác trên cùng isolate.
4. **Ngắt hoàn toàn endpoint cũ (`/api/db`)**: Endpoint `/api/db` trả cứng `410 Gone` (`functions/api/db.ts`) để chặn mọi hình thức thực thi SQL tùy ý từ phía client.

---

## 4. KIẾN TRÚC BẢNG TƯƠNG TÁC THÔNG MINH REALTIME

Phân hệ Bảng tương tác thông minh được tách kiến trúc thành **2 tầng dữ liệu** nhằm đạt độ trễ thấp khi vẽ đồng thời và tiết kiệm tài nguyên Neon:

```mermaid
sequenceDiagram
    actor Teacher as Giáo viên
    actor Student as Học sinh
    participant Pages as Cloudflare Pages (/api/board/*)
    participant Neon as Neon PostgreSQL
    participant DO as Cloudflare Worker + Durable Object (BoardRoom)

    Teacher->>Pages: POST /api/boards (Tạo bảng, chọn access_mode/target_donvi)
    Pages->>Neon: Lưu metadata bảng & trang (interactive_boards, interactive_board_pages)
    Student->>Pages: POST /api/board/join (Kiểm tra quyền, block list, mã bảo mật)
    Pages->>Neon: Kiểm tra interactive_boards & interactive_board_blocks
    Pages-->>Student: Cấp Board Token ngắn hạn (HMAC-SHA256 ký bằng BOARD_REALTIME_SECRET)
    Student->>Pages: WebSocket Upgrade /api/board/realtime?boardId=...&token=...
    Pages->>DO: Chuyển tiếp qua Service Binding BOARD_REALTIME
    DO->>DO: Xác thực HMAC Token, kiểm tra danh sách chặn & quyền vẽ
    DO-->>Student: Đồng bộ trạng thái nét vẽ lưu trong Durable Object Storage (KV trên nền SQLite)
    Teacher->>DO: Vẽ / Xóa / Khóa trang / Đổi quyền học sinh
    DO-->>Student: Broadcast sự kiện realtime tới mọi client đang mở trang
```

### Đặc điểm kỹ thuật của `workers/interactive-board-worker.js`:
- **Lưu trữ bền vững trong Durable Object**: Lớp `BoardRoom` sử dụng **Durable Object Key-Value Storage API** (`this.ctx.storage.get / put / list / delete` với các tiền tố `obj:<pageId>:`, `vote:<pageId>:`, `count:`, `points:`, `deletedpage:`, `room:`, `userlock:`) chạy trên nền bộ nhớ SQLite (`new_sqlite_classes = ["BoardRoom"]` trong `wrangler.board.toml`).
- **Tài nguyên được giới hạn an toàn**: Chuẩn hóa tọa độ/nét vẽ (`normalizeObject`), chống tràn bộ nhớ đối tượng và xử lý ngắt kết nối WebSocket (`web_socket_auto_reply_to_close`).
- **Fail-Safe khi chưa cấu hình Worker**: Nếu Cloudflare Pages thiếu binding `BOARD_REALTIME`, API `/api/board/realtime` và `/api/board/health` trả `503 Service Unavailable` kèm mã lỗi `BOARD_REALTIME_NOT_READY`, **không làm sập các chức năng thi cử khác**.

---

## 5. LƯU TRỮ CLOUDFLARE R2, PWA VÀ ỨNG DỤNG ANDROID CAPACITOR

### 5.1. Cloudflare R2 Object Storage
- Các route `/api/upload-image`, `/api/header-banner`, `/api/test-r2` sử dụng AWS SDK v3 (`@aws-sdk/client-s3`) hoặc ký HTTP AWS Signature V4 trực tiếp ở Cloudflare Edge để đẩy tệp ảnh lên bucket `CLOUDFLARE_R2_BUCKET_NAME`.
- Phân tách thư mục đối tượng theo tiền tố rõ ràng (ảnh câu hỏi, bài làm tự luận học sinh, banner header responsive cho Desktop/Tablet/Mobile).
- Tải ảnh qua proxy an toàn (`/api/proxy-image` và `/api/board/image-proxy`) có kiểm tra allowlist tên miền chống SSRF để phục vụ `html2canvas-pro` / xuất Word không vướng lỗi CORS.

### 5.2. Progressive Web App (PWA) — `public/sw.js` (v5)
- **Chiến lược Cache**:
  - Tuyệt đối không cache (`bypass`) các đường dẫn `/api/*`, WebSocket `ws://`/`wss://`, `sw.js`, `manifest.json`, `/version.json`.
  - Tài nguyên điều hướng (HTML navigation) và static asset áp dụng chiến lược **Network-First + fallback cache offline** (`CACHE_NAME = 'online-exam-system-v5'`) để người dùng luôn nhận bản build mới nhất ngay khi F5.
- **Tương tác Thông báo Đẩy & App Badge**:
  - Lắng nghe sự kiện `push`: Hiển thị ngay thông báo hệ thống tại mốc `0ms` (kèm fallback cho Safari/WebKit), cập nhật đếm chưa đọc vào IndexedDB (`app_pwa_badge_db`), gọi `setAppBadge()`, và gửi `PUSH_RECEIVED_SYNC` / `PUSH_RECEIVED_CHIME` tới các cửa sổ đang mở để rung chuông.
  - Lắng nghe `notificationclick`: Lưu `PENDING_NOTIF_CLICK_KEY` trong IndexedDB (thời hạn 90 giây) để **phục hồi cold-start** khi ứng dụng được mở mới từ thông báo, tự focus tab hoặc `openWindow('/?open_notifications=1')`.

### 5.3. Ứng dụng Android Native (`vn.edu.kiemtratructuyen.android`)
Được cấu hình tự động từ mã nguồn web sang dự án Android Capacitor 7 thông qua script `/scripts/cau_hinh_android_capacitor.mjs`:
1. **Quyền Android Manifest được cấp**: `INTERNET`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`, `WAKE_LOCK`, `VIBRATE`, `CAMERA` (quét QR), `REQUEST_INSTALL_PACKAGES` (cài đặt OTA APK), `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` (tắt tiết kiệm pin để nhận thông báo tức thời).
2. **Các thành phần Java Native tùy biến được tiêm tự động lúc build APK**:
   - `MainActivity.java`: Đăng ký 2 plugin nội bộ và yêu cầu hệ thống khởi động `KiemTraThongBaoJobService`.
   - `ThongBaoAmThanhPlugin.java`: Tạo kênh thông báo mức ưu tiên cao (`NotificationChannel` kèm âm thanh chuông & rung), gọi hộp thoại hệ thống Android xin tắt Tối ưu hóa pin (`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` hoặc `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS`), kiểm tra trạng thái `isIgnoringBatteryOptimizations()` từ `PowerManager`.
   - `CapNhatApkPlugin.java`: Tải bản APK mới về thư mục nội bộ (`FileProvider`), xác minh khớp **SHA-256** thực tế của file tải về với metadata từ `/api/android-apk-version`, mở trình cài đặt gói của Android (`ACTION_INSTALL_PACKAGE`).
   - `KiemTraThongBaoJobService.java`: Dịch vụ chạy nền kiểm tra thông báo dự phòng khi app bị tắt.
3. **Cầu nối TypeScript (`src/utils/androidNativeBridge.ts`)**: Cung cấp API thống nhất cho giao diện web (`src/push-notifications-ui.js`, `src/android-apk-ui.js`) nhận diện đang chạy trong Capacitor Android hay trình duyệt Web thông thường.

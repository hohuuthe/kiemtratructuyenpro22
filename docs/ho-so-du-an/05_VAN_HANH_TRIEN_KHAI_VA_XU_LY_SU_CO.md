# TẬP 05: VẬN HÀNH, TRIỂN KHAI, SAO LƯU VÀ CẨM NANG XỬ LÝ SỰ CỐ (RUNBOOK)

> **Chuẩn tham chiếu:** ITIL v4 Incident Management & Operational Runbook Standard.

---

## 1. DANH MỤC BIẾN MÔI TRƯỜNG VÀ SECRETS (CONFIGURATION REFERENCE)

> **Quy tắc bảo mật:** Tuyệt đối không ghi giá trị thật của secret vào Git. Tất cả phải được nạp qua Cloudflare Pages Dashboard, Cloudflare Worker Settings, `.env` cục bộ hoặc GitHub Repository Secrets.

### 1.1. Biến cho Cloudflare Pages & Node Server (`server.ts`)
| Tên biến | Bắt buộc | Nơi cấu hình | Vai trò chi tiết |
|---|---|---|---|
| `NEON_DATABASE_URL` (hoặc `DATABASE_URL`) | **Có** | Cloudflare Pages & `.env` | Chuỗi kết nối PostgreSQL mặc định của hệ thống/tenant chính. |
| `TENANT_HOST_MAP` | Tùy chọn | Cloudflare Pages & `.env` | JSON ánh xạ tên miền riêng sang slug tenant, vd: `{"truonga.edu.vn":"truonga"}`. |
| `NEON_DATABASE_URL_<SLUG>` | Khi có nhiều tenant | Cloudflare Pages & `.env` | Chuỗi kết nối Neon riêng biệt cho từng tenant `<SLUG>` (vd `NEON_DATABASE_URL_TRUONGA`). |
| `APP_URL` | Khuyến nghị | Cloudflare Pages & `.env` | URL gốc ứng dụng (dùng để nhận diện host mặc định hợp lệ). |
| `JWT_SECRET` | Khuyến nghị | Cloudflare Pages & `.env` | Khóa bí mật ký JWT HS256 (nếu bỏ trống sẽ tự tạo vào bảng `_internal_secrets`). |
| `CLOUDFLARE_R2_ACCOUNT_ID` | Khi dùng R2 | Cloudflare Pages & `.env` | Account ID Cloudflare chứa bucket R2. |
| `CLOUDFLARE_R2_ACCESS_KEY_ID` | Khi dùng R2 | Cloudflare Pages & `.env` | Access Key S3 API của R2. |
| `CLOUDFLARE_R2_SECRET_ACCESS_KEY` | Khi dùng R2 | Cloudflare Pages & `.env` | Secret Key S3 API của R2. |
| `CLOUDFLARE_R2_BUCKET_NAME` | Khi dùng R2 | Cloudflare Pages & `.env` | Tên bucket R2 lưu ảnh/banner. |
| `CLOUDFLARE_R2_PUBLIC_URL` | Khi dùng R2 | Cloudflare Pages & `.env` | Domain công khai truy cập ảnh R2 (`https://...`). |
| `VAPID_PUBLIC_KEY` & `VAPID_PRIVATE_KEY` | Khi bật Web Push | Cloudflare Pages & `.env` | Cặp khóa ECDSA P-256 chuẩn Web Push VAPID. |
| `VAPID_SUBJECT` | Khi bật Web Push | Cloudflare Pages & `.env` | Định danh quản trị viên chuẩn `mailto:admin@example.com`. |
| `FIREBASE_SERVICE_ACCOUNT_JSON` (hoặc `FCM_SERVICE_ACCOUNT_JSON`) | Khi bật Android Push | Cloudflare Pages & `.env` | JSON tài khoản dịch vụ Firebase (chứa `project_id`, `client_email`, `private_key`) dùng cho FCM HTTP v1 (`fcmEdge.ts` hỗ trợ cả 2 tên biến). |
| `PUSH_CRON_SECRET` | Khi bật nhắc thi tự động | Cloudflare Pages & GitHub Secret | Khóa bí mật tự đặt (khớp nhau ở cả Cloudflare và GitHub) để xác thực lệnh Cron `/api/exam-push-reminders`. |
| `APK_RELEASE_SECRET` | Khi dùng CI cập nhật APK | Cloudflare Pages & GitHub Secret | Bí mật xác thực workflow GitHub gọi `/api/android-apk-version` cập nhật metadata bản APK mới. |
| `BOARD_REALTIME_SECRET` | Khi bật Bảng tương tác | Cloudflare Pages **VÀ** Worker Settings | Khóa HMAC-SHA256 ký token vào phòng WebSocket (phải giống nhau ở cả Pages và Worker `kiemtratructuyen-board-realtime`). |
| `BOARD_REALTIME` (Service Binding) | Khi bật Bảng tương tác | `wrangler.toml` / Pages Settings | Liên kết RPC/Fetch từ Pages tới Worker `kiemtratructuyen-board-realtime`. |
| `VITE_API_ORIGIN` | Khi build Android APK | `.env` / GitHub Secret | URL gốc máy chủ API nhúng vào bản dựng APK Capacitor (mặc định `https://testpro.id.vn`). |
| `GEMINI_API_KEY` | Tùy chọn | Cloudflare Pages / Hệ thống | API Key Gemini dự phòng phía server (ngoài key từng đề/admin trong DB). |
| `PORT` / `HOST` / `NODE_ENV` | Khi chạy Node `server.ts` | `.env` / Runtime Node | Cổng lắng nghe (`3000`), địa chỉ bind và chế độ chạy `production` / `development`. |
| `ALLOWED_ORIGINS` / `IMAGE_PROXY_ALLOWED_HOSTS` / `AUTH_RATE_LIMITER` | Tùy chọn mở rộng Edge | Cloudflare Pages Settings | Danh sách origin/host cho phép bổ sung và Cloudflare Rate Limiter binding (nếu cấu hình). |

### 1.2. GitHub Secrets & Biến CI/CD cho Đóng gói APK, Cron & Backup
- **Ký số & Đóng gói Android APK (`build_android_capacitor_apk.yml`, `cau_hinh_android_capacitor.mjs`, `phat_hanh_apk_neon.mjs`)**: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, cùng các biến tham số truyền theo lượt build như `VER_CODE` / `VITE_ANDROID_VER_CODE`, `VER_NAME` / `VITE_ANDROID_VER_NAME`, `ANDROID_DIR`, `APK_PATH`, `APK_URL`, `RELEASE_TAG`, `GHI_CHU`, `BAT_BUOC`.
- **Cron & Sao lưu CSDL**: `APP_BASE_URL` (mặc định `https://testpro.id.vn`), `SOURCE_DATABASE_URL`, `NEON_TARGET_DATABASE_URL`.

---

## 2. QUY TRÌNH TRIỂN KHAI CHUẨN (DEPLOYMENT TOPOLOGIES)

### 2.1. Triển khai Web & Edge API (Cloudflare Pages)
1. Chạy kiểm tra bắt buộc cục bộ:
   ```bash
   npm run lint
   npm run check:exam-release
   npm run build
   ```
2. Đẩy mã nguồn lên nhánh chính hoặc deploy trực tiếp qua `wrangler pages deploy dist --project-name=kiemtratructuyenpro`.
3. Kiểm tra sau triển khai (`Smoke Test`):
   - Gọi `GET https://<domain>/api/health` -> phải trả `200 OK { "status": "OK" }`.
   - Kiểm tra với từng tenant custom domain hoặc `/<slug>/api/health`.

### 2.2. Triển khai Worker Bảng Tương tác (Cloudflare Worker + Durable Object)
1. Triển khai Worker lần đầu để khởi tạo Durable Object SQLite `BoardRoom`:
   ```bash
   npm run release:interactive-board:check
   npm run deploy:interactive-board-worker
   ```
2. Trên Cloudflare Dashboard -> Workers -> `kiemtratructuyen-board-realtime` -> Settings -> Variables: khai báo **`BOARD_REALTIME_SECRET`**.
3. Trên Cloudflare Pages -> `kiemtratructuyenpro` -> Settings -> Functions -> Service Bindings: liên kết biến **`BOARD_REALTIME`** tới Worker `kiemtratructuyen-board-realtime`, kèm **`BOARD_REALTIME_SECRET`** trùng khớp.
4. Xác minh: gọi `GET /api/board/health` trả trạng thái sẵn sàng.

### 2.3. Triển khai Ứng dụng Android APK & Phát hành OTA
1. Workflow `.github/workflows/build_android_capacitor_apk.yml` tự chạy khi có thay đổi ở `src/**`, `public/**`, `capacitor.config.json`, `scripts/cau_hinh_android_capacitor.mjs` hoặc chạy thủ công qua `workflow_dispatch`.
2. Quy trình tự động trong CI:
   - Chạy `VITE_API_ORIGIN=... npm run build` để tạo `dist/`.
   - Thêm nền tảng Android Capacitor (`npx cap add android` / `cap sync android`).
   - Thực thi `node scripts/cau_hinh_android_capacitor.mjs` để tiêm quyền Manifest (`POST_NOTIFICATIONS`, `REQUEST_INSTALL_PACKAGES`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, ...) và 4 file Java Native (`MainActivity`, `ThongBaoAmThanhPlugin`, `CapNhatApkPlugin`, `KiemTraThongBaoJobService`).
   - Gradle compile & ký số APK bằng `ANDROID_KEYSTORE_BASE64`, tính `SHA-256` file APK, upload lên GitHub Releases, và gọi `POST /api/android-apk-version` (hoặc script `phat_hanh_apk_neon.mjs`) cập nhật bảng `android_apk_releases`.

### 2.4. Vận hành Local / Self-Host Node Server
- Cài đặt thư viện: `npm install`
- Chạy môi trường phát triển (cổng 3000): `npm run dev`
- Chạy môi trường production Node: `npm run build && npm run start` (chạy `node dist/server.cjs`).

---

## 3. QUY TRÌNH SAO LƯU & PHỤC HỒI THẢM HỌA (BACKUP & DISASTER RECOVERY)

### 3.1. Sao lưu Định kỳ (`scripts/Sao_luu_CSDL_HOHUUTHE.sh`)
- Thực thi bằng Docker `postgres:18` để đảm bảo tương thích tuyệt đối với PostgreSQL server trên Neon:
  ```bash
  SOURCE_DATABASE_URL="postgresql://..." bash scripts/Sao_luu_CSDL_HOHUUTHE.sh
  ```
- Đầu ra là file nén `.tar.gz` chứa: `database.dump` (custom format nén cấp 9), `database.list`, `source_metadata.txt`, `globals.sql` và `SHA256SUMS`.
- **Lưu ý Multi-tenant**: Mỗi database Neon của từng tenant cần được sao lưu riêng rẽ tương ứng với biến `NEON_DATABASE_URL_<SLUG>` của tenant đó.

### 3.2. Phục hồi sang CSDL Mới (`scripts/Phuc_hoi_CSDL_sang_CSDL_moi_HOHUUTHE.sh`)
- Luôn ưu tiên phục hồi thử nghiệm vào một **Neon Branch / Database mới** trước khi trỏ Production:
  ```bash
  TARGET_DATABASE_URL="postgresql://..." ALLOW_DESTRUCTIVE_RESTORE=YES \
    bash scripts/Phuc_hoi_CSDL_sang_CSDL_moi_HOHUUTHE.sh backups/Sao_luu_CSDL_HOHUUTHE-YYYYMMDDTHHMMSSZ.tar.gz
  ```
- Script tự động kiểm tra `SHA256SUMS` toàn vẹn gói backup trước khi thực thi `pg_restore --single-transaction --exit-on-error`.

---

## 4. CẨM NANG XỬ LÝ SỰ CỐ PRODUCTION (TROUBLESHOOTING RUNBOOK)

### Playbook 01 [P0]: Học sinh báo "Thiếu câu hỏi trong ngân hàng" khi tạo đề dù nhìn thấy vẫn đủ câu
- **Triệu chứng**: `/api/exam/generate` trả lỗi báo thiếu số lượng câu hỏi thuộc dạng/mức độ cụ thể (`NB`/`TH`/`VD`).
- **Nguyên nhân gốc có thể xảy ra**:
  1. Tên bài học trong `questions.lesson` khác khoảng trắng/viết hoa/dấu với `exam_configs.selected_lessons`, hoặc `questions.level` khác chuẩn `NB`/`TH`/`VD`.
  2. `creator_id` của câu hỏi không khớp `creator_id` của cấu hình đề thi.
  3. Tổng `count_41` cũ lệch so với tổng `count41NB + count41TH + count41VD` (lưu ý: `generate.ts` đã ưu tiên `detailedTotals` nếu > 0).
- **Cách xử lý**:
  - **Cấm tuyệt đối** sửa code để tự lấy câu mức độ khác bù vào (vi phạm bất biến nghiệp vụ P0).
  - Truy vấn kiểm tra trực tiếp trên DB tenant:
    ```sql
    SELECT type, level, lesson, COUNT(*) FROM questions
    WHERE creator_id = '<TEACHER_ID>'
    GROUP BY type, level, lesson ORDER BY lesson, type, level;
    ```
  - Đối chiếu với `selected_lessons` và `counts_detail` trong `exam_configs` để bổ sung đúng nhóm câu bị thiếu hoặc chỉnh lại ma trận đề.

### Playbook 02 [P0]: Học sinh báo lỗi `409 EXAM_SESSION_CLOSED` / `EXAM_ATTEMPT_REVOKED` / Không nộp được bài
- **Triệu chứng**: Đang thi bị báo phiên thi đã gián đoạn quá 90 giây, bị thay thế hoặc bị tab khác chiếm quyền lưu (`EXAM_WRITER_CONFLICT`).
- **Nguyên nhân gốc**:
  1. Học sinh mở đồng thời 2 tab/2 thiết bị và bấm "Bắt đầu làm bài" lượt mới (`claimSchoolResultAtStart` đã tự động chuyển lượt cũ sang `ABANDONED` và ngưng heartbeat lượt cũ).
  2. Mất kết nối mạng quá `90 giây` (`EXAM_DISCONNECT_GRACE_MS`) khiến `last_seen_at` hết hạn; sau khi mở tab khác hoặc hết lease, phiên cũ không thể khôi phục (`/api/exam/resume` trả `410`).
- **Cách xử lý**:
  - Tra cứu trạng thái lượt thi của học sinh trong bảng `results`:
    ```sql
    SELECT id, attempt_no, grading_status, score, last_seen_at, created_at
    FROM results WHERE exam_id = '<EXAM_ID>' AND user_id = '<USER_ID>' ORDER BY attempt_no DESC;
    ```
  - Nếu lỗi khách quan do mạng trường/sự cố hệ thống làm học sinh hết `max_attempts`, Admin/Giáo viên kiểm tra bản nháp `_exam_answer_drafts` và tăng `max_attempts` hoặc xóa lượt `ABANDONED` lỗi để học sinh làm lại công bằng.

### Playbook 03 [P0]: Bảng xếp hạng hiện điểm 0 hoặc thiếu bài của học sinh vừa thi
- **Kiểm tra nhanh**:
  - Học sinh mới chỉ bấm Start (`grading_status = 'IN_PROGRESS'`) hoặc đã hủy (`'ABANDONED'`) sẽ **chủ đích bị ẩn** khỏi bảng xếp hạng công khai và không tính là điểm chính thức.
  - Nếu học sinh đã nộp bài nhưng `grade.ts` gặp lỗi ghi hoặc AI chấm tự luận timeout: kiểm tra log server Cloudflare Pages tại thời điểm nộp và kiểm tra bảng `_exam_grade_sessions` + `_exam_answer_drafts` theo `session_id` để phục hồi đầy đủ câu trả lời của học sinh.

### Playbook 04 [P0]: Lỗi Tenant (`503 TENANT_DATABASE_NOT_CONFIGURED`) hoặc Trỏ nhầm dữ liệu trường khác
- **Triệu chứng**: Gọi API qua domain riêng hoặc `/<slug>/api/*` nhận mã `503`.
- **Cách xử lý**:
  1. Kiểm tra biến môi trường `TENANT_HOST_MAP` (phải là JSON hợp lệ, đúng lowercase hostname không có `https://`).
  2. Kiểm tra biến `NEON_DATABASE_URL_<SLUG>` (chữ `<SLUG>` viết HOA, dấu `-` chuyển theo quy ước trong `src/tenant-host-map.ts`).
  3. Xác minh lại không có dấu ngoặc kép thừa trong giá trị URL trên Cloudflare Pages Settings, sau đó Redeploy để Cloudflare nhận env mới.

### Playbook 05 [P1]: Thông báo Đẩy (Push) hiện trong Hộp thư đến App nhưng không nổ chuông / không hiện lên thanh trạng thái điện thoại
- **Nguyên nhân gốc & Cách xử lý theo từng nền tảng**:
  1. **Web Push (Trình duyệt / PWA)**:
     - Kiểm tra `GET /api/push-public-key` phải trả `configured: true`. Nếu không, kiểm tra `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
     - Kiểm tra người dùng đã cấp quyền Notification và `push_subscriptions` có bản ghi `endpoint` hợp lệ cho `user_id` chưa. Nếu browser thu hồi/đổi endpoint (`410`/`404` từ Push Gateway), hệ thống tự dọn bản ghi cũ và người dùng cần mở lại app để đồng bộ lại subscription.
  2. **Android Native APK (FCM HTTP v1)**:
     - Kiểm tra biến `FIREBASE_SERVICE_ACCOUNT_JSON` hợp lệ, chưa hết hạn hoặc bị cắt ký tự xuống dòng `\n` ở `private_key`.
     - Kiểm tra trong bảng `push_subscriptions` thiết bị Android phải có `endpoint` dạng `fcm://<token>`.
     - Trên máy học sinh: Vào **Trung tâm Thông báo Đẩy -> Trạng thái thiết bị hiện tại -> Bật công tắc Tắt tiết kiệm pin (Doze)** để ngăn hãng điện thoại (Xiaomi/Oppo/Vivo/Samsung) bóp tiến trình nền FCM.

### Playbook 06 [P1]: Cron Nhắc lịch thi tự động (`exam_push_reminders_cron.yml`) không gửi vào giờ đã cấu hình
- **Cách kiểm tra**:
  1. Vào GitHub Actions xem log workflow `Scheduled Exam Push Reminders`:
     - Nếu báo *"PUSH_CRON_SECRET secret is not configured"*: bổ sung Secret `PUSH_CRON_SECRET` trên GitHub và giá trị giống hệt trên Cloudflare Pages.
     - Nếu lỗi `401`/`403`: hai đầu secret không khớp nhau.
  2. Kiểm tra đề thi có bật chế độ gửi thông báo trong `exam_configs.push_notification_config`, đã tới khung giờ theo **giờ Việt Nam UTC+7**, và học sinh mục tiêu (lớp/đơn vị) chưa có bài `FINAL` cho đề đó.
  3. Kiểm tra bảng `push_exam_reminder_logs`: nếu đã có dòng khớp `(exam_id, slot_key)` của ngày hôm đó thì hệ thống đã gửi thành công trước đó và chặn gửi lặp.

### Playbook 07 [P1]: Bảng Tương tác Thông minh báo `503 BOARD_REALTIME_NOT_READY` hoặc Không kết nối được WebSocket
- **Cách xử lý**:
  1. Kiểm tra đã deploy Worker `kiemtratructuyen-board-realtime` bằng `npm run deploy:interactive-board-worker` chưa.
  2. Kiểm tra Service Binding `BOARD_REALTIME` đã gắn trong cấu hình Cloudflare Pages Production chưa (lưu ý: cần **redeploy Cloudflare Pages sau khi thêm Service Binding**).
  3. Kiểm tra giá trị `BOARD_REALTIME_SECRET` ở cả Pages và Worker phải **trùng nhau hoàn toàn** (nếu lệch sẽ lỗi xác thực token `401` khi bắt tay WebSocket).

### Playbook 08 [P1]: AI Chấm Tự luận báo lỗi 429 / Quota / Không chấm được bài
- **Cách xử lý**:
  - Kiểm tra `ai_grading_key` trong cấu hình đề (`exam_configs`) hoặc hệ thống (`app_settings` của Admin): có thể nhập **nhiều Gemini API Key cách nhau bởi khoảng trắng/xuống dòng** để `/api/ai/generate` tự động xoay vòng key khi 1 key chạm ngưỡng `429 RESOURCE_EXHAUSTED`.
  - Xác nhận key không chứa ký tự che mờ `••••` hay placeholder `YOUR_...`.

### Playbook 09 [P1]: Cập nhật Android APK OTA báo lỗi "Không thể cài đặt" hoặc "Sai mã kiểm chứng SHA-256"
- **Cách xử lý**:
  1. Kiểm tra `GET /api/android-apk-version`: đối chiếu trường `sha256` (64 ký tự hex) và `apkUrl` (bắt buộc HTTPS thuộc allowlist `github.com`, `*.githubusercontent.com`, `testpro.id.vn`, `*.pages.dev`).
  2. Trên Android 8+, kiểm tra người dùng đã bật quyền **"Cài đặt ứng dụng không xác định"** (`REQUEST_INSTALL_PACKAGES`) cho app `Kiểm Tra TT` chưa.
  3. Nếu file APK bị sửa đổi trên host tải, `CapNhatApkPlugin.java` sẽ chủ động hủy cài đặt để chống giả mạo mã độc — cần chạy lại workflow `build_android_capacitor_apk.yml`.

### Playbook 10 [P1]: Import Word báo lỗi công thức `__WMATH_XXXXXX__` hoặc không lưu được
- **Nguyên nhân**: Còn công thức OMML/MathType chưa được xác minh/chuyển đổi thành công trong bước xem trước, hoặc file có > `400 câu hỏi` / > `25MB`.
- **Cách xử lý**: Chia nhỏ file `.docx` dưới 400 câu; kiểm tra lại các công thức được đánh dấu đỏ ở giao diện xem trước (`word-mathtype-preview.js`) và xác nhận thủ công trước khi bấm Lưu (`functions/api/questions/import-word.ts` sẽ từ chối lưu một phần để tránh làm hỏng ngân hàng câu hỏi).

### Playbook 11 [P1]: Upload ảnh / Banner báo lỗi R2 hoặc ảnh bị vỡ khi Xuất Word / PDF
- **Cách xử lý**:
  1. Chạy kiểm tra cấu hình qua endpoint `/api/config` (`isR2Configured: true`) và `/api/test-r2`.
  2. Đảm bảo `CLOUDFLARE_R2_PUBLIC_URL` sử dụng giao thức `https://` và trùng với domain bucket đang cấu hình; nếu không `/api/proxy-image` sẽ trả `403 Nguồn ảnh không được phép` vì cơ chế chống SSRF.

### Playbook 12 [P1]: Xóa người dùng thất bại với lỗi `USER_DELETE_PROTECTED_ADMIN` hoặc Lock Timeout
- **Cách xử lý**:
  - `USER_DELETE_PROTECTED_ADMIN`: Hệ thống chủ đích cấm xóa tài khoản Quản trị viên từ tầng DB; nếu muốn vô hiệu hóa, hãy dùng thao tác khóa `is_active = 0`.
  - Nếu lỗi lock do thao tác đồng thời: Lưu ý `delete_user_cascade` khóa `SHARE ROW EXCLUSIVE MODE` trên toàn bộ bảng sở hữu; tránh chạy xóa hàng loạt đúng lúc cao điểm học sinh đang thi đồng loạt.

---

## 5. CHECKLIST BÀN GIAO DỰ ÁN CHO ĐỘI NGŨ TIẾP NHẬN (HANDOVER CHECKLIST)

| Hạng mục bàn giao | Cách xác minh hoàn tất | Trạng thái tham chiếu |
|---|---|---|
| **1. Quyền truy cập Kho mã nguồn & CI/CD** | Bàn giao repo GitHub, kiểm tra quyền chạy 37 Workflows và danh sách GitHub Secrets (`ANDROID_KEYSTORE_BASE64`, `PUSH_CRON_SECRET`, `APK_RELEASE_SECRET`, `SOURCE_DATABASE_URL`). | Cần kiểm tra khi bàn giao |
| **2. Hạ tầng Cloudflare** | Bàn giao tài khoản/tổ chức quản lý Cloudflare Pages (`kiemtratructuyenpro`), Worker (`kiemtratructuyen-board-realtime`), Service Binding `BOARD_REALTIME`, Bucket R2 và tên miền DNS (`testpro.id.vn` + các custom domain trong `TENANT_HOST_MAP`). | Cần kiểm tra khi bàn giao |
| **3. Hạ tầng Cơ sở dữ liệu Neon** | Liệt kê đầy đủ Project/Branch Neon tương ứng với `NEON_DATABASE_URL` mặc định và mọi `NEON_DATABASE_URL_<SLUG>`; xác nhận bản sao lưu `Sao_luu_CSDL_HOHUUTHE.sh` gần nhất kiểm tra `SHA256SUMS` đạt. | Cần kiểm tra khi bàn giao |
| **4. Chứng thư & Thông báo Đẩy** | Bàn giao file Keystore Android gốc + mật khẩu (để giữ nguyên chữ ký cập nhật APK không cần gỡ cài đặt), cặp khóa VAPID Web Push, và dự án Firebase chứa Service Account FCM HTTP v1. | Cần kiểm tra khi bàn giao |
| **5. Kiểm chứng Sức khỏe Baseline** | Đội ngũ tiếp nhận tự chạy thành công `npm install && npm run lint && npm run check:exam-release && npm run build` trên máy trạm mới và kiểm tra `/api/health` trả `200 OK`. | Đã sẵn sàng theo bộ hồ sơ |

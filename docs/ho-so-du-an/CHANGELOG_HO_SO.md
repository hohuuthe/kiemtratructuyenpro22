# NHẬT KÝ THAY ĐỔI VÀ TỰ ĐỘNG CẬP NHẬT HỒ SƠ DỰ ÁN (CHANGELOG)

> **Quy chế bắt buộc (liên kết `AGENTS.md` — Mục 25, 28, 30 & 31):**  
> Tài liệu này dùng để tự động ghi nhận và lưu trữ lịch sử mọi đợt **sửa chữa, cập nhật, tối ưu hoặc bổ sung tính năng/CSDL/API/hạ tầng** của dự án Hệ thống Kiểm tra Trực tuyến Pro (KTTT).  
> Mọi lập trình viên và AI Coding Agent khi thay đổi mã nguồn dự án **bắt buộc** phải đồng bộ các tập hồ sơ tương ứng (`00_`–`05_`) và bổ sung một mục mới lên đầu nhật ký dưới đây ngay trong cùng phiên làm việc.

---

## 1. QUY TRÌNH TỰ ĐỘNG LƯU TRỮ THAY ĐỔI VÀO HỒ SƠ

1. **Bước 1 — Xác định tập hồ sơ bị ảnh hưởng theo bảng ánh xạ:**
   - Thay đổi tổng quan, stack công nghệ, cấu trúc thư mục, bất biến P0 → Cập nhật [`00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`](./00_TONG_QUAN_VA_MUC_LUC_HO_SO.md).
   - Thay đổi kiến trúc Edge/Node, Multi-Tenant, Durable Object `BoardRoom`, Cloudflare R2, Service Worker PWA, Android Native Capacitor → Cập nhật [`01_KIEN_TRUC_HE_THONG_VA_DA_TENANT.md`](./01_KIEN_TRUC_HE_THONG_VA_DA_TENANT.md).
   - Thay đổi bảng, cột, constraint, index, RLS, Stored Function, migration SQL, script backup/restore → Cập nhật [`02_THIET_KE_CO_SO_DU_LIEU_CHI_TIET.md`](./02_THIET_KE_CO_SO_DU_LIEU_CHI_TIET.md).
   - Thay đổi API endpoint, contract JSON, mã lỗi HTTP, luồng nghiệp vụ thi/chấm/cuộc thi/AI/Push/QR/Word/Bảng tương tác → Cập nhật [`03_DANH_MUC_API_VA_LUONG_NGHIEP_VU.md`](./03_DANH_MUC_API_VA_LUONG_NGHIEP_VU.md).
   - Thay đổi cơ chế xác thực/mã hóa, RBAC, chống tấn công, bộ test `/tests/`, CI/CD workflows → Cập nhật [`04_BAO_MAT_TOAN_VEN_VA_KIEM_THU.md`](./04_BAO_MAT_TOAN_VEN_VA_KIEM_THU.md).
   - Thay đổi biến môi trường/secrets (chỉ ghi tên biến, tuyệt đối không ghi giá trị), quy trình deploy, backup/DR, playbook xử lý sự cố → Cập nhật [`05_VAN_HANH_TRIEN_KHAI_VA_XU_LY_SU_CO.md`](./05_VAN_HANH_TRIEN_KHAI_VA_XU_LY_SU_CO.md).
2. **Bước 2 — Ghi nhận vào Mục 3 (Nhật ký Thay đổi) bên dưới** theo đúng mẫu chuẩn ở Mục 2.
3. **Bước 3 — Kiểm tra chéo** trước khi đóng task: đảm bảo không còn độ lệch giữa code/schema thực tế với mô tả trong hồ sơ và không làm lộ bất kỳ secret/token nào.

---

## 2. MẪU GHI NHẬN CHUẨN (DÀNH CHO MỌI LẦN SỬA CHỮA / CẬP NHẬT / BỔ SUNG)

```markdown
### [YYYY-MM-DD] — Phiên bản / Mốc: <vX.Y.Z hoặc mã commit/tên đầu việc>
- **Phân loại:** `<Sửa lỗi (Fix) | Cập nhật (Update) | Bổ sung (Feat) | CSDL (DB/Migration) | Bảo mật (Security) | Hạ tầng (Ops)>`
- **Mức độ rủi ro:** `<P0 | P1 | P2 | P3>`
- **Tóm tắt thay đổi kỹ thuật:** Mô tả ngắn gọn nguyên nhân gốc, hành vi cũ -> hành vi mới.
- **Tệp / Module mã nguồn chính liên quan:** `đường/dẫn/file1`, `đường/dẫn/file2`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `0X_...md`: Nêu rõ mục đã sửa/bổ sung.
- **Bằng chứng kiểm chứng:** Lệnh build/lint/test/smoke test đã chạy đạt.
- **Tác nhân thực hiện:** `<Tên kỹ sư / AI Coding Agent>`
```

---

## 3. NHẬT KÝ LỊCH SỬ CẬP NHẬT HỒ SƠ (MỚI NHẤT Ở TRÊN)

### [2026-12-21] — Phiên bản / Mốc: `v1.0.8-EXAM-MILLIONAIRE-DELAY` (Cấu hình thời gian chờ công bố đáp án 0–10 giây, mặc định 2 giây, cho chế độ Ai là triệu phú)
- **Phân loại:** `Bổ sung (Feat) + CSDL (DB/Migration)`
- **Mức độ rủi ro:** `P1` (Thêm cột số nguyên `immediate_feedback_delay_sec` đồng bộ qua dual-runtime Edge/Express, contract chuẩn hóa, JWT phiên thi và thời gian chờ công bố đáp án phía học sinh)
- **Tóm tắt thay đổi kỹ thuật:**
  - Bổ sung cột `immediate_feedback_delay_sec INTEGER DEFAULT 2` trên bảng `exam_configs` (migration idempotent `ADD COLUMN IF NOT EXISTS` ở cả `functions/api/exams.ts` và `server.ts`, cập nhật probe `LIMIT 0` và truy vấn SELECT/INSERT/UPDATE).
  - Bổ sung chuẩn hóa và kiểm tra nghiêm ngặt số nguyên `0..10` (mặc định `2`, giữ nguyên giá trị `0` tường minh) trong `src/exam-config-contract.ts`, `src/exam-editor-safety.js`, `src/student-immediate-feedback.js` (`DEFAULT_MILLIONAIRE_DELAY_SEC = 2`, `normalizeMillionaireDelaySec`) và `server.ts`.
  - Bổ sung ô nhập số `#exam-config-immediate-feedback-delay-sec` (0–10 giây, mặc định 2 giây) trong khối lồng `#exam-config-millionaire-delay-container` — chỉ hiển thị khi bật đồng thời **Công bố đáp án ngay lập tức** và **Ai là triệu phú** (`public/components/tab-exam-editor.html`).
  - Đồng bộ `immediateFeedbackDelaySec` qua `/api/exam/security.ts`, `/api/exam/generate.ts` (snapshot/JWT/response) và `/api/exam/start.ts`.
  - Cập nhật `src/main.js` (`getMillionaireRevealDelayMsForCurrentExam`): nếu bật Ai là triệu phú với thời gian chờ `> 0` giây thì phát nhạc hồi hộp và chờ đúng số giây đã cấu hình; nếu đặt `0` giây thì công bố ngay lập tức kèm âm thanh đúng/sai (không chờ hồi hộp); nếu tắt Ai là triệu phú thì công bố ngay và không phát âm thanh.
- **Tệp / Module mã nguồn chính liên quan:** `public/components/tab-exam-editor.html`, `src/student-immediate-feedback.js`, `src/exam-config-contract.ts`, `src/exam-editor-safety.js`, `src/main.js`, `functions/api/exams.ts`, `functions/api/exam/security.ts`, `functions/api/exam/generate.ts`, `functions/api/exam/start.ts`, `server.ts`, `tests/student-immediate-feedback.test.mjs`, `tests/exam-config-integrity.test.ts`, `tests/exam-critical-integrity.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Nâng mốc phiên bản lên `v1.0.8-EXAM-MILLIONAIRE-DELAY`.
  - `CHANGELOG_HO_SO.md`: Ghi nhận mốc thay đổi này.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/exam-config-integrity.test.ts tests/student-immediate-feedback.test.mjs tests/exam-grading-integrity.test.mjs tests/student-exam-auto-submit-guard.test.mjs tests/exam-critical-integrity.test.ts`, `compile_applet` và `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-20] — Phiên bản / Mốc: `v1.0.7-EXAM-MILLIONAIRE-OPTION` (Tùy chọn chế độ Ai là triệu phú chờ 3 giây & âm thanh theo từng đề thi)
- **Phân loại:** `Bổ sung (Feat) + CSDL (DB/Migration)`
- **Mức độ rủi ro:** `P1` (Thêm cột cấu hình đề thi `immediate_feedback_millionaire` đồng bộ qua dual-runtime Edge/Express, contract chuẩn hóa, luồng phát/bắt đầu đề thi và hành vi công bố đáp án/âm thanh phía học sinh)
- **Tóm tắt thay đổi kỹ thuật:**
  - Bổ sung cột `immediate_feedback_millionaire INTEGER DEFAULT 0` trên bảng `exam_configs` (migration idempotent `ADD COLUMN IF NOT EXISTS` ở cả `functions/api/exams.ts` và `server.ts`, đồng bộ `booleanCols` và câu truy vấn SELECT/INSERT/UPDATE).
  - Bổ sung chuẩn hóa trong `src/exam-config-contract.ts` và `src/exam-editor-safety.js`: tự động ép về `0`/`false` khi `immediate_feedback` tắt; giữ nguyên khi cập nhật từng phần nếu `immediate_feedback` đang bật.
  - Bổ sung công tắc lồng có điều kiện **`🎮 Áp dụng trò chơi "Ai là triệu phú" (âm thanh & chờ 3 giây)`** (`#exam-config-millionaire-container` / `#exam-config-immediate-feedback-millionaire`) ngay dưới nút **Công bố đáp án đúng sai ngay lập tức** trong `public/components/tab-exam-editor.html`.
  - Đồng bộ truyền `immediateFeedbackMillionaire` qua `/api/exam/security.ts` (`publicFields`), `/api/exam/generate.ts` (snapshot/JWT/response) và `/api/exam/start.ts`.
  - Cập nhật `src/student-immediate-feedback.js` (`resolveDefaultExamSoundEnabled`) và `src/main.js` (`isMillionaireModeEnabledForCurrentExam`): chỉ khi đề bật cả **Công bố đáp án ngay** và **Ai là triệu phú** thì mới chờ 3 giây và mặc định phát âm thanh/nhạc nền; nếu không bật thì công bố đúng/sai ngay lập tức, không chờ 3 giây và không phát âm thanh ở cả Trắc nghiệm (`4-1`), Đúng/Sai (`TF4`), Trả lời ngắn (`SQ`) và nhạc nền câu hỏi.
- **Tệp / Module mã nguồn chính liên quan:** `public/components/tab-exam-editor.html`, `src/exam-config-contract.ts`, `src/exam-editor-safety.js`, `src/student-immediate-feedback.js`, `src/main.js`, `functions/api/exams.ts`, `functions/api/exam/security.ts`, `functions/api/exam/generate.ts`, `functions/api/exam/start.ts`, `server.ts`, `tests/exam-config-integrity.test.ts`, `tests/student-immediate-feedback.test.mjs`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Nâng mốc phiên bản lên `v1.0.7-EXAM-MILLIONAIRE-OPTION`.
  - `CHANGELOG_HO_SO.md`: Ghi nhận mốc thay đổi này.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/exam-config-integrity.test.ts`, `node --test tests/student-immediate-feedback.test.mjs`, `node --test tests/exam-grading-integrity.test.mjs`, `node --test tests/student-exam-auto-submit-guard.test.mjs`, `compile_applet` và `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-20] — Phiên bản / Mốc: `v1.0.6-ANDROID-BATTERY-GUIDE` (Hướng dẫn tắt chế độ tiết kiệm pin Android trong Trung tâm thông báo đẩy)
- **Phân loại:** `Bổ sung (Feat) / UX`
- **Mức độ rủi ro:** `P3` (Bổ sung bảng hướng dẫn tương tác phía client trong modal Trung tâm thông báo đẩy, giữ nguyên logic cầu nối Android APK và Web Push)
- **Tóm tắt thay đổi kỹ thuật:**
  - Bổ sung bảng hướng dẫn chi tiết từng bước để bỏ hạn chế pin / tắt tiết kiệm pin trên điện thoại Android (`ANDROID_BATTERY_GUIDE_BRANDS` + `renderAndroidBatteryGuide`) ngay trong **Trung tâm thông báo đẩy** (`src/push-notifications-ui.js`), hỗ trợ chuyển tab theo từng hãng: **Chung (Android gốc/Pixel)**, **Samsung (One UI)**, **Xiaomi/Redmi/POCO (MIUI/HyperOS)**, **Oppo/Realme (ColorOS)** và **Vivo/iQOO (Funtouch OS)**, tự động nhận diện hãng máy từ `navigator.userAgent`.
  - Bổ sung nút truy cập nhanh **`Hướng dẫn tắt tiết kiệm pin Android để luôn nhận thông báo`** khi thu gọn bảng trạng thái thiết bị, nút **`📖 Hướng dẫn`** trên banner cảnh báo pin Android APK, nút **`📖 Hướng dẫn tắt tiết kiệm pin`** ngay trong thẻ cài đặt pin, và tự động bung hướng dẫn khi nhấn công tắc pin trên trình duyệt web.
  - Thay thế hai khối `<details>` rút gọn trùng lặp bằng chỉ dẫn kết hợp cài đặt thông báo máy / cài WebAPK ra màn hình chính.
- **Tệp / Module mã nguồn chính liên quan:** `src/push-notifications-ui.js`, `tests/android-apk-system.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Nâng mốc phiên bản lên `v1.0.6-ANDROID-BATTERY-GUIDE`.
  - `CHANGELOG_HO_SO.md`: Ghi nhận mốc thay đổi này.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/android-apk-system.test.ts`, `compile_applet` và `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-20] — Phiên bản / Mốc: `v1.0.5-TOAST-ICON-ONLY` (Đồng bộ nút sao chép chỉ hiển thị icon trên thông báo toast)
- **Phân loại:** `Cập nhật (Update) / UI`
- **Mức độ rủi ro:** `P3` (Tinh chỉnh giao diện nút sao chép trên hàm dùng chung `showToast`, giữ nguyên logic clipboard và accessibility)
- **Tóm tắt thay đổi kỹ thuật:**
  - Cập nhật nút sao chép trong hàm thông báo dùng chung `window.showToast` (`src/main.js`) trên toàn hệ thống: bỏ nhãn chữ `Sao chép` và `Đã chép`, chỉ hiển thị icon sao chép (`w-4 h-4` trong nút vuông gọn `w-7 h-7`) và chuyển sang icon dấu tick khi sao chép thành công.
  - Vẫn giữ nguyên tooltip `title`, `aria-label` và cơ chế sao chép clipboard dự phòng `copyToastMessage`.
- **Tệp / Module mã nguồn chính liên quan:** `src/main.js`, `tests/toast-copy.test.mjs`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Nâng mốc phiên bản lên `v1.0.5-TOAST-ICON-ONLY`.
  - `CHANGELOG_HO_SO.md`: Ghi nhận mốc thay đổi này.
- **Bằng chứng kiểm chứng:** `node --test tests/toast-copy.test.mjs`, `compile_applet` và `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-20] — Phiên bản / Mốc: `v1.0.4-REPORT-STUDENT-PUSH` (Gửi thông báo đẩy trực tiếp cho từng học sinh từ Báo cáo đối chiếu & Tiến độ làm bài)
- **Phân loại:** `Bổ sung (Feat) + Bảo mật (Security)`
- **Mức độ rủi ro:** `P1` (Bổ sung luồng gửi thông báo đẩy cá nhân `targetType='user'` có kiểm soát RBAC phía server cho Admin/Giáo viên)
- **Tóm tắt thay đổi kỹ thuật:**
  - Bổ sung chế độ `targetType = 'user'` trong `POST /api/send-push-notification` (`functions/api/send-push-notification.ts`): xác minh nghiêm ngặt quyền phía server (chặn học sinh `403`; giáo viên chỉ được gửi cho học sinh thuộc lớp/đơn vị phụ trách và bị chặn gửi trực tiếp tới GV/Admin), tự động tra cứu thiết bị theo cả `user_id` lẫn `account_id` trong `push_subscriptions` (Web Push + Android FCM), và lưu `target_type = 'user'`, `target_value = canonicalUserId` vào `push_notifications`. Giữ nguyên ưu tiên định tuyến Neon đa tenant qua `getEffectiveDb(context)` (chỉ fallback `env.DB` khi không có chuỗi kết nối Neon trong môi trường test).
  - Cập nhật `functions/api/notifications.ts` để hộp thư đến của học sinh nhận đúng tin cá nhân `target_type = 'user'` (khớp cả `user.user_id` và `user.id`, ẩn khỏi học sinh khác) và cho phép Admin lọc theo `user` trong tab Quản lý CSDL.
  - Cập nhật `src/utils/webPushClient.ts` (bổ sung `'user'` vào kiểu `DispatchPushParams['targetType']`) và `src/push-notifications-ui.js` (nhãn `👤 Cá nhân` và bộ lọc `user` ở tab Quản lý CSDL).
  - Cập nhật bảng **Báo cáo đối chiếu & Tiến độ làm bài** (`src/main.js`): tên học sinh có thể nhấn trực tiếp (kèm biểu tượng chuông báo trạng thái thiết bị) để mở hộp thoại xếp tầng (`#report-student-push-modal`, không đóng báo cáo nền) cho phép nhập tiêu đề/nội dung và gửi trực tiếp. Tự động điền sẵn **mẫu tiêu đề và nội dung mặc định theo đề thi hiện hành** và trạng thái làm bài (kèm 2 nút chuyển nhanh mẫu **Nhắc làm bài** / **Thông báo kết quả**).
- **Tệp / Module mã nguồn chính liên quan:** `functions/api/send-push-notification.ts`, `functions/api/notifications.ts`, `src/utils/webPushClient.ts`, `src/push-notifications-ui.js`, `src/main.js`, `tests/report-student-push.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Nâng mốc phiên bản lên `v1.0.4-REPORT-STUDENT-PUSH`.
  - `03_DANH_MUC_API_VA_LUONG_NGHIEP_VU.md`: Bổ sung mô tả `targetType='user'` cho `/api/send-push-notification` và `/api/notifications`.
  - `04_BAO_MAT_TOAN_VEN_VA_KIEM_THU.md`: Cập nhật ma trận RBAC gửi thông báo đẩy cá nhân.
  - `CHANGELOG_HO_SO.md`: Ghi nhận mốc thay đổi này.
- **Bằng chứng kiểm chứng:** `node --import tsx --test tests/report-student-push.test.ts` (2/2 pass với PGlite PostgreSQL thật), `tests/web-push.test.ts` & `tests/exam-push-reminders.test.ts` (22/22 pass ở lần chạy cùng bộ), kèm kiểm tra `compile_applet` và `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-20] — Phiên bản / Mốc: `v1.0.3-USERS-PUSH-COLUMNS` (Cột/bộ lọc Thông báo đẩy & Tùy chọn cột hiển thị bảng Quản lý người dùng)
- **Phân loại:** `Bổ sung (Feat) + Cập nhật (Update)`
- **Mức độ rủi ro:** `P2` (Bổ sung dữ liệu tổng hợp chỉ đọc trên `GET /api/users`, giữ nguyên snapshot pagination và RBAC Giáo viên/Admin; thay đổi UI lọc & ẩn/hiện cột phía client)
- **Tóm tắt thay đổi kỹ thuật:**
  - Bổ sung hàm `attachPushStatusToUsers` (`functions/api/users.ts`) và `attachPushStatusToUsersServer` (`server.ts`) truy vấn tổng hợp bảng `push_subscriptions` theo `user_id` hoặc `account_id` (chia lô 250 ID, chống đếm trùng thiết bị, phân biệt kênh `web`/`fcm`, tuyệt đối không trả `endpoint`/`subscription_json` và fallback an toàn khi tenant chưa tạo bảng). Trả thêm các trường: `push_enabled`, `push_device_count`, `push_web_count`, `push_fcm_count`, `push_last_updated_at`.
  - Cập nhật `public/components/tab-users.html`: bổ sung bộ lọc `#users-push-filter` (`-- Tất cả thông báo --`, `Đã bật thông báo`, `Chưa bật thông báo`), nút **Cột** (`#btn-users-columns`) mở popover `#users-column-picker-menu` kèm nút **Mặc định** / **Hiện tất cả**, thêm cột **Thông báo đẩy** (`data-user-col="push_notif"`) và gắn `data-user-col` đồng bộ cho toàn bộ 17 `<th>`/`<td>`.
  - Cập nhật `src/main.js`: chỉ hiển thị các cột cơ bản làm mặc định (6 cột tùy chọn: `Tài khoản liên kết`, `Đối tượng`, `Đơn vị / Trường`, `Lớp`, `Thông báo đẩy`, `Trạng thái` cùng `#`, `Họ và tên`, `Thao tác` cố định và checkbox cho Admin; ẩn mặc định 7 cột phụ `SĐT`, `Giới tính`, `Ngày sinh`, `Nghề nghiệp`, `Thanh toán`, `VIP`, `Hết hạn`), lưu tùy chọn theo tenant trong `localStorage` (`tenantStorageKey('users_visible_columns_v1')`), tính động `colspan`, và hiển thị huy hiệu **Thông báo đẩy** trên cả bảng máy tính lẫn thẻ di động (`#users-card-container`).
- **Tệp / Module mã nguồn chính liên quan:** `functions/api/users.ts`, `server.ts`, `public/components/tab-users.html`, `src/main.js`, `tests/users-push-status-and-columns.test.mjs`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Nâng mốc phiên bản lên `v1.0.3-USERS-PUSH-COLUMNS`.
  - `03_DANH_MUC_API_VA_LUONG_NGHIEP_VU.md`: Cập nhật đặc tả đầu ra `GET /api/users` (bổ sung thống kê `push_subscriptions`).
  - `CHANGELOG_HO_SO.md`: Ghi nhận mốc thay đổi này.
- **Bằng chứng kiểm chứng:** `node --import tsx --test tests/users-push-status-and-columns.test.mjs tests/user-audience-all-option.test.mjs tests/web-push.test.ts` (20/21 pass; toàn bộ 4/4 test mới & 12/12 test Web Push pass; riêng 1 assertion cũ tại `tests/user-audience-all-option.test.mjs:128` lệch sẵn do câu lọc `IN ('học sinh','student')` có từ trước), kèm kiểm tra `compile_applet` và `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.2-PUSH-DB-MGMT` (Admin chọn và xóa nhiều thông báo trong CSDL ở Trung tâm thông báo đẩy)
- **Phân loại:** `Bổ sung (Feat) + Bảo mật (Security)`
- **Mức độ rủi ro:** `P1` (Thao tác xóa hàng loạt bảng `push_notifications` và `push_notification_reads` có kiểm soát RBAC phía server)
- **Tóm tắt thay đổi kỹ thuật:**
  - Trước đây tab Hộp thư thông báo chỉ hiển thị tối đa 50 tin gần nhất khớp phạm vi inbox cá nhân và bỏ qua tin `'self'` của giáo viên khác hoặc `'explicit'`, khiến Admin không thể duyệt, tìm kiếm hay chọn xóa toàn bộ thông báo đang lưu trong bảng `push_notifications` của CSDL.
  - Bổ sung chế độ `GET /api/notifications?scope=admin_db` (chỉ Admin — trả `403` cho giáo viên/học sinh) hỗ trợ phân trang (`page`, `pageSize` 10–100), tìm kiếm từ khóa dùng ký tự thoát `ESCAPE '!'` tương thích `convertSqliteToPostgres`, lọc `targetType` (`all`, `role`, `lop`, `lop_list`, `donvi`, `self`, `explicit`) và đếm lượt đã đọc `read_count`.
  - Nâng cấp `deleteNotificationsAdmin()` tự động chia lô 100 ID/request để Admin có thể chọn qua nhiều trang (>100 bản ghi) và xóa vĩnh viễn khỏi `push_notification_reads` + `push_notifications` (giữ nguyên `push_exam_reminder_logs` để bảo toàn chống gửi lặp cron).
  - Thêm tab **`🗄️ Quản lý CSDL`** dành riêng cho Admin trong modal **Trung tâm thông báo đẩy** (`src/push-notifications-ui.js`) với thanh tìm kiếm, lọc đối tượng, chọn tất cả trang hiện tại, bỏ chọn, xác nhận xóa nhiều và tự động đồng bộ lại Hộp thư & App Badge.
- **Tệp / Module mã nguồn chính liên quan:** `functions/api/notifications.ts`, `src/utils/webPushClient.ts`, `src/push-notifications-ui.js`, `tests/web-push.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Nâng mốc phiên bản lên `v1.0.2-PUSH-DB-MGMT`.
  - `03_DANH_MUC_API_VA_LUONG_NGHIEP_VU.md`: Bổ sung đặc tả `GET /api/notifications?scope=admin_db` và chia lô xóa 100 ID/request.
  - `04_BAO_MAT_TOAN_VEN_VA_KIEM_THU.md`: Cập nhật ma trận RBAC quản lý CSDL thông báo.
  - `CHANGELOG_HO_SO.md`: Ghi nhận mốc thay đổi này.
- **Bằng chứng kiểm chứng:** `node --import tsx --test tests/web-push.test.ts tests/exam-push-reminders.test.ts` (22/22 pass, gồm test PGlite PostgreSQL thật), `tests/android-apk-system.test.ts` (8/8 pass), `npm run lint`, và `npm run build`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-18] — Phiên bản / Mốc: `v1.0.1-GOVERNANCE` (Thiết lập Quy chế Tự động Cập nhật Hồ sơ)
- **Phân loại:** `Cập nhật (Update) / Quy trình Kỹ thuật (Governance)`
- **Mức độ rủi ro:** `P3` (Tài liệu & quy chế phát triển, không thay đổi runtime ứng dụng)
- **Tóm tắt thay đổi kỹ thuật:**
  - Bổ sung quy tắc bắt buộc mọi hoạt động sửa chữa, cập nhật hoặc bổ sung dự án sau này phải tự động đồng bộ vào bộ hồ sơ `/docs/ho-so-du-an/` ngay trong cùng phiên làm việc.
  - Chuẩn hóa thành quy định chính thức trong `AGENTS.md` (Mục 25 Definition of Done, Mục 26 Mẫu báo cáo, Mục 28 Quy tắc AI Agent, Mục 30 Quy trình phiên làm việc và Mục 31 Quy tắc cập nhật hồ sơ dự án).
- **Tệp / Module mã nguồn chính liên quan:** `/AGENTS.md`, `/docs/ho-so-du-an/00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `/docs/ho-so-du-an/CHANGELOG_HO_SO.md`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `AGENTS.md`: Thêm Mục 31 và cập nhật checklist nghiệm thu/báo cáo/AI agent.
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Bổ sung hộp quy định bảo trì hồ sơ, liên kết `CHANGELOG_HO_SO.md` và đồng bộ số lượng `78 Indexes`.
  - `CHANGELOG_HO_SO.md`: Khởi tạo nhật ký thay đổi chuẩn hóa kèm mẫu ghi nhận và bảng ánh xạ tự động.
- **Bằng chứng kiểm chứng:** Kiểm tra chéo nội dung `AGENTS.md` và toàn bộ 7 tệp trong `/docs/ho-so-du-an/`.
- **Tác nhân thực hiện:** AI Coding Agent (theo chỉ đạo của chủ dự án).

---

### [2026-12-18] — Phiên bản / Mốc: `v1.0.0-HANDOVER` (Khởi tạo & Rà soát Kiểm chứng Toàn bộ Hồ sơ Dự án)
- **Phân loại:** `Bổ sung (Feat) — Hồ sơ Kiến trúc, CSDL, API, Bảo mật & Vận hành`
- **Mức độ rủi ro:** `P3` (Tài liệu kỹ thuật chuẩn quốc tế)
- **Tóm tắt thay đổi kỹ thuật:**
  - Phân tích chuyên sâu toàn bộ repository KTTT và lập bộ hồ sơ 6 tập hoàn chỉnh bằng tiếng Việt chuẩn quốc tế (`00_` đến `05_`).
  - Rà soát kiểm chứng tuyệt đối với mã nguồn thực tế: xác nhận đủ **30 bảng PostgreSQL chính thức** (bao gồm `_security_rate_limits`, trạng thái khóa `_submitted_exam_tokens`, `accounts_clean` tạm thời), **78 tên chỉ mục**, **11 file SQL migration** (bao gồm `20261028_document_links_owner_only.sql`), **126 file test**, **37 GitHub Actions workflows**, cơ chế lưu trữ Key-Value trên nền SQLite của Durable Object `BoardRoom`, phân biệt route Dual-Runtime vs Edge-only vs `server.ts`, trạng thái khóa `403` của `/api/auth/register`, tách bạch `/api/ai/generate` (4 model fallback) với AI chấm tự luận trong `/api/exam/grade`, và đầy đủ biến môi trường/secrets vận hành.
- **Tệp / Module mã nguồn chính liên quan:** Toàn bộ repository (`database-schema.sql`, `create_all_indexes.sql`, `migrations/*`, `functions/*`, `server.ts`, `workers/*`, `src/*`, `scripts/*`, `tests/*`, `.github/workflows/*`).
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`
  - `01_KIEN_TRUC_HE_THONG_VA_DA_TENANT.md`
  - `02_THIET_KE_CO_SO_DU_LIEU_CHI_TIET.md`
  - `03_DANH_MUC_API_VA_LUONG_NGHIEP_VU.md`
  - `04_BAO_MAT_TOAN_VEN_VA_KIEM_THU.md`
  - `05_VAN_HANH_TRIEN_KHAI_VA_XU_LY_SU_CO.md`
- **Bằng chứng kiểm chứng:** Đối chiếu trực tiếp bằng kiểm tra cấu trúc tệp, DDL SQL, định tuyến API Edge/Node và cấu hình CI/CD trong kho mã nguồn.
- **Tác nhân thực hiện:** AI Coding Agent.

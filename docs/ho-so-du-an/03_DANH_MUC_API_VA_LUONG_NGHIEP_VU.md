# TẬP 03: DANH MỤC API VÀ ĐẶC TẢ LUỒNG NGHIỆP VỤ CHUYÊN SÂU

---

## 1. DANH MỤC TOÀN BỘ API ENDPOINTS (API CONTRACT)

Tất cả endpoint hoạt động dưới đường dẫn `/api/...` (cho tenant mặc định / custom host trong `TENANT_HOST_MAP`) hoặc `/<slug>/api/...` (định tuyến tường minh qua `functions/[slug]/api/[[path]].ts`).

> **Phạm vi Runtime:** Toàn bộ danh mục dưới đây chạy đầy đủ trên **Cloudflare Pages Edge (`functions/api/*`)**. Các phân hệ chuyên sâu ra đời sau như *Bảng tương tác (`/api/boards`, `/api/board/*`)*, *Cuộc thi trực tuyến (`/api/contest/*`)*, *Quét thẻ QR (`/api/qr-cards`)*, và các endpoint thi phụ trợ (`/api/exam/heartbeat`, `/api/exam/recover`, `/api/exam/abandon`, `/api/exam-teachers`, `/api/results/me`, `/api/results/export-answers`) chỉ triển khai trên Edge; riêng 3 route `/api/download-*-sql` chỉ tồn tại ở `server.ts`.

### 1.1. Nhóm Hệ thống, Cấu hình & Đa Tenant
| Method | Endpoint | File xử lý (Edge) | Yêu cầu Auth | Chức năng chính |
|---|---|---|---|---|
| `GET` | `/api/health` | `functions/api/health.ts` | Công khai | Kiểm tra kết nối Neon DB của tenant hiện tại (`OK` / `500`). |
| `GET` | `/api/config` | `functions/api/config.ts` | Công khai | Trả cờ boolean `isGeminiConfigured`, `isNeonConfigured`, `isR2Configured` (không lộ key). |
| `GET` | `/api/bootstrap` | `functions/api/bootstrap.ts` | Tùy chọn | Nạp cấu hình khởi động app, `app_settings` công khai & trạng thái hệ thống. |
| `GET` | `/api/settings` | `functions/api/settings.ts` | Công khai / Admin | Lấy cấu hình hệ thống. **Lưu ý:** `ai_grading_key` bị xóa rỗng nếu không có JWT `admin`. |
| `PUT` | `/api/settings` | `functions/api/settings.ts` | `admin` | Cập nhật `app_settings` (kể cả chuyển chế độ `school` / `contest`). |
| `POST/PUT` | `/api/header-banner` | `functions/api/header-banner.ts` | `admin` | Upload ảnh banner lên R2 và lưu scope/display mode. |
| `GET` | `/api/download-neon-sql`, `/api/download-questions-sql`, `/api/download-indexes-sql` | `server.ts` (Express only) | Nội bộ Node server | Tải nhanh tệp schema/index SQL mẫu khi vận hành qua Node server. |
| `ALL` | `/api/db` | `functions/api/db.ts` | — | **Ngừng hoạt động (`410 Gone`)** để bảo mật chống thực thi SQL thô. |

### 1.2. Nhóm Xác thực, Tài khoản, Hồ sơ & Phân công lớp
| Method | Endpoint | File xử lý | Yêu cầu Auth | Chức năng chính |
|---|---|---|---|---|
| `POST` | `/api/auth/login` | `functions/api/auth/login.ts` | Công khai + Rate Limit | Xác thực mật khẩu PBKDF2, kiểm tra `is_active` & `expiry_date`, cấp JWT gắn `accountProof`. |
| `GET` | `/api/auth/session` | `functions/api/auth/session.ts` | Bearer JWT | Xác minh phiên JWT còn sống với CSDL (`verifyAuthSession`). |
| `POST` | `/api/auth/change-password` | `functions/api/auth/change-password.ts` | Bearer JWT | Đổi mật khẩu (tự động làm mất hiệu lực JWT cũ qua `accountProof`). |
| `POST` | `/api/auth/register` | `functions/api/auth/register.ts` & `server.ts` | — | **Đã khóa cứng (`403 Forbidden`)**: Chặn tự đăng ký để chỉ Admin có quyền tạo tài khoản mới. |
| `GET` | `/api/core-identity` | `functions/api/core-identity.ts` | Bearer JWT | Nạp danh tính chuẩn hóa và phạm vi người dùng. |
| `GET/POST` | `/api/accounts` | `functions/api/accounts.ts` | `admin` | Liệt kê / tạo mới tài khoản đăng nhập. |
| `GET` | `/api/accounts-page` | `functions/api/accounts-page.ts` | `admin` | Phân trang + tìm kiếm tài khoản phía server. |
| `PUT/DELETE` | `/api/accounts/:id` | `functions/api/accounts/[id].ts` | `admin` | Cập nhật / xóa tài khoản (không cho phép xóa `admin`). |
| `POST` | `/api/accounts/reset-password` | `functions/api/accounts/reset-password.ts` | `admin` | Đặt lại mật khẩu hàng loạt hoặc từng tài khoản. |
| `POST` | `/api/accounts/bulk-expiry` | `functions/api/accounts/bulk-expiry.ts` | `admin` | Gia hạn / khóa hạn sử dụng tài khoản hàng loạt. |
| `POST` | `/api/accounts/clean-schema` | `functions/api/accounts/clean-schema.ts` | `admin` | Kiểm tra & chuẩn hóa schema/dữ liệu tài khoản. |
| `GET/POST` | `/api/users` | `functions/api/users.ts` & `server.ts` | `admin` / `teacher` | Truy vấn danh sách hồ sơ (giáo viên chỉ thấy học sinh thuộc lớp/đơn vị), tự động gắn trạng thái tổng hợp từ `push_subscriptions` (`push_enabled`, `push_device_count`, `push_web_count`, `push_fcm_count`, `push_last_updated_at`, không trả `endpoint`/`subscription_json`, fallback an toàn nếu chưa migrate bảng) & tạo mới. |
| `PUT/DELETE` | `/api/users/:id` | `functions/api/users/[id].ts` | `admin` | Sửa hồ sơ hoặc gọi `delete_user_cascade` / `delete_student_cascade` / `delete_teacher_cascade`. |
| `POST` | `/api/users/bulk-expiry` | `functions/api/users/bulk-expiry.ts` | `admin` | Gia hạn hồ sơ hàng loạt. |
| `GET/POST/DELETE` | `/api/teacher-classes` | `functions/api/teacher-classes.ts` | `admin` / `teacher` | Quản lý phân công giáo viên phụ trách lớp & môn học. |

### 1.3. Nhóm Ngân hàng Câu hỏi, Đề thi & Quy trình Thi
| Method | Endpoint | File xử lý | Yêu cầu Auth | Chức năng chính |
|---|---|---|---|---|
| `GET/POST/DELETE` | `/api/questions` | `functions/api/questions.ts` | `teacher`/`admin` | CRUD ngân hàng câu hỏi (có lọc theo bài, dạng, mức độ, người tạo). |
| `POST` | `/api/questions/delete-by-lesson` | `functions/api/questions/delete-by-lesson.ts` | `teacher`/`admin` | Xóa toàn bộ câu hỏi của một bài học thuộc quyền sở hữu. |
| `POST` | `/api/questions/import-word` | `functions/api/questions/import-word.ts` | `teacher`/`admin` | Import tối đa 400 câu từ `.docx` trong 1 transaction Neon sau khi kiểm duyệt OMML/MathType ở server. |
| `GET/POST/DELETE` | `/api/exams` | `functions/api/exams.ts` | Authenticated (lọc theo role) | Danh sách đề (che `mabaomatdethi`, `ai_prompt`, dùng `protectedExamPreview` nếu cần), tạo/sửa/xóa đề. |
| `GET` | `/api/exam-teachers` | `functions/api/exam-teachers.ts` | Authenticated | Danh sách giáo viên có đề mở cho học sinh chọn. |
| `POST` | `/api/exam/generate` | `functions/api/exam/generate.ts` | Học sinh hoặc `contestTicket` | **Pha 1 (`PRESTART`):** Kiểm tra cửa sổ giờ, mật mã bảo mật, ma trận ngân hàng câu hỏi; đóng băng snapshot vào `_exam_grade_sessions`; cấp JWT `PRESTART`. |
| `POST` | `/api/exam/start` | `functions/api/exam/start.ts` | Học sinh hoặc `contestTicket` | **Pha 2 (`ACTIVE`):** Kiểm tra hạn mức lượt (`max_attempts`), giữ chỗ nguyên tử (`claimSchoolResultAtStart` / `claimContestStart`), cấp JWT `ACTIVE`. |
| `POST` | `/api/exam/heartbeat` | `functions/api/exam/heartbeat.ts` | Học sinh (`IN_PROGRESS`) | Gia hạn lease `last_seen_at` (cửa sổ 90s). Trả `409 EXAM_SESSION_CLOSED` nếu đã quá hạn hoặc có lượt mới hơn. |
| `POST` | `/api/exam/save` | `functions/api/exam/save.ts` | Học sinh / Contest | Lưu nháp vào `_exam_answer_drafts` có khóa `writerId` (15s) và `revision` tăng đơn điệu; kiểm tra ảnh dataURI an toàn (`<=900KB`). |
| `POST` | `/api/exam/violation` | `functions/api/exam/violation.ts` | Học sinh / Contest | Ghi nhận sự kiện vi phạm idempotent vào `_exam_violation_events` theo `eventId`. |
| `POST` | `/api/exam/grade` | `functions/api/exam/grade.ts` | Học sinh / Contest | Nộp bài & chấm điểm Authoritative ở server, ghi nhận kết quả `FINAL`, chống nộp trùng. |
| `POST` | `/api/exam/resume` / `recover` / `abandon` | `functions/api/exam/*.ts` | — | **Đã ngưng phục hồi (`410 Gone` / `409`):** Bảo đảm nguyên tắc mỗi lần bấm Bắt đầu là 1 lượt đếm mới. |
| `ALL` | `/api/exam/export-docx` | `functions/api/exam/export-docx.ts` | `teacher`/`admin` | Xuất đề thi ra định dạng `.docx`. |

### 1.4. Nhóm Kết quả, AI Chấm Tự luận & Cuộc thi Trực tuyến
| Method | Endpoint | File xử lý | Yêu cầu Auth | Chức năng chính |
|---|---|---|---|---|
| `GET/PUT/DELETE` | `/api/results` | `functions/api/results.ts` | Authenticated | Tra cứu bảng điểm/xếp hạng (ẩn bản ghi `IN_PROGRESS`/`ABANDONED`), giáo viên chỉnh sửa điểm tự luận, xóa kết quả. |
| `GET` | `/api/results/me` | `functions/api/results/me.ts` | Học sinh | Lịch sử kết quả và kiểm tra lượt đã sử dụng của chính học sinh. |
| `GET` | `/api/results-page` | `functions/api/results-page.ts` | `teacher`/`admin` | Phân trang bảng kết quả lớn phía server. |
| `POST` | `/api/results/deletion-targets` & `delete-by-exam` | `functions/api/results/*.ts` | `teacher`/`admin` | Tính toán và xóa hàng loạt kết quả theo phạm vi quyền hạn. |
| `POST` | `/api/results/export-answers` | `functions/api/results/export-answers.ts` | `teacher`/`admin` | Xuất chi tiết bài làm của thí sinh. |
| `POST` | `/api/ai/generate` | `functions/api/ai/generate.ts` | `teacher`/`admin` | Proxy gọi Google Gemini API phục vụ giáo viên/admin tạo câu hỏi bằng AI, tự xoay vòng nhiều key & luân chuyển model (`gemini-3.8-flash`, `gemini-3.1-flash-lite`, `gemini-flash-latest`, `gemini-3.5-flash`). |
| `GET` | `/api/contest/exams` | `functions/api/contest/exams.ts` | Công khai (khi `application_mode = 'contest'`) | Danh sách đề `Cuộc thi trực tuyến` có `contest_status = 'published'`. |
| `GET/POST` | `/api/contest/register` | `functions/api/contest/register.ts` | Công khai | `POST`: Đăng ký thí sinh cuộc thi, mã hóa PII, cấp `contestTicket` JWT; `GET`: kiểm tra vé/trạng thái đăng ký. |

### 1.5. Nhóm Thông báo Đẩy, Tài liệu, Bảng Tương tác, Thẻ QR, Ảnh & Android OTA
| Method | Endpoint | File xử lý | Yêu cầu Auth | Chức năng chính |
|---|---|---|---|---|
| `GET` | `/api/push-public-key` | `functions/api/push-public-key.ts` | Công khai | Trả `VAPID_PUBLIC_KEY` để trình duyệt đăng ký `PushManager`. |
| `GET/POST/DELETE` | `/api/push-subscriptions` | `functions/api/push-subscriptions.ts` | Bearer JWT | Đăng ký / liệt kê / hủy thiết bị nhận Web Push hoặc FCM token. |
| `POST` | `/api/send-push-notification` | `functions/api/send-push-notification.ts` | `admin` / `teacher` | Gửi thông báo đẩy ngay lập tức (VAPID + FCM HTTP v1) theo `all`, `role`, `lop`, `donvi`, `self`, `explicit` và `user` (gửi trực tiếp 1 học sinh từ Báo cáo tiến độ, kiểm soát quyền lớp/đơn vị cho giáo viên, khớp cả `user_id` và `account_id`) và lưu `push_notifications`. |
| `GET/POST/DELETE` | `/api/notifications` | `functions/api/notifications.ts` | Bearer JWT | Đọc hộp thư đến (bao gồm tin cá nhân `target_type = 'user'` khớp `user_id` hoặc `account_id`), đánh dấu đã đọc; Admin truy vấn toàn bộ CSDL (`?scope=admin_db`, phân trang/tìm kiếm/lọc `targetType` gồm cả `user`, `ESCAPE '!'`) và chọn xóa nhiều thông báo cùng lịch sử đọc (tự động chia lô 100 ID/request ở client). |
| `GET/POST` | `/api/exam-push-reminders` | `functions/api/exam-push-reminders.ts` | `PUSH_CRON_SECRET` hoặc `teacher`/`admin` | Xem nhật ký nhắc thi, kích hoạt cron quét khung giờ, hoặc gửi nhắc thủ công cho 1 đề thi. |
| `GET/POST/PUT/DELETE` | `/api/documents` | `functions/api/documents.ts` | Tùy đối tượng (`public` -> `admin`) | Quản lý liên kết tài liệu học tập (`quan_ly_tai_lieu`). |
| `GET/POST/PUT/DELETE` | `/api/boards` | `functions/api/boards.ts` | `teacher`/`admin`/Học sinh | Quản lý phòng Bảng tương tác. |
| `GET/POST` | `/api/board/pages`, `join`, `moderation`, `health`, `realtime`, `image-proxy` | `functions/api/board/*.ts` | Bearer JWT | Quản lý trang bảng, cấp token vào DO, chặn học sinh, WebSocket realtime proxy, ảnh nền. |
| `GET/POST` | `/api/qr-cards` | `functions/api/qr-cards.ts` | `admin` hoặc Giáo viên **VIP** | Cấp thẻ QR học sinh, tạo phiên quét lớp, chuyển câu chiếu, nhận đáp án QR, chốt điểm vào `results`. |
| `POST` | `/api/upload-image` & `/api/test-r2` | `functions/api/upload-image.ts` | Bearer JWT | Upload ảnh trực tiếp lên Cloudflare R2 và trả URL công khai. |
| `GET` | `/api/proxy-image` | `functions/api/proxy-image.ts` | Authenticated / Safe Host | Proxy tải ảnh R2 an toàn tránh lỗi CORS khi render canvas/Word. |
| `GET/POST` | `/api/android-apk-version` | `functions/api/android-apk-version.ts` | `GET` Công khai / `POST` `admin` hoặc `APK_RELEASE_SECRET` | Lấy thông tin APK mới nhất cho app tự cập nhật, hoặc cập nhật bản phát hành mới từ GitHub CI. |

---

## 2. ĐẶC TẢ CÁC LUỒNG NGHIỆP VỤ TRỌNG YẾU (E2E WORKFLOWS)

### 2.1. Luồng Thi 2 Pha, Giữ chỗ Lượt thi & Nộp bài Chống Gian lận

```mermaid
sequenceDiagram
    actor HS as Học sinh (Browser/App)
    participant Gen as POST /api/exam/generate
    participant Start as POST /api/exam/start
    participant HB as POST /api/exam/heartbeat & /save
    participant Grade as POST /api/exam/grade
    participant DB as Neon PostgreSQL

    HS->>Gen: Chọn đề + nhập mã bảo mật (nếu có)
    Gen->>DB: Truy vấn exam_configs + questions
    Note over Gen: Kiểm tra ma trận NB/TH/VD chặt chẽ (KHÔNG bù mức độ khác)
    Gen->>DB: INSERT _exam_grade_sessions (đóng băng đáp án gốc)
    Gen-->>HS: Trả câu hỏi (đã tước đáp án trừ khi immediateFeedback) + Token PRESTART

    Note over HS: Xem trước hướng dẫn -> Bấm "Bắt đầu làm bài"
    HS->>Start: Gửi Token PRESTART
    Start->>DB: CTE Nguyên tử: đếm quota + UPDATE started_at/deadline_at + INSERT results ('IN_PROGRESS', attempt_no)
    Note over Start: Nếu quá lượt (max_attempts) -> Từ chối 403/409, KHÔNG tạo snapshot chạy
    Start-->>HS: Trả Token ACTIVE + deadlineAtMs

    loop Trong thời gian làm bài
        HS->>HB: Mỗi chu kỳ: Heartbeat gia hạn last_seen_at (grace 90s)
        HS->>HB: Tự động Save nháp kèm writerId + revision tăng dần
        Note over HS: Nếu vi phạm fullscreen/tab -> POST /api/exam/violation (idempotent theo eventId)
    end

    HS->>Grade: Nộp bài (Token ACTIVE + câu trả lời cuối)
    Grade->>DB: Đọc question_snapshot + _exam_violation_events + kiểm tra deadline (+grace mạng ngắn)
    Note over Grade: Tính điểm 100% ở Server (exam-grading-core.js) + gọi AI nếu có Tự luận
    Grade->>DB: UPDATE results -> grading_status='FINAL', score, details + INSERT _submitted_exam_tokens
    Grade-->>HS: Trả kết quả & chi tiết (tùy theo show_score / show_details)
```

### 2.2. Lõi Chấm điểm & Làm tròn Deterministic (`src/exam-grading-core.js`)
Hàm chấm điểm dùng chung giữa Frontend (khi `immediateFeedback = 1`) và Backend (`grade.ts`) bảo đảm tính nhất quán tuyệt đối:
1. **`4-1` (Trắc nghiệm 4 lựa chọn)**: So sánh đáp án chọn (`A`/`B`/`C`/`D`) khớp chính xác đáp án chuẩn; tính điểm đơn vị mỗi câu = `points41 / total41` hoặc theo cấu hình điểm.
2. **`TF4` (Đúng/Sai 4 ý a, b, c, d)**:
   - Chế độ mặc định chuẩn Bộ GD&ĐT (`standard`): Đúng 1 ý được `10%` điểm câu (`0.1`), đúng 2 ý được `25%` (`0.25`), đúng 3 ý được `50%` (`0.5`), đúng cả 4 ý được `100%` điểm câu (`1.0`).
   - Chế độ tùy chỉnh (`custom`): Áp dụng mảng trọng số từ `tf4_points`.
3. **`SQ` (Trả lời ngắn)**: Hỗ trợ nhiều biến thể đáp án ngăn cách (ví dụ dấu `|` hoặc `;`), chuẩn hóa số thập phân (dấu `.` và `,`), hỗ trợ cấu hình cờ `sq_case_sensitive` và `sq_punctuation_sensitive`.
4. **`TL` (Tự luận)**: Học sinh có thể nhập văn bản hoặc tải ảnh bài làm lên R2; khi bật `auto_grade_essay = 1`, chính `POST /api/exam/grade` gọi Gemini API phía server (sử dụng `ai_grading_key` của đề thi, fallback về `app_settings` của hệ thống, hỗ trợ xoay vòng nhiều key) sau khi **bọc tách và làm sạch văn bản chống Prompt Injection**, trả về điểm thành phần + nhận xét.
5. **Nguyên tắc làm tròn**: Giữ đầy đủ độ chính xác dấu phẩy động suốt quá trình cộng điểm từng câu, chỉ làm tròn ở bước kết xuất điểm tổng kết cuối cùng theo quy ước hệ thống.

### 2.3. Hệ thống Thông báo Đẩy Đa kênh & Nhắc lịch thi Tự động
Phân hệ thông báo gồm 2 luồng kích hoạt đồng bộ 100% qua `functions/_lib/pushDispatch.ts`:

```mermaid
flowchart LR
    Trigger1["Admin/GV gửi thủ công<br/>(/api/send-push-notification)"] --> CorePush
    Trigger2["Tạo/Lưu đề có bật gửi ngay<br/>(/api/exams -> on_create)"] --> CorePush
    Trigger3["GitHub Actions Cron 10 phút/lần<br/>(/api/exam-push-reminders)<br/>kèm PUSH_CRON_SECRET"] --> FilterPending["Lọc danh sách đề bật nhắc giờ VN<br/>Loại trừ HS đã có kết quả FINAL"] --> CorePush

    subgraph CorePush["pushDispatch.ts (Gửi đồng nhất đa kênh)"]
        SaveInbox["1. Ghi bản ghi vào push_notifications<br/>(Hiện ngay trong Hộp thư đến & Chuông)"]
        WebPush["2. Gửi Web Push (VAPID RFC8291/8292)<br/>tới Service Worker (PWA/Web/iOS)"]
        FCM["3. Gửi FCM HTTP v1 (OAuth2 Service Account)<br/>Android Channel PRIORITY_MAX + Chuông hệ thống"]
    end
```

- **Khung giờ hỗ trợ mặc định & tùy chỉnh linh hoạt**: `06:30`, `08:40`, `11:30`, `12:30`, `14:40` (2h40 chiều), `17:30`, `19:00`, `20:00` theo múi giờ `Asia/Ho_Chi_Minh` (UTC+7), cộng thêm các khung giờ tùy biến cấu hình trên từng đề thi (`src/exam-push-config.js`).
- **Chống spam & bỏ qua thông minh**:
  - Mỗi khung giờ tạo khóa `slot_key = '<YYYY-MM-DD>@<HH:MM>'` chèn vào `push_exam_reminder_logs` (khóa `UNIQUE(exam_id, slot_key)`); nếu đã gửi rồi sẽ bỏ qua.
  - Nếu bật *"Chỉ gửi nếu chưa hoàn thành"*, truy vấn loại trừ toàn bộ `user_id` đã có dòng `grading_status = 'FINAL'` ở bảng `results` cho `exam_id` đó.
- **Tối ưu nhận thông báo trên Android**: Tại Trung tâm Thông báo Đẩy (`src/push-notifications-ui.js`), người dùng trên app Android có công tắc gạt **"Tắt tiết kiệm pin cho ứng dụng"** gọi thẳng xuống `ThongBaoAmThanhPlugin.requestIgnoreBatteryOptimizations()` mở hộp thoại hệ điều hành Android để tránh Doze mode chặn tin nhắn nền.

### 2.4. Quy trình Nhập/Xuất Đề & Ngân hàng Câu hỏi Word (OMML + MathType)
1. **Đọc `.docx` hai tầng trên trình duyệt (`word-omml-reader.js` + `word-mathtype-reader.js` + `word-mtef-v5-reader.js`)**:
   - Giải nén XML trong file Word bằng `JSZip`, trích xuất công thức Word gốc (OMML) và đối tượng nhúng nhị phân MathType (OLE MTEF v5), chuyển sang chuẩn LaTeX/KaTeX (`$...$`, `$$...$$`, `\ce{...}`).
   - Mỗi công thức được gán token kiểm định `__WMATH_XXXXXX__` lưu kèm `sourceOmml` gốc để giáo viên duyệt trước khi lưu (`word-mathtype-preview.js`).
2. **Xác minh lại 100% ở Server (`functions/api/questions/import-word.ts`)**:
   - Kiểm tra lại chữ ký `sourceSha256` file Word, cấu trúc câu hỏi, không cho phép sót token `__WMATH_` chưa phân giải.
   - Sinh ID câu hỏi tất định `wi-<sha256(userId + sourceSha256)>-0001..` giúp **retry an toàn idempotent** mà không tạo câu hỏi trùng khi mạng lag; nếu nội dung đã chỉnh sửa khác lần trước thì tự động chuyển sang không gian tên `safe-copy`.
   - Ghi toàn bộ tối đa 400 câu trong **1 giao dịch duy nhất của Neon (`neon().transaction(...)`)**.
3. **Xuất Word (`.docx`) chuẩn chỉnh (`exam-docx-generator.ts`, `question-bank-docx-generator.ts`, `src/word-mathtype-export/`)**: Chuyển ngược công thức LaTeX về OMML gốc của Word để giáo viên mở chỉnh sửa trực tiếp công thức trong Microsoft Word.

### 2.5. Quy trình Quét Thẻ Trả lời QR (A/B/C/D) Trên Lớp
1. Giáo viên **VIP** (hoặc Admin) in bộ thẻ QR cá nhân hóa cho từng học sinh của lớp (`qr_answer_cards` chỉ chứa `card_token` vô danh, không lộ tên học sinh trong chuỗi QR).
2. Giáo viên tạo phiên quét cho 1 đề trắc nghiệm `4-1` (`qr_answer_sessions`) và chọn câu hỏi đang chiếu.
3. Camera quét liên tục đẩy khung hình sang Web Worker (`src/qr-scan-worker.js`) dùng `jsQR` phát hiện mã và xác định **góc xoay 4 hướng** (`src/qr-card-orientation.js`: `0° = A`, `90° = B`, `180° = C`, `270° = D`).
4. Chỉ khi giữ ổn định đủ `stable_hits` lần khớp hướng, đáp án mới được ghi vào `qr_answer_responses`; cuối buổi giáo viên bấm chốt điểm để hệ thống tính điểm và liên kết sang `results` qua `qr_answer_result_links`.

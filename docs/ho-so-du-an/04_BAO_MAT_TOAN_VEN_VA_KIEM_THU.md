# TẬP 04: KIẾN TRÚC BẢO MẬT, TOÀN VẸN DỮ LIỆU VÀ CHIẾN LƯỢC KIỂM THỬ

> **Chuẩn tham chiếu:** OWASP ASVS Level 2, STRIDE Threat Modeling, ISO/IEC 29119 (Software Testing).

---

## 1. MÔ HÌNH ĐE DỌA (STRIDE) VÀ BIỆN PHÁP PHÒNG VỆ

| Mối đe dọa (STRIDE) | Bề mặt tấn công trong KTTT | Cơ chế phòng vệ thực tế trong mã nguồn |
|---|---|---|
| **Spoofing (Giả mạo danh tính & Tenant)** | Giả mạo header `X-Tenant-Slug`, sửa `teacherId`/`userId` ở body request, tái sử dụng JWT sau khi bị khóa tài khoản. | - Multi-tenant **chỉ phân giải qua `Host`/URL path** (`exactOnly: true`), bỏ qua mọi header giả mạo.<br>- Mọi Auth JWT chứa **`accountProof`** (HMAC-SHA256 của `id + role + passwordHash + is_active + expiry_date`): đổi mật khẩu hoặc khóa tài khoản sẽ thu hồi ngay lập tức mọi phiên cũ.<br>- `role` lấy 100% từ bảng `accounts`, không tin `target_audience` ở `users` hay client payload. |
| **Tampering (Can thiệp đề thi, điểm số & thời gian)** | Học sinh sửa đáp án/điểm trong JS trước khi submit, gửi điểm giả, thay đổi câu hỏi giữa lúc thi, ghi đè nháp giữa nhiều tab. | - Đề thi và đáp án chuẩn được **đóng băng** trong `_exam_grade_sessions` từ pha `PRESTART`.<br>- Thời gian bắt đầu (`started_at`) và hạn nộp (`deadline_at`) chốt 100% trên server (`exam-time-authority.js`).<br>- Bảng nháp `_exam_answer_drafts` có khóa tab `writerId` (lease 15s) và kiểm tra `revision` tăng đơn điệu.<br>- Đường dẫn nhập Word xác minh lại SHA-256 + OMML trên server trước khi ghi DB. |
| **Repudiation (Chối bỏ hành vi / Lỗi thi)** | Học sinh nộp bài 2 lần, chối bỏ vi phạm chuyển tab, hoặc khiếu nại mất lượt do rớt mạng. | - Sổ cái chống nộp trùng `_submitted_exam_tokens` (`token_hash PK`).<br>- Bảng `_exam_violation_events` lưu từng `event_key = sessionId:eventId`.<br>- Bảng `results` ghi trạng thái chuyển tiếp rõ ràng `'IN_PROGRESS'` -> `'ABANDONED'` / `'FINAL'` kèm `attempt_no`. |
| **Information Disclosure (Rò rỉ bí mật & PII)** | Lộ `ai_grading_key`, lộ đáp án khi thi, lộ mật mã đề bảo mật (`mabaomatdethi`), lộ PII thí sinh Cuộc thi qua PostgREST/Supabase Data API, lộ ảnh nội bộ qua SSRF. | - `GET /api/settings` tự xóa `ai_grading_key` nếu không phải `admin`.<br>- `redactExamForPublic` & `protectedExamPreview` tước toàn bộ đáp án, prompt AI và `mabaomatdethi`.<br>- Bảng `contest_participants`, `contest_attempts`, `_contest_start_claims` bật **PostgreSQL RLS** và `REVOKE ALL FROM anon, authenticated`.<br>- `/api/proxy-image` & `/api/android-apk-version` kiểm tra **HTTPS + Allowlist Host + `redirect: 'error'` + chống SVG XSS**. |
| **Denial of Service (Tấn công vét cạn / Quá tải)** | Spam đăng nhập, spam tạo phiên thi, spam AI Gemini, flood WebSocket Bảng tương tác. | - `src/security-rate-limit.ts` lưu giới hạn vào bảng `_security_rate_limits` theo `SHA-256(scope \| CF-Connecting-IP \| identity)` và `express-rate-limit` cho `/api/auth`, `/api/exam`, `/api/ai`.<br>- Giới hạn kích thước nháp tối đa `3MB`, ảnh inline `<= 900KB`, ảnh proxy `<= 12MB`, Word import `<= 25MB` / `400 câu`.<br>- Bảng tương tác giới hạn số thành viên (`max_participants`) và chuẩn hóa đối tượng vẽ trong Durable Object. |
| **Elevation of Privilege (Leo thang đặc quyền)** | Học sinh gọi API giáo viên/admin, Giáo viên thường dùng API Quét QR VIP, Giáo viên xóa dữ liệu của trường/giáo viên khác, Xóa nhầm Admin. | - API kiểm tra quyền **ở server từng route** (không dựa vào ẩn nút UI).<br>- `qr-cards.ts` kiểm tra `admin` hoặc `users.is_vip === 1`.<br>- Giáo viên chỉ thao tác đề/kết quả/lớp trong phạm vi `creator_id` và `teacher_classes`.<br>- Hàm PL/pgSQL `delete_user_cascade` chặn xóa tài khoản `admin` / `adminhht` ngay tại tầng PostgreSQL. |

---

## 2. CHI TIẾT CÁC CƠ CHẾ MẬT MÃ VÀ XÁC THỰC

### 2.1. Mã hóa Mật khẩu (Password Hashing)
- Thuật toán: **PBKDF2-HMAC-SHA256**, `100.000` vòng lặp (`iterations`), muối ngẫu nhiên 16 bytes (32 ký tự hex).
- Định dạng lưu trong `accounts.password`: `pbkdf2:sha256:100000:<saltHex>:<hashHex>`.
- Hỗ trợ xác thực an toàn bằng WebCrypto (`crypto.subtle`) tương thích 100% giữa Cloudflare Edge Workers và Node.js (`server.ts`).

### 2.2. Ký JWT & Cơ chế Thu hồi Phiên Tức thời (`accountProof`)
- Thuật toán: **HS256** (`HMAC-SHA256` qua WebCrypto).
- Khóa ký (`getDynamicSecret`): Ưu tiên `env.JWT_SECRET`; nếu chưa thiết lập, tự sinh ngẫu nhiên và lưu bền vững vào bảng `_internal_secrets` của từng tenant.
- **Cơ chế `accountProof`** (trong `functions/api/exam/utils.ts`):
  - Khi đăng nhập, server nhúng chuỗi băm trạng thái tài khoản (`password` hash + `role` + `is_active` + `expiry_date`) vào payload JWT.
  - Ở mỗi request quan trọng (`verifyAuthSession`), server đối chiếu `accountProof` với bản ghi thực tế trong bảng `accounts` và `users` -> Nếu Admin khóa tài khoản, đổi quyền, hết hạn hoặc người dùng đổi mật khẩu, token cũ bị từ chối ngay lập tức mà không cần bảng blacklist token.

### 2.3. Chuẩn hóa & Bảo vệ So sánh Chuỗi nhạy cảm
- Mã bảo mật đề thi (`accessCodeMatches` trong `functions/api/exam/security.ts`) và khóa Cron (`PUSH_CRON_SECRET`) sử dụng phép so sánh constant-time (XOR toàn bộ byte độ dài không thoát sớm) để chống Timing Attack.

---

## 3. MA TRẬN PHÂN QUYỀN CHỨC NĂNG (RBAC MATRIX)

| Nhóm chức năng / Tài nguyên | Admin | Giáo viên VIP | Giáo viên thường | Học sinh | Thí sinh Contest |
|---|:---:|:---:|:---:|:---:|:---:|
| Cấu hình hệ thống (`app_settings`, Banner, Mode `school`/`contest`) | Toàn quyền | Không | Không | Không | Không |
| Quản lý Tài khoản, Hồ sơ, Gia hạn, Xóa Cascade | Toàn quyền (trừ tự xóa Admin) | Chỉ xem danh sách HS lớp phân công | Chỉ xem danh sách HS lớp phân công | Chỉ hồ sơ bản thân | Không |
| Phân công Lớp (`teacher_classes`) | Toàn quyền | Xem phân công của mình | Xem phân công của mình | Không | Không |
| Ngân hàng Câu hỏi & Import Word | Toàn quyền | Của bản thân | Của bản thân | Không | Không |
| Tạo/Sửa/Xóa Đề thi & Cấu hình Nhắc Push đề | Toàn quyền | Đề của bản thân | Đề của bản thân | Không | Không |
| Xem Kết quả & Bảng xếp hạng | Toàn quyền | Đề tạo + Lớp phụ trách | Đề tạo + Lớp phụ trách | Bài của mình + BXH đề mở | BXH cuộc thi (nếu bật) |
| Chấm lại / Sửa điểm tự luận & Xóa kết quả | Toàn quyền | Trong phạm vi quản lý | Trong phạm vi quản lý | Không | Không |
| Quét Thẻ Trả lời QR (`qr-cards`) | **Có** | **Có** | **Bị chặn (403 `VIP_REQUIRED`)** | Không | Không |
| Bảng Tương tác Thông minh | Toàn quyền | Tạo/điều hành bảng | Tạo/điều hành bảng | Tham gia theo quyền bảng | Không |
| Gửi Thông báo Đẩy & Quản lý CSDL thông báo (`send-push-notification`, `/api/notifications?scope=admin_db`) | Toàn hệ thống / Cá nhân bất kỳ (`targetType='user'`) / Xóa nhiều bản ghi trong Hộp thư & bảng `push_notifications` | Lớp/Đơn vị được phép & từng học sinh thuộc phạm vi phụ trách (chặn gửi trực tiếp tới GV/Admin hoặc lớp khác; không xem/xóa được CSDL) | Lớp/Đơn vị được phép & từng học sinh thuộc phạm vi phụ trách (chặn gửi trực tiếp tới GV/Admin hoặc lớp khác; không xem/xóa được CSDL) | Chỉ nhận (kể cả tin riêng `target_type='user'`) & đánh dấu đã đọc | Không |
| Phát hành & Cập nhật Metadata APK OTA | Toàn quyền | Chỉ đọc/tải | Chỉ đọc/tải | Chỉ đọc/tải | Không |

---

## 4. CHIẾN LƯỢC KIỂM THỬ VÀ ĐẢM BẢO CHẤT LƯỢNG

Kho mã nguồn sở hữu **126 bộ test tự động** trong thư mục `/tests/` kết hợp với bộ công cụ kiểm tra nhanh trong `package.json` và **37 GitHub Actions Workflows**.

### 4.1. Tháp Kiểm thử (Testing Pyramid)

| Tầng kiểm thử | Công cụ / Thư viện | Phạm vi kiểm chứng chính trong `/tests/` |
|---|---|---|
| **Static Check & Build Gate** | `tsc --noEmit`, `node --check`, `esbuild`, `vite build` | Kiểm tra toàn bộ type TypeScript (`npm run lint`), cú pháp module JS cốt lõi, đóng gói bundle sản phẩm và `prebuild` (`mathtype-preview-check.mjs`, `cloudflare-exam-check.mjs`). |
| **Unit Tests** | Node built-in test runner (`node --import tsx --test`) | Lõi chấm điểm `exam-grading-core`, thuật toán làm tròn, selector ma trận NB/TH/VD, `exam-time-authority`, bộ đọc Word OMML & MathType MTEF v5, `scientific-formula-engine`, hướng thẻ QR (`qr-card-orientation`), chính sách xóa đề/kết quả, cấu hình nhắc lịch push (`exam-push-config`). |
| **Database Integration Tests** | **`@electric-sql/pglite`** (PostgreSQL chạy in-memory trong Node!) | Kiểm thử thực tế các câu lệnh SQL phức tạp trên PostgreSQL: `claimSchoolResultAtStart`, `claimContestStart`, Stored Functions `delete_student_cascade` / `delete_teacher_cascade` / `delete_user_cascade`, ràng buộc RLS bảng Cuộc thi, `qr_answer_*`, đồng bộ cạnh tranh (race condition) nhiều kết nối song song. |
| **End-to-End (E2E) & Security Regression** | **Playwright (`1.56.1`)** + Mock/Staging Neon | Mô phỏng đầy đủ hành vi trình duyệt thật: đăng nhập, thi trực tuyến, vi phạm fullscreen, tự nộp khi hết giờ, kiểm thử bảo mật phát hành (`staging-security-e2e.yml`, `security-release-audit.yml`), bảng tương tác, công thức toán hiển thị. |

### 4.2. Các Lệnh Kiểm định Phát hành Chuẩn (Release Gates trong `package.json`)
- `npm run lint`: Chạy kiểm tra kiểu TypeScript (`tsc --noEmit`).
- `npm run build`: Tự động chạy `prebuild` (kiểm tra MathType + Cloudflare Exam safety) → `vite build` → đóng gói `dist/server.cjs`.
- `npm run check:exam-release`: Kiểm định toàn vẹn luồng thi & pool câu hỏi trước khi phát hành thay đổi liên quan đến thi cử.
- `npm run test:word-import-release`: Kiểm định quy trình nhập Word OMML/MathType.
- `npm run release:interactive-board:check`: Kiểm định bảo mật + build Worker & UI Bảng tương tác.
- `npm run release:qr-cards:check`: Kiểm định module quét QR Worker + logic hướng thẻ + test API QR.

### 4.3. Tổng hợp 37 GitHub Actions Workflows (`.github/workflows/`)
Được phân thành 5 nhóm chức năng kiểm soát vòng đời CI/CD:
1. **Kiểm tra An toàn & Bảo mật Phát hành (Security Gates)**: `security-release-audit.yml`, `security-audit-snapshot.yml`, `staging-security-e2e.yml`, `preview-neon-smoke.yml`.
2. **Kiểm tra Hồi quy Thi cử & Chấm điểm (Exam Integrity P0)**: `exam-critical-integrity.yml`, `exam-active-session-recovery.yml`, `exam-attempt-counts.yml`, `exam-question-pool-integrity.yml`, `student-exam-auto-submit-guard.yml`, `student-exam-start-attempt-limit.yml`, `contest-mode-check.yml`, `exam-results-delete-checks.yml`, `result-answer-sheet.yml`, `result-violation-display.yml`, `student-result-history.yml`.
3. **Kiểm tra Học liệu, Công thức, Word & Tương tác (P1)**: `formula-check.yml`, `scientific-formula-browser.yml`, `mathtype-export-qualification.yml`, `question-bank-word-download.yml`, `question-lesson-load-race.yml`, `interactive-board.yml`, `qr-answer-cards.yml`, `lucky-wheel.yml`, `document-links.yml`, `html-tag-regression.yml`.
4. **Kiểm tra Quản trị, Phân quyền & UI (P2)**: `admin-teacher-first-ordering.yml`, `role-scoped-identity.yml`, `user-delete-cascade.yml`, `exam-config-sorting.yml`, `exam-created-at-vn.yml`, `header-branding.yml`, `help-center-roles.yml`.
5. **Tác vụ Hạ tầng, Sao lưu, Cron & Đóng gói Mobile (Ops)**: `Sao_luu_CSDL_HOHUUTHE.yml`, `neon-clone-database.yml`, `neon-full-restore.yml`, `build_android_capacitor_apk.yml`, `exam_push_reminders_cron.yml`.

# HỒ SƠ KỸ THUẬT VÀ VẬN HÀNH TOÀN DIỆN DỰ ÁN
# HỆ THỐNG KIỂM TRA TRỰC TUYẾN PRO (KTTT)

---

## 1. KIỂM SOÁT TÀI LIỆU (DOCUMENT CONTROL)

| Thuộc tính | Giá trị chuẩn |
|---|---|
| **Tên dự án** | Hệ thống Kiểm tra Trực tuyến Pro (`online-exam-system` / `kiemtratructuyenpro`) |
| **Mã định danh ứng dụng** | Web/Pages: `kiemtratructuyenpro` — Android Package: `vn.edu.kiemtratructuyen.android` |
| **Tên miền mặc định** | `https://testpro.id.vn` |
| **Tác giả / Chủ sở hữu ban đầu** | Hồ Hữu Thế (`0935 078 895` — tài khoản seed quản trị viên mặc định `adminhht`) |
| **Phiên bản hồ sơ** | `v1.0.40-FACE-DISCRIMINATION-HARDENING` (Tăng cường khả năng phân biệt khuôn mặt khi đăng ký, xử lý triệt để báo trùng nhầm giữa hai người khác nhau 100%: hiệu chỉnh ngưỡng L2/cosine/trung vị/biên mẫu xa nhất lên `0.34 / 0.33 / 0.945 / +0.04`, nạp lười `faceLandmark68Net` 349 KB bản đầy đủ riêng cho đăng ký để căn chỉnh `alignDlib()` sắc nét hơn mà không tăng dung lượng tải khi đăng nhập, bổ sung bộ lọc góc nghiêng đầu `roll` & độ nét tối thiểu khi lấy mẫu đăng ký, và ghi log kiểm toán zero-PII kèm `cos`/`md`) |
| **Ngôn ngữ hồ sơ** | Tiếng Việt (100% thuật ngữ chuyên ngành chuẩn hóa kèm định danh kỹ thuật gốc) |
| **Tiêu chuẩn tham chiếu** | ISO/IEC/IEEE 29148 (SRS), arc42 (Architecture), C4 Model (System Context/Container/Component), OWASP ASVS (Security), ITIL v4 (Operations & Incident Runbook) |
| **Mục đích sử dụng** | Lưu trữ dài hạn, tra cứu kiến trúc & cơ sở dữ liệu, xử lý sự cố Production (Runbook), và bàn giao trọn vẹn cho đội ngũ phát triển/vận hành kế nhiệm |

> **QUY TẮC BẮT BUỘC KHI PHÁT TRIỂN DỰ ÁN (Tài liệu Sống — `AGENTS.md` Mục 31):**  
> Từ mốc này trở đi, **mọi hoạt động sửa chữa lỗi, cập nhật hoặc bổ sung tính năng/CSDL/API/bảo mật/vận hành** cho dự án đều **BẮT BUỘC** phải tự động cập nhật đồng bộ vào các tập hồ sơ liên quan dưới đây và ghi nhận ngay vào [`CHANGELOG_HO_SO.md`](./CHANGELOG_HO_SO.md) trước khi kết thúc phiên làm việc. Chỉ ghi thông số đã kiểm chứng từ code/SQL thực tế và **tuyệt đối không** ghi giá trị secret/token vào tài liệu.

---

## 2. CẤU TRÚC BỘ HỒ SƠ VÀ BẢN ĐỒ TRA CỨU NHANH

Bộ hồ sơ được tổ chức thành **6 tập chuyên sâu** cùng **1 nhật ký thay đổi bắt buộc** đặt tại thư mục `/docs/ho-so-du-an/`. Mỗi tập giải quyết một tầng kiến trúc/vận hành riêng biệt và liên kết chéo với nhau:

| STT | Tên tài liệu | Phạm vi nội dung chính | Đối tượng đọc khuyến nghị |
|---|---|---|---|
| **Tập 00** | [`00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`](./00_TONG_QUAN_VA_MUC_LUC_HO_SO.md) | Kiểm soát tài liệu, tóm tắt điều hành, vai trò người dùng, stack công nghệ, bản đồ cấu trúc mã nguồn | Giám đốc dự án, Tech Lead, Nhân sự mới |
| **Tập 01** | [`01_KIEN_TRUC_HE_THONG_VA_DA_TENANT.md`](./01_KIEN_TRUC_HE_THONG_VA_DA_TENANT.md) | Kiến trúc C4, Dual-Runtime (Cloudflare Pages Edge vs Express Node `server.ts`), Neon D1 Shim, Multi-Tenancy cách ly tuyệt đối, Cloudflare Worker + Durable Object, Cloudflare R2, PWA & Android Capacitor Native | Solution Architect, Backend/Infra/Mobile Engineer |
| **Tập 02** | [`02_THIET_KE_CO_SO_DU_LIEU_CHI_TIET.md`](./02_THIET_KE_CO_SO_DU_LIEU_CHI_TIET.md) | Sơ đồ ERD toàn hệ thống, Từ điển Dữ liệu (Data Dictionary) của toàn bộ **30 bảng PostgreSQL** & Durable Object Storage (`BoardRoom`), 78 tên Indexes, 3 PL/pgSQL Cascade Delete Functions, 11 SQL Migrations, Bảo mật RLS | DBA, Backend Engineer, Data/Audit Engineer |
| **Tập 03** | [`03_DANH_MUC_API_VA_LUONG_NGHIEP_VU.md`](./03_DANH_MUC_API_VA_LUONG_NGHIEP_VU.md) | Danh mục 65+ REST/WebSocket API Endpoints (phân rõ Edge-only vs Dual-Runtime vs Express-only), Luồng thi 2 pha (`PRESTART → ACTIVE → HEARTBEAT/SAVE → GRADE`), Thuật toán chấm điểm deterministic, Chế độ Cuộc thi, AI Gemini Multi-key, Push Web + FCM + Cron nhắc lịch, Thẻ QR, Word OMML/MathType, Bảng tương tác | Frontend/Backend Engineer, QA Engineer |
| **Tập 04** | [`04_BAO_MAT_TOAN_VEN_VA_KIEM_THU.md`](./04_BAO_MAT_TOAN_VEN_VA_KIEM_THU.md) | Mô hình đe dọa STRIDE, Ma trận phân quyền RBAC/Ownership/VIP, PBKDF2-HMAC-SHA256, JWT `accountProof`, Rate Limiting, Chống SSRF/XSS/Prompt Injection, Tháp kiểm thử (126 test files + Playwright + 37 CI Workflows) | Security Engineer, QA/Automation Lead |
| **Tập 05** | [`05_VAN_HANH_TRIEN_KHAI_VA_XU_LY_SU_CO.md`](./05_VAN_HANH_TRIEN_KHAI_VA_XU_LY_SU_CO.md) | Danh mục Biến môi trường & Secrets, Quy trình Deploy (Pages/Worker/Neon/APK OTA), Backup & Disaster Recovery (`pg_dump`/`pg_restore`), **12 Playbook Xử lý Sự cố P0/P1/P2**, Checklist bàn giao | DevOps / SRE, On-call Support Engineer |
| **Nhật ký** | [`CHANGELOG_HO_SO.md`](./CHANGELOG_HO_SO.md) | Nhật ký thay đổi chuẩn hóa & ma trận tự động ánh xạ mọi đợt sửa lỗi, cập nhật hoặc bổ sung dự án vào hồ sơ (tuân thủ `AGENTS.md` Mục 31) | Toàn bộ đội ngũ phát triển & AI Agent |

> **Lưu ý kế thừa tài liệu chuyên đề hiện có trong `/docs/`:** Bộ hồ sơ này tổng hợp và nâng cấp toàn diện từ 5 tài liệu kỹ thuật đặc thù trước đây trong thư mục `/docs/`:
> - `/docs/FORMULA_SYNC_REVIEW_20261022.md` (Đồng bộ công thức khoa học)
> - `/docs/INTERACTIVE_BOARD_PRODUCTION.md` (Triển khai Production Bảng tương tác thông minh)
> - `/docs/MATHTYPE_EXPORT_QUALIFICATION.md` (Thẩm định xuất file Word MathType)
> - `/docs/WORD_IMPORT_QUESTIONS_ONLY_20261023.md` (Nhập Word chỉ câu hỏi)
> - `/docs/WORD_OMML_IMPORT_ACCEPTANCE_20261023.md` (Nghiệm thu nhập công thức Word OMML)

---

## 3. TÓM TẮT ĐIỀU HÀNH (EXECUTIVE SUMMARY)

**Hệ thống Kiểm tra Trực tuyến Pro (KTTT)** là nền tảng giáo dục và khảo thí trực tuyến đa đơn vị (Multi-Tenant) quy mô production, phục vụ đồng thời nhiều trường học/đơn vị trên cùng một mã nguồn nhưng **cách ly cơ sở dữ liệu PostgreSQL (Neon) ở mức tuyệt đối theo từng tenant**.

### 3.1. Các năng lực nghiệp vụ cốt lõi
1. **Quản trị người dùng, lớp học và phân quyền đa tầng**: Hỗ trợ Quản trị viên (`admin`), Giáo viên thường & Giáo viên VIP (`teacher` / `is_vip = 1`), Học sinh (`user`/`student`) và phân công lớp giảng dạy (`teacher_classes`). Có Stored Procedure PostgreSQL `delete_*_cascade` xóa dây chuyền toàn vẹn kèm khóa bảng và kiểm tra dữ liệu mồ côi.
2. **Ngân hàng câu hỏi & Xử lý tài liệu khoa học chuẩn Word**: Hỗ trợ 4 định dạng câu hỏi (`4-1` Trắc nghiệm 4 chọn 1, `TF4` Đúng/Sai 4 ý, `SQ` Trả lời ngắn, `TL` Tự luận); tích hợp bộ phân tích **Word `.docx` hai tầng** (OMML và MathType binary MTEF v5) có cơ chế xác minh công thức bắt buộc và sinh ID bất biến theo SHA-256 chống ghi trùng/mất công thức; đồng thời xuất đề/ngân hàng câu hỏi ra `.docx` giữ nguyên công thức OMML/MathType editable, PDF và Excel.
3. **Động cơ tổ chức thi & Chấm điểm Server-Authoritative**: Chu trình **2 pha chống gian lận và chống mất lượt** (`PRESTART → ACTIVE`), đóng băng snapshot đề & đáp án trên server (`_exam_grade_sessions`), giữ chỗ lượt thi nguyên tử trên PostgreSQL (`claimSchoolResultAtStart` / `claimContestStart`), heartbeat 90 giây, lưu nháp tự động có khóa tab (`writerId`, lease 15 giây), giám sát vi phạm màn hình toàn cục và tính điểm hoàn toàn phía máy chủ.
4. **Chế độ Cuộc thi Trực tuyến Công khai (`Contest Mode`)**: Chế độ hoạt động độc lập cho kỳ thi mở ngoài trường học (`application_mode = 'contest'`), thí sinh tự đăng ký với thông tin PII mã hóa/băm SHA-256, xác thực bằng `contestTicket`, bảng dữ liệu được khóa `Row-Level Security (RLS)`.
5. **Chấm Tự luận AI (Gemini Proxy)**: Tích hợp Google Gemini (`@google/genai`) chạy qua proxy phía máy chủ, hỗ trợ xoay vòng nhiều API Key dự phòng khi hết quota, lọc Prompt Injection từ bài làm học sinh và cho phép giáo viên xem/hiệu chỉnh điểm.
6. **Hệ sinh thái Tương tác Lớp học**:
   - **Bảng Tương tác Thông minh Realtime**: Đồng bộ đa người dùng qua **Cloudflare Worker + Durable Object (`BoardRoom`)** dùng WebSocket có xác thực HMAC JWT, kiểm soát quyền vẽ/chặn học sinh, ảnh nền R2 và lưu trữ metadata trên Neon.
   - **Quét Thẻ Trả lời QR (A/B/C/D)**: Cho phép giáo viên VIP in thẻ QR định danh ẩn danh cho lớp, dùng camera + Web Worker (`qr-scan-worker.js` + `jsQR`) quét đồng loạt cả lớp theo từng câu hỏi và đồng bộ điểm trực tiếp vào bảng `results`.
   - **Vòng quay may mắn (`Lucky Wheel`) & Quản lý liên kết tài liệu (`quan_ly_tai_lieu`)**.
7. **Hệ thống Thông báo Đẩy Đa kênh & Ứng dụng Android Native (Capacitor)**:
   - Gửi thông báo tức thời qua **Web Push (VAPID RFC 8291/8292)** cho PWA Web/iOS/Desktop và **Firebase Cloud Messaging (FCM HTTP v1)** cho ứng dụng Android Native.
   - **Nhắc lịch thi tự động theo khung giờ** (`push_exam_reminder_logs` + GitHub Actions Cron mỗi 10 phút) gửi nhắc nhở có mục tiêu đến học sinh chưa hoàn thành bài thi, đồng bộ Hộp thư đến trong ứng dụng và chuông thông báo hệ thống.
   - **Ứng dụng Android APK (`vn.edu.kiemtratructuyen.android`)**: Tự động kiểm tra bản cập nhật qua API xác minh SHA-256, tải và cài đặt APK trong ứng dụng (`CapNhatApkPlugin`), phát chuông/kênh thông báo ưu tiên cao (`ThongBaoAmThanhPlugin`), JobService dự phòng nền (`KiemTraThongBaoJobService`), và hộp thoại tắt Tối ưu hóa pin (Doze) trực tiếp từ hệ điều hành Android.

---

## 4. CÁC TÁC NHÂN VÀ BẤT BIẾN NGHIỆP VỤ (P0)

### 4.1. Phân loại tác nhân hệ thống
| Tác nhân | Định danh kỹ thuật (`role` / `target_audience`) | Phạm vi quyền hạn chính |
|---|---|---|
| **Quản trị viên (`admin`)** | `accounts.role = 'admin'` | Toàn quyền cấu hình hệ thống (`app_settings`), quản lý người dùng/tài khoản, gia hạn hàng loạt, phân công giáo viên, quản lý mọi đề/kết quả, phát hành bản cập nhật Android APK, gửi thông báo toàn hệ thống, cấu hình banner & chế độ `school`/`contest`. |
| **Giáo viên (`teacher`)** | `accounts.role = 'teacher'` (hoặc `target_audience = 'Giáo viên'`) | Tạo/quản lý ngân hàng câu hỏi & đề thi của bản thân, xem/chấm/xuất kết quả các đề của mình hoặc lớp được phân công (`teacher_classes`), gửi thông báo đến lớp phụ trách, quản lý tài liệu & bảng tương tác do mình tạo. |
| **Giáo viên VIP** | `users.is_vip = 1` + role `teacher` | Ngoài quyền Giáo viên, được mở khóa tính năng **Quét thẻ trả lời QR (`qr-cards`)** (Admin luôn mặc định sử dụng được). |
| **Học sinh (`student`/`user`)** | `accounts.role = 'user'` / `target_audience = 'Học sinh'` | Xem đề thi mở theo lớp/đơn vị, thi trực tuyến theo lượt cho phép, xem lịch sử bài làm & bảng xếp hạng (theo chính sách đề), xem tài liệu được cấp quyền, tham gia Bảng tương tác, nhận/đọc thông báo đẩy. |
| **Thí sinh Cuộc thi (`contest`)** | Đăng ký công khai qua `/api/contest/register` (không cần `accounts`) | Chỉ xem danh sách và dự thi các đề `Cuộc thi trực tuyến` có `contest_status = 'published'`, bị ẩn đáp án chi tiết khi thi. |
| **Hệ thống tự động (Cron)** | Xác thực bằng `Authorization: Bearer <PUSH_CRON_SECRET>` | Thực thi định kỳ gửi thông báo nhắc thi cho tất cả tenant cấu hình lịch nhắc. |

### 4.2. Các bất biến nghiệp vụ bắt buộc bảo toàn (theo `AGENTS.md`)
1. **Server-Authoritative Scoring**: Điểm cuối cùng chỉ được tính ở server dựa trên snapshot câu hỏi/đáp án đã khóa (`_exam_grade_sessions`), tuyệt đối không tin điểm số gửi từ client.
2. **Server-Authoritative Timing**: Thời điểm bắt đầu (`started_at`) và hạn chót (`deadline_at`) do server ghi nhận; client chỉ hiển thị đếm ngược.
3. **Strict Question Pool Matrix**: Tuyệt đối không lấy câu hỏi mức độ khác (VD/TH/NB) bù vào khi ngân hàng câu hỏi thiếu so với ma trận cấu hình đề; nếu thiếu phải báo lỗi rõ ràng.
4. **Attempt Integrity**: Lượt thi được tính ngay tại thời điểm bấm **Bắt đầu làm bài** (`/api/exam/start`), không phục hồi phiên cũ sau khi đã rời/hết hạn (`resume.ts` và `recover.ts` đã chủ đích trả HTTP `410 Gone`).
5. **Tenant Isolation**: Không bao giờ tin header `X-Tenant-Slug` hay query string từ client để chọn kết nối CSDL; chỉ dựa vào `Host` / URL path prefix đã đối chiếu với bản đồ tenant phía server (`exactOnly: true`).

---

## 5. MA TRẬN STACK CÔNG NGHỆ (TECHNOLOGY STACK)

Dữ liệu kiểm chứng trực tiếp từ `package.json`, `wrangler.toml`, `wrangler.board.toml` và `capacitor.config.json`:

| Tầng công nghệ | Thành phần / Thư viện | Phiên bản / Cấu hình thực tế | Vai trò trong hệ thống |
|---|---|---|---|
| **Frontend Build & UI** | Vite + React + Tailwind CSS | `vite@^6.2.0`, `react@^19.0.0`, `tailwindcss@^4.1.14`, `lucide-react@^0.546.0`, `motion@^12.23.24` | Đóng gói SPA (`dist/`), giao diện hiện đại, điều phối bởi lõi modular Vanilla ES (`src/main.js`) kết hợp các module TypeScript/JS |
| **Toán & Khoa học** | KaTeX + Custom Formula Engine | `katex@^0.19.0`, `src/scientific-formula-engine.ts` | Render công thức Toán/Lý/Hóa/Sinh (`$...$`, `$$...$$`, `\ce{...}`, `\pu{...}`), bảo vệ token công thức khi parse |
| **Xử lý Word / PDF / Excel** | `docx`, `jszip`, `@xmldom/xmldom`, `xlsx`, `jspdf`, `html2canvas-pro` | `docx@^9.8.1`, `jszip@^3.10.2`, `xlsx@^0.18.5`, `jspdf@^4.2.1` | Đọc OMML & MathType MTEF v5 từ `.docx`, xuất đề/ngân hàng ra `.docx`/`.pdf`/`.xlsx` |
| **Quét QR & Camera** | `jsqr`, `qrcode`, Web Worker | `jsqr@^1.4.0`, `qrcode@^1.5.4`, `src/qr-scan-worker.js` | Tạo mã QR tải APK/thẻ trả lời, giải mã hàng loạt thẻ A/B/C/D trong Worker riêng không lag UI |
| **Backend Production (Edge)** | Cloudflare Pages Functions | `compatibility_date = "2024-09-23"`, `nodejs_compat` | Phục vụ toàn bộ `/api/*` và `/<slug>/api/*` ở edge, routing đa tenant |
| **Backend Realtime (Edge)** | Cloudflare Worker + Durable Object | `kiemtratructuyen-board-realtime`, `BoardRoom` (SQLite DO) | Duy trì phòng WebSocket cho Bảng tương tác thông minh |
| **Backend Local / Node** | Node.js + Express + `tsx` + `esbuild` | `express@^4.21.2`, `express-rate-limit@^8.7.0`, `tsx@^4.21.0` | Chạy `server.ts` tại cổng `3000` (local dev & đóng gói `dist/server.cjs`) |
| **Cơ sở dữ liệu** | Neon Serverless PostgreSQL | `@neondatabase/serverless@^1.2.0` + `neon-adapter.ts` | Lưu trữ quan hệ chuẩn PostgreSQL qua HTTPS/WebSocket driver |
| **Lưu trữ đối tượng** | Cloudflare R2 (S3 Compatible) | `@aws-sdk/client-s3@^3.1072.0` | Lưu ảnh câu hỏi, ảnh bài làm tự luận, banner hệ thống, ảnh nền bảng tương tác |
| **Trí tuệ nhân tạo (AI)** | Google Gemini API | `@google/genai@^1.29.0` (qua `/api/ai/generate`) | Chấm điểm và nhận xét bài làm tự luận học sinh phía server |
| **Mobile Native & PWA** | Capacitor 7 + Android SDK + Service Worker | `@capacitor/core@^7.4.0`, `@capacitor/android@^7.4.0`, `@capacitor/push-notifications@^7.0.0`, `public/sw.js` (v5) | Đóng gói APK Android (`vn.edu.kiemtratructuyen.android`), FCM HTTP v1, Web Push VAPID, OTA update |
| **Kiểm thử & Chất lượng** | Node `--test`, Playwright, TypeScript, ESLint, PGlite | `typescript~5.8.2`, `playwright@1.56.1`, `@electric-sql/pglite@0.5.11` | 126 file test tự động + 37 GitHub Actions workflows kiểm soát chất lượng trước deploy |

---

## 6. BẢN ĐỒ CẤU TRÚC MÃ NGUỒN (REPOSITORY TOPOLOGY)

```text
/app/applet/
├── index.html                  # Điểm vào SPA HTML, tải MathJax/KaTeX/font và src/main.js
├── server.ts                   # Backend Node/Express hợp nhất (5.602 dòng), chạy dev & dist/server.cjs
├── wrangler.toml               # Cấu hình deploy Cloudflare Pages & Service Binding BOARD_REALTIME
├── wrangler.board.toml         # Cấu hình deploy Cloudflare Worker & Durable Object BoardRoom
├── capacitor.config.json       # Cấu hình đóng gói Android APK (appId, allowNavigation, PushNotifications)
├── database-schema.sql         # DDL chuẩn khởi tạo toàn bộ hệ thống bảng Neon + seed tài khoản adminhht
├── create_all_indexes.sql      # Bộ chỉ mục tổng hợp tối ưu hiệu năng truy vấn
├── public/
│   ├── sw.js                   # Service Worker v5 (Web Push, App Badge IndexedDB, Cold-start click, Network-first)
│   └── manifest.json / icons   # Tài nguyên PWA cài đặt ứng dụng
├── src/                        # 115+ module Frontend + logic dùng chung (isomorphic với backend)
│   ├── main.js                 # Bộ điều phối giao diện trung tâm của toàn bộ ứng dụng
│   ├── exam-grading-core.js    # Lõi chấm điểm & làm tròn dùng chung giữa Client (Immediate Feedback) và Server
│   ├── exam-time-authority.js  # Lõi tính toán cửa sổ thời gian & deadline thi chuẩn server
│   ├── exam-question-selector.ts # Thuật toán bốc câu hỏi ngẫu nhiên chuẩn theo ma trận NB/TH/VD
│   ├── scientific-formula-*    # Hệ thống tokenize, parse và render công thức Toán/Lý/Hóa/Sinh
│   ├── word-omml-reader.js / word-mathtype-reader.js / word-mtef-v5-reader.js / word-mathtype-export/
│   ├── push-notifications-ui.js / android-apk-ui.js / utils/androidNativeBridge.ts
│   ├── interactive-board-ui.js / qr-answer-cards-ui.js / lucky-wheel-ui.js / document-links-ui.js
│   └── tenant-host-map.ts      # Bộ phân giải Multi-tenant từ Host/Path -> DB binding
├── functions/                  # Backend Production chạy trên Cloudflare Pages Functions
│   ├── _middleware.ts          # Middleware định tuyến tenant slug & CORS/Cache-Control
│   ├── _lib/                   # Thư viện dùng chung edge: pushSchema, pushDispatch, webPushEdge, fcmEdge, androidApkSchema
│   └── api/                    # Toàn bộ endpoint API phân theo domain (exam/, board/, contest/, accounts/, users/, results/, questions/, ai/, auth/)
├── workers/
│   └── interactive-board-worker.js # Cloudflare Worker + Durable Object BoardRoom (SQLite-backed WebSocket state)
├── migrations/                 # 11 file SQL nâng cấp schema an toàn theo dòng thời gian (20261026 -> 20261117)
├── scripts/                    # 15+ script tiện ích: cấu hình Android Java/Manifest, backup/restore Neon, audit bảo mật, kiểm tra phát hành
├── tests/                      # 126 file test Unit, Integration (PGlite/SQL), E2E (Playwright) + fixtures/ & helpers/
├── .github/workflows/          # 37 quy trình GitHub Actions tự động test, audit, backup Neon, build APK, push cron
└── docs/                       # Tài liệu kỹ thuật chuyên đề & Bộ hồ sơ dự án chuẩn quốc tế (/docs/ho-so-du-an/)
```

# TẬP 02: THIẾT KẾ CƠ SỞ DỮ LIỆU CHI TIẾT (DATABASE SPECIFICATION)

> **Hệ quản trị:** Neon Serverless PostgreSQL (PostgreSQL 16/17/18 compatible)  
> **Cơ chế truy cập:** Qua shim D1-compatible `neon-adapter.ts` + HTTP/Pool `@neondatabase/serverless`.  
> **Nguồn sự thật đối chiếu:** `/database-schema.sql`, `/create_all_indexes.sql`, 11 file trong `/migrations/`, `server.ts` và các module schema trong `/functions/_lib/*`, `/functions/api/board/schema.ts`, `/functions/api/qr-cards.ts`.

---

## 1. SƠ ĐỒ QUAN HỆ THỰC THỂ TỔNG THỂ (ERD)

> **Lưu ý thiết kế quan trọng:** Để tương thích lịch sử di chuyển từ Cloudflare D1 sang PostgreSQL, hầu hết các bảng cốt lõi (`accounts`, `questions`, `exam_configs`, `results`, v.v.) sử dụng liên kết logic bằng `id` dạng `TEXT` thay vì khóa ngoại `FOREIGN KEY` cứng (trừ `contest_attempts` và `qr_answer_*` có ràng buộc chặt hơn), và toàn vẹn tham chiếu khi xóa người dùng được bảo đảm bằng **3 Stored Function PL/pgSQL khóa bảng và kiểm toán dữ liệu mồ côi**.

```mermaid
erDiagram
    users ||--o{ accounts : "user_id -> id"
    users ||--o{ teacher_classes : "teacher_id -> id"
    users ||--o{ questions : "creator_id -> id"
    users ||--o{ exam_configs : "creator_id -> id"
    users ||--o{ results : "user_id -> id"
    users ||--o{ push_subscriptions : "user_id -> id"
    users ||--o{ push_notification_reads : "user_id -> id"
    users ||--o| qr_answer_cards : "user_id -> id"

    exam_configs ||--o{ results : "exam_id -> id"
    exam_configs ||--o{ _exam_grade_sessions : "exam_id -> id"
    exam_configs ||--o{ _submitted_exam_tokens : "exam_id -> id"
    exam_configs ||--o{ push_exam_reminder_logs : "exam_id -> id"
    exam_configs ||--o{ qr_answer_sessions : "exam_id -> id"

    _exam_grade_sessions ||--o| _exam_answer_drafts : "session_id"
    _exam_grade_sessions ||--o| _exam_abandoned_attempts : "session_id"
    _exam_grade_sessions ||--o{ _exam_violation_events : "session_id"

    contest_participants ||--o{ contest_attempts : "ma_nguoi_du_thi"
    contest_participants ||--o{ _contest_start_claims : "participant_id"
    contest_participants ||--o{ results : "ma_nguoi_du_thi"

    push_notifications ||--o{ push_notification_reads : "notification_id -> id"

    interactive_boards ||--o{ interactive_board_pages : "board_id -> id"
    interactive_boards ||--o{ interactive_board_blocks : "board_id -> id"

    qr_answer_sessions ||--o{ qr_answer_responses : "session_id -> id"
    qr_answer_sessions ||--o{ qr_answer_result_links : "session_id -> id"
    results ||--o| qr_answer_result_links : "result_id -> id"
```

---

## 2. TỪ ĐIỂN DỮ LIỆU ĐẦY ĐỦ (COMPLETE DATA DICTIONARY)

Hệ thống gồm **30 bảng PostgreSQL chính thức** chia thành 7 phân hệ nghiệp vụ (ngoài ra có bảng tạm `accounts_clean` chỉ dùng nội bộ trong quá trình dọn schema cũ tại `/api/accounts/clean-schema`), cộng thêm **1 không gian lưu trữ Key-Value trên nền SQLite của Durable Object `BoardRoom`**.

### 2.1. Phân hệ Người dùng, Tài khoản, Phân công & Bảo mật Tầng Truy cập (5 bảng)

#### Bảng 1: `users` — Hồ sơ người dùng (Giáo viên, Học sinh, Quản trị viên)
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả nghiệp vụ |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | Mã định danh hồ sơ (UUID hoặc `'adminhht'`). |
| `full_name` | `TEXT` | — | Họ và tên hiển thị. |
| `phone_number` | `TEXT` | — | Số điện thoại liên hệ. |
| `gender` | `TEXT` | — | Giới tính. |
| `dob` | `TEXT` | — | Ngày sinh. |
| `address` | `TEXT` | — | Địa chỉ. |
| `donvi` | `TEXT` | — | Đơn vị / Trường học (dùng để lọc phạm vi lớp/đề/bảng). |
| `lop` | `TEXT` | — | Lớp học (bắt buộc cho học sinh khi lọc đề giao theo lớp). |
| `occupation` | `TEXT` | — | Nghề nghiệp / Chức danh. |
| `target_audience` | `TEXT` | `DEFAULT 'Học sinh'` | Phân loại hiển thị: `'Học sinh'`, `'Giáo viên'`, `'Quản trị viên'`. |
| `payment_status` | `TEXT` | `DEFAULT 'Chưa thanh toán'` | Trạng thái thanh toán / gói sử dụng. |
| `payment_method` | `TEXT` | — | Hình thức thanh toán. |
| `is_vip` | `INTEGER` | `DEFAULT 0` | `1` = Giáo viên VIP (được dùng Quét thẻ QR). |
| `is_active` | `INTEGER` | `DEFAULT 1` | `1` = Đang hoạt động, `0` = Bị khóa. |
| `expiry_date` | `TEXT` | — | Ngày hết hạn tài khoản (ISO/YYYY-MM-DD). |
| `created_at` | `TEXT` | — | Thời điểm tạo hồ sơ (ISO UTC). |

#### Bảng 2: `accounts` — Thông tin đăng nhập và quyền thực thi
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả nghiệp vụ |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | ID tài khoản đăng nhập. |
| `user_id` | `TEXT` | — | Tham chiếu logic tới `users.id`. |
| `username` | `TEXT` | `UNIQUE NOT NULL` | Tên đăng nhập duy nhất toàn tenant. |
| `password` | `TEXT` | `NOT NULL` | Mật khẩu băm `pbkdf2:sha256:100000:<saltHex>:<hashHex>`. |
| `role` | `TEXT` | `DEFAULT 'user'` | Quyền chuẩn phía server: `'admin'`, `'teacher'`, `'user'`. **Là nguồn chân lý phân quyền, không lấy từ `users.target_audience`.** |
| `is_active` | `INTEGER` | `DEFAULT 1` | Trạng thái kích hoạt đăng nhập (`1`/`0`). |
| `expiry_date` | `TEXT` | — | Hạn sử dụng tài khoản (kiểm tra mỗi khi đăng nhập và xác thực JWT). |
| `created_at` | `TEXT` | — | Thời điểm tạo tài khoản. |

#### Bảng 3: `teacher_classes` — Phân công Giáo viên phụ trách Lớp / Đơn vị
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả nghiệp vụ |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | Mã phân công. |
| `teacher_id` | `TEXT` | `NOT NULL` | ID giáo viên (`users.id`/`accounts.id`). |
| `teacher_name` | `TEXT` | — | Tên giáo viên (cache hiển thị). |
| `class_name` | `TEXT` | `NOT NULL` | Tên lớp phụ trách. |
| `donvi` | `TEXT` | `NOT NULL` | Tên trường/đơn vị. |
| `role` | `TEXT` | `DEFAULT 'bo_mon'` | Vai trò phụ trách lớp (`'bo_mon'` hoặc `'chu_nhiem'`). |
| `subject` | `TEXT` | `DEFAULT ''` | Tên môn học phụ trách. |
| `created_at` | `TEXT` | — | Thời điểm gán. |
| *Ràng buộc* | `UNIQUE` | `(teacher_id, class_name, donvi)` | Chống gán trùng giáo viên vào cùng lớp/đơn vị. |

#### Bảng 4: `_internal_secrets` — Khóa bí mật nội bộ sinh động theo Tenant
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả nghiệp vụ |
|---|---|---|---|
| `key` | `TEXT` | `PRIMARY KEY` | Khóa cấu hình nội bộ (ví dụ khóa ký JWT khi `env.JWT_SECRET` không set). |
| `value` | `TEXT` | — | Giá trị bí mật. |

#### Bảng 5: `_security_rate_limits` — Bảng Giới hạn Tần suất Chống Tấn công Vét cạn (`src/security-rate-limit.ts`)
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả nghiệp vụ |
|---|---|---|---|
| `scope` | `TEXT` | `PK (scope, key_hash)` | Phạm vi kiểm soát (`auth_login`, `exam_generate`, ...). |
| `key_hash` | `TEXT` | `PK (scope, key_hash)` | `SHA-256(scope \| CF-Connecting-IP \| identity)`. |
| `window_start` | `TEXT` | `NOT NULL` | Mốc bắt đầu cửa sổ đếm (ISO UTC). |
| `count` | `INTEGER` | `NOT NULL DEFAULT 0` | Số lần thử trong cửa sổ hiện tại. |
| `blocked_until` | `TEXT` | — | Mốc thời gian hết khóa tạm thời (ISO UTC). |
| `updated_at` | `TEXT` | `NOT NULL` | Mốc cập nhật gần nhất. |

---

### 2.2. Phân hệ Ngân hàng Câu hỏi, Đề thi & Vòng đời Thi (8 bảng)

#### Bảng 6: `questions` — Ngân hàng câu hỏi đa định dạng
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả nghiệp vụ |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | ID câu hỏi (`wi-<sha256>-<idx>` nếu nhập từ Word xác minh, hoặc UUID). |
| `type` | `TEXT` | — | Loại câu hỏi: `'4-1'` (Trắc nghiệm 4 chọn 1), `'TF4'` (Đúng/Sai 4 ý), `'SQ'` (Trả lời ngắn), `'TL'` (Tự luận). |
| `level` | `TEXT` | — | Mức độ nhận thức: `'NB'` (Nhận biết), `'TH'` (Thông hiểu), `'VD'` (Vận dụng), `'VDC'` (Vận dụng cao). |
| `lesson` | `TEXT` | — | Tên bài học / Chuyên đề. |
| `content` | `TEXT` | — | Nội dung câu hỏi (chứa văn bản, công thức `$...$` / `$$...$$`, tag chuẩn hóa). |
| `options` | `TEXT` | — | JSON chứa phương án `{ A, B, C, D, explanation, ... }`. |
| `answer` | `TEXT` | — | Đáp án chuẩn (`A`..`D` cho `4-1`; chuỗi/JSON T/F 4 ý cho `TF4`; các biến thể đáp án cho `SQ`; hướng dẫn chấm cho `TL`). |
| `image` | `TEXT` | — | URL R2 hoặc Data URI ảnh minh họa câu hỏi. |
| `creator_id` | `TEXT` | — | ID giáo viên/admin sở hữu câu hỏi. |
| `created_at` | `TEXT` | — | Thời điểm tạo. |
| `updated_at` | `TEXT` | — | Thời điểm cập nhật gần nhất. |

#### Bảng 7: `exam_configs` — Cấu hình Ma trận Đề thi & Thiết lập Nâng cao
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả nghiệp vụ |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | ID đề thi. |
| `name` | `TEXT` | — | Tên đề thi. |
| `creator_id` | `TEXT` | — | ID người tạo đề. |
| `time_limit` | `INTEGER` | — | Thời gian làm bài (phút). |
| `count_41`, `count_tf4`, `count_sq`, `count_tl` | `INTEGER` | — | Tổng số câu mỗi dạng. |
| `points_41`, `points_tf4`, `points_sq`, `points_tl` | `REAL` | — | Tổng điểm hoặc điểm đơn vị mỗi phần. |
| `selected_lessons` | `TEXT` | — | JSON Array các tên bài học được chọn lấy câu hỏi. |
| `counts_detail` | `TEXT` | — | JSON chi tiết ma trận NB/TH/VD (`count41NB`, `count41TH`, `count41VD`, ...). |
| `tf4_scoring_mode` | `TEXT` | — | Chế độ chấm Đúng/Sai 4 ý (`standard` bậc Bộ GD&ĐT 0.1-0.25-0.5-1.0 hoặc `custom`). |
| `tf4_points` | `TEXT` | — | JSON trọng số điểm TF4 tùy chỉnh. |
| `access_control` | `TEXT` | — | JSON cấu hình khung giờ/kiểm soát truy cập bổ sung. |
| `push_notification_config` | `TEXT` | — | JSON cấu hình gửi thông báo đẩy riêng cho đề thi (bật/tắt, giờ nhắc hằng ngày, gửi khi tạo, chỉ gửi nếu chưa làm xong). |
| `immediate_feedback` | `INTEGER` | `DEFAULT 1` | `1` = Cho phép xem phản hồi đúng/sai ngay từng câu (tắt tự động ở Contest Mode). |
| `show_score` | `INTEGER` | `DEFAULT 1` | `1` = Hiển thị điểm sau khi nộp bài. |
| `show_details` | `INTEGER` | `DEFAULT 1` | `1` = Hiển thị chi tiết đáp án sau nộp bài (tắt ở Contest Mode). |
| `sq_case_sensitive` | `INTEGER` | `DEFAULT 0` | Chấm SQ phân biệt chữ hoa/thường. |
| `sq_punctuation_sensitive` | `INTEGER` | `DEFAULT 0` | Chấm SQ phân biệt dấu câu/khoảng trắng. |
| `auto_grade_essay` | `INTEGER` | `DEFAULT 0` | `1` = Tự động gọi AI Gemini chấm phần tự luận (`TL`). |
| `chedodethi` | `TEXT` | — | Chế độ đề: `'Đề chung'`, `'Đề giao theo lớp'`, `'Đề có mã bảo mật'`, `'Cuộc thi trực tuyến'`. |
| `mabaomatdethi` | `TEXT` | — | Mật mã truy cập (nếu `chedodethi = 'Đề có mã bảo mật'`, so sánh constant-time ở server, không trả ra API công khai). |
| `target_lop` / `lop` | `TEXT` | — | Danh sách lớp áp dụng. |
| `target_donvi` / `donvi` | `TEXT` | — | Đơn vị áp dụng. |
| `tg_bd` / `tg_kt` | `TEXT` | — | Thời gian mở đề / đóng đề. |
| `ai_prompt` | `TEXT` | — | Prompt rubric chấm tự luận riêng của đề (bị xóa khỏi JWT trả về client). |
| `ai_grading_key` | `TEXT` | — | API Key AI riêng của giáo viên/đề (bảo mật, không lộ ra student). |
| `is_shared_results` | `INTEGER` | `DEFAULT 0` | `1` = Chia sẻ Bảng xếp hạng / kết quả đề thi. |
| `max_attempts` | `INTEGER` | `DEFAULT 0` | Giới hạn số lượt làm bài (`0` = không giới hạn). |
| `max_cheat_warnings` | `INTEGER` | `DEFAULT 5` | Số lần cảnh báo vi phạm toàn màn hình/chuyển tab tối đa trước khi tự thu bài. |
| `tieu_de_bai_thi` | `TEXT` | — | Tiêu đề tùy chỉnh in trên trang đầu đề thi / file Word xuất. |
| `contest_status` | `TEXT` | `NOT NULL DEFAULT 'draft'` | Trạng thái công bố cuộc thi (`'draft'` / `'published'`). |
| `revision` | `INTEGER` | `NOT NULL DEFAULT 1` | Số phiên bản cấu hình đề (tăng khi sửa). |
| `created_at` / `updated_at` | `TEXT` | — | Dấu thời gian tạo & cập nhật. |

#### Bảng 8: `results` — Kết quả bài làm & Giữ chỗ lượt thi (School + Contest)
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả nghiệp vụ |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | ID bản ghi kết quả. |
| `user_id` | `TEXT` | — | ID học sinh đã đăng nhập. |
| `student_name` | `TEXT` | — | Họ tên thí sinh tại thời điểm thi. |
| `student_class` / `lop` | `TEXT` | — | Lớp của thí sinh. |
| `don_vi` | `TEXT` | — | Đơn vị/Trường học. |
| `exam_name` | `TEXT` | — | Tên đề thi snapshot. |
| `exam_id` | `TEXT` | — | ID đề thi. |
| `score` | `REAL` | — | Điểm tổng kết cuối cùng do server chấm. |
| `time_taken` | `INTEGER` | — | Thời gian làm bài (giây). |
| `correct_count` | `INTEGER` | — | Số câu đúng. |
| `total_questions` | `INTEGER` | — | Tổng số câu trong đề. |
| `details` | `TEXT` | — | JSON chi tiết từng câu, câu trả lời học sinh, nhận xét AI, điểm thành phần. |
| `loai_thi_sinh` | `TEXT` | — | Phân loại thí sinh (`'Đã đăng nhập'`, QR, Cuộc thi...). |
| `cheat_warning_count` | `INTEGER` | `DEFAULT 0` | Tổng số sự kiện vi phạm ghi nhận trong phiên thi. |
| `ai_grading_summary` | `TEXT` | — | Tóm tắt đánh giá tự luận từ AI Gemini. |
| `submission_token_hash` | `TEXT` | Unique partial index | SHA-256 hash của `'exam-session:' + sessionId`, đảm bảo idempotent khi nộp bài. |
| `grading_status` | `TEXT` | `DEFAULT 'FINAL'` | Trạng thái bản ghi: `'IN_PROGRESS'` (đang giữ chỗ), `'ABANDONED'` (bị thay thế/hủy), `'FINAL'` (đã chấm xong). |
| `score_finalized_at` | `TEXT` | — | Mốc thời gian chấm điểm hoàn tất. |
| `attempt_no` | `INTEGER` | Unique `(exam_id, user_id, attempt_no)` | Số thứ tự lượt làm bài hợp lệ của học sinh trên đề. |
| `last_seen_at` | `TIMESTAMPTZ` | — | Mốc gia hạn heartbeat (90 giây grace window). |
| `ma_nguoi_du_thi` | `TEXT` | — | Mã thí sinh chế độ Cuộc thi (`contest_participants`). |
| `ma_phien_thi` | `TEXT` | Unique partial index | Mã phiên thi chế độ Cuộc thi (`_exam_grade_sessions.session_id`). |
| `created_at` | `TEXT` | — | Thời điểm tạo bản ghi. |

#### Bảng 9–13: Các bảng bảo vệ toàn vẹn phiên thi (Internal Ephemeral & Ledger Tables)
| Bảng | Khóa chính | Các cột chính | Chức năng chuyên biệt |
|---|---|---|---|
| **9.** `_exam_grade_sessions` | `session_id TEXT PK` | `exam_id`, `teacher_id`, `question_ids` (JSON), `question_snapshot` (JSON đầy đủ đáp án gốc), `exam_config` (JSON), `created_at`, `expires_at`, `started_at`, `deadline_at` | Đóng băng đề & đáp án khi phát đề (`PRESTART`) và chốt thời hạn làm bài (`ACTIVE`) ở server. |
| **10.** `_submitted_exam_tokens` | `token_hash TEXT PK` | `exam_id`, `student_name`, `user_id`, `submitted_at`, `status` (`'processing'`/`'completed'`), `result_id`, `claimed_at` | Sổ cái chống nộp trùng (Anti-Replay) khi submit bài; tự giải phóng lock `processing` bị treo quá 5 phút nếu chưa có `result_id`. |
| **11.** `_exam_answer_drafts` | `session_id TEXT PK` | `answers_json`, `revision`, `saved_at`, `writer_id`, `writer_seen_at` | Lưu nháp bài làm tự động có kiểm soát xung đột đa tab (`writer_id` lease 15s + `revision` tăng đơn điệu). |
| **12.** `_exam_abandoned_attempts` | `session_id TEXT PK` | `exam_id`, `user_id`, `reason`, `abandoned_at` | Đánh dấu phiên đã chủ động từ bỏ để chặn vĩnh viễn mọi thao tác lưu/nộp chậm vào phiên cũ. |
| **13.** `_exam_violation_events` | `event_key TEXT PK` | `session_id`, `event_id`, `reason`, `created_at` | Ghi nhận sự kiện vi phạm màn hình/tab theo `session_id + ':' + event_id` chống đếm trùng. |

---

### 2.3. Phân hệ Chế độ Cuộc thi Trực tuyến (`Contest Mode` — 3 bảng, Bảo mật RLS)

Tất cả bảng thuộc phân hệ này được kích hoạt **Row-Level Security (`ENABLE ROW LEVEL SECURITY`)** và **`REVOKE ALL FROM PUBLIC, anon, authenticated`** (migration `20261115_contest_mode.sql` & `contest-start-claims.ts`) để bảo vệ tuyệt đối dữ liệu cá nhân (PII).

#### Bảng 14: `contest_participants` — Hồ sơ thí sinh dự thi mở (Cột tiếng Việt không dấu)
| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `ma_nguoi_du_thi` | `TEXT` | `PRIMARY KEY` | Mã thí sinh duy nhất. |
| `ho_ten` | `TEXT` | `NOT NULL` | Họ và tên thí sinh. |
| `don_vi` | `TEXT` | `NOT NULL` | Đơn vị / Trường / Cơ quan. |
| `dia_chi_ma_hoa` | `TEXT` | — | Địa chỉ đã mã hóa đối xứng ở tầng ứng dụng. |
| `so_dien_thoai_ma_hoa` | `TEXT` | `NOT NULL` | Số điện thoại mã hóa (bắt buộc). |
| `so_cccd_ma_hoa` | `TEXT` | — | Số CCCD mã hóa (nếu có). |
| `ma_dinh_danh_bam` | `TEXT` | `NOT NULL UNIQUE` | Giá trị băm chuẩn hóa danh tính thí sinh để chống đăng ký trùng lặp. |
| `thoi_diem_dong_y` | `TIMESTAMPTZ` | `NOT NULL` | Thời điểm thí sinh đồng ý điều khoản xử lý dữ liệu. |
| `thoi_diem_tao` / `thoi_diem_cap_nhat` | `TIMESTAMPTZ` | `DEFAULT now()` | Dấu thời gian quản lý vòng đời. |

#### Bảng 15: `contest_attempts` — Lịch sử phiên thi cuộc thi
| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `ma_phien_thi` | `TEXT` | `PRIMARY KEY` | Khớp với `session_id`. |
| `ma_nguoi_du_thi` | `TEXT` | `FK -> contest_participants(ma_nguoi_du_thi)` | Thí sinh dự thi. |
| `ma_de_thi` | `TEXT` | `NOT NULL` | ID đề thi cuộc thi. |
| `trang_thai` | `TEXT` | `CHECK IN ('DANG_LAM','DA_NOP','HUY')` | Partial unique index `uq_contest_attempt_active` đảm bảo tối đa 1 lượt `'DANG_LAM'` mỗi cặp `(ma_nguoi_du_thi, ma_de_thi)`. |
| `ma_ket_qua` | `TEXT` | — | Liên kết tới `results.id`. |
| `thoi_diem_bat_dau` / `thoi_diem_nop` | `TIMESTAMPTZ` | `NOT NULL` / NULL | Mốc bắt đầu và hoàn thành. |

#### Bảng 16: `_contest_start_claims` — Sổ cái cấp lượt thi cuộc thi nguyên tử
| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `session_id` | `TEXT` | `PRIMARY KEY` | ID phiên thi đã kích hoạt thành công. |
| `participant_id` | `TEXT` | `NOT NULL` | Mã thí sinh. |
| `exam_id` | `TEXT` | `NOT NULL` | Mã đề thi. |
| `attempt_no` | `INTEGER` | `NOT NULL` | Thứ tự lượt thi. |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL` | Thời điểm cấp lượt. |
| *Ràng buộc* | `UNIQUE` | `(exam_id, participant_id, attempt_no)` | Khóa chống đua điều kiện (race condition) khi bấm thi đồng thời ở nhiều tab. |

---

### 2.4. Phân hệ Thông báo Đẩy & Nhắc lịch thi (4 bảng)

#### Bảng 17: `push_subscriptions` — Thiết bị đã đăng ký nhận Push (Web Push & Android FCM)
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả nghiệp vụ |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | ID đăng ký thiết bị. |
| `user_id` | `TEXT` | `NOT NULL` | ID chủ sở hữu thiết bị. |
| `account_id` | `TEXT` | — | ID tài khoản đăng nhập tương ứng. |
| `username` / `full_name` | `TEXT` | `DEFAULT ''` | Thông tin người dùng phục vụ lọc hiển thị. |
| `role` | `TEXT` | `DEFAULT 'student'` | Vai trò (`'admin'`, `'teacher'`, `'student'`). |
| `donvi` / `lop` | `TEXT` | `DEFAULT ''` | Đơn vị và lớp để nhắm mục tiêu thông báo chuẩn xác. |
| `endpoint` | `TEXT` | `UNIQUE NOT NULL` | Endpoint trình duyệt (Web Push) hoặc token URI `fcm://<token>` (Android Native). |
| `subscription_json` | `TEXT` | `NOT NULL` | Payload khóa mã hóa `{ endpoint, keys: { p256dh, auth } }` hoặc cấu hình FCM. |
| `user_agent` | `TEXT` | `DEFAULT ''` | Chuỗi thiết bị/trình duyệt/OS. |
| `created_at` / `updated_at` | `TEXT` | `NOT NULL` | Thời điểm đăng ký & cập nhật token mới nhất. |

#### Bảng 18: `push_notifications` — Hộp thư & Nhật ký Thông báo đã phát
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | Mã thông báo. |
| `title` | `TEXT` | `NOT NULL` | Tiêu đề thông báo. |
| `body` | `TEXT` | `NOT NULL` | Nội dung thông báo. |
| `url` | `TEXT` | `DEFAULT '/?open_notifications=1'` | Đường dẫn điều hướng nội bộ an toàn (đã sanitize chỉ cho phép relative path `/...`). |
| `tag` | `TEXT` | `DEFAULT 'system-notif'` | Nhóm gom thông báo (`exam-reminder:<examId>`, `system-notif`...). |
| `sender_id`, `sender_name`, `sender_role` | `TEXT` | `NOT NULL` | Thông tin người gửi hoặc `'Hệ thống nhắc thi tự động'`. |
| `target_type` / `target_value` | `TEXT` | `NOT NULL` / `''` | Phạm vi nhận (`all`, `role`, `class`, `unit`, `user`, `exam_unfinished`...). |
| `sent_count`, `failed_count`, `expired_count` | `INTEGER` | `DEFAULT 0` | Thống kê số thiết bị gửi thành công, lỗi tạm thời, và token hết hạn đã dọn. |
| `created_at` | `TEXT` | `NOT NULL` | Thời điểm gửi. |

#### Bảng 19: `push_notification_reads` — Trạng thái đã đọc theo từng User
| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `notification_id` | `TEXT` | `PK (notification_id, user_id)` | ID thông báo. |
| `user_id` | `TEXT` | `PK (notification_id, user_id)` | ID người dùng đã đọc. |
| `read_at` | `TEXT` | `NOT NULL` | Thời điểm đánh dấu đã đọc. |

#### Bảng 20: `push_exam_reminder_logs` — Nhật ký Nhắc thi tự động chống gửi trùng
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | ID bản ghi log. |
| `exam_id` | `TEXT` | `NOT NULL` | ID đề thi. |
| `slot_key` | `TEXT` | `NOT NULL` | Khóa khung giờ duy nhất theo ngày (ví dụ `2026-12-17@06:30` hoặc `manual:...` hoặc `on_create`). |
| `mode` | `TEXT` | `NOT NULL` | Kiểu kích hoạt (`scheduled`, `on_create`, `manual`). |
| `notification_id` | `TEXT` | `DEFAULT ''` | Liên kết tới bản ghi `push_notifications.id` tương ứng. |
| `target_devices`, `sent_count`, `failed_count`, `skipped_completed_count` | `INTEGER` | `DEFAULT 0` | Số thiết bị mục tiêu, thành công, lỗi và số học sinh đã hoàn thành đề được tự động bỏ qua. |
| `created_at` | `TEXT` | `NOT NULL` | Thời điểm chạy nhắc. |
| *Ràng buộc* | `UNIQUE` | `(exam_id, slot_key)` | Bảo đảm tuyệt đối tính idempotent khi Cron hoặc nhiều worker chạy trùng giờ. |

---

### 2.5. Phân hệ Bảng Tương tác Thông minh (3 bảng PostgreSQL + Durable Object Storage)

| Bảng / Không gian lưu | Cột chính & Ràng buộc | Vai trò |
|---|---|---|
| **21.** `interactive_boards` | `id TEXT PK`, `name`, `description`, `creator_id`, `status CHECK ('draft','open','locked','closed','archived')`, `access_mode CHECK ('public','unit','protected')`, `access_code_hash`, `target_donvi`, `target_lop`, `student_permission CHECK ('view','comment','draw')`, `starts_at TIMESTAMPTZ`, `ends_at TIMESTAMPTZ`, `max_participants DEFAULT 60`, `settings_json`, `revision`, `created_at`, `updated_at` | Lưu cấu hình phòng bảng, phạm vi lớp/đơn vị, mật mã truy cập và quyền thao tác của học sinh. |
| **22.** `interactive_board_pages` | `id TEXT PK`, `board_id`, `page_no`, `title`, `background_type CHECK ('white','grid','lined','dots')`, `background_image_url`, `canvas_width DEFAULT 1600`, `canvas_height DEFAULT 900`, `revision`, `UNIQUE(board_id, page_no)` | Quản lý danh sách trang vẽ và hình nền của từng bảng. |
| **23.** `interactive_board_blocks` | `board_id`, `user_id`, `blocked_by`, `reason`, `created_at`, `updated_at`, `PRIMARY KEY (board_id, user_id)` | Danh sách học sinh bị giáo viên khóa/chặn tương tác trên bảng. |
| *Không gian Edge:* **Durable Object Storage (`BoardRoom`)** | Lưu dạng Key-Value trên nền SQLite (`new_sqlite_classes = ["BoardRoom"]`) với các tiền tố khóa: `obj:<pageId>:<objectId>`, `vote:<pageId>:...`, `count:<pageId>`, `points:<pageId>`, `deletedpage:<pageId>` | Lưu đối tượng vẽ (stroke, text, note, shape, image), bình chọn và đồng bộ WebSocket mà không gây tải ghi lên Neon. |

---

### 2.6. Phân hệ Quét Thẻ Trả lời QR (4 bảng)

| Bảng | Cột chính & Ràng buộc | Vai trò |
|---|---|---|
| **24.** `qr_answer_cards` | `card_token TEXT PK`, `user_id TEXT NOT NULL UNIQUE`, `student_code`, `created_by`, `active INTEGER DEFAULT 1`, `created_at`, `updated_at` | Ánh xạ mã QR vô danh (`card_token`) tới ID học sinh phía server (tối đa 1 thẻ active mỗi học sinh). |
| **25.** `qr_answer_sessions` | `id TEXT PK`, `creator_id`, `exam_id`, `exam_name`, `class_name`, `donvi`, `questions_json`, `question_count`, `points_41`, `status DEFAULT 'open'`, `join_code` (unique partial index), `current_question_index`, `current_question_id`, `collection_state DEFAULT 'collecting'`, `state_revision`, `response_revision`, `created_at`, `finalized_at` | Quản lý phiên quét lớp học theo từng câu đang chiếu. |
| **26.** `qr_answer_responses` | `session_id`, `question_id`, `user_id`, `card_token`, `answer CHECK IN ('A','B','C','D')`, `stable_hits DEFAULT 3`, `updated_at`, `PRIMARY KEY (session_id, question_id, user_id)` | Lưu đáp án đã ổn định sau tối thiểu `stable_hits` khung hình camera khớp hướng thẻ. |
| **27.** `qr_answer_result_links` | `session_id`, `user_id`, `result_id UNIQUE`, `created_at`, `PRIMARY KEY (session_id, user_id)` | Khóa liên kết kết quả sau khi chốt phiên quét vào `results` để tránh tạo điểm trùng. |

---

### 2.7. Phân hệ Tài liệu, Cấu hình Hệ thống & Phát hành Android APK (3 bảng)

#### Bảng 28: `quan_ly_tai_lieu` — Quản lý Liên kết Tài liệu học tập
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | Mã tài liệu. |
| `id_nguoi_tao` | `TEXT` | `NOT NULL` | Người tạo. |
| `tieu_de` / `duong_link` | `TEXT` | `NOT NULL` | Tiêu đề và liên kết tài liệu. |
| `doi_tuong_duoc_truy_cap` | `TEXT` | `CHECK IN ('public','authenticated','teacher','student','admin','owner')` | Quyền truy cập đơn lẻ (giữ tương thích ngược). |
| `doi_tuong_truy_cap_nhieu` | `TEXT[]` | `NOT NULL DEFAULT ARRAY['authenticated']::TEXT[]` + GIN Index | Mảng đa đối tượng truy cập (1–6 giá trị hợp lệ; nếu chọn `'owner'` chỉ được giữ duy nhất 1 phần tử theo `qltl_multi_audience_valid`). |
| `thoi_gian_het_han` | `TIMESTAMPTZ` | — | Hạn truy cập tài liệu. |
| `hoat_dong` | `INTEGER` | `CHECK IN (0,1)` | Trạng thái hiển thị (`1` = bật). |
| `mo_ta` / `danh_muc` | `TEXT` | `DEFAULT ''` / `'Chung'` | Mô tả và chuyên mục. |
| `id_nguoi_cap_nhat`, `thoi_gian_tao`, `thoi_gian_cap_nhat` | `TEXT` / `TIMESTAMPTZ` | `DEFAULT CURRENT_TIMESTAMP` | Dấu vết cập nhật (tự động cập nhật bởi trigger trong script đầy đủ). |

#### Bảng 29: `app_settings` — Cấu hình Toàn cục Hệ thống (Singleton `id = 1`)
| Nhóm cột | Tên cột chi tiết | Mặc định | Mô tả |
|---|---|---|---|
| **Hiển thị kết quả** | `show_results_details`, `allow_ranking_details`, `show_delete_selected_ranking`, `immediate_feedback`, `sq_case_sensitive`, `sq_punctuation_sensitive` | `1, 1, 0/1, 1, 0, 0` | Thiết lập chấm và công bố kết quả toàn hệ thống. |
| **Giao diện & Thương hiệu** | `question_font_size`, `answer_font_size`, `display_mode`, `application_mode`, `app_title`, `author_info`, `qr_code_url` | `18, 16, 'standard', 'school', 'HỆ THỐNG KIỂM TRA TRỰC TUYẾN', ...` | Cỡ chữ mặc định, chế độ `school`/`contest`, tiêu đề tenant. |
| **Banner Header Responsive** | `header_display_mode`, `exam_header_display_mode`, `header_banner_scope`, `header_banner_url`, `header_banner_key`, `header_banner_tablet_url`, `header_banner_tablet_key`, `header_banner_mobile_url`, `header_banner_mobile_key`, `header_banner_alt` | `'text', 'text', 'both', ''...` | Quản lý ảnh banner cho Desktop (1280×150), Tablet, Mobile lưu trên R2 và phạm vi hiển thị (ngoài/trong bài thi). |
| **AI Hệ thống** | `ai_prompt`, `ai_appraise_prompt`, `ai_grading_key` | `''` | Prompt chấm/đánh giá mặc định và API key hệ thống (**chỉ trả về cho tài khoản `role === 'admin'`**). |

#### Bảng 30: `android_apk_releases` — Metadata Phát hành Bản dựng APK (Singleton `id = 1`)
| Cột | Kiểu dữ liệu | Ràng buộc / Mặc định | Mô tả |
|---|---|---|---|
| `id` | `INTEGER` | `PRIMARY KEY CHECK (id = 1)` | Chỉ tồn tại 1 bản ghi bản phát hành hiện hành. |
| `version_code` | `INTEGER` | `NOT NULL` | Số phiên bản số nguyên tăng dần của Android. |
| `version_name` | `TEXT` | `NOT NULL` | Tên phiên bản hiển thị (vd `1.2.4`). |
| `apk_url` | `TEXT` | `NOT NULL` | URL HTTPS tải trực tiếp từ host allowlist (`github.com`, `*.githubusercontent.com`, `testpro.id.vn`, `*.pages.dev`). |
| `sha256` | `TEXT` | `NOT NULL` | Chuỗi 64 ký tự hex dùng để xác minh toàn vẹn file APK trước khi cài trên Android. |
| `file_size_bytes` | `BIGINT` | `DEFAULT 0` | Kích thước file APK. |
| `release_notes` / `release_tag` | `TEXT` | `DEFAULT ''` | Ghi chú phát hành & Git tag. |
| `mandatory` | `BOOLEAN` | `DEFAULT FALSE` | Cờ bắt buộc cập nhật trong ứng dụng. |
| `published_at` / `updated_at` | `TEXT` | `NOT NULL` | Thời điểm phát hành. |

---

## 3. HỆ THỐNG CHỈ MỤC (INDEXES) VÀ TỐI ƯU HIỆU NĂNG

Hệ thống định nghĩa **78 tên chỉ mục (Index)** dạng B-Tree, GIN và Unique Partial Index trong `/create_all_indexes.sql`, `/database-schema.sql`, `/migrations/`, `server.ts` và các module schema tại `functions/`. Các nhóm chỉ mục then chốt:
- **Đăng nhập & Xác thực**: `idx_accounts_username`, `idx_accounts_username_active`, `idx_accounts_user_created`.
- **Tra cứu Học sinh/Đơn vị**: `idx_users_donvi_audience_created`, `idx_users_donvi_lop`, `idx_users_full_name`.
- **Bốc câu hỏi Đề thi tốc độ cao**: `idx_questions_creator_lookup ON questions(creator_id, type, level, lesson)` và `idx_questions_creator_lesson_type`.
- **Bảng xếp hạng & Kết quả**: `idx_results_exam_score_time ON results(exam_id, score DESC, time_taken ASC)`, `uq_results_submission_token_hash`, `uq_results_school_attempt_no`, `uq_results_contest_session`.
- **Quản lý Tài liệu đa đối tượng**: `idx_qltl_audiences USING GIN (doi_tuong_truy_cap_nhieu)`.
- **Push & Nhắc thi**: `idx_push_subs_user_id`, `idx_push_subs_lop`, `idx_push_subs_donvi`, `idx_push_exam_reminder_exam_created` + ràng buộc `UNIQUE(exam_id, slot_key)`.
- **Bảng tương tác & QR**: `idx_ib_creator_updated`, `idx_ib_pages_board`, `idx_qr_sessions_join_code_unique`.

---

## 4. STORED FUNCTIONS XÓA DÂY CHUYỀN (CASCADE DELETE) & MIGRATIONS

### 4.1. 3 Hàm PL/pgSQL Xóa Toàn vẹn Dữ liệu
Nhằm khắc phục việc các bảng liên kết bằng ID logic (`TEXT`) không có khóa ngoại vật lý, thư mục `/migrations/` định nghĩa 3 hàm giao dịch nguyên tử:
1. `public.delete_student_cascade(p_user_id TEXT)` (`20261104_student_delete_cascade.sql`)
2. `public.delete_teacher_cascade(p_teacher_id TEXT)` (`20261104_teacher_delete_cascade.sql`)
3. `public.delete_user_cascade(p_user_id TEXT)` (`20261104_user_delete_cascade.sql`)

**Quy trình bảo vệ an toàn bên trong hàm (lấy mẫu từ `delete_user_cascade`):**
1. **Bảo vệ Admin ở tầng DB**: Từ chối bằng `USER_DELETE_PROTECTED_ADMIN` nếu hồ sơ là Quản trị viên hoặc liên kết tài khoản `admin`/`adminhht`.
2. **Khóa đồng thời (`LOCK TABLE ... IN SHARE ROW EXCLUSIVE MODE`)**: Khóa toàn bộ các bảng liên quan (`users`, `accounts`, `results`, `questions`, `exam_configs`, `teacher_classes`, `_submitted_exam_tokens`, `quan_ly_tai_lieu`, `interactive_boards*`, `qr_answer_*`) để không request nào có thể chèn dữ liệu mồ côi giữa lúc đang xóa.
3. **Trình tự xóa an toàn**: Xóa `qr_answer_result_links` → `results` → `_submitted_exam_tokens` (chỉ khớp theo `user_id`/`exam_id` hoặc tham chiếu `result_id` duy nhất) → `qr_answer_responses`, `qr_answer_cards`, `interactive_board_blocks` → `qr_answer_sessions`, `interactive_board_pages`, `interactive_boards`, `quan_ly_tai_lieu` → `questions`, `exam_configs`, `teacher_classes` → `accounts` → `users`.
4. **Kiểm toán sau xóa (Post-delete Audit)**: Chạy hàng loạt câu kiểm tra `EXISTS (...)` trên toàn bộ bảng; chỉ cần còn 1 bản ghi mồ côi là hàm tự `RAISE EXCEPTION` để PostgreSQL **ROLLBACK 100%**.

### 4.2. Danh mục Đầy đủ 11 SQL Migrations trong `/migrations/`
| STT | File Migration | Mục đích & Tác động |
|---|---|---|
| 1 | `20261026_quan_ly_tai_lieu.sql` | Tạo bảng `quan_ly_tai_lieu`, bổ sung mảng `doi_tuong_truy_cap_nhieu` + constraint + GIN index. |
| 2 | `20261028_document_links_owner_only.sql` | Bổ sung đối tượng `'owner'` (chỉ được chọn đơn lẻ) vào `quan_ly_tai_lieu`. |
| 3 | `20261104_student_delete_cascade.sql` | Khởi tạo Stored Function `delete_student_cascade` xóa nguyên tử học sinh. |
| 4 | `20261104_teacher_delete_cascade.sql` | Khởi tạo Stored Function `delete_teacher_cascade` xóa nguyên tử giáo viên và học liệu của giáo viên. |
| 5 | `20261104_user_delete_cascade.sql` | Khởi tạo Stored Function `delete_user_cascade` thống nhất cho mọi user non-admin. |
| 6 | `20261114_header_banner_branding.sql` | Bổ sung các cột `header_display_mode`, `header_banner_*` vào `app_settings`. |
| 7 | `20261115_header_banner_scope.sql` | Bổ sung `exam_header_display_mode` và `header_banner_scope` vào `app_settings`. |
| 8 | `20261115_contest_mode.sql` | Bổ sung `application_mode`, `contest_status`, bảng `contest_participants` & `contest_attempts` + RLS/REVOKE. |
| 9 | `20261117_school_exam_counted_results.sql` | Thêm cột `attempt_no`, `last_seen_at`, `grading_status`, `submission_token_hash`, `score_finalized_at` + 2 unique index lên `results`. |
| 10 | `add_push_notifications.sql` | Migration tạo 3 bảng `push_subscriptions`, `push_notifications`, `push_notification_reads`. |
| 11 | `add_android_apk_releases.sql` | Migration tạo bảng `android_apk_releases`. |

### 4.3. Quản trị Sao lưu, Phục hồi & Di chuyển CSDL (`/scripts/`)
- **Sao lưu chuẩn (`scripts/Sao_luu_CSDL_HOHUUTHE.sh`)**: Chạy `docker run postgres:18` thực hiện `pg_dump --format=custom --compress=9`, xuất `database.list`, metadata kiểm chứng (`tables`, `views`, `sequences`, `functions`), `globals.sql`, tính `SHA256SUMS` và đóng gói `.tar.gz`.
- **Phục hồi sang CSDL mới (`scripts/Phuc_hoi_CSDL_sang_CSDL_moi_HOHUUTHE.sh`)**: Bắt buộc cờ bảo vệ `ALLOW_DESTRUCTIVE_RESTORE=YES`, giải nén và kiểm tra `sha256sum -c SHA256SUMS` trước khi chạy `pg_restore --clean --if-exists --single-transaction --exit-on-error`.
- **Các script vận hành CSDL bổ trợ khác**: `neon-full-backup.sh`, `neon-full-restore.sh`, `neon-verify-clone.sh` (sao lưu/phục hồi/đối soát nhánh clone Neon), `migrate-to-neon.mjs` (`npm run migrate:neon`), `export-all-from-d1.mjs`, `generate-sql-dump.mjs`, `test-database-comprehensive.mjs`.

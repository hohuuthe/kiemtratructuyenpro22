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

### [2026-12-30] — Phiên bản / Mốc: `v1.0.41-FACE-ENROLL-5-SAMPLES` (Nâng số mẫu đăng ký khuôn mặt AI từ 3 lên 5 mẫu)
- **Phân loại:** `Cập nhật (Update)`
- **Mức độ rủi ro:** `P0` (Điều chỉnh quy trình thu thập mẫu sinh trắc và ngưỡng đa số chống trùng phía server; giữ tương thích ngược hoàn toàn với tài khoản 3 mẫu cũ và giới hạn API `3..5`)
- **Tóm tắt thay đổi kỹ thuật:**
  - `src/face-auth-ui.js`: Gom hằng số `ENROLL_TARGET_SAMPLES = 5`, mở rộng mảng `sampleCanvases` / `roiCanvases` / `sampleMeta`, thanh tiến độ `0 / 5`, luồng quét nhanh Fast-Pass (tăng `ENROLL_PASSIVE_MIN_SPAN_MS` từ `180ms` lên `450ms` và cửa sổ `ENROLL_PASSIVE_WINDOW_MAX_MS = 3200ms` để 5 mẫu có độ biến thiên tự nhiên mà không rớt sớm sang nháy mắt), tổng quát hóa vòng chụp đuôi cho các mẫu `3, 4, 5` trong nhánh dự phòng nháy mắt và vòng trích xuất Pha 2.
  - `src/face-auth-core.ts`: Nâng `minRequiredMatches` trong `findDuplicateFaceOwner` theo tỷ lệ đa số nghiêm ngặt (`Math.ceil(len * 0.6)` khi `len >= 4`, tức **3/5** mẫu khớp chặt), giữ nguyên **2/3** cho dữ liệu 3 mẫu cũ.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-ui.js`, `src/face-auth-core.ts`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `node --check src/face-auth-ui.js`, `npx tsx --test tests/face-auth.test.ts`, `compile_applet` & `lint_applet` chạy xác minh ngay sau đây.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-30] — Phiên bản / Mốc: `v1.0.40.3-FACE-ENROLL-REMOVE-CONSENT-CHECKBOX` (Bỏ ô tích "Tôi đồng ý lưu vector" trong form đăng ký khuôn mặt AI)
- **Phân loại:** `Cập nhật (Update)`
- **Mức độ rủi ro:** `P3` (Điều chỉnh UI form đăng ký khuôn mặt AI; giữ nguyên payload `consent: true` và ràng buộc `consent_at` phía server)
- **Tóm tắt thay đổi kỹ thuật:** Loại bỏ khối ô tích `#face-ai-consent-wrap` / `#face-ai-consent-checkbox` và logic khóa nút theo checkbox trong `src/face-auth-ui.js`. Nút **Bắt đầu quét** vẫn khóa khi đang tải camera/mô hình AI và tự mở ngay khi khởi tạo xong; payload gửi lên `/api/face/enroll` giữ nguyên `consent: true` để tương thích ngược API/CSDL.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-ui.js`
- **Tập hồ sơ đã cập nhật đồng bộ:** `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `node --check src/face-auth-ui.js`, `npx tsx --test tests/face-auth.test.ts`, `compile_applet` & `lint_applet` chạy xác minh ngay sau đây.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-30] — Phiên bản / Mốc: `v1.0.40.2-ACCOUNTS-PUSH-FACE-COLUMNS` (Thêm cột Thông báo và Khuôn mặt AI trong bảng Quản lý tài khoản)
- **Phân loại:** `Bổ sung (Feat)`
- **Mức độ rủi ro:** `P2` (Mở rộng siêu dữ liệu chỉ đọc trên API danh sách tài khoản song song Edge/Node và cập nhật giao diện bảng/thẻ Quản lý tài khoản; giữ nguyên RBAC, tenant isolation và không lộ vector sinh trắc hay push endpoint)
- **Tóm tắt thay đổi kỹ thuật:**
  - Tạo helper dùng chung `src/account-feature-status.ts` (`attachAccountFeatureStatuses` / `attachAccountFeatureStatusesD1`) truy vấn theo lô tối đa 250 ID:
    - Trạng thái **Thông báo** (`push_enabled`, `push_device_count`, `push_web_count`, `push_fcm_count`, `push_last_updated_at`): tra cứu `push_subscriptions` theo cả `user_id` lẫn `account_id` (`row.id` là `account_id`, `row.user_id` là `user_id`), khử trùng theo `endpoint || id`, tuyệt đối không trả về `endpoint` hay `subscription_json`.
    - Trạng thái **Khuôn mặt AI** (`face_enabled`, `face_updated_at`, `face_last_used_at`): tra cứu siêu dữ liệu `face_biometrics` chỉ theo `account_id = row.id`, tuyệt đối không `SELECT vectors_json`.
    - Cô lập `try/catch` riêng cho từng bảng để các tenant chưa migrate một trong hai bảng vẫn tải danh sách tài khoản bình thường.
  - Gắn helper vào cả hai runtime (`functions/api/accounts-page.ts`, `functions/api/accounts.ts`, `functions/api/core-identity.ts` và các route tương ứng trong `server.ts`).
  - Cập nhật `public/components/tab-accounts.html` thêm 2 cột `Thông báo` và `Khuôn mặt AI` (tổng 10 cột) và cập nhật `renderAccounts()` trong `src/main.js` (cập nhật `colspan="10"`, tái sử dụng `renderUserPushBadge` cho cột Thông báo, thêm `renderAccountFaceBadge` cho cột Khuôn mặt AI, hiển thị cả trên thẻ di động).
- **Tệp / Module mã nguồn chính liên quan:** `src/account-feature-status.ts`, `functions/api/accounts-page.ts`, `functions/api/accounts.ts`, `functions/api/core-identity.ts`, `server.ts`, `public/components/tab-accounts.html`, `src/main.js`, `tests/accounts-feature-columns.test.mjs`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `node --check src/main.js` đạt; `npx tsx --test tests/accounts-feature-columns.test.mjs tests/users-push-status-and-columns.test.mjs tests/management-server-pagination.test.mjs tests/face-auth.test.ts` đạt **33/33 pass, 0 fail**; `compile_applet` & `lint_applet` chạy xác minh ngay sau đây.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-30] — Phiên bản / Mốc: `v1.0.40.1-FACE-LOGIN-SILENT-TOAST` (Ẩn thông báo toast khi đăng nhập thành công)
- **Phân loại:** `Cập nhật (Update)`
- **Mức độ rủi ro:** `P3` (Thay đổi cosmetic giao diện, không ảnh hưởng logic xác thực)
- **Tóm tắt thay đổi kỹ thuật:** Bỏ lời gọi `showToast('✅ Đăng nhập bằng khuôn mặt AI thành công!', 'success')` sau `handleSuccessfulLogin()` trong `window.startFaceAILogin` để đồng nhất với luồng đăng nhập bằng mật khẩu (vốn không hiện toast khi thành công). Các thông báo lỗi/cảnh báo khi đăng nhập thất bại được giữ nguyên.
- **Tệp / Module mã nguồn chính liên quan:** `src/main.js`
- **Tập hồ sơ đã cập nhật đồng bộ:** `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `node --check src/main.js` đạt (exit 0); `npx tsx --test tests/face-auth.test.ts` đạt **17/17 pass, 0 fail**; `compile_applet` **Build succeeded**; `lint_applet` (`tsc --noEmit`) **Linting completed successfully**.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-30] — Phiên bản / Mốc: `v1.0.40-FACE-DISCRIMINATION-HARDENING` (Tăng cường khả năng phân biệt khuôn mặt khi đăng ký, chống báo trùng nhầm giữa 2 người khác nhau)
- **Phân loại:** `Sửa lỗi (Fix) & Bảo mật (Security)`
- **Mức độ rủi ro:** `P0` (Quyết định chống trùng khuôn mặt phía server và độ chính xác căn chỉnh đặc trưng sinh trắc khi đăng ký)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Nguyên nhân gốc đã xác định:**
    1. Trên vector đơn vị chuẩn hóa L2 (`||v|| = 1`) của ResNet-34 (`dlib`), việc chia cho norm gốc (`~1.25–1.55`) nén khoảng cách Euclidean xuống ~20–35%, khiến hai người Việt Nam khác nhau vẫn có thể rơi vào vùng `d_unit ≈ 0.34–0.44`; ngưỡng cũ `0.39 / 0.38` còn để ngưỡng `cosine = 0.925` bị dư thừa về toán học (`0.38 <=> cos 0.9278`).
    2. Trước đây cả khi đăng ký đều chỉ dùng `faceLandmark68TinyNet` (77 KB) nên sai lệch nhỏ ở mắt/miệng làm lệch khung cắt `alignDlib()`, thu hẹp khoảng cách giữa hai người khác nhau.
    3. `alignDlib()` không xoay ảnh theo góc nghiêng đầu (`roll`) và đăng ký chưa có sàn độ nét (`sharpness`), nên khung hình nghiêng hoặc mờ đẩy vector về gần "khuôn mặt trung bình".
    4. Các tài khoản cũ đăng ký trước mốc `v1.0.38` có thể chứa vector cắt từ khung chưa căn chỉnh chuẩn `alignDlib()`.
  - **Giải pháp triển khai:**
    - `src/face-auth-core.ts`: Hiệu chỉnh ngưỡng chống trùng sang `FACE_ENROLL_DUPLICATE_ACCOUNT_MAX = 0.34` (`cos ~0.9422`), `FACE_ENROLL_DUPLICATE_CENTROID_MAX = 0.33` (`cos ~0.9456`), `FACE_ENROLL_DUPLICATE_COSINE_MIN = 0.945` (hết dư thừa), thêm `FACE_ENROLL_DUPLICATE_MAX_BEST_SPREAD = 0.04` (biên mẫu xa nhất `<= 0.38`), siết kiểm tra bản ghi legacy 1-vector (`closestPairDist < 0.33 && centroidDist <= 0.33 && cos >= 0.945`), và trả thêm `duplicateCosine` / `duplicateMedianDistance`. Giữ nguyên bảo mật đăng nhập `1:N` (`margin >= 0.05` / `AMBIGUOUS_MATCH`).
    - `src/face-auth-client.js`: Bổ sung `roll` (radian, tương thích ngược trả `0` khi thiếu điểm mắt) vào `getHeadPoseFrom68Landmarks`; thêm `loadFullLandmark68Model()` nạp lười `face_landmark_68_model.bin` (356,840 B khớp 100% manifest, lưu Cache API `kttt-face-models-v3`, tách khỏi thanh tiến độ tải đăng nhập qua `isProgressTrackedBinary`); thêm `extractDescriptorWithFullLandmarks()` cắt **đúng hộp khít `detBox`** (1:1 pixel, đúng chuẩn `extractFaces/Pd` của `@vladmandic/face-api`, không đệm `1.45×`), ánh xạ ngược về tọa độ khung gốc bằng `shiftBy(sx, sy)` (y hệt `Vd`), tách riêng khỏi `runWithWebglCpuFallback` để không làm hạ cấp cả phiên sang CPU nếu mô hình phụ lỗi tạm thời, và tự động fallback về `TinyLandmark68` nếu chưa tải xong/lỗi; hỗ trợ `useFullLandmarks` trong `analyzeFaceFrame`/`extractFaceDescriptor128` và dọn `faceLandmark68Net` trong `switchFaceApiToCpu`.
    - `src/face-auth-ui.js`: Khởi tải `loadFullLandmark68Model()` sau khi `loadFaceApi()` hoàn tất trong `openFaceEnrollModal` (không tranh chấp WebGL, không tăng tải đăng nhập); bổ sung kiểm tra nghiêng đầu (`ENROLL_PASSIVE_MAX_ROLL = 0.18`, `ENROLL_MAX_ROLL = 0.24`, gợi ý *"Giữ thẳng đầu, không nghiêng"*) và sàn độ nét (`ENROLL_PASSIVE_MIN_SHARPNESS = 3.5`); chuyển trích xuất mẫu đăng ký sang `extractDescriptorWithFullLandmarks` và ưu tiên `useFullLandmarks: true` ở cả nhánh fallback pha 2 khi `isFullLandmark68Ready()` để cả 3 mẫu dùng chung cùng một bộ căn chỉnh.
    - `functions/api/face/enroll.ts`: Ghi bổ sung `cos=` và `md=` zero-PII vào `face_auth_logs.reason` cho cả pre-check (`FACE_ALREADY_REGISTERED:...`) và race-check (`FACE_ALREADY_REGISTERED_RACE:...`).
    - `tests/face-auth.test.ts`: Cập nhật và bổ sung kiểm thử vùng `0.34–0.39` & `0.39–0.46` không báo trùng nhầm, biên mẫu xa nhất (`maxBestDist > 0.38`), bản ghi legacy 1-vector không chặn oan tại `~0.365`, người trùng thật (`~0.24`) vẫn bị chặn, `roll` angle khi đầu nghiêng, và kiểm tra bất biến chặt cho `detBox` khít, `shiftBy(sx, sy)`, không kích hoạt fallback CPU toàn cục, và đồng bộ `useFullLandmarks` ở pha 2.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-core.ts`, `src/face-auth-client.js`, `src/face-auth-ui.js`, `functions/api/face/enroll.ts`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Cập nhật phiên bản hồ sơ `v1.0.40-FACE-DISCRIMINATION-HARDENING`.
  - `CHANGELOG_HO_SO.md`: Bổ sung mục này.
- **Lưu ý vận hành:** Với tài khoản cũ đã đăng ký trước bản `v1.0.38`, khuyến nghị xóa và đăng ký lại dữ liệu khuôn mặt để có bộ vector mới căn chỉnh chuẩn 68 điểm mốc đầy đủ.
- **Bằng chứng kiểm chứng:** `node --check` JS đạt (exit 0); `npx tsx --test` (6 bộ test gồm `face-auth.test.ts`) đạt **55/55 pass, 0 fail**; `compile_applet` **Build succeeded**; `lint_applet` (`tsc --noEmit`) **Linting completed successfully**; `face_landmark_68_model.bin` khớp chính xác `356,840` byte với manifest. Chưa kiểm thử thực tế trên thiết bị điện thoại/dữ liệu Production sau deploy.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-29] — Phiên bản / Mốc: `v1.0.39-FACE-ENROLL-FASTPASS` (Tăng tốc đăng ký/cài đặt khuôn mặt AI ngang tầm đăng nhập)
- **Phân loại:** `Cập nhật (Update) & Hiệu năng (Perf)`
- **Mức độ rủi ro:** `P1` (Nâng cấp luồng thu thập mẫu client trên nền tảng bảo mật server giữ nguyên 100%)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Tái sử dụng nền tảng tốc độ cao của đăng nhập cho đăng ký (`src/face-auth-ui.js`)**: Bổ sung `prefetchFaceEnrollChallenge(token)` / `consumePrefetchedEnrollChallenge(token)` (TTL 60s trong bộ nhớ RAM, khớp chính xác `token` hiện tại, không lưu ổ đĩa/log).
  - **Đăng ký 2 tầng ngay trên cùng stream camera**:
    - **Tầng 1 Instant Passive Fast-Pass**: Trong lúc nhìn thẳng, trích xuất trực tiếp `150×150` `alignDlib()` ROI (`ENROLL_PASSIVE_MIN_PROBE_GAP_MS = 95`, `ENROLL_PASSIVE_MIN_SPAN_MS = 180` — đảm bảo `2 × 95 = 190ms >= 180ms` kèm cơ chế `needsMoreSpan` tự làm mới mẫu cuối để **không bao giờ kẹt `probeSpan` trên camera 30/60/120fps**), kiểm tra đồng nhất nội bộ `0.0005 <= dist <= 0.42` ngay khi từng mẫu về (reset sau 3 khung lệch liên tiếp), bắt buộc đủ 3 mẫu và đạt chuẩn chống giả mạo thực tế trên camera điện thoại (`avgMotion >= 0.22`, `avgLumaStd >= 9.0`, `recentClipped <= 0.20`, `|yaw| <= 0.24`, `det.score >= 0.52`). Đạt chuẩn thì gửi ngay `/api/face/enroll` với **0ms chờ pha 2** (bỏ vòng lặp tuần tự và `setTimeout(10)`). Thanh tiến độ giữ tối đa `2/3` trong lúc chờ đủ điều kiện liveness và chỉ nhảy lên `3/3` khi hoàn tất.
    - **Đồng bộ toán học `PASSIVE_MIN_PROBE_GAP_MS = 55` cho Đăng nhập** (`2 × 55 = 110ms >= 105ms`) để tránh kẹt trên màn hình/camera 60–120fps.
    - **Chống rò rỉ camera & xung đột phiên modal (`src/face-auth-ui.js`)**: `openFrontCamera(videoEl, expectedRunToken)` tự gọi `stopCameraStream(stream)` ngay nếu người dùng đóng/hủy modal trong lúc hộp thoại xin quyền camera đang mở; `openFaceEnrollModal` dùng `modalRunToken` / `isModalStale()` đồng bộ với đăng nhập để promise cũ không bao giờ ghi đè hoặc đóng nhầm modal mới mở lại.
    - **Nhận nháy mắt sớm & Tầng 2 Blink Fallback liền mạch**: Nuôi `blinkTracker` song song ở pha đầu; giữ cố định `sample1Ear` khi mắt đang mở (`passiveProbes.length === 0`) để không bị ghi đè bởi khung nhắm mắt; nếu người dùng tự chớp mắt sớm khi đã có mẫu thì giữ luôn mẫu 1 và chốt mẫu 2. Nếu quá `PASSIVE_WINDOW_MAX_MS` (`2.2s`) chưa đạt chuẩn ánh sáng/vi chuyển động, chuyển mượt sang nháy mắt 1 lần trên cùng stream camera (giữ lại mẫu nét nhất làm Mẫu 1) kèm **trích xuất nền cả Mẫu 1 & Mẫu 2** (`preSample1Promise`, `preSample2Promise`) và fallback tự động sang ảnh crop nếu mẫu trích xuất nền lệch `> 0.42`.
  - **Dọn tham số lỗi thời & bảo toàn TTL challenge prefetch (`src/face-auth-ui.js`, `src/main.js`)**: `consumePrefetchedEnrollChallenge` trả kèm `fetchedAtMs` gốc để tránh gửi challenge quá hạn (401) khi người dùng mở Tài khoản lâu rồi mới bấm Quét; xóa tham số cũ `{ includeMediaPipe: true }` khỏi `preloadFaceModels()`; chỉ gọi `prefetchFaceEnrollChallenge(token)` trong `refreshMyFaceStatus` khi tài khoản **chưa đăng ký** và modal camera **chưa mở**.
  - **Giữ nguyên toàn bộ bất biến bảo mật**: Checkbox đồng ý bắt buộc trước khi quét, challenge `enroll` dùng 1 lần phía server, kiểm tra `validateEnrollmentVectors`, chống trùng `0.39 / 0.38 / 0.925` kèm rollback race condition, AES-256-GCM, cô lập tenant và không yêu cầu xoay/lắc đầu.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-ui.js`, `src/main.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `node --check src/face-auth-client.js src/face-auth-ui.js src/main.js`; `npx tsx --test` (55/55 đạt, có kiểm chứng toán học `2 × gap >= span` cho cả đăng nhập & đăng ký, `modalRunToken`, `needsMoreSpan`, `openFrontCamera` cleanup, `prefetchedEnroll.fetchedAtMs`, giữ `sample1Ear`, guard không prefetch khi modal đã mở); `compile_applet` và `lint_applet` (`tsc --noEmit`) đạt.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-29] — Phiên bản / Mốc: `v1.0.38-FACE-ALIGNDLIB-RECT-AND-DEDUP-FIX` (Khắc phục triệt để lỗi báo trùng oan tài khoản khác khi đăng ký khuôn mặt mới)
- **Phân loại:** `Sửa lỗi (Fix) & Bảo mật (Security)`
- **Mức độ rủi ro:** `P0` (Trực tiếp sửa gốc rễ độ chính xác trích xuất vector ResNet-34 và chống chặn oan người dùng mới mà không làm yếu bảo mật 1:N)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Sửa lỗi nghiêm trọng `resolveAlignedFaceBox` (`src/face-auth-client.js`)**: Kiểm tra trực tiếp mã nguồn `@vladmandic/face-api` cho thấy `landmarks.align(null, { useDlibAlignment: true })` trả về `Rect` (kế thừa `Box` có `.x/.y/.width/.height` trực tiếp, **không có thuộc tính `.box`**). Điều kiện `if (aligned?.box ...)` trước đây luôn trả `false` khiến toàn bộ luồng trích xuất `150×150` âm thầm rơi về `detection.box` thô chưa căn chỉnh, làm co khoảng cách giữa 2 người khác nhau và lệch chuẩn với dữ liệu cũ. Đã bổ sung `resolveAlignedFaceBox` đọc đúng cả `Rect` lẫn `FaceDetection.box` kèm kiểm tra biên an toàn (`wRatio/hRatio` trong `[0.55, 1.85]`, lệch tâm `<= 0.45`) để loại bỏ khung lỗi của `TinyLandmark68`.
  - **Hiệu chỉnh chống trùng đa điều kiện (`src/face-auth-core.ts`)**: Trên vector đơn vị L2 ResNet-34, ngưỡng cũ `0.46` (`cos ~0.894`) và `centroid < 0.48` (`cos ~0.885`) quá lỏng trong quần thể người Việt Nam (và còn có lỗ hổng `&& closestPairDist >= 0.42` khiến 1 cặp may rủi vượt qua kiểm tra tâm cụm). Hiệu chỉnh `FACE_ENROLL_DUPLICATE_ACCOUNT_MAX = 0.39`, `FACE_ENROLL_DUPLICATE_CENTROID_MAX = 0.38`, `FACE_ENROLL_DUPLICATE_COSINE_MIN = 0.925`; bắt buộc dùng **tâm cụm Huber** cho cả hai phía, kiểm tra **trung vị khoảng cách tốt nhất `< 0.39`**, **không cho phép bất kỳ đường tắt nào vượt rào tâm cụm**. Nếu có khuôn mặt nằm ở vùng biên `0.39–0.45`, đăng nhập `1:N` vẫn được bảo vệ bởi `margin >= 0.05` (`AMBIGUOUS_MATCH`).
  - **Ghi log chẩn đoán không lộ PII (`functions/api/face/enroll.ts`)**: Ghi `distance` và mã lý do chứa khoảng cách tâm cụm/số mẫu khớp (`FACE_ALREADY_REGISTERED:c=...:m=...`) vào `face_auth_logs` ở cả tiền kiểm lẫn hậu kiểm race condition (không trả tên/ID tài khoản khác về client).
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `src/face-auth-core.ts`, `functions/api/face/enroll.ts`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `node --check src/face-auth-client.js src/face-auth-ui.js`; `npx tsx --test` (55/55 đạt, có regression test cho `resolveAlignedFaceBox` với `Rect` thật, vùng biên `0.39–0.46` và chống vượt rào tâm cụm); `compile_applet` và `lint_applet` (`tsc --noEmit`) đạt.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-28] — Phiên bản / Mốc: `v1.0.37-FACE-BULK-CACHE-SYNC` (Rà soát chéo cuối cùng: đồng bộ xóa bộ đệm khuôn mặt khi gia hạn/khóa hàng loạt)
- **Phân loại:** `Sửa lỗi (Fix) & Bảo mật (Security)`
- **Mức độ rủi ro:** `P2` (Đảm bảo trạng thái khóa/hết hạn/gia hạn hàng loạt có hiệu lực ngay trên luồng đăng nhập khuôn mặt, không trễ tối đa 60 giây)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Bổ sung xóa bộ đệm ứng viên & neo phiên (`functions/api/accounts/bulk-expiry.ts`, `functions/api/users/bulk-expiry.ts`)**: Trước đây chỉ các endpoint đơn lẻ (`accounts/[id].ts`, `users/[id].ts`, `remove.ts`) gọi `invalidateFaceCandidatesCache(...)`. Sau rà soát, hai endpoint gia hạn/khóa hàng loạt đã gọi cùng hàm với đúng tenant cache key (`String(db?.connectionUrl || 'default')`) ngay sau khi cập nhật CSDL thành công.
  - **Kiểm tra chéo giữ nguyên sạch**: Xác minh kích thước file `.bin` lượng tử hóa (`tiny_face_detector_model.bin`, `face_landmark_68_tiny_model.bin`, `face_recognition_model.bin`) khớp manifest, `public/_headers` giữ cache immutable cho `/models/*`, `public/sw.js` giữ `kttt-face-models-v3` và chặn cache lỗi `text/html`, `server.ts` giữ nguyên mã `428`, `fastPass` và `confidencePct`.
- **Tệp / Module mã nguồn chính liên quan:** `functions/api/accounts/bulk-expiry.ts`, `functions/api/users/bulk-expiry.ts`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test` (54/54 đạt, có assertion cho cả hai file `bulk-expiry.ts`); `compile_applet` và `lint_applet` (`tsc --noEmit`) đạt.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-28] — Phiên bản / Mốc: `v1.0.36-FACE-AUDIT-ALIGNDLIB-FIX` (Rà soát chuyên sâu độ chính xác & tốc độ sau nâng cấp Camera AI)
- **Phân loại:** `Sửa lỗi (Fix) & Tối ưu tốc độ (Perf)`
- **Mức độ rủi ro:** `P1` (Trực tiếp bảo vệ độ tương thích vector ResNet-34 128-D với toàn bộ khuôn mặt đã đăng ký trước đây)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Sửa lỗi căn chỉnh vùng mặt (`src/face-auth-client.js`)**: Trong `@vladmandic/face-api`, `best.alignedRect` của `withFaceLandmarks()` mặc định là `alignMinBbox(0.2)`, còn `withFaceDescriptor()` lại dùng `alignDlib()` (`useDlibAlignment: true`). Đảo thứ tự ưu tiên gọi `best.landmarks.align(null, { useDlibAlignment: true })` trước để vùng cắt `150×150` khớp chính xác với dữ liệu khuôn mặt đã lưu.
  - **Tối ưu tốc độ & độ nhạy (`src/main.js`, `src/face-auth-ui.js`)**: Nối `prefetchFaceLoginChallenge(curUsername)` khi người dùng chuyển sang tab khuôn mặt để tiết kiệm 1 vòng mạng; xử lý ngay cú nháy mắt tự nhiên trong pha đầu (không bắt nháy lần 2); và tính `clippedRatio` theo 3 khung gần nhất ở cả bước kiểm tra sẵn sàng và bước gửi lên server để 1 khung chói thoáng qua khi camera tự cân sáng không chặn Fast-Pass suốt `2.2s`.
  - **Trả kết quả rõ ràng hơn (`src/face-auth-core.ts`)**: Ở Tầng 1 `passive`, nếu 2 ứng viên `1:N` quá sát nhau (`< 0.05`), trả `AMBIGUOUS_MATCH` ngay thay vì bắt người dùng nháy mắt vô ích rồi mới báo trùng.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `src/face-auth-core.ts`, `src/face-auth-ui.js`, `src/main.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `node --check src/face-auth-ui.js src/face-auth-client.js src/main.js`; `npx tsx --test` (`54/54` đạt, gồm regression guard cho thứ tự `alignDlib()`, `prefetchFaceLoginChallenge`, và `AMBIGUOUS_MATCH` Tầng 1); `compile_applet` và `lint_applet` (`tsc --noEmit`) đạt.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-28] — Phiên bản / Mốc: `v1.0.35-FACE-TWO-TIER-FASTPASS` (Nâng cấp Camera AI 2 tầng: siêu nhanh không cần nháy mắt khi đủ sáng, TinyLandmark68 & ROI 150×150)
- **Phân loại:** `Cải tiến (Update) & Bảo mật (Security)`
- **Mức độ rủi ro:** `P1` (Giữ nguyên 100% bất biến KTTT: `1:N` đa thiết bị cho Học sinh/Giáo viên, `1:1` bắt buộc cho Admin, ngưỡng chuẩn `0.45/0.48/0.46`, `margin >= 0.05`, `AES-256-GCM`, challenge & rate limit trên DB; không yêu cầu xoay/lắc đầu khi đăng ký; tương thích ngược 100% vector 128-D ResNet-34 đã lưu)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Mô hình nhẹ & đường ống client siêu nhanh (`public/models/face_api/face_landmark_68_tiny_model.*`, `src/face-auth-client.js`)**: Chuyển sang `TinyLandmark68` (`77,224` byte, giảm ~4.6× so với `356,840` byte), theo dõi ở `160px`, trích xuất vector 128-D trực tiếp qua canvas `150×150` tái sử dụng từ `alignedBox` (bỏ hẳn bước dò mặt lần 2), gộp toàn bộ đo tương phản mắt/độ nét/độ sáng/`lumaStd`/`clippedRatio`/lưới chuyển động 8×8 vào `createCompositeFaceSampler` (`96×48`, 1 lần `getImageData`/frame), và bổ sung lọc chống gật đầu `noseYNorm` trong `createDualSignalBlinkTracker`.
  - **Lõi toán học đa khung & bảo mật chống đầu độc (`src/face-auth-core.ts`, `src/security-rate-limit.ts`)**: Bổ sung `computeHuberFaceCentroid128`, `cosineSimilarity128`, `verifyTemporalProbeDiversity`, `validatePassiveLivenessPayload`, `buildMultiProbeVectors`, `verifyFaceMultiProbe` (Hybrid Euclidean + Cosine, ngưỡng Fast-Pass siêu chặt `<= 0.42`, `centroid <= 0.435`, `cos >= 0.90`, `margin >= 0.05` cho `1:N`), và `sessionAnchorCache` (TTL 30 phút, luôn khóa bởi tâm cụm gốc bất biến `<= 0.465 && cos >= 0.89`). Thêm `refundSecurityAttempt` để không phạt khóa tài khoản khi trả `HTTP 428`.
  - **API & UI 2 tầng (`functions/api/face/login.ts`, `src/face-auth-ui.js`)**: Chấp nhận cả payload đa khung mới lẫn `vector_1`/`vector_2` cũ; tự động trả `HTTP 428` kèm `nextChallenge` dùng 1 lần (0-RTT) và giới hạn riêng `face-428` (`40/5 phút`) nếu ánh sáng biên/nghi ảnh phẳng. UI đăng nhập chạy Tầng 1 Passive Fast-Pass tức thì và chuyển mượt sang nháy mắt 1 lần trên cùng phiên camera nếu gặp `HTTP 428`. UI đăng ký vẫn chỉ cần nhìn thẳng & nháy mắt 1 lần, chụp sẵn ROI `150×150` theo điểm chất lượng khung hình.
- **Tệp / Module mã nguồn chính liên quan:** `public/models/face_api/face_landmark_68_tiny_model.bin`, `src/face-auth-client.js`, `src/face-auth-core.ts`, `src/security-rate-limit.ts`, `functions/api/face/login.ts`, `src/face-auth-ui.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `node --check src/face-auth-ui.js && node --check src/face-auth-client.js`; `npx tsx --test` (`54/54` đạt, gồm 6 test mới cho Huber centroid, đa dạng khung, Fast-Pass/`HTTP 428`, chống đầu độc mỏ neo, chống gật đầu); kiểm chứng SQL thực tế trên PGlite (`face-login` hoàn lượt về `0`, `face-428` tăng độc lập `1`, chặn phát lại challenge, giải mã AES-256-GCM & Fast-Pass `99%`); `compile_applet` và `lint_applet` (`tsc --noEmit`) đạt.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-22] — Phiên bản / Mốc: `v1.0.34-FACE-ENROLL-DEDUP-HARDENING` (Khắc phục lỗi báo trùng nhầm tài khoản khác khi đăng ký khuôn mặt mới)
- **Phân loại:** `Sửa lỗi (Fix) & Bảo mật (Security)`
- **Mức độ rủi ro:** `P1` (Kiểm tra trùng lặp 1-1 khi đăng ký khuôn mặt; giữ nguyên 100% ngưỡng so khớp `0.45/0.48/0.46`, `AES-256-GCM`, kiểm tra đồng thời `race condition`, và tách tenant)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Loại trừ tài khoản đã khóa/vô hiệu hóa/hết hạn ở cả đăng ký trùng và ứng viên đăng nhập 1:N (`functions/api/face/enroll.ts`, `functions/api/face/login.ts`, `functions/api/accounts/[id].ts`, `functions/api/users/[id].ts`)**: Bổ sung `JOIN users` + `COALESCE(a.is_active, 1) != 0` và `getAccountAccessStatus(...)` ở cả bước tiền kiểm/hậu kiểm đăng ký (`enroll.ts`) lẫn bước nạp ứng viên 1:N (`login.ts`), đồng thời vô hiệu hóa `candidateCache` ngay khi khóa/cập nhật hạn/xóa tài khoản hoặc hồ sơ để tài khoản mới của người dùng không xung đột với tài khoản cũ đã hết hạn hay bị khóa.
  - **Chống báo trùng nhầm do 1 cặp mẫu nhiễu đơn lẻ (`src/face-auth-core.ts` — `findDuplicateFaceOwner`)**: Khi bộ đăng ký có `>= 2` mẫu, yêu cầu có ít nhất `2` mẫu đạt `< 0.46` đồng thời tâm cụm gần (`< 0.48`) hoặc có cặp khớp chặt (`< 0.42`), loại bỏ hoàn toàn trường hợp chỉ 1 khung hình nhiễu/mờ chạm ngưỡng khiến người chưa từng đăng ký bị chặn oan, trong khi vẫn chặn 100% mọi trường hợp đăng ký trùng thật.
  - **Làm rõ thông báo hướng dẫn & giữ chất lượng khung hình dự phòng (`src/face-auth-core.ts`, `src/face-auth-ui.js`)**: Nâng `scoreThreshold` dự phòng ở `256px` từ `0.30` lên `0.35` và bổ sung gợi ý kiểm tra lại nếu từng quét thử trên tài khoản khác mà không làm lộ thông tin tài khoản khác.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-core.ts`, `functions/api/face/enroll.ts`, `functions/api/face/login.ts`, `functions/api/accounts/[id].ts`, `functions/api/users/[id].ts`, `src/face-auth-ui.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/asset-cache-safety.test.ts tests/exam-critical-integrity.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-22] — Phiên bản / Mốc: `v1.0.33-FACE-BLINK-FAST` (Camera AI nhận diện khuôn mặt chỉ cần nhìn thẳng & nháy mắt, bỏ yêu cầu xoay/lắc đầu, tăng tốc trích xuất)
- **Phân loại:** `Cải tiến (Update)`
- **Mức độ rủi ro:** `P1` (Luồng thu thập mẫu đăng ký và xác thực sống Face AI phía client; giữ nguyên 100% ngưỡng so khớp `0.45/0.48/0.46`, `FACE_CLONE_MIN_DISTANCE = 0.0002`, mã hóa `AES-256-GCM`, xác thực 1:1 cho Admin ở server)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Bỏ hoàn toàn yêu cầu xoay/lắc đầu khi đăng ký khuôn mặt (`src/face-auth-ui.js` — `openFaceEnrollModal`)**: Thay thế quy trình xoay trái/phải 3 góc mặt + hai khoảng nghỉ `450ms` bằng quy trình **Nhìn thẳng và nháy mắt 1 lần** dùng `createDualSignalBlinkTracker` + `createEyeMotionAnalyzer`. Chụp mẫu 1/3 ngay ở khung hình chính diện đầu tiên và trích xuất sẵn vector mẫu 1 (`preSample1Promise`) trong lúc chờ người dùng chớp mắt; sau khi xác nhận 1 lần nháy mắt tự nhiên, chụp tiếp mẫu 2/3 và mẫu 3/3 cách nhau `>= 140ms` (đảm bảo khung hình mới và mắt mở rõ), giữ nguyên kiểm tra ảnh tối và đa khuôn mặt.
  - **Tăng tốc độ nhận diện & độ ổn định (`src/face-auth-client.js`, `src/face-auth-ui.js`)**:
    - `triggerWarmup` làm nóng sẵn shader WebGL cho **cả `128px` (theo dõi chớp mắt) và `192px` (trích xuất vector 128-D)** ngay khi nạp mô hình (có giới hạn `4500ms` tránh treo), đồng thời bổ sung dự phòng chuyển CPU tự động (`5000ms`) cho luồng theo dõi `128px` nếu GPU WebGL bị treo.
    - Tinh chỉnh độ nhạy `createDualSignalBlinkTracker` (`minCloseElapsed >= 50ms`, ngưỡng tương phản mắt khi đeo kính `0.83`) để nhận cú chớp mắt tự nhiên nhanh hơn nhưng vẫn chặn rung nhiễu `< 50ms`.
    - Bỏ việc reset bộ đếm nháy mắt khi rớt nhận diện 1 khung hình thoáng qua ở `openFaceLoginModal` (chỉ reset khi mất mặt liên tiếp `>= 4` khung hình hoặc có từ 2 mặt trở lên).
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `src/face-auth-ui.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/asset-cache-safety.test.ts tests/exam-critical-integrity.test.ts` đạt `33/33`; kiểm thử Chromium xác thực nạp mô hình, pipeline `128px`/`192px`, chuỗi nháy mắt `55ms`, giao diện modal đăng ký mới (`0` lỗi console/JS); `compile_applet` và `lint_applet` đạt.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-22] — Phiên bản / Mốc: `v1.0.32-MOBILE-NAV-BOTTOM-CLEARANCE` (Nâng chữ menu ngang điện thoại lên cao khỏi mép dưới)
- **Phân loại:** `Cập nhật UI/UX (Update)`
- **Mức độ rủi ro:** `P3` (Chống che lấp nhãn chữ và dấu tiếng Việt ở cạnh dưới trên màn hình điện thoại)
- **Tóm tắt thay đổi kỹ thuật:**
  - Tăng khoảng nâng đáy nút lên `pb-2.5` kết hợp `max(env(safe-area-inset-bottom, 0px), 2px)` giúp toàn bộ 5 nhãn chữ (bao gồm `Ôn tập kiểm tra`) nằm cao hơn mép đáy tối thiểu `12px`.
  - Đổi `leading-none` sang `leading-[1.35] py-px` và dùng `-mt-4` trên nút tròn trung tâm để không đẩy dòng chữ xuống cũng như không cắt mất dấu nặng/chân chữ tiếng Việt (`ậ`, `ệ`, `p`) khi dùng `truncate`.
- **Tệp / Module mã nguồn chính liên quan:** `index.html`, `src/style.css`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** Kiểm thử Chromium trên `360×640`, `375×667`, `412×915` (`minBottomClearancePx: 12`, `clippedH: false`, `clippedV: false`, `allAligned: true`, `centerHigherThanBarPx: 9–10`, `0` lỗi JS), `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-22] — Phiên bản / Mốc: `v1.0.31-MOBILE-NAV-BALANCE` (Tinh chỉnh cân đối icon, chữ và khoảng lùi hai biên của menu ngang điện thoại)
- **Phân loại:** `Cập nhật UI/UX (Update)`
- **Mức độ rủi ro:** `P3` (Điều chỉnh thẩm mỹ và khoảng cách mép hiển thị trên điện thoại)
- **Tóm tắt thay đổi kỹ thuật:**
  - Tăng khoảng lùi lề hai bên (`px-2.5 min-[375px]:px-3.5`) kết hợp phân bổ cột đối xứng `0.8 / 1.2 / 1 / 1.2 / 0.8` để kéo 2 tab ngoài (`Kết quả` và `Tài khoản`) vào trong vùng an toàn cách mép màn hình (`16–28px`), tránh sát viền cong điện thoại mà vẫn giữ nút trung tâm lệch tâm `0px`.
  - Đồng bộ chiều cao & kiểu dáng icon bên cạnh (khung bo góc `w-8 h-6`, nền xanh ngọc nhạt khi active), chuyển nút nổi bật chính giữa sang hình tròn bo trắng cân đối và căn tất cả nhãn chữ thẳng hàng đáy không cắt chữ ở cả `360px`, `375px` và `412px`.
- **Tệp / Module mã nguồn chính liên quan:** `index.html`, `src/style.css`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** Kiểm thử Chromium trên `360×640`, `375×667`, `412×915` (`allAligned: true`, `allUnclipped: true`, `centerBadgeCenterDiffPx: 0`, lề trái/phải vào trong `16–28px`, `0` lỗi JS), `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-22] — Phiên bản / Mốc: `v1.0.30-MOBILE-BOTTOM-NAV` (Menu ngang phía dưới tối ưu cho giao diện điện thoại)
- **Phân loại:** `Cập nhật UI/UX (Update)`
- **Mức độ rủi ro:** `P2` (Bổ sung điều hướng di động `< 768px`, tự động ẩn khi làm bài thi/toàn màn hình)
- **Tóm tắt thay đổi kỹ thuật:**
  - Thêm `#mobile-bottom-nav` (`md:hidden fixed bottom-0`, cao `52px` gọn nhẹ kèm `env(safe-area-inset-bottom)`) chứa đúng 5 tab: `Kết quả`, `Cuộc thi trực tuyến`, `Ôn tập kiểm tra` (nằm chính giữa `0px` lệch tâm, nâng cao hơn `7px` bằng badge xanh ngọc nổi bật), `QL tài liệu`, và `Tài khoản`.
  - Đồng bộ trạng thái active qua `updateMobileBottomNavActive(tabName)` trong `switchTab`, bổ sung `window.switchMobileBottomTab` (mở modal tài khoản hoặc đăng nhập nếu chưa đăng nhập) và padding đáy `pb-16 md:pb-0` chống che footer.
  - Tự động ẩn `#mobile-bottom-nav` khi vào chế độ toàn màn hình hoặc khi `#exam-interface` đang mở bài thi.
- **Tệp / Module mã nguồn chính liên quan:** `index.html`, `src/style.css`, `src/main.js`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** Kiểm thử Chromium trên 3 kích thước (`1280×800` ẩn hoàn toàn, `375×667` & `360×640` thẳng hàng, không cắt chữ, tâm nút giữa lệch `0px`, chuyển cả 5 tab hoạt động với `0` lỗi JS), `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-22] — Phiên bản / Mốc: `v1.0.29-LOGIN-CLEAR-BUTTONS` (Thêm icon `×` xóa nhanh trong ô tài khoản và mật khẩu)
- **Phân loại:** `Cập nhật UI/UX (Update)`
- **Mức độ rủi ro:** `P3` (Thay đổi giao diện form đăng nhập, không đụng logic xác thực/chấm điểm)
- **Tóm tắt thay đổi kỹ thuật:**
  - Bổ sung nút icon `×` kích thước nhỏ gọn (`w-6 h-6` / SVG `w-3.5 h-3.5`) đặt bên phải ô `#login-username` và bên trái nút mắt ẩn/hiện mật khẩu của `#global-admin-password` (kèm padding phải `pr-10` và `pr-[4.5rem]` chống đè chữ).
  - Bổ sung `window.syncLoginClearButton` & `window.clearLoginInput` giúp tự ẩn nút `×` khi ô trống, hiện khi có dữ liệu, xóa sạch nội dung và đưa con trỏ focus lại vào ô khi bấm.
- **Tệp / Module mã nguồn chính liên quan:** `src/main.js`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** Kiểm thử trực tiếp trên Chromium headless (`showAdminLoginModal`: ẩn/hiện tự động, xóa sạch giá trị và focus lại ô, không trùng lắp vị trí với nút ẩn/hiện mật khẩu, `0` lỗi console), `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-22] — Phiên bản / Mốc: `v1.0.28-FACE-ZERO-BLINDSPOT` (Rà soát vòng 3 & loại bỏ 4 góc khuất cuối cùng trước triển khai Camera AI)
- **Phân loại:** `Sửa lỗi (Fix) / Bảo mật (Security) / Độ ổn định (Reliability)`
- **Mức độ rủi ro:** `P1` (Bảo vệ tính toàn vẹn cache mô hình AI, phiên challenge đăng ký, trạng thái `pre-blink` khi đổi người và đồng bộ quyền JWT local)
- **Tóm tắt thay đổi kỹ thuật (Round 3 Audit & Fix):**
  1. **Chống đầu độc cache mô hình AI hai tầng (`src/face-auth-client.js`, `public/sw.js`):** Bổ sung `isPoisonedModelResponse()` và kiểm tra `minValidBytes` (`1000` byte cho `.bin`, `10` byte cho `.json`) trên cả nhánh đọc và ghi của `cachedModelFetch()` cũng như Service Worker `/models/*` (tự động xóa bản ghi `text/html` lỗi đã lỡ lưu và từ chối ghi phản hồi HTML/cụt byte vào `kttt-face-models-v3`).
  2. **Tự làm mới challenge đăng ký hết hạn (`src/face-auth-ui.js`):** Ghi nhận `challengeFetchedAtMs` trong `openFaceEnrollModal`; nếu người dùng đọc thông báo đồng ý quá `60_000ms` mới bấm `"Bắt đầu quét"`, hệ thống tự lấy challenge mới thay vì lỗi hết hạn TTL 2 phút.
  3. **Chống lẫn vector khi đổi người hoặc mất mặt giữa chừng (`src/face-auth-ui.js`):** Trong `resetBlinkFlow()`, luôn tăng `preBlinkCaptureId` và xóa `preBlinkPromise`/`preBlinkReady`/`preBlinkFatalError`/`hasCanvas1` kể cả khi `extractBusy === true` (vẫn giữ cờ khóa GPU nhưng loại bỏ sạch kết quả trích xuất cũ nếu có người thứ hai lọt vào khung hoặc mất mặt).
  4. **Đồng bộ JWT Express cục bộ với Edge (`server.ts`):** Bổ sung `is_vip: Boolean(Number(acct.is_vip || 0))` vào payload JWT khi ký lại phiên đăng nhập `/api/face/login` trên máy chủ local để khớp 100% với `functions/api/face/login.ts`.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `public/sw.js`, `src/face-auth-ui.js`, `server.ts`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `33/33` test tự động (`tests/face-auth.test.ts`, `tests/asset-cache-safety.test.ts`, `tests/exam-critical-integrity.test.ts`), Chromium headless chạy trọn chuỗi `loadFaceApi` + warmup + tự chữa cache bị đầu độc `text/html` (`recoveredCt: application/json`, `recoveredIsJson: true`, `loadAndWarmupMs: 1631`) + `analyzeFaceFrame` + `extractFaceDescriptor128` + `createEyeMotionAnalyzer` + `captureFaceCropSquare` (`256×256`, `CANVAS/IMG/VIDEO`, `ERRORS_COUNT: 0`), `compile_applet`, `lint_applet`. *(Chưa kiểm thử trên camera vật lý & Production sau deploy.)*
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-22] — Phiên bản / Mốc: `v1.0.27-FACE-DEEP-AUDIT-FIX` (Rà soát chuyên sâu & gia cố cuối cùng trước triển khai Camera AI)
- **Phân loại:** `Sửa lỗi (Fix) / Độ chính xác (Accuracy) / Bảo mật (Security)`
- **Mức độ rủi ro:** `P1` (Hoàn thiện chống va chạm GPU, độ chính xác cắt khung mặt, lọc nhiễu nháy mắt và bảo vệ cache `/models/*`)
- **Tóm tắt thay đổi kỹ thuật (Audit & Fix):**
  1. **Chống va chạm shader WebGL (`src/face-auth-client.js`):** Đợi `triggerWarmup(faceapi)` hoàn tất trong `loadFaceApi`, nuốt lỗi muộn trong `withTimeout()` để tránh `unhandledRejection` sau timeout, và gọi `net.dispose(false)` an toàn khi mất ngữ cảnh WebGL.
  2. **Tăng độ chính xác nhận diện (`src/face-auth-client.js`, `src/face-auth-ui.js`):** Thêm `captureFaceCropSquare()` cắt vuông `1.9×` xoay quanh đúng hộp mặt đã dò (kẹp biên video, không méo, không cụt tai/cằm trên cả điện thoại dọc lẫn webcam laptop ngang); hạ `tooFar` (`0.17 / 0.19`) để không kẹt trên webcam máy tính; chặn chụp khi `|yaw| > 0.28`; dùng ngưỡng dò `0.38` ổn định cho cả `v1` và `v2`.
  3. **Chống nháy mắt giả & trộn người (`src/face-auth-client.js`, `src/face-auth-ui.js`):** Siết ngưỡng giảm/mở EAR (`0.84` / `0.032` / `60ms`) và lọc nhiễu trước khi cập nhật baseline để tránh chụp `v2` lúc mắt mờ/đang nheo; tự reset trạng thái khi mất mặt ≥4 khung hình liên tiếp; không lặp timeout kép khi `preBlink` lỗi nghiêm trọng.
  4. **Chống đầu độc cache mô hình (`functions/_middleware.ts`):** Thêm `isStaticModelAssetPath()` trả `404 no-store` nếu Cloudflare trả `text/html` hoặc `status >= 400` cho tài nguyên dưới `/models/*`.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `src/face-auth-ui.js`, `functions/_middleware.ts`, `tests/face-auth.test.ts`, `tests/asset-cache-safety.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** 33/33 test tự động (`tests/face-auth.test.ts`, `tests/asset-cache-safety.test.ts`, `tests/exam-critical-integrity.test.ts`), kiểm thử tương thích ngược `AES-256-GCM` + JSON cũ (`DEEP_CRYPTO_COEXISTENCE_OK`), Chromium headless chạy trọn `loadFaceApi` + warmup + `analyzeFaceFrame` + `extractFaceDescriptor128` + `createEyeMotionAnalyzer` với `0` lỗi, `compile_applet`, `lint_applet`. *(Chưa kiểm thử bằng webcam thật trên thiết bị vật lý & Production sau deploy.)*
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-22] — Phiên bản / Mốc: `v1.0.26-FACE-HYBRID-FAST-VAULT` (Kiến trúc lai Camera AI: thuần `face-api` ~6.8 MB, sửa `Illegal constructor`, Pre-Blink & mã hóa `AES-256-GCM`)
- **Phân loại:** `Sửa lỗi (Fix) / Hiệu năng (Perf) / Bảo mật (Security)`
- **Mức độ rủi ro:** `P1` (Giữ nguyên 100% vector L2 128-D, ngưỡng `0.45`/`0.48`/`0.46`/`margin 0.05`, Admin 1:1 bắt buộc, tách tenant và tương thích ngược dữ liệu JSON cũ trong CSDL)
- **Tóm tắt thay đổi kỹ thuật (Root Cause & Fix):**
  - **Sửa triệt để lỗi `TypeError: Failed to construct 'HTMLCanvasElement': Illegal constructor`:** Nguyên nhân do `faceapi.env.monkeyPatch({ fetch })` không truyền tường minh `createCanvasElement`/`createImageElement`/`createVideoElement`, khiến `@vladmandic/face-api` ghi đè thành `() => new HTMLCanvasElement()`. Đã thay bằng `buildSafeFaceApiEnvPatch()` giữ nguyên `document.createElement(...)`.
  - **Thuần `@vladmandic/face-api` (~6.8 MB raw), bỏ runtime MediaPipe (~17.6 MB):** Triệt tiêu hoàn toàn xung đột 2 engine WebGL/WASM trên Android Chrome/WebView và giảm ~72% dung lượng tải mô hình lần đầu (vẫn giữ file tĩnh `/public/models/mediapipe*` để đảm bảo rollback an toàn).
  - **Tăng tốc & chống giả mạo kép (`src/face-auth-client.js`, `src/face-auth-ui.js`):** Bổ sung WebGL Warmup (`128×128`), Dual-Resolution (`128px` theo dõi / `192px` trích xuất), **Speculative Pre-Blink Capture** (có khóa `extractBusy` chống đụng độ WebGL) và **Dual-Signal Blink Liveness** (EAR phân vị 72%/12 mẫu + `eyeContrast` & lưới luma `8×8` trên canvas `80×60`).
  - **Gia cố backend (`src/face-auth-core.ts`, `functions/api/face/enroll.ts`, `functions/api/face/login.ts`, `functions/api/face/status.ts`):** Bổ sung `computeFaceCentroid128` + `centroidDistance` để phân xử hòa mà không nới ngưỡng gốc, và mã hóa **`AES-256-GCM`** (`v1.<iv>.<cipher>`) khi lưu mẫu mới (`encryptFacePayload`), đồng thời giải mã tương thích ngược cả bản ghi JSON cũ (`decodeStoredFaceVectors`, fail-closed `[]` nếu sai khóa/hỏng).
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `src/face-auth-ui.js`, `src/face-auth-core.ts`, `functions/api/face/enroll.ts`, `functions/api/face/login.ts`, `functions/api/face/status.ts`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Cập nhật phiên bản hồ sơ `v1.0.26-FACE-HYBRID-FAST-VAULT`.
  - `CHANGELOG_HO_SO.md`: Ghi nhận nguyên nhân gốc, giải pháp và bằng chứng kiểm chứng.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/asset-cache-safety.test.ts tests/exam-critical-integrity.test.ts`, kiểm tra Chromium headless `monkeyPatch`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-22] — Phiên bản / Mốc: `v1.0.25-CLOUDFLARE-ASSET-CACHE-GUARD` (Khắc phục sự cố trắng nội dung Production `testpro.id.vn` do Edge cache HTML fallback cho `/assets/*.js`)
- **Phân loại:** `Sửa lỗi (Fix) / Hạ tầng (Ops)`
- **Mức độ rủi ro:** `P0` (Khắc phục lỗi không tải được JS chính trên Production do Cloudflare Edge cache `200 text/html` dưới khóa `immutable` 1 năm)
- **Tóm tắt thay đổi kỹ thuật (Root Cause & Fix):**
  - **Nguyên nhân gốc đã kiểm chứng trực tiếp trên `https://testpro.id.vn/`:**
    1. Right sau deploy `d9d7dedf434e9ed694b9ca098b47a0d7ad0ad001` (`2026-12-22T10:09:14Z`), yêu cầu CORS cho `/assets/index-B1UwqiHP.js` kèm `Origin: https://testpro.id.vn` (tự sinh từ `<script type="module" crossorigin>`) lúc `10:09:47Z` nhận SPA fallback `index.html` (`200 text/html; charset=utf-8`).
    2. Vì `public/_headers` đặt `/assets/*` là `Cache-Control: public, max-age=31536000, immutable` vô điều kiện, Cloudflare Edge (`SIN`) đã cache bản HTML lỗi này suốt 1 năm (`cf-cache-status: HIT`), khiến trình duyệt chặn module script do sai MIME (`text/html`) và chỉ hiện khung HTML tĩnh trống.
    3. Xác minh chéo: `GET /assets/index-B1UwqiHP.js` kèm `Origin: https://testpro.id.vn` trả `200 text/html` (`age: 634`, `HIT`); kèm `?cb=1` hoặc không `Origin` trả `200 application/javascript` (`43,466 B`); `GET /assets/nonexistent-check-123.js` trả `200 text/html` kèm `immutable`.
  - **Khắc phục triệt để:**
    1. **`public/_headers`:** Đổi `/assets/*` từ `public, max-age=31536000, immutable` sang `public, max-age=0, must-revalidate` (giữ nguyên `/models/*` `immutable`).
    2. **`functions/_middleware.ts`:** Thêm `isStaticBundleAssetPath()` chặn mọi phản hồi `status >= 400` hoặc `Content-Type: text/html` cho tài nguyên tĩnh dưới `/assets/*` và trả về `404` kèm `Cache-Control: no-store, no-cache, must-revalidate, max-age=0`, không ảnh hưởng SPA fallback cho các đường dẫn tenant (`/:slug`).
    3. **`tests/asset-cache-safety.test.ts`:** Bổ sung bộ test hồi quy xác minh `public/_headers` và middleware bảo vệ `/assets/*`.
- **Tệp / Module mã nguồn chính liên quan:** `public/_headers`, `functions/_middleware.ts`, `tests/asset-cache-safety.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Cập nhật phiên bản hồ sơ `v1.0.25-CLOUDFLARE-ASSET-CACHE-GUARD`.
  - `CHANGELOG_HO_SO.md`: Ghi nhận nguyên nhân gốc, giải pháp và bằng chứng kiểm chứng.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/asset-cache-safety.test.ts tests/security-hardening-round2.test.mjs tests/web-push.test.ts tests/face-auth.test.ts`, `compile_applet`, `lint_applet`.
- **Khắc phục tức thời trước khi redeploy:** Purge cache URL `https://testpro.id.vn/assets/index-B1UwqiHP.js` (hoặc Purge Everything) trên Cloudflare Dashboard của domain `testpro.id.vn`.
- **Tác nhân thực hiện:** AI Coding Agent

### [2026-12-22] — Phiên bản / Mốc: `v1.0.24-FACE-DIRECT-MEDIAPIPE-ALIGN` (Phân tích chuyên sâu & bỏ hoàn toàn TinyFaceDetector/Landmark68 trên Android)
- **Phân loại:** `Sửa lỗi (Fix) / Tối ưu thuật toán (Algo/Perf)`
- **Mức độ rủi ro:** `P1` (Giữ nguyên 100% vector 128-D dLib tương thích CSDL cũ, không yêu cầu đăng ký lại; loại bỏ 2/3 mạng nơ-ron dư thừa và nguyên nhân treo shader GLSL `WEBGL_PACK` trên Android)
- **Tóm tắt thay đổi kỹ thuật (Root Cause & Fix):**
  - **Phân tích lỗi `(cpu-after-webgl-timeout, 15s)`:** Trước đó nhãn thời gian được tính lúc WebGL quá `15s`, sau đó nhánh dự phòng CPU thuần JS chạy ResNet-34 (~1.2 GFLOPs) tiếp tục quá `35s` (tổng thực tế ~`50s`). Nguyên nhân gồm 3 lớp chồng nhau: (1) `TinyFaceDetector.locateFaces()` gọi `dataSync()`/`arraySync()` đồng bộ gây nghẽn pipeline GPU; (2) `WEBGL_PACK = true` mặc định của TF.js 4.22 khiến trình biên dịch shader GLSL Mali/Adreno bị treo; (3) `tf.cpu` thuần JS không có SIMD nên không thể chạy ResNet-34 trong thời gian thực trên điện thoại.
  - **Khắc phục triệt để (`src/face-auth-client.js`, `src/face-auth-ui.js`):**
    1. **Cắt mặt dLib `150×150` trực tiếp từ 478 điểm MediaPipe (`computeDlibAlignedCropBox`, `captureAlignedFaceFromMediaPipe`)** khớp đúng công thức `alignDlib()` của `face-api` (`Eo=0.45, Fo=0.50, Do=0.43`) từ khung video gốc, rồi gọi thẳng **`faceRecognitionNet.computeFaceDescriptor(aligned150)`** (`extractDescriptorFromAligned150`) — **bỏ qua 100% `TinyFaceDetector` & `FaceLandmark68Net`** ở cả Đăng ký lẫn Đăng nhập (giữ nguyên fallback cũ nếu thiết bị không có MediaPipe).
    2. **Tắt `WEBGL_PACK` & `WEBGL_FORCE_F16_TEXTURES` trên Android** trước khi khởi tạo backend WebGL để biên dịch shader nhẹ, nhanh và không deadlock trên GPU Mali/Adreno.
    3. **Sửa lỗi đo thời gian động trong `withExtractTimeout()`** (nhận hàm factory `() => msg`) để hiển thị đúng tổng thời gian thực tế nếu có lỗi.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `src/face-auth-ui.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/exam-critical-integrity.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-22] — Phiên bản / Mốc: `v1.0.23-FACE-ANDROID-SINGLE-GPU` (Loại bỏ lỗi "Trích xuất khuôn mặt quá chậm trên thiết bị này" trên Android)
- **Phân loại:** `Sửa lỗi (Fix) / Hiệu năng (Perf)`
- **Mức độ rủi ro:** `P1` (Tối ưu phân bổ GPU/WASM giữa MediaPipe và `face-api` trên Android; giữ nguyên 100% độ chính xác 128-D và bảo mật máy chủ)
- **Tóm tắt thay đổi kỹ thuật (Root Cause & Fix):**
  - **Bằng chứng xác nhận:** Ở `v1.0.22`, thiết bị chạm đúng thông báo `Trích xuất khuôn mặt quá chậm trên thiết bị này.` — tức sau `6s` WebGL bị ngắt sớm (khi đang tranh chấp 2 ngữ cảnh WebGL với MediaPipe `delegate: 'GPU'` và biên dịch shader lần đầu), sau đó rơi về `cpu` (chậm do chạy thuần JS ResNet-34) và vượt ngưỡng `18s`.
  - **Giải pháp triệt để (`src/face-auth-client.js`):**
    1. Trên **Android (`isAndroidDevice()`)**, chạy MediaPipe `FaceLandmarker` bằng **`delegate: 'CPU'` (WASM SIMD)** để **nhường trọn 100% GPU cho `face-api` ResNet-34** (triệt tiêu hoàn toàn xung đột 2 ngữ cảnh WebGL). Máy tính vẫn ưu tiên `GPU → fallback CPU`.
    2. Nâng giới hạn `EXTRACT_WEBGL_TIMEOUT_MS` từ `6s` → **`15s`** (tránh cắt ngang lần biên dịch shader WebGL đầu tiên) và `EXTRACT_CPU_TIMEOUT_MS` từ `18s` → **`35s`**.
    3. Gắn nhãn chẩn đoán ngắn gọn `(${mode}, ${secs}s)` **chỉ** trong thông báo lỗi timeout để truy nguyên ngay nếu còn thiết bị đặc thù gặp sự cố.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/exam-critical-integrity.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-22] — Phiên bản / Mốc: `v1.0.22-FACE-EXTRACT-SAFE-FALLBACK` (Khắc phục đứng ở "Đang phân tích mẫu 1/3..." do kẹt WebGL sau MediaPipe)
- **Phân loại:** `Sửa lỗi (Fix) / Độ tin cậy (Reliability)`
- **Mức độ rủi ro:** `P1` (Bảo vệ quá trình trích xuất vector 128-D cho cả Đăng ký lẫn Đăng nhập khuôn mặt AI; giữ nguyên 100% độ tương thích vector và kiểm tra bảo mật phía máy chủ)
- **Tóm tắt thay đổi kỹ thuật (Root Cause & Fix):**
  - **Bằng chứng xác nhận từ người dùng:** Ở `v1.0.21`, pha chụp 3 góc MediaPipe đã vượt qua nhanh và dừng đúng ở `Đang phân tích mẫu 1/3...` — tức ngay bên trong `extractFaceDescriptor128()` khi TF.js WebGL chạy ngay sau MediaPipe WebGL2 trên GPU Android (mất/treo ngữ cảnh WebGL hoặc đồng bộ backing store `willReadFrequently`).
  - **Sửa triệt để tại `src/face-auth-client.js`:**
    1. Sao chép ảnh đầu vào sang canvas 2D sạch (`copyToCleanCanvas`, không `willReadFrequently`) trước khi đưa vào TF.js.
    2. Kiểm tra trực tiếp `isWebglContextLost()` trước khi chạy.
    3. Bọc `extractFaceDescriptor128()` bằng timeout cứng **`6s` cho WebGL**; nếu WebGL lỗi, mất ngữ cảnh hoặc treo quá 6s thì tự động gọi `switchFaceApiToCpu()` (nạp lại trọng số trực tiếp từ Cache API `kttt-face-models-v3` không tốn mạng) và hoàn tất an toàn trên CPU (giới hạn `18s`, ghi nhớ `faceApiForcedCpu` cho cả phiên).
  - **Cải thiện phản hồi UI (`src/face-auth-ui.js`):** Nhường 1 nhịp vẽ `40ms` trước khi gọi trích xuất để GPU xả xong khung MediaPipe và sơn chữ ngay; hiển thị `(tối ưu)...` nếu máy tự chuyển sang chế độ tương thích CPU (áp dụng chung cho cả Đăng ký và Đăng nhập).
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `src/face-auth-ui.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/exam-critical-integrity.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-22] — Phiên bản / Mốc: `v1.0.21-FACE-ENROLL-DECOUPLED` (Khắc phục đứng ở "Mẫu 1/3: Nhìn thẳng vào camera" khi Đăng ký khuôn mặt AI)
- **Phân loại:** `Sửa lỗi (Fix) / Hiệu năng (Perf)`
- **Mức độ rủi ro:** `P1` (Tách hoàn toàn pha quét MediaPipe khỏi pha trích xuất ResNet-34 giống hệt luồng Đăng nhập nhanh; giữ nguyên 100% kiểm tra sinh trắc 1-1 phía máy chủ)
- **Tóm tắt thay đổi kỹ thuật (Root Cause & Fix):**
  - **Nguyên nhân gốc:** Trong `v1.0.20`, `openFaceEnrollModal` gọi `extractFaceDescriptor128` (TinyFaceDetector + Landmark68 + ResNet-34 trên TF.js WebGL) **ngay bên trong vòng lặp `requestAnimationFrame` đang chạy `MediaPipe.detectForVideo`**, khiến GPU Android tranh chấp ngữ cảnh WebGL và biên dịch shader lần đầu không có trạng thái chờ → màn hình đứng im ở `Mẫu 1/3: Nhìn thẳng vào camera`.
  - **Cách sửa triệt để (`src/face-auth-ui.js`):** Tách hẳn thành 2 pha y hệt `openFaceLoginModal`:
    1. **Pha 1 (siêu nhanh <5ms/frame):** Chỉ chạy MediaPipe (hoặc `detectFaceLandmarksFast` ở máy cũ) để chụp lưu 3 khung hình (`sampleCanvases`) đạt chuẩn căn giữa, độ sáng và góc xoay (`Nhìn thẳng` → `Xoay trái nhẹ` → `Xoay phải nhẹ`).
    2. **Pha 2 (tuần tự, có tiến trình trực quan):** Sau khi tắt vòng lặp camera AI mới chạy `extractFaceDescriptor128` lần lượt cho mẫu 1/3 → 2/3 → 3/3 (kèm retry `inputSize: 320, scoreThreshold: 0.30` cho góc nghiêng nhẹ), hiển thị `Đang phân tích mẫu X/3...` rồi kiểm tra chống ảnh tĩnh (`>= 0.002`) / đồng nhất (`<= 0.50`) trước khi gửi `/api/face/enroll`.
  - **Nới ngưỡng khung dọc cho điện thoại Android (`src/face-auth-client.js`):** Hạ nhẹ ngưỡng `faceWidthRatio` (`0.14`) / `faceHeightRatio` (`0.16`) và biên căn giữa (`0.15..0.85`), bổ sung cờ `tooFar` để nhắc rõ *"Đưa mặt lại gần hơn chút"*.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-ui.js`, `src/face-auth-client.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/exam-critical-integrity.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-22] — Phiên bản / Mốc: `v1.0.20-FACE-ENROLL-MEDIAPIPE` (Nâng cấp Đăng ký khuôn mặt AI đồng bộ tốc độ với Đăng nhập)
- **Phân loại:** `Cập nhật (Update) / Hiệu năng (Perf)`
- **Mức độ rủi ro:** `P1` (Nâng cấp luồng client đăng ký khuôn mặt sang MediaPipe + Cache API `v3`; giữ nguyên 100% kiểm tra sinh trắc 1-1 và bảo mật phía máy chủ)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Đồng bộ `loadFullFaceLoginModels` cho luồng Đăng ký (`src/face-auth-ui.js`, `src/face-auth-client.js`):** Nạp song song cả MediaPipe + `face-api` qua Cache API `kttt-face-models-v3`, khắc phục lỗi thanh **`Đang tải: XX%`** có thể bị lệch khi chuyển qua từ tab đăng nhập; bổ sung cờ nội bộ `_combined` để lời gọi `loadFaceApi()` độc lập luôn đặt lại đúng `FACE_API_TOTAL_BYTES`.
  - **MediaPipe dẫn hướng 3 góc quay siêu nhanh (`src/face-auth-client.js`, `src/face-auth-ui.js`):** Thêm `getHeadPoseFromMediaPipe()` kiểm tra độ căn giữa, độ rộng khung mặt và góc xoay đầu (yaw) trước khi gọi ResNet-34 (`extractFaceDescriptor128`), chỉ trích xuất vector 128-D **đúng 1 lần mỗi góc đạt chuẩn** thay vì chạy nặng trên mọi khung hình; có fallback tự động sau `1.8s–2.2s` để không kẹt do gương camera trước và giữ nguyên vòng lặp dự phòng nếu máy cũ không hỗ trợ MediaPipe WASM.
  - **Dùng chung timestamp MediaPipe đơn điệu & chống kẹt Android (`src/face-auth-ui.js`):** Đưa `lastMediaPipeTs` lên phạm vi module để không bao giờ xung đột khi dùng chung 1 instance `FaceLandmarker` giữa Đăng ký và Đăng nhập; bổ sung tự đánh thức `video.play()` và `nowMs - lastProcessedMs >= 180` cho vòng lặp đăng ký.
  - **Tải trước cả MediaPipe khi mở Tài khoản (`src/main.js`):** Cập nhật `showUserInfoModal()` gọi `preloadFaceModels({ includeMediaPipe: true })` (vẫn bỏ qua khi bật tiết kiệm dữ liệu / mạng `2g`).
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `src/face-auth-ui.js`, `src/main.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/exam-critical-integrity.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.19-FACE-MEDIAPIPE-RESTORED` (Khôi phục MediaPipe làm bộ dò chính & khắc phục kẹt Android Chrome/App)
- **Phân loại:** `Sửa lỗi (Fix) / Hiệu năng (Perf)`
- **Mức độ rủi ro:** `P1` (Khôi phục kiến trúc MediaPipe chính + `face-api` định danh song song kèm Cache-First `v3` và chống kẹt video Android WebView; giữ nguyên 100% quy tắc bảo mật phía máy chủ)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Khôi phục MediaPipe FaceLandmarker làm bộ dò chính (`src/face-auth-client.js`, `src/face-auth-ui.js`):** Nạp song song cả MediaPipe lẫn `face-api` qua `loadFullFaceLoginModels()`; nạp `face_landmarker.task` qua `cachedModelFetch` rồi truyền thẳng `modelAssetBuffer` (`Uint8Array` + `.slice(0)` khi fallback CPU) để tránh tải trùng 2 lần và hoạt động bền vững trên Android Capacitor WebView.
  - **Thống nhất Cache API `kttt-face-models-v3` (`public/sw.js`, `src/face-auth-client.js`):** Tự động dọn sạch mọi bản cache `v1`/`v2` cũ khi Service Worker kích hoạt; xóa triệt để `content-encoding` / `content-length` trước khi lưu cả ở client lẫn SW; tiến trình **`Đang tải: XX%`** nay tính đúng theo tổng dung lượng thực của cả hai mô hình.
  - **Chống kẹt bước "Nhìn thẳng vào camera" trên Android (`src/face-auth-ui.js`):** Bổ sung `playsinline` + `webkit-playsinline`, đợi `loadedmetadata`/`loadeddata` với `videoWidth > 0`, tự đánh thức `video.play()` khi Android WebView tạm dừng autoplay, và không khóa cứng theo `video.currentTime` (`nowMs - lastProcessedMs >= 180`). Giữ EAR 256px tự hiệu chuẩn làm dự phòng nếu máy quá cũ không chạy được MediaPipe WASM.
  - **Preload thông minh (`src/main.js`):** Khi chuyển sang tab **Khuôn mặt AI** (nếu mạng tốt và không bật tiết kiệm dữ liệu), âm thầm tải trước trọn bộ MediaPipe + `face-api`.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `src/face-auth-ui.js`, `public/sw.js`, `src/main.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/exam-critical-integrity.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.18-FACE-DETECT-FIX` (Khắc phục lỗi Camera AI nhận diện chậm / không bắt khuôn mặt sau bản v1.0.16–v1.0.17)
- **Phân loại:** `Sửa lỗi (Fix) / Hiệu năng (Perf)`
- **Mức độ rủi ro:** `P1` (Khắc phục 4 nguyên nhân gốc trong client nhận diện khuôn mặt; giữ nguyên 100% logic xác thực/bảo mật phía server)
- **Tóm tắt thay đổi kỹ thuật (Root Cause & Fix):**
  1. **Sửa lỗi cache `content-encoding` bị lưu kèm dữ liệu đã giải nén (`src/face-auth-client.js`, `public/sw.js`):** Xóa `content-encoding` & `content-length` cũ trước khi ghi vào Cache API và nâng tên cache lên `kttt-face-models-v2` để tự dọn sạch mọi bản cache `v1` lỗi.
  2. **Loại bỏ tình trạng nghẽn GPU/WebGL giữa vòng lặp quét (`src/face-auth-client.js`, `src/face-auth-ui.js`):** Gỡ bỏ `computeFaceDescriptor(150×150)` khỏi warm-up và gỡ bỏ việc chạy song song ResNet-34 (`schedulePreExtract1`) trong lúc người dùng đang nháy mắt; trả về camera trước `640×480` (giảm 2.25× chi phí copy khung hình so với `960×720` mà vẫn nét gấp 1.8× so với crop `256×256`).
  3. **Sửa lỗi nháy mắt EAR không bắt được mặt/mắt (`src/face-auth-client.js`, `src/face-auth-ui.js`):** Nâng khung dò từ `160×160` (`inputSize: 160`) lên **`256×256` (`inputSize: 224, scoreThreshold: 0.38`)**; thay ngưỡng cứng `EAR_OPEN_MIN = 0.25` bằng **`computeAdaptiveEarThresholds`** (tự hiệu chuẩn đường cơ sở từ 3 khung hình mắt mở tự nhiên của chính người dùng, nhận chuẩn cả mắt hẹp, đeo kính lẫn góc laptop); đo độ sáng ở **60% vùng giữa khuôn mặt** (`>= 28`) thay vì cả tóc/nền tối.
  4. **Trích xuất tuần tự 2 vector sau khi nháy mắt xong** với cùng ngưỡng `scoreThreshold: 0.38` (cả ở luồng Đăng ký lẫn Đăng nhập) để tránh trượt ở bước cuối.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `src/face-auth-ui.js`, `public/sw.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.17-FACE-RING-PROGRESS` (Khung tròn Camera AI lớn hơn & tiến trình `%` siêu gọn)
- **Phân loại:** `Cập nhật (Update) / UX`
- **Mức độ rủi ro:** `P2` (Cải tiến hiển thị khung camera và tiến độ tải mô hình; giữ nguyên logic nhận diện/bảo mật)
- **Tóm tắt thay đổi kỹ thuật:**
  - Phóng to ô tròn `#face-ai-ring` (`src/face-auth-ui.js`) từ `w-48 h-48 sm:w-56 sm:h-56` lên `w-64 h-64 sm:w-72 sm:h-72 max-w-[calc(100vw-3rem)] aspect-square` (~78% lớn hơn, vẫn co gọn an toàn trên màn hình nhỏ).
  - Nâng độ phân giải lấy mẫu lý tưởng từ camera trước lên `960×720` (`min: 480×360`) để ảnh nét hơn ở điều kiện ánh sáng lớp học mà vẫn giữ nguyên kích thước cắt `256×256` / `160×160` cho AI chạy nhanh.
  - Rút gọn toàn bộ chữ tiến trình tải về đúng dạng ngắn gọn **`Đang tải: XX%`** (bỏ dòng phụ rườm rà), và giữ huy hiệu `#face-ai-mini-progress` siêu nhỏ ở đáy khung tròn khi mô hình nhận diện vẫn đang tải nốt sau lúc bật hình trực tiếp (tự ẩn ngay khi đạt `100%`).
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-ui.js`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.16-FACE-TURBO-LOAD` (Tăng tốc toàn diện tải mô hình AI và xử lý Camera AI)
- **Phân loại:** `Cập nhật (Update) / Hiệu năng (Perf)`
- **Mức độ rủi ro:** `P1` (Tối ưu tầng nạp mô hình và vòng lặp nhận diện Camera AI; giữ nguyên 100% ngưỡng so khớp L2, cơ chế chống ảnh tĩnh và kiểm tra server-side)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Sửa lỗi gốc trong Service Worker (`public/sw.js`):** Trước đây `/models/*` bị xử lý network-first như tài nguyên tĩnh nên trình duyệt tải lại toàn bộ 24.7 MB mỗi lần mở camera. Nay tách riêng cache `kttt-face-models-v1` (bảo toàn qua `activate`, **không** precache trong `STATIC_PRECACHE`) và phục vụ **Cache-First** (`<150ms` ở các lần sau).
  - **Bỏ chặn chờ MediaPipe 17 MB (raw ~16.7 MB / gzip ~6.85 MB):** Mở camera, tạo `challenge` và tải mô hình **song song** (`Promise.all`); chỉ chờ tầng detector nhẹ (`tiny_face_detector` + `face_landmark_68`, **0.43 MB gzip**) để hiển thị camera và bắt đầu quét ngay lập tức. MediaPipe chỉ tự gắn khi đã có sẵn trong Cache API hoặc khi người dùng đeo kính chủ động bấm nút bật sau 5 giây.
  - **Cache API + thanh tiến độ `%` + WebGL warm-up (`src/face-auth-client.js`):** Monkey-patch `fetch` của `@vladmandic/face-api` qua `cachedModelFetch` (`ReadableStream` báo `%` thực tế), chủ động chọn backend `webgl` + warm-up shader một lần, tách hàm siêu nhẹ `detectFaceLandmarksFast` (chỉ chạy TinyFaceDetector + Landmark68 thay vì ResNet-34 trên từng khung hình).
  - **Trích trước `vector_1` trong lúc nháy mắt (`src/face-auth-ui.js`):** Ngay khi người dùng nhìn thẳng xong (`wait_open_1`), lập tức trích `vector_1` ở nền trong lúc họ đọc hướng dẫn nháy mắt; giảm thời gian chờ sau nháy mắt xuống gần một nửa. Rút gọn nhịp nghỉ khi đăng ký 3 mẫu.
  - **Tải trước thông minh 0 ms ảnh hưởng trang thường (`src/main.js`):** Chỉ gọi `preloadFaceModels()` âm thầm khi người dùng bấm sang tab **Khuôn mặt AI** hoặc mở **Thông tin tài khoản** (khi `face_login_enabled = 1`), bỏ qua nếu bật `saveData` hoặc mạng `2g`.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-client.js`, `src/face-auth-ui.js`, `public/sw.js`, `src/main.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/exam-critical-integrity.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.15-FACE-LOGIN-COMPACT` (Rút gọn giao diện đăng nhập khuôn mặt AI)
- **Phân loại:** `Cập nhật (Update) / UX`
- **Mức độ rủi ro:** `P3` (Chỉnh sửa hiển thị văn bản/icon trong hộp thoại đăng nhập; không đổi logic xác thực)
- **Tóm tắt thay đổi kỹ thuật:** Bỏ dòng `Quản trị viên (Admin): Nhập tên đăng nhập phía trên trước khi quét.` và bỏ biểu tượng `📷` ở tab, khung hướng dẫn và nút quét trong `#login-face-section` của `showAdminLoginModal` (`src/main.js`) để hộp thoại gọn hơn. Quy tắc xác thực phía server (Admin 1:1, Học sinh/Giáo viên 1:N) giữ nguyên.
- **Tệp / Module mã nguồn chính liên quan:** `src/main.js`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.14-FACE-TEACHER-1N` (Cho phép tài khoản Giáo viên đăng nhập khuôn mặt AI 1:N không cần tên đăng nhập)
- **Phân loại:** `Cập nhật (Update) / Bảo mật (Security)`
- **Mức độ rủi ro:** `P1` (Mở rộng tập ứng viên 1:N phía server sang vai trò Giáo viên; giữ nguyên yêu cầu bắt buộc nhập tên đăng nhập 1:1 đối với Admin/Superadmin)
- **Tóm tắt thay đổi kỹ thuật:**
  - Cập nhật `isPrivilegedFaceRole` (`src/face-auth-core.ts`) để chỉ phân loại `admin`, `superadmin`, `quản trị viên`, `quan tri vien` là bắt buộc 1:1 (nhập tên đăng nhập trước khi quét). Vai trò `teacher` / `giáo viên` / `giao vien` trả về `false` để được quét 1:N trực tiếp như học sinh, đồng bộ trên Cloudflare Pages Edge, đa tenant `/:slug/api/face/*`, `status.ts` (`requires_username_for_login`), và Express `server.ts`.
  - Cập nhật toàn bộ thông báo lỗi API (`functions/api/face/login.ts`), phụ đề modal (`src/face-auth-ui.js`), nhãn/gợi ý/placeholder/trạng thái hồ sơ (`src/main.js`) và mô tả thẻ cài đặt Admin (`public/components/tab-settings.html`) cho đúng chính sách mới.
  - Cập nhật unit test `isPrivilegedFaceRole` trong `tests/face-auth.test.ts` (Admin → `true`, Giáo viên & Học sinh → `false`).
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-core.ts`, `functions/api/face/login.ts`, `src/face-auth-ui.js`, `src/main.js`, `public/components/tab-settings.html`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/exam-critical-integrity.test.ts tests/exam-config-integrity.test.ts tests/student-immediate-feedback.test.mjs`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.13-FACE-LOGIN-SWITCHER` (Thêm bộ chuyển rõ ràng giữa Đăng nhập Tài khoản & mật khẩu và Khuôn mặt AI)
- **Phân loại:** `Cập nhật (Update) / UX`
- **Mức độ rủi ro:** `P2` (Cải tiến giao diện hộp thoại Đăng nhập hệ thống khi `face_login_enabled = 1`; giữ nguyên 100% luồng mật khẩu mặc định)
- **Tóm tắt thay đổi kỹ thuật:**
  - Nâng cấp `showAdminLoginModal` (`src/main.js`) với 2 tab lựa chọn rõ ràng khi Admin bật `face_login_enabled`: **`🔑 Tài khoản & mật khẩu`** (mặc định) và **`📷 Khuôn mặt AI`**.
  - Bổ sung hàm `window.switchLoginAuthMode(mode)` chia sẻ cùng ô tên đăng nhập và tùy chọn **Ghi nhớ phiên đăng nhập**, ẩn/hiện phần mật khẩu hoặc nút quét Camera AI tương ứng kèm hướng dẫn phân vai rõ ràng (Học sinh để trống quét trực tiếp 1:N, GV/Admin nhập tên đăng nhập 1:1).
- **Tệp / Module mã nguồn chính liên quan:** `src/main.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.12-FACE-BIJECTION-GUARD` (Siết chặt quy tắc 1 tài khoản ↔ 1 khuôn mặt & chống đăng ký trùng đồng thời)
- **Phân loại:** `Bảo mật (Security) + Sửa lỗi (Fix)`
- **Mức độ rủi ro:** `P0` (Đảm bảo bất biến 1 tài khoản chỉ giữ 1 khuôn mặt và 1 khuôn mặt không thể đăng ký lên 2 tài khoản, kể cả khi đổi ánh sáng nhẹ hoặc bấm đăng ký cùng lúc)
- **Tóm tắt thay đổi kỹ thuật:**
  - Nâng ngưỡng chặn trùng khuôn mặt giữa 2 tài khoản (`FACE_ENROLL_DUPLICATE_ACCOUNT_MAX`) từ `0.38` lên `0.46` (lớn hơn ngưỡng khớp chính khi đăng nhập `0.45`) để lấp khoảng hở `0.38–0.45` khi cùng một người đổi ánh sáng/góc mặt đăng ký sang tài khoản khác.
  - Tách hàm `findDuplicateFaceOwner` dùng chung trong `src/face-auth-core.ts` và bổ sung hậu kiểm chống tranh chấp đồng thời (race condition) ngay sau lệnh upsert trong `functions/api/face/enroll.ts`: nếu 2 tài khoản cùng đăng ký 1 khuôn mặt ở đúng 1 mili-giây, giữ lại bản ghi sớm hơn theo `(updated_at, account_id)`, tự hoàn tác bản ghi thua cuộc (khôi phục mẫu cũ nếu là cập nhật lại), xóa cache và trả `409 FACE_ALREADY_REGISTERED`.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-core.ts`, `functions/api/face/enroll.ts`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.11-FACE-MODAL-TOPMOST` (Đảm bảo hộp thoại Camera AI luôn nổi trên cùng toàn màn hình, không bị che khuất)
- **Phân loại:** `Sửa lỗi (Fix) / UI`
- **Mức độ rủi ro:** `P1` (Trước đó `z-[100020]` thấp hơn `#modal-container` `z-[999999]` khiến hộp thoại Đăng ký / Đăng nhập khuôn mặt AI bị che phía sau hộp thoại Thông tin tài khoản hoặc Đăng nhập)
- **Tóm tắt thay đổi kỹ thuật:**
  - Nâng `z-index` của `#face-ai-modal-overlay` lên `20000000` (cao hơn toàn bộ lớp phủ hiện có trong app: `#modal-container` `999999`, modal tiện ích `1000010`, push/APK `9999998`, toast `9999999` và `style.css` `10000000`).
  - Gắn modal vào `document.fullscreenElement || document.body` để hiển thị được cả khi trình duyệt đang toàn màn hình.
  - Chuyển khung modal sang bố cục `flex flex-col max-h-[calc(100dvh-1.25rem)]` với phần tiêu đề và nút **Hủy / Bắt đầu quét** cố định (`shrink-0`), phần thân cuộn độc lập (`overflow-y-auto`), thu gọn nhẹ vòng camera trên di động (`w-48 h-48 sm:w-56 sm:h-56`), khóa cuộn nền và hỗ trợ nhấn `Escape` để đóng sạch camera.
- **Tệp / Module mã nguồn chính liên quan:** `src/face-auth-ui.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/exam-critical-integrity.test.ts tests/exam-config-integrity.test.ts tests/student-immediate-feedback.test.mjs`, `compile_applet`, `lint_applet`.
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.10-FACE-AUTH-AUDIT` (Rà soát chuyên sâu & gia cố thực chiến trước triển khai Camera AI)
- **Phân loại:** `Sửa lỗi (Fix) + Bảo mật (Security) + Tối ưu (Perf)`
- **Mức độ rủi ro:** `P0` (Khắc phục đồng bộ phiên JWT Express/Node, chống khóa nhầm mạng Wi-Fi phòng máy, hiệu chỉnh ngưỡng nhận diện đa thiết bị và vòng đời camera trên iOS/Android)
- **Tóm tắt thay đổi kỹ thuật:**
  - **Đồng bộ JWT Express (`server.ts`):** `POST /api/face/login` trên Express/Node nay ký lại token bằng `auth_state` (kèm kiểm tra lại `profile_active`/`profile_expiry_date`, fail-closed `403` nếu tài khoản bị khóa sát lúc đăng nhập) và truyền `JWT_SECRET` vào adapter `callPushPagesHandler`.
  - **Chống khóa nhầm mạng NAT phòng máy & giảm ghi Neon:** `challenge.ts` nâng giới hạn 1:N ẩn danh lên `60/5 phút` (giữ `20/5 phút` cho 1:1/đăng ký) và dọn challenge hết hạn theo xác suất `15%` (giảm ~85% lượt ghi DB). `login.ts` nâng giới hạn 1:N lên `30/5 phút` (khóa 3 phút), giữ chặt 1:1 ở `8/5 phút` (khóa 10 phút), và lọc `COALESCE(a.is_active, 1) != 0` ngay trong truy vấn ứng viên 1:N.
  - **Hiệu chỉnh ngưỡng ResNet-34 đa thiết bị & nháy mắt kính cận:** `face-auth-core.ts` hiệu chỉnh `PRIMARY=0.45`, `SECONDARY=0.48`, `LIVENESS_SAME_PERSON_MAX=0.46`, `SAFE_MARGIN=0.05`, `SELF_CONSISTENCY_MAX=0.50`, `DUPLICATE_ACCOUNT_MAX=0.38`; `face-auth-client.js` tinh chỉnh `BLINK_OPEN_MAX=0.30`, `BLINK_CLOSED_MIN=0.42`, `EAR_CLOSED_MAX=0.22` và reset cache promise khi lỗi mạng để **Thử lại** hoạt động thật.
  - **Gia cố vòng đời camera & UX:** `face-auth-ui.js` đảm bảo timestamp `detectForVideo` luôn tăng đơn điệu (tránh crash iOS/Safari), thêm timeout 10s khi chờ camera sẵn sàng, tự đóng camera khi ẩn tab/`pagehide`, đồng bộ ngưỡng `0.50` khi đăng ký; `src/main.js` thêm hộp thoại xác nhận `showConfirmModal` trước khi xóa dữ liệu khuôn mặt.
- **Tệp / Module mã nguồn chính liên quan:** `server.ts`, `src/face-auth-core.ts`, `src/face-auth-client.js`, `src/face-auth-ui.js`, `src/main.js`, `functions/api/face/challenge.ts`, `functions/api/face/login.ts`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:** `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`, `CHANGELOG_HO_SO.md`.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/exam-critical-integrity.test.ts tests/exam-config-integrity.test.ts tests/student-immediate-feedback.test.mjs`, `compile_applet`, `lint_applet`. *(Chưa thử nghiệm trực tiếp bằng webcam thật trên thiết bị vật lý iOS/Android & Production.)*
- **Tác nhân thực hiện:** AI Coding Agent.

---

### [2026-12-21] — Phiên bản / Mốc: `v1.0.9-CAMERA-AI-FACE-LOGIN` (Tích hợp đăng nhập bằng khuôn mặt Camera AI đa thiết bị, tối ưu gói miễn phí)
- **Phân loại:** `Bổ sung (Feat) + CSDL (DB/Migration) + Bảo mật (Security)`
- **Mức độ rủi ro:** `P0` (Bổ sung phương thức xác thực đăng nhập thứ hai qua Camera AI; bắt buộc giữ nguyên 100% `/api/auth/login` và đặt sau công tắc `face_login_enabled` mặc định TẮT `0`)
- **Tóm tắt thay đổi kỹ thuật:**
  - Cài đặt `@vladmandic/face-api` và `@mediapipe/tasks-vision`, đặt toàn bộ trọng số mô hình tối giản cục bộ tại `/public/models/` (~24,4 MB; tệp lớn nhất 14 MB nằm dưới giới hạn 25 MiB/tệp của Cloudflare Pages), cấu hình `Cache-Control: immutable` 1 năm tại `/public/_headers` và **không** precache vào `public/sw.js`.
  - Tạo migration bổ sung không phá hủy `migrations/20261221_face_auth.sql` (dùng `TEXT` khóa ngoại `accounts(id)`): thêm cột `app_settings.face_login_enabled INTEGER NOT NULL DEFAULT 0`, 3 bảng `face_biometrics`, `face_challenges`, `face_auth_logs` (bật RLS). Chỉ lưu vector số L2 128 chiều làm tròn 5 chữ số (~2,7 KB/người dùng), không lưu ảnh mặt thô.
  - Xây dựng lõi kiểm định `src/face-auth-core.ts` (so khớp Euclidean đa lớp, chống ảnh tĩnh/replay, kiểm tra trùng khuôn mặt tài khoản khác, cache ứng viên 60s theo tenant trong bộ nhớ isolate và khởi tạo schema 1 lần mỗi isolate).
  - Bổ sung 5 endpoint API kép (Cloudflare Pages `functions/api/face/*`, định tuyến đa tenant `functions/[slug]/api/[[path]].ts`, Express `server.ts`): `challenge`, `enroll`, `login`, `status`, `remove`. Thực thi chính sách: **Admin/Giáo viên bắt buộc nhập tên đăng nhập (1:1)** và luôn bị loại khỏi tập ứng viên 1:N phía server; **Học sinh quét 1:N** không cần nhập tên; phát JWT phiên chuẩn sau khi kiểm tra lại quyền truy cập hiện hành từ DB.
  - Tích hợp lazy-load (`src/face-auth-client.js`, `src/face-auth-ui.js` — chỉ tải mô hình khi người dùng bấm mở camera, chống XSS qua `.textContent` cho tiêu đề/phụ đề, hỗ trợ `autoplay playsinline muted` trên iOS/Android/PC) và nối giao diện đăng nhập (`showAdminLoginModal`), tự đăng ký trong Hồ sơ cá nhân (`showUserInfoModal`), và công tắc Admin tại `public/components/tab-settings.html`.
- **Tệp / Module mã nguồn chính liên quan:** `migrations/20261221_face_auth.sql`, `public/_headers`, `public/models/*`, `src/face-auth-core.ts`, `src/face-auth-client.js`, `src/face-auth-ui.js`, `functions/api/face/*`, `functions/[slug]/api/[[path]].ts`, `functions/api/settings.ts`, `functions/api/bootstrap.ts`, `server.ts`, `public/components/tab-settings.html`, `src/main.js`, `tests/face-auth.test.ts`
- **Tập hồ sơ đã cập nhật đồng bộ:**
  - `00_TONG_QUAN_VA_MUC_LUC_HO_SO.md`: Nâng mốc phiên bản lên `v1.0.9-CAMERA-AI-FACE-LOGIN`.
  - `CHANGELOG_HO_SO.md`: Ghi nhận mốc thay đổi này.
- **Bằng chứng kiểm chứng:** `npx tsx --test tests/face-auth.test.ts tests/exam-critical-integrity.test.ts tests/exam-config-integrity.test.ts tests/student-immediate-feedback.test.mjs`, `npm audit --omit=dev`, `compile_applet` và `lint_applet`. *(Chưa xác minh Production — cần Admin bật `face_login_enabled` sau khi deploy và kiểm tra quyền `CAMERA` khi đóng gói lại Android APK.)*
- **Tác nhân thực hiện:** AI Coding Agent.

---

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

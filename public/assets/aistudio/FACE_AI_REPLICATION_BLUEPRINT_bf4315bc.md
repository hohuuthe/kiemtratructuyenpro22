# ĐẶC TẢ KỸ THUẬT & KẾ HOẠCH TRIỂN KHAI HỆ THỐNG NHẬN DIỆN KHUÔN MẶT AI (FACE AI)

**Mã tài liệu:** `SPEC-FACEAI-2026-V2.9.43`  
**Phiên bản tham chiếu:** `v2.9.43` (Production-Verified)  
**Chuẩn áp dụng:** IEEE 1016 (Software Design Description) · ISO/IEC 30107-3 (Biometric Presentation Attack Detection — PAD) · NIST FRVT 1:1 Verification Methodology · OWASP MASVS-L2 / ASVS-L2  
**Phạm vi nền tảng:** Android Native (Kotlin · Camera2 · ML Kit · LiteRT XNNPACK) · Web PWA (React · TypeScript · WebGL) · Backend API (TypeScript · WebCrypto AES-256-GCM · SQLite/SQL)

---

## 1. Tóm tắt Điều hành & Chỉ tiêu Hiệu năng (KPIs)

Hệ thống Nhận diện Khuôn mặt AI (Face AI) được thiết kế theo kiến trúc **Xác thực Sinh trắc học 1:1 gắn chặt từng thiết bị (Device-Bound 1:1 Biometric Verification)** kết hợp **Chống giả mạo 2 tầng (Two-Tier Presentation Attack Detection)**:

- **Tầng 1 — Mở khóa tức thì thụ động (Instant Passive Liveness Fast-Pass):** Xác thực danh tính ở ngưỡng siêu chặt kết hợp phát hiện người thật thụ động đa khung (vi chuyển động sinh lý + thị sai 3D mắt-mũi-miệng + độ đổ bóng khối 3D + chống lóa màn hình phẳng). **Không yêu cầu người dùng phải chớp mắt** khi ánh sáng và góc mặt tốt.
- **Tầng 2 — Dự phòng Chớp mắt chủ động (Active Blink Fallback — 0-RTT):** Khi ngược sáng mạnh, góc nghiêng biên hoặc ảnh tĩnh bị nghi ngờ, hệ thống tự động hạ tầng sang yêu cầu **1 nhịp chớp mắt tự nhiên** ngay trong cùng phiên camera mà không báo lỗi hay trừ lượt sai.

| Chỉ tiêu (KPI) | Android Native (`MobileFaceNet 192-D`) | Web / Mobile Browser (`ResNet-34 128-D`) | Chuẩn mục tiêu |
| :--- | :--- | :--- | :--- |
| **Thời gian mở khóa (Tier-1 Fast-Pass)** | **150 – 230 ms** (sau khi hiện khung camera) | **200 – 380 ms** (bao gồm 1 RTT mạng) | `< 400 ms` |
| **Thời gian mở khóa (Tier-2 Blink)** | **0 ms** độ trễ sau nhịp chớp mắt | **~80 – 150 ms** (1 RTT xác thực) | `< 300 ms` |
| **Thời gian suy luận AI / khung hình** | **~3 – 6 ms** (LiteRT XNNPACK SIMD) | **~18 – 28 ms** (WebGL 150×150 ROI) | `< 35 ms` |
| **Tỷ lệ chấp nhận sai (FAR — Impostor)** | `< 0.01%` (Cosine Gate ≥ 0.705 / 0.770) | `< 0.01%` (Euclidean ≤ 0.50 & Cosine ≥ 0.84) | `< 0.01%` |
| **Tỷ lệ chấp nhận đúng (TAR — Owner)** | `> 99.6%` (5 góc + Multi-Probe + RAM Anchor) | `> 99.5%` (5 góc + Multi-Probe + RAM Anchor) | `> 99.0%` |
| **Chống giả mạo ảnh in / ảnh tĩnh (APCER)** | Chặn 100% ở Tier-1 (lệch motion/diversity) & Tier-2 (blink) | Chặn 100% cả Client & Server Diversity Gate | ISO/IEC 30107-3 |
| **Lưu trữ dữ liệu sinh trắc học** | **0 byte plaintext** · AndroidKeyStore AES-256-GCM | **0 byte plaintext** · WebCrypto AES-256-GCM | OWASP MASVS/ASVS |
| **Độ trễ khóa màn hình khi ẩn/thoát app** | **0 ms** (`FLAG_SECURE` + Recents Disabled) | **0 ms** (`flushSync` + DOM capture-phase hide) | Zero-leak |

> [!IMPORTANT]
> **Nguyên tắc bất biến về quyền riêng tư & bảo mật:** Hệ thống **không bao giờ** lưu ảnh chụp khuôn mặt gốc (JPEG/PNG) lên đĩa hay máy chủ. Chỉ lưu **5 vector đặc trưng số học** (192 chiều trên Android, 128 chiều trên Web) đã được mã hóa **AES-256-GCM**, gắn chặt vào `deviceId` duy nhất của từng thiết bị.

---

## 2. Kiến trúc Tổng thể & Luồng Dữ liệu

### 2.1. Sơ đồ Kiến trúc Đa nền tảng

```mermaid
flowchart TD
    subgraph ANDROID["Android Native (100% On-Device Offline Verify)"]
        A1["Camera2 API (Early Open · RGB Filter · 30fps AE)"] --> A2["ML Kit Face Detection (FAST · 5 Landmarks · Eye Open Prob)"]
        A2 --> A3["Pre-Rotated Scanline Incremental Umeyama Warp (112x112 RGB)"]
        A3 --> A4["Quality + 3D Shading (lumaStd) + Anti-Glare + 8x8 Micro-Grid"]
        A4 --> A5["LiteRT MobileFaceNet 192-D (XNNPACK FP16 SIMD)"]
        A5 --> A6{"Tier-1 Passive Liveness & High-Confidence Cosine >= 0.77?"}
        A6 -- "Đạt" --> A8["Mở khóa tức thì (~180ms) + Ghi RAM Session Anchor"]
        A6 -- "Biên / Ảnh tĩnh" --> A7["Tier-2 Blink State Machine (OPEN -> CLOSED -> REOPENED)"]
        A7 -- "Khớp Cosine >= 0.705" --> A8
        AV["FaceVault (AndroidKeyStore AES-256-GCM + RAM Cache)"] -.-> A6
        AV -.-> A7
    end

    subgraph WEB["Web / Mobile Browser (Client Feature Extraction + Server Verification)"]
        W1["getUserMedia 640x480@30fps + Prefetched Challenge (0-RTT)"] --> W2["TinyFaceDetector (160px Multi-Face) + TinyLandmark68"]
        W2 --> W3["Composite 96x48 Sampler (Eyes 48x24 + Face 64x24)"]
        W2 --> W4["Direct 150x150 GPU ROI Blit -> ResNet-34 128-D"]
        W3 --> W5{"Tier-1 Passive Gate (Motion + 3D Shading + Diversity)"}
        W4 --> W5
        W5 -- "Gửi Top-3 Probes" --> B1["POST /api/auth/face/verify"]
        B1 -- "200 OK (High-Confidence)" --> W7["Mở khóa / Đăng nhập tức thì"]
        B1 -- "428 Precondition Required (+ inline nextChallenge)" --> W6["Tier-2 Dual-Signal Blink (EAR + Eye Contrast)"]
        W6 -- "Gửi Blink + Top-3 Probes" --> B1
    end

    subgraph BACKEND["Backend API (Serverless / REST + SQL)"]
        B1 --> B2["Consume Single-Use Challenge & Constant-Time Nonce Check"]
        B2 --> B3["Rate-Limit Gate (20 fails -> 30s lockout)"]
        B3 --> B4["Decrypt face_profiles (AES-256-GCM) + RAM Session Anchor"]
        B4 --> B5["matchFaceMultiFrame128D (Euclidean + Cosine Hybrid)"]
    end
```

### 2.2. Luồng Trình tự Xác thực 2 Tầng Web ↔ Backend (0-RTT Fallback)

```mermaid
sequenceDiagram
    participant U as Người dùng
    participant Web as Web Client (FaceUnlockModal)
    participant GPU as WebGL Engine (faceAi.ts)
    participant API as Backend API (/auth/face/*)

    Note over Web,API: Giai đoạn Khởi động nền (Preload)
    Web->>GPU: preloadFaceAi() (Tải 3 model + compile WebGL shader 150x150)
    Web->>API: POST /auth/face/challenge (Nạp sẵn challenge 90s TTL)
    API-->>Web: { challengeId, nonce, expiresAt }

    Note over U,API: Người dùng mở màn hình xác thực
    U->>Web: Mở tab bảo mật / Đăng nhập
    par Khởi chạy song song
        Web->>Web: consumeOrFetchFaceChallenge() (0ms từ cache)
        Web->>U: getUserMedia (640x480@30fps camera trước)
    end

    loop Mỗi khung hình (60fps tracking)
        Web->>GPU: analyzeFaceFrame(video, false) [160px Multi-Face + Tiny68]
        GPU-->>Web: alignedBox, EAR, eyeContrast, liveMotion, lumaStd, clippedRatio
        Web->>GPU: extractDescriptorFromAlignedBox(video, alignedBox) [Top-3]
        GPU-->>Web: 128-D ResNet-34 vector (~20ms)
    end

    Note over Web,API: Tầng 1 — Instant Passive Fast-Pass (~150-240ms)
    Web->>API: POST /auth/face/verify { descriptors[2..3], liveness: { passiveLiveness: true, passiveScore, microMotion } }
    alt Đạt High-Confidence (minDist<=0.435, centroid<=0.455, cos>=0.895) & Diversity OK
        API-->>Web: 200 OK { matched: true, fastPass: true, confidencePct }
        Web-->>U: Mở khóa tức thì!
    else Khớp mức biên (Borderline) -> Cần chớp mắt lớp 2
        API-->>Web: 428 { requireBlink: true, nextChallenge } (Không trừ lượt sai, 0 RTT phụ)
        U->>Web: Chớp mắt 1 nhịp tự nhiên
        Web->>API: POST /auth/face/verify { nextChallenge, descriptors[1..3], liveness: { blinkCount: 1 } }
        API-->>Web: 200 OK { matched: true, confidencePct }
        Web-->>U: Mở khóa thành công!
    end
```

---

## 3. Kiến trúc Bảo mật & Mật mã học (OWASP MASVS / ASVS)

### 3.1. Cô lập Sinh trắc học tuyệt đối theo Thiết bị (Per-Device Isolation)
- **Định danh hồ sơ:** Mỗi thiết bị sở hữu một khóa chính duy nhất `profileId = "dev:" + deviceId`. Tuyệt đối không dùng chung một hồ sơ toàn cục (global profile).
- **Ràng buộc sở hữu (Ownership Enforcement):**
  - Android: [`FaceVault.kt`](file:///home/antigravity/hohuuthe/congviec_gs/android/app/src/main/java/com/homeguard/app/security/FaceVault.kt) lưu `bound_device_id` ở cả `SharedPreferences` và nhúng bên trong JSON đã mã hóa AES-256-GCM. Khi giải mã, nếu `embeddedDeviceId != boundDeviceId` hoặc khác `currentDeviceId` → từ chối ngay (`return null`) và tự xóa sạch kho cũ.
  - Backend: Mọi endpoint `/auth/face/status`, `/enroll`, `/profile`, `/challenge`, `/verify` đều bắt buộc đối chiếu `auth.sub === targetDeviceId` (khi đã đăng nhập) và `challenge.deviceId === reqDeviceId` (chống dùng khuôn mặt máy A mở khóa máy B).

### 3.2. Mã hóa Kho Sinh trắc học (Zero-Plaintext Storage)
1. **Trên Android ([`FaceVault.kt`](file:///home/antigravity/hohuuthe/congviec_gs/android/app/src/main/java/com/homeguard/app/security/FaceVault.kt)):**
   - Thuật toán: `AES/GCM/NoPadding`, khóa **256-bit** sinh và bảo vệ trong phần cứng **AndroidKeyStore** (TEE/StrongBox), `GCMParameterSpec(128, iv)` với IV 12-byte ngẫu nhiên mỗi lần ghi.
   - Định dạng lưu trữ: `ks1.<base64_iv>.<base64_ciphertext>`.
   - Đệm RAM tốc độ 0ms: Giải mã đúng **1 lần duy nhất** mỗi phiên ứng dụng (`cachedKey = "$boundDeviceId::$ciphertext"`), xóa đệm ngay khi đăng ký lại hoặc xóa Face AI.
   - Mã PIN dự phòng (4–6 chữ số): Băm lặp 10.000 vòng `SHA-256` kèm muối 16-byte ngẫu nhiên (`SecureRandom`) và so sánh bằng `MessageDigest.isEqual` (chống Timing Attack).
2. **Trên Backend ([`face-crypto.ts`](file:///home/antigravity/hohuuthe/congviec_gs/backend/src/face-crypto.ts)):**
   - Dẫn xuất khóa: `key = SHA-256("hg-face-vault-v1:" + serverSecret)` → nạp vào WebCrypto `AES-GCM`.
   - IV 12-byte ngẫu nhiên (`crypto.getRandomValues(new Uint8Array(12))`) cho mỗi lần đăng ký.
   - Định dạng lưu trữ: `v1.<base64url_iv>.<base64url_ciphertext>`.

### 3.3. Chống Phát lại (Anti-Replay) & Chống Dò quét (Anti-Brute-Force)
- **Single-Use Challenge + Nonce:** Server phát hành `{ challengeId: randomToken(16), nonce: randomToken(16), expiresAt: now + 90_000 }`. Khi nhận `POST /auth/face/verify`, server **xóa ngay `challengeId` trước khi kiểm tra** (single-use atomic consumption) và đối chiếu `nonce` bằng hàm thời gian hằng `constantTimeEqual`.
- **Rate-Limit Lockout:** Giới hạn **20 lần thất bại liên tiếp** → tạm khóa **30 giây** trên cả Android (`FaceVault.MAX_FAILS = 20`, `LOCKOUT_MS = 30_000L`) và Backend (`faceRateLimits` theo IP `count >= 20`, `resetAt = now + 30_000`). Reset bộ đếm về 0 ngay khi xác thực thành công.

### 3.4. Mỏ neo Ánh sáng Tạm thời trên RAM — Chống Trôi Mẫu (Drift-Proof Session Anchor)
- **Vấn đề giải quyết:** Khi người dùng chuyển sang phòng đèn vàng/tối hoặc xoay nhẹ máy giữa các lần chuyển tab, vector khuôn mặt có thể dịch chuyển nhẹ so với lúc đăng ký. Tuy nhiên, nếu tự động ghi đè mẫu gốc (template adaptation) sẽ gây lỗi **Template Poisoning / Drift** (dần nhận nhầm người khác).
- **Giải pháp toán học an toàn:**
  - **5 mẫu gốc và tâm gốc là BẤT BIẾN 100%** (không bao giờ tự sửa).
  - Chỉ lưu tạm trên RAM (`TTL = 30 phút`, mất sạch khi tắt app/restart worker hoặc đăng ký lại) duy nhất 1 vector `sessionAnchor` khi người dùng vừa mở khóa ở mức độ tin cậy cực cao:
    - Android: `centroidSim >= 0.79` và `maxSim >= 0.82`.
    - Backend: `highConfidence == true`, `centroidDist <= 0.42`, `maxCosine >= 0.91`.
  - Khi khớp qua `sessionAnchor`, hệ thống **BẮT BUỘC** vẫn phải qua cổng kiểm tra với tâm gốc bất biến (`centroidSim >= 0.675` trên Android; `centroidDist <= 0.52 && centroidCosine >= 0.84` trên Backend). Do đó, ngay cả khi `sessionAnchor` bị nhiễm giả định, kẻ giả mạo vẫn bị chặn 100%.

### 3.5. Khóa Màn hình Tức thì 0ms (Zero-Latency Screen Shield)
- **Android ([`MainActivity.kt`](file:///home/antigravity/hohuuthe/congviec_gs/android/app/src/main/java/com/homeguard/app/MainActivity.kt)):** Gắn `WindowManager.LayoutParams.FLAG_SECURE` và `setRecentsScreenshotEnabled(false)` (API 33+) ngay trong `onCreate`; đăng ký `BroadcastReceiver` cho `Intent.ACTION_SCREEN_OFF` và gọi `lockAppAndProtectedTabsImmediately()` trong `onStop`/`onPause` để ảnh chụp đa nhiệm (Recents) không bao giờ lộ nội dung chưa khóa.
- **Web ([`App.tsx`](file:///home/antigravity/hohuuthe/congviec_gs/web/src/App.tsx)):** Lắng nghe `visibilitychange`, `blur`, `pagehide`, `freeze` ở **capture-phase** → ẩn trực tiếp DOM gốc (`display: none`) ngay lập tức trong 0ms đồng thời gọi `flushSync(() => setScreenLocked(true))`.

---

## 4. Cơ sở Toán học & Bộ Ngưỡng Hiệu chuẩn (Calibrated Thresholds)

### 4.1. Biến đổi Đồng dạng 5 Điểm Umeyama 2D (Android 112×112 Alignment)
Để mạng `MobileFaceNet` đạt độ phân tách tối đa bất chấp nghiêng đầu hay khoảng cách gần/xa, 5 mốc chuẩn trên ảnh nguồn (đã sắp thứ tự bất biến góc xoay bằng tích có hướng 2D `crossEye = (eyeB - eyeA) × anchorDown`) được ánh xạ về tọa độ chuẩn ArcFace 112×112:

| Mốc giải phẫu (Landmark) | `ARCFACE_DST_X` | `ARCFACE_DST_Y` |
| :--- | :---: | :---: |
| Mắt trái (trên ảnh) | `38.2946` | `51.6963` |
| Mắt phải (trên ảnh) | `73.5318` | `51.5014` |
| Đầu mũi | `56.0252` | `71.7366` |
| Khóe miệng trái (trên ảnh) | `41.5493` | `92.3655` |
| Khóe miệng phải (trên ảnh) | `70.7299` | `92.2041` |

Nghiệm dạng đóng (closed-form least squares) ánh xạ ngược từ lưới đích $(d_x, d_y) \in [0, 111]^2$ sang tọa độ ảnh thẳng $(u_x, u_y)$:

$$
a = \frac{\sum_{i=1}^{5} (\Delta d_{x,i}\,\Delta s_{x,i} + \Delta d_{y,i}\,\Delta s_{y,i})}{\sum_{i=1}^{5} (\Delta d_{x,i}^2 + \Delta d_{y,i}^2)}, \quad
b = \frac{\sum_{i=1}^{5} (\Delta d_{x,i}\,\Delta s_{y,i} - \Delta d_{y,i}\,\Delta s_{x,i})}{\sum_{i=1}^{5} (\Delta d_{x,i}^2 + \Delta d_{y,i}^2)}
$$

$$
t_x = \bar{s}_x - (a\bar{d}_x - b\bar{d}_y), \qquad t_y = \bar{s}_y - (b\bar{d}_x + a\bar{d}_y)
$$

**Tối ưu tốc độ gấp 2 lần (Pre-Rotated Scanline Incremental Warp):** Gộp trực tiếp góc xoay cảm biến Camera2 (`0°`, `90°`, `180°`, `270°`) vào ma trận $2\times 3$ `(m00, m01, m02, m10, m11, m12)` trước vòng lặp, khi đó mỗi pixel trên hàng chỉ cần **2 phép cộng float** (`rawSx += m00; rawSy += m10`), lấy mẫu song tuyến tính (bilinear) trực tiếp từ 3 mặt phẳng `YUV_420_888` rồi nạp 1 lần duy nhất (bulk put) vào `DirectByteBuffer`.

### 4.2. Tâm cụm Bền vững Trọng số Huber (Huber-Weighted Robust Centroid)
Khi đăng ký 5 góc (3 góc nhìn thẳng + 2 góc nghiêng trái/phải), trung bình cộng thông thường bị kéo lệch bởi 2 mẫu nghiêng. Hệ thống dùng **Huber-weighted Centroid** để neo tâm vào cụm chính diện nhưng vẫn giữ đủ cả 5 vector gốc để khớp khi người dùng nhìn nghiêng:

$$
\text{scale} = \max\left(c_{\min},\ 1.25 \cdot \operatorname{median}_i(d_i)\right), \qquad w_i = \frac{1}{1 + (d_i / \text{scale})^2}, \qquad \mathbf{c}_{\text{robust}} = \text{Norm}\!\left(\sum_{i=1}^{N} w_i \mathbf{v}_i\right)
$$

*(Với $c_{\min} = 0.14$ cho khoảng cách dây cung Cosine trên Android, và $c_{\min} = 0.10$ cho Euclidean trên Backend).*

### 4.3. Hợp nhất Đa khung theo Trọng số Chất lượng (Quality-Weighted Multi-Probe Fusion)
Mỗi lượt xác thực lấy Top-$K$ ($K \le 3$) khung hình sắc nét nhất, sắp giảm dần theo điểm chất lượng `quality` và đánh giá tập ứng viên gồm:
1. **Vector hợp nhất theo chất lượng:** $w_p = \frac{1}{1 + 0.45\,p}$ ($p = 0, 1, 2$) — giảm nhiễu cảm biến camera theo hệ số $\sim 1/\sqrt{K}$.
2. **Vector trung bình đều** của các probe.
3. **Từng probe sắc nét riêng lẻ** (phòng trường hợp 1 khung bị nhòe nhẹ).

### 4.4. Bảng Ngưỡng Hiệu chuẩn Toàn hệ thống

#### A. Android — MobileFaceNet 192-D (L2-Normalized Cosine Similarity)
> Khoảng thực nghiệm: Người khác `[-0.15 .. 0.48]` · Chính chủ `[0.74 .. 0.96]`.

| Cổng kiểm tra | `maxSim` | `top3Sim` | `top2Sim` | `centroidSim` | `anchorSim` | Mục đích |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Tier-1 Fast-Pass (Gốc)** | `≥ 0.770` | `≥ 0.725` | — | `≥ 0.740` | — | Mở khóa tức thì 0-blink |
| **Tier-1 Fast-Pass (Anchor)** | `≥ 0.745` | — | — | `≥ 0.720` | `≥ 0.865` | Mở tức thì theo ánh sáng phiên |
| **Tier-2 Primary (Sau chớp mắt)** | `≥ 0.705` | `≥ 0.660` | — | `≥ 0.675` | — | Mở khóa chuẩn chính diện |
| **Tier-2 Angled Pose** | `≥ 0.750` | — | `≥ 0.705` | `≥ 0.645` | — | Mở khóa góc nghiêng / ánh sáng gắt |
| **Tier-2 Session Anchor** | `≥ 0.695` | — | — | `≥ 0.675` | `≥ 0.840` | Bù đèn phòng đổi màu |
| **Đăng ký (Consistency)** | Pairwise `≥ 0.56` | — | — | Mỗi mẫu `≥ 0.67` | — | Chặn đăng ký mờ / lẫn người khác |

#### B. Web & Backend — ResNet-34 128-D (Euclidean Distance + Cosine Hybrid)
> Khoảng thực nghiệm: Người khác `Euclidean 0.66 .. 1.15`, `Cosine < 0.78` · Chính chủ `Euclidean 0.22 .. 0.46`, `Cosine 0.88 .. 0.97`.

| Cổng kiểm tra | `minDist` | `avgTop3Dist` | `centroidDist` | `maxCosine` | `anchorDist / Cos` | Mục đích |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Tier-1 Fast-Pass (Gốc)** | `≤ 0.435` | `≤ 0.470` | `≤ 0.455` | `≥ 0.895` | — | Mở khóa tức thì 0-blink |
| **Tier-1 Fast-Pass (Anchor)** | — | — | `≤ 0.475` | `≥ 0.895` | `≤ 0.36` & `≥ 0.925` (`centroidCos ≥ 0.875`) | Mở tức thì theo ánh sáng phiên |
| **Tier-2 Primary (Sau chớp mắt)** | `≤ 0.500` | `≤ 0.540` | `≤ 0.520` | `≥ 0.840` | — | Mở khóa chuẩn chính diện |
| **Tier-2 Angled/Lighting** | `≤ 0.450` | `avgTop2 ≤ 0.48` | `≤ 0.550` | `≥ 0.885` (`centroidCos ≥ 0.86`) | — | Góc nghiêng / ngược sáng |
| **Tier-2 Session Anchor** | — | — | `≤ 0.520` | `centroidCos ≥ 0.84` | `≤ 0.36` & `≥ 0.925` | Bù đèn phòng |
| **Đăng ký (Consistency)** | Pairwise `≤ 0.62` | — | — | — | — | Từ chối bộ mẫu không đồng nhất |
| **Đa dạng khung thời gian** | `0.005 ≤ maxInterProbeDist ≤ 0.62` (tối thiểu 2 probe) | — | — | — | — | Chặn phát lại 1 ảnh duy nhất |

### 4.5. Cơ chế Chống Giả mạo 2 Tầng (ISO/IEC 30107-3 PAD)

1. **Tier-1 Passive Liveness (4 cổng đồng thời — phải đạt cả 4):**
   - **Khoảng thời gian sống (Temporal Span):** Android `≥ 75 ms` giữa mẫu đầu & cuối; Web `durationMs ≥ 95 ms` (client gửi sau `≥ 105 ms`).
   - **Đa dạng vector nơ-ron (Neural Diversity):** Android `0.82 ≤ cos(v_i, v_j) < 0.9995`; Web/Server `0.005 ≤ dist(v_i, v_j) ≤ 0.62` (loại bỏ tuyệt đối ảnh đóng băng / phát lại bit-identical).
   - **Vi chuyển động 3D & Thị sai sinh lý:** Lưới độ sáng 8×8 vùng mặt lõi có `gridDiff ∈ [0.24, 30]` (Android) hoặc `avgMotion ∈ [0.25, 26]` (Web) kết hợp biến thiên tư thế/mũi-mắt (`maxPoseDelta ≥ 0.16°` trên Android hoặc `≥ 0.0008` trên Web, hoặc `gridDiff ≥ 0.42`).
   - **Độ nổi khối 3D & Chống lóa màn hình:** Độ lệch chuẩn độ sáng khuôn mặt `lumaStd ≥ 9.8` (Android) / `≥ 9.5` (Web) để loại bề mặt ảnh in phẳng thiếu chiều sâu; tỷ lệ điểm ảnh cháy/bệt (`y ≤ 5 || y ≥ 250`) `clippedRatio ≤ 0.17` (Android) / `≤ 0.18` (Web) để loại màn hình phát sáng phản chiếu.

2. **Tier-2 Active Blink State Machine (Chớp mắt Kép):**
   - **Android:** Dựa trên xác suất mở mắt ML Kit (`leftEyeOpenProbability`, `rightEyeOpenProbability`): `OPEN` (≥ 2 frame `≥ 0.62`) → `CLOSED` (`avgEye ≤ 0.45` hoặc `minEye ≤ 0.36`, duy trì `20..850 ms`) → `REOPENED` (`avgEye ≥ 0.58 && minEye ≥ 0.46`).
   - **Web:** Kết hợp đồng thời **EAR (Eye Aspect Ratio)** và **Eye Contrast (độ lệch chuẩn độ sáng crop 48×24 độ phân giải gốc cho từng mắt)** kèm bộ lọc chống gật đầu (`|noseYNorm - openNoseY| ≤ 0.055`): `earDrop` (`≤ 0.89 × baselineEar` hoặc giảm `≥ 0.020`) hoặc `contrastDrop` (`≤ 0.82 × baselineCon` kèm `liveMotionFrames ≥ 1`), giữ `25..850 ms` rồi mở lại (`≥ minEar + 0.011` hoặc `≥ 0.91 × baselineEar`).

---

## 5. Đặc tả Triển khai Chi tiết — Android Native

### 5.1. Dependencies & Cấu hình Gradle (`android/app/build.gradle.kts`)
```kotlin
android {
    compileSdk = 35
    defaultConfig {
        minSdk = 26
        targetSdk = 35
        ndk {
            abiFilters += listOf("arm64-v8a", "armeabi-v7a")
        }
    }
    // BẮT BUỘC: Không nén file .tflite để dùng memory-mapped FileChannel.map (0ms load, 0 RAM copy)
    androidResources {
        noCompress += "tflite"
    }
}

dependencies {
    // Google Play Services ML Kit Face Detection (5 landmarks + eye-open probability)
    implementation("com.google.android.gms:play-services-mlkit-face-detection:17.1.0")
    // Google LiteRT (16 KB page-aligned cho Android 15+, tích hợp sẵn XNNPACK SIMD)
    implementation("com.google.ai.edge.litert:litert:1.4.2")
}
```

### 5.2. ProGuard / R8 Rules (`android/app/proguard-rules.pro`)
```proguard
-keep class org.tensorflow.lite.** { *; }
-dontwarn org.tensorflow.lite.**
```

### 5.3. Tài nguyên Mô hình AI (`android/app/src/main/assets/`)
- **Tệp bắt buộc:** `mobilefacenet.tflite`
  - **Dung lượng:** `5,233,552 bytes` (~5.0 MiB)
  - **SHA-256:** `be4bc7cfc53f7bc336d0f28b1ab92535f618c913a422b683210750f6b5354854`
  - **Input Tensor:** `[1, 112, 112, 3]` `FLOAT32`, chuẩn hóa RGB: `(channel - 127.5f) / 128.0f`
  - **Output Tensor:** `[1, 192]` `FLOAT32` (sau suy luận phải chạy `l2NormalizeInPlace` về đơn vị cầu $\|\mathbf{v}\|_2 = 1$)
- **Lưu ý phân phối APK:** Do tích hợp thêm `litert` + `mobilefacenet.tflite`, APK phát hành sẽ nặng ~31 MiB. Nếu phát hành OTA qua Cloudflare Workers (giới hạn Static Assets 25 MiB/file), bắt buộc lưu APK trên **Object Storage (R2/S3)** và lọc bỏ phản hồi SPA `text/html` fallback khi stream.

### 5.4. Kiến trúc 4 File Nguồn Android Cần Sao chép

| File tham chiếu | Vai trò cốt lõi | Điểm kỹ thuật sống còn khi porting |
| :--- | :--- | :--- |
| [`FaceAiEngine.kt`](file:///home/antigravity/hohuuthe/congviec_gs/android/app/src/main/java/com/homeguard/app/security/FaceAiEngine.kt) | Lõi suy luận MobileFaceNet 192-D, Umeyama Warp, Passive Liveness, Multi-Probe & RAM Anchor | Gọi `FaceAiEngine.warmUp(applicationContext)` ngay trong `MainActivity.onCreate()`. Dùng `PERFORMANCE_MODE_FAST` + `CONTOUR_MODE_NONE` (nhanh gấp 3× `CONTOUR_MODE_ALL`). |
| [`FaceVault.kt`](file:///home/antigravity/hohuuthe/congviec_gs/android/app/src/main/java/com/homeguard/app/security/FaceVault.kt) | Kho mã hóa AndroidKeyStore AES-256-GCM + bộ đệm RAM 0ms + PIN dự phòng + Lockout | Phải gọi `FaceAiEngine.clearSessionAnchor()` trong `saveEnrollment()` và `clearAll()`. Luôn đối chiếu `expectedDeviceId` khi `loadTemplates()`. |
| [`FaceLockScreen.kt`](file:///home/antigravity/hohuuthe/congviec_gs/android/app/src/main/java/com/homeguard/app/ui/FaceLockScreen.kt) | UI Đăng ký 5 góc khử nhiễu (burst 2 khung/góc), UI Mở khóa 2 tầng & `Camera2AiHolder` | **4 tối ưu Camera2 bắt buộc giữ nguyên:** (1) `openCameraEarly()` ngay trong `DisposableEffect` song song với layout `TextureView`; (2) `selectRgbFrontCameraId()` lọc `BACKWARD_COMPATIBLE` + có output `SurfaceTexture` & `YUV_420_888` (tránh nhầm camera hồng ngoại IR/ToF); (3) Chỉ bật `CONTROL_AF_MODE_CONTINUOUS_VIDEO` khi `LENS_INFO_MINIMUM_FOCUS_DISTANCE > 0.01f`; (4) Khóa `CONTROL_AE_TARGET_FPS_RANGE` ưu tiên `[24..30, 30]` và nhịp cổng `15ms` (~66fps). |
| [`MainActivity.kt`](file:///home/antigravity/hohuuthe/congviec_gs/android/app/src/main/java/com/homeguard/app/MainActivity.kt) | Warmup khi mở app, khóa 0ms (`FLAG_SECURE` + `ACTION_SCREEN_OFF`), điều phối tab bảo mật | Giữ trạng thái `pendingProtectedTab` ở Activity/ViewModel cấp trên (không để local trong Composable bị unmount khi hiện `FaceLockScreen`). |

---

## 6. Đặc tả Triển khai Chi tiết — Web / PWA

### 6.1. Dependencies & Tài nguyên Mô hình (`/public/models/`)
- **Gói npm:** `@vladmandic/face-api` (`^1.7.15`)
- **3 mạng bắt buộc đặt trong `web/public/models/`** (tổng ~6.5 MiB — **không tải `face_landmark_68_model.bin` 349 KB** vì đã chuyển toàn bộ sang `TinyLandmark68`):
  1. `tiny_face_detector_model-weights_manifest.json` + `tiny_face_detector_model.bin` (189 KB)
  2. `face_landmark_68_tiny_model-weights_manifest.json` + `face_landmark_68_tiny_model.bin` (76 KB)
  3. `face_recognition_model-weights_manifest.json` + `face_recognition_model.bin` (6.2 MB)
- **Chiến lược Cache PWA ([`vite.config.ts`](file:///home/antigravity/hohuuthe/congviec_gs/web/vite.config.ts)):**
  - `/models/*`: `CacheFirst` (365 ngày) → từ lần mở thứ 2 tải model mất **0 ms mạng**.
  - `/api/*`: `NetworkOnly` → tuyệt đối không cache challenge hay verify.

### 6.2. Kiến trúc 3 Module Web Cần Sao chép

| File tham chiếu | Vai trò cốt lõi | Điểm kỹ thuật sống còn khi porting |
| :--- | :--- | :--- |
| [`faceAi.ts`](file:///home/antigravity/hohuuthe/congviec_gs/web/src/lib/faceAi.ts) | Load 3 model, WebGL Shader Warmup 150×150, Tracking 160px Multi-Face, Direct GPU ROI Blit | (1) Dùng 1 canvas tái sử dụng `150×150` với `extractDescriptorFromAlignedBox()` (cắt đúng `alignedRect` theo tỉ lệ `imageToSquare(150, true)` — **tương thích 100% vector** với chuẩn `face-api` nhưng nhanh gấp ~3× do bỏ bước quét mặt lần 2 và bỏ `getImageData` 640×480); (2) Dùng 1 canvas gộp `96×48` (`48×24` mắt trái + `48×24` mắt phải + `64×24` mặt lõi) để chỉ tốn đúng **1 lệnh GPU readback** cho cả `eyeContrast`, `sharpness`, `meanLuma`, `lumaStd`, `clippedRatio` và `liveMotion`; (3) Quét `detectAllFaces` 160px trên **mọi khung hình** để chặn ngay người thứ 2 nhìn trộm. |
| [`api.ts`](file:///home/antigravity/hohuuthe/congviec_gs/web/src/lib/api.ts) | Client API, bộ đệm Pre-fetch Challenge 0-RTT & xử lý mã `HTTP 428` | Gọi `preloadFaceAi()` và `prefetchFaceChallenge()` ngay khi app biết thiết bị đã đăng ký Face AI. Khi tiêu thụ challenge bằng `consumeOrFetchFaceChallenge()`, tự nạp trước challenge mới cho lần chuyển tab kế tiếp sau 300ms. |
| [`FaceUnlockModal.tsx`](file:///home/antigravity/hohuuthe/congviec_gs/web/src/components/FaceUnlockModal.tsx) | Modal Đăng ký 5 góc (burst 2 khung/góc), Mở khóa & Đăng nhập 2 tầng | Chạy song song `Promise.all([ensureFaceAiReady(), getUserMedia(640x480@30fps), consumeOrFetchFaceChallenge()])`. Khi server trả `HTTP 428`, nhận luôn `nextChallenge` nội tuyến và chuyển mượt sang chờ 1 nhịp chớp mắt mà không đóng camera. |

---

## 7. Đặc tả Triển khai Chi tiết — Backend API & Database

### 7.1. Lược đồ Cơ sở dữ liệu (SQLite / PostgreSQL / MySQL)
```sql
CREATE TABLE IF NOT EXISTS face_profiles (
  id TEXT PRIMARY KEY,              -- Định dạng bắt buộc: "dev:" || device_id
  device_id TEXT NOT NULL UNIQUE,   -- Mã định danh thiết bị sở hữu duy nhất
  label TEXT NOT NULL,              -- Tên hiển thị (tối đa 60 ký tự)
  algorithm TEXT NOT NULL,          -- 'faceapi-resnet34-128d'
  encrypted_payload TEXT NOT NULL,  -- 'v1.<base64url_iv>.<base64url_aes256gcm_ct>'
  sample_count INTEGER NOT NULL,    -- 3..8 (mặc định 5 góc)
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_face_profiles_device_enabled
  ON face_profiles(device_id, enabled);
```

### 7.2. Bộ nhớ Tạm In-Memory (RAM / Redis)
1. **`faceChallenges`** (`Map<challengeId, { nonce, action: "blink", deviceId, expiresAt, createdAt }>`): TTL **90 giây**, xóa ngay lập tức khi gọi `/verify` (single-use).
2. **`faceRateLimits`** (`Map<ip, { count, resetAt }>`): Khóa 30 giây khi `count >= 20`, xóa ngay khi xác thực thành công.
3. **`faceSessionAnchors`** (`Map<deviceId, { vector: number[128], expiresAt }>`): TTL **30 phút**, xóa ngay khi gọi `/enroll` hoặc `DELETE /profile`.

### 7.3. Đặc tả Hợp đồng REST API (5 Endpoints)

| Method & Endpoint | Auth | Request Payload | Response & HTTP Status |
| :--- | :---: | :--- | :--- |
| `GET /api/auth/face/status?deviceId=...` | Tùy chọn (Bearer) | Query `deviceId` | `200`: `{ enrolled, enabled, deviceId, label, algorithm, sampleCount, updatedAt }` · `403` nếu đã login mà hỏi `deviceId` khác. |
| `POST /api/auth/face/enroll` | Bắt buộc (Bearer) | `{ deviceId, label, descriptors: number[5][128] }` | `200`: `{ ok, enrolled: true, sampleCount, updatedAt }` · `400` nếu sai chiều / chuẩn vector `< 0.25` / pairwise `> 0.62`. Xóa `faceSessionAnchors[deviceId]`. |
| `DELETE /api/auth/face/profile?deviceId=...` | Bắt buộc (Bearer) | Query `deviceId` | `200`: `{ ok, enrolled: false, deviceId }`. Xóa bản ghi DB & `faceSessionAnchors[deviceId]`. |
| `POST /api/auth/face/challenge` | Tùy chọn (Bearer) | `{ deviceId }` | `200`: `{ challengeId, nonce, action: "blink", deviceId, expiresAt }` (TTL 90s). |
| `POST /api/auth/face/verify` | Unlock: Bắt buộc<br>Login: Tùy chọn | `{ challengeId, nonce, descriptors: number[1..4][128], liveness: { blinkCount, passiveLiveness?, passiveScore?, microMotion?, durationMs }, mode: "unlock"\|"login", deviceId }` | **`200`**: Mở khóa / cấp JWT session (`{ matched: true, fastPass, confidencePct, ... }`)<br>**`428`**: Khớp biên cần chớp mắt (`{ matched: false, requireBlink: true, nextChallenge }`, **không tăng rate-limit**)<br>**`401`**: Không khớp khuôn mặt (tăng rate-limit)<br>**`403`**: Sai thiết bị / không qua liveness<br>**`429`**: Quá 20 lần sai (chờ `waitSec`s). |

### 7.4. Hai File Nguồn Backend Tham chiếu
- [`backend/src/face-crypto.ts`](file:///home/antigravity/hohuuthe/congviec_gs/backend/src/face-crypto.ts): Mã hóa/giải mã AES-256-GCM, `validateDescriptor`, `verifyTemporalProbeDiversity`, `computeCentroid`, `checkEnrollmentConsistency`, `matchFace128D`, `matchFaceMultiFrame128D`.
- [`backend/src/room-do.ts`](file:///home/antigravity/hohuuthe/congviec_gs/backend/src/room-do.ts) (dòng `1835–2210`): Toàn bộ bộ định tuyến 5 endpoint `/auth/face/*`, quản lý `faceChallenges`, `faceRateLimits`, `faceSessionAnchors`.

---

## 8. Lộ trình Triển khai Từng bước Sang Dự án Mới (Replication Playbook)

### Giai đoạn 1: Chuẩn bị Mô hình & Hạ tầng (0.5 ngày)
1. Sao chép `android/app/src/main/assets/mobilefacenet.tflite` sang dự án Android mới và kiểm tra khớp mã băm `SHA-256`: `be4bc7cfc53f7bc336d0f28b1ab92535f618c913a422b683210750f6b5354854`.
2. Sao chép 3 cặp tệp model trong `web/public/models/` (`tiny_face_detector`, `face_landmark_68_tiny`, `face_recognition`) sang thư mục tĩnh của dự án Web mới.
3. Tạo bảng SQL `face_profiles` theo mục `7.1` và đảm bảo server có biến bí mật `JWT_SECRET` / `FACE_VAULT_SECRET` độ dài ≥ 32 byte ngẫu nhiên.

### Giai đoạn 2: Triển khai Backend Core & Unit Tests (1 ngày)
1. Port nguyên vẹn `face-crypto.ts` (không phụ thuộc framework — chỉ dùng WebCrypto chuẩn chạy được trên Node.js 22+, Cloudflare Workers, Deno, Bun).
2. Triển khai 5 route `/auth/face/*` (nếu dự án mới dùng nhiều instance server thay vì Durable Object đơn điểm, thay 3 `Map` trong RAM bằng **Redis** với TTL tương ứng: `challenge = 90s`, `rateLimit = 30s`, `sessionAnchor = 1800s`, dùng `GETDEL` nguyên tử cho challenge!).
3. Viết và chạy pass 100% bộ unit test mục `9.1`.

### Giai đoạn 3: Triển khai Web Client (1 ngày)
1. Cài `@vladmandic/face-api`, cấu hình `CacheFirst` 365 ngày cho `/models/` trong Service Worker / HTTP `Cache-Control: public, max-age=31536000, immutable`.
2. Port `faceAi.ts`, bổ sung các hàm `prefetchFaceChallenge` / `consumeOrFetchFaceChallenge` / `verifyFaceAi` (xử lý HTTP `428`) vào lớp API client, và tích hợp `FaceUnlockModal.tsx`.
3. Gắn `preloadFaceAi()` + `prefetchFaceChallenge()` lúc khởi động app và gắn cơ chế khóa 0ms ở sự kiện `visibilitychange`/`blur`/`pagehide`.

### Giai đoạn 4: Triển khai Android Native (1.5 ngày)
1. Khai báo `play-services-mlkit-face-detection:17.1.0`, `litert:1.4.2`, `androidResources { noCompress += "tflite" }` và luật ProGuard giữ `org.tensorflow.lite.**`.
2. Port nguyên vẹn 3 lớp `FaceAiEngine.kt`, `FaceVault.kt`, `FaceLockScreen.kt`.
3. Trong `MainActivity.onCreate()`: bật `FLAG_SECURE`, `setRecentsScreenshotEnabled(false)`, gọi `FaceAiEngine.warmUp(applicationContext)`, và nâng state tab đang chờ xác thực (`pendingProtectedTab`) lên tầng Activity/ViewModel.

### Giai đoạn 5: Kiểm thử Nghiệm thu & Chống Giả mạo Thực địa (1 ngày)
- Chạy đầy đủ ma trận nghiệm thu ở Mục `9.2` trên ít nhất 3 dòng máy Android khác nhau (Samsung/Xiaomi/Pixel hoặc Oppo) và 2 trình duyệt mobile (Chrome Android, Safari iOS).

---

## 9. Kiểm thử Chất lượng & Ma trận Nghiệm thu Quốc tế

### 9.1. Bộ Kiểm thử Đơn vị Bắt buộc (Automated Unit Tests)
Tham chiếu [`backend/test/core.test.ts`](file:///home/antigravity/hohuuthe/congviec_gs/backend/test/core.test.ts#L100-L158) — bắt buộc pass 100% trước khi deploy:

1. **Từ chối vector suy biến:** Vector sai chiều (`length !== 128`), chứa `NaN`/`Infinity`, hoặc norm nhỏ hơn `0.25` (toàn số `0.001`) phải bị `validateDescriptor()` trả `null`.
2. **Mã hóa AES-256-GCM:** Giải mã sai khóa bí mật phải trả `null`; giải mã đúng khóa bảo toàn chính xác cả 5 vector & centroid.
3. **Tính bền vững của Huber Centroid:** Với 3 mẫu chính diện + 2 mẫu lệch góc, `euclideanDistance(huberCentroid, trueFrontal) < euclideanDistance(naiveMean, trueFrontal)`.
4. **Cải thiện độ chính xác Multi-Probe:** `matchFaceMultiFrame128D([p1, p2])` phải đạt `highConfidence === true` và có `centroidDist < singleMatch.centroidDist`.
5. **Chống phát lại ảnh tĩnh (Temporal Diversity):**
   - `[p1, p2]` khác nhau tự nhiên → `verifyTemporalProbeDiversity().ok === true`.
   - `[p1, [...p1]]` giống hệt nhau → `ok === false`.
   - `[owner, impostor]` trộn 2 người → `ok === false`.
6. **Chống đầu độc Session Anchor (Anti-Poisoning):** Truyền chính vector `impostor` làm `sessionAnchor` khi đối chiếu `impostor` với hồ sơ chủ nhân → `matchFace128D(impostor, enrolled, centroid, impostor).matched` **bắt buộc phải bằng `false`**.

### 9.2. Ma trận Nghiệm thu Thực địa (ISO/IEC 30107-3 & UX Benchmark)

| Kịch bản kiểm thử | Kết quả bắt buộc |
| :--- | :--- |
| **Mở khóa chính diện ánh sáng phòng** | Mở tức thì qua **Tier-1 Fast-Pass** trong `< 250 ms` (Android) / `< 400 ms` (Web) mà **không cần chớp mắt**. |
| **Chuyển tab liên tiếp trong cùng phòng đèn vàng/tối** | Mở ngay khung hình đầu tiên nhờ **RAM Session Anchor** + đệm KeyStore 0ms. |
| **Ngược sáng mạnh hoặc nghiêng mặt 15–20°** | Tự động chuyển sang **Tier-2 Blink** (không báo lỗi đỏ, không tăng đếm sai); chớp mắt 1 nhịp là mở ngay. |
| **Tấn công ảnh in A4 / ảnh trên màn hình điện thoại khác** | **Bị chặn 100%** ở Tier-1 (trượt `gridDiff`/`lumaStd`/`clippedRatio`/`diversity`) và bị chặn 100% ở Tier-2 (không có nhịp chớp mắt thật). |
| **Người khác (Impostor) nhìn vào camera** | **Bị chặn 100%** (`matched = false`); quá 20 lần sai tự động khóa 30 giây. |
| **2 khuôn mặt cùng xuất hiện (Shoulder Surfing)** | Dừng xác thực ngay ở mọi frame, hiện cảnh báo *"Phát hiện nhiều khuôn mặt!"* và xóa sạch `bestProbes`. |
| **Ẩn app / khóa màn hình / mở Recents** | Nội dung bị che trắng/đen trong **0 ms**, quay lại bắt buộc quét Face AI lại từ đầu. |
| **Xoá / Đăng ký lại Face AI** | Xóa sạch `cachedBundle` + `sessionAnchor` trên RAM ngay lập tức. |

---

## 10. Cẩm nang Xử lý Sự cố Thường gặp khi Porting (Production Pitfalls)

| Lỗi thường gặp ở dự án mới | Nguyên nhân gốc | Cách khắc phục triệt để |
| :--- | :--- | :--- |
| `FileNotFoundException` hoặc `openFd` lỗi khi đọc `mobilefacenet.tflite` | Gradle nén tệp `.tflite` trong APK | Bắt buộc thêm `androidResources { noCompress += "tflite" }` trong `build.gradle.kts`. |
| Camera trước bị đen hoặc xanh lục trên một số máy Samsung/Xiaomi | Chọn nhầm camera phụ hồng ngoại (IR) hoặc cảm biến chiều sâu (ToF) cũng có `LENS_FACING_FRONT` | Dùng đúng hàm `selectRgbFrontCameraId()` kiểm tra `REQUEST_AVAILABLE_CAPABILITIES_BACKWARD_COMPATIBLE` + `getOutputSizes(SurfaceTexture)` & `YUV_420_888` không rỗng. |
| Mất 400–600 ms mới bắt đầu nhận diện khi bật màn hình khóa Android | Chờ `TextureView.onSurfaceTextureAvailable` rồi mới gọi `openCamera()`, hoặc bật `CONTINUOUS_PICTURE` AF trên cam selfie tiêu cự cố định | Giữ nguyên cơ chế `openCameraEarly()` + chỉ bật `CONTINUOUS_VIDEO` khi `LENS_INFO_MINIMUM_FOCUS_DISTANCE > 0.01f` + khóa AE FPS `[24..30, 30]`. |
| Lần mở khóa đầu tiên trên Web bị khựng 1–2 giây | Trình duyệt biên dịch WebGL shader lần đầu ngay lúc người dùng đang quét mặt | Chạy sẵn `preloadFaceAi()` trên `requestIdleCallback` với canvas dummy đúng kích thước `150×150` cho cả 3 mạng. |
| Server phân tán (nhiều pod Node/K8s) báo *"Phiên xác thực đã hết hạn"* ngẫu nhiên | Lưu `faceChallenges` trong `Map` cục bộ của từng tiến trình nên request `/verify` rơi vào pod khác | Chuyển `faceChallenges`, `faceRateLimits`, `faceSessionAnchors` lên **Redis** dùng chung (dùng `GETDEL` cho single-use challenge). |
| Mở tab Cài đặt bằng Face AI xong bị nhảy về tab mặc định | Biến lưu tab đích (`pendingProtectedTab`) nằm trong Composable bị unmount khi hiện `FaceLockScreen` | Hoist state `pendingProtectedTab` lên Activity/ViewModel không bị unmount khi màn hình khóa xuất hiện. |

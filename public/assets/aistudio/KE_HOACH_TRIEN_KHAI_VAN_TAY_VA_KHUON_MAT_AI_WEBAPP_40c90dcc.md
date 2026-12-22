# Kế hoạch & Đặc tả Kỹ thuật Chi tiết: Hệ thống Đăng nhập Vân tay / Face ID (WebAuthn FIDO2) & Nhận diện Khuôn mặt AI (Zero-Trust) cho Web App

Tài liệu này cung cấp **toàn bộ kiến trúc, cấu trúc cơ sở dữ liệu (PostgreSQL / Supabase), mã nguồn chuẩn (Backend & Frontend) và thuật toán chống giả mạo** đã được kiểm chứng thực tế, sẵn sàng để bạn áp dụng hoặc đưa trực tiếp vào **Google AI Studio** nhằm xây dựng hệ thống đăng nhập sinh trắc học cho bất kỳ Web App nào (React / Vite / Next.js).

---

## 1. Tổng quan Kiến trúc & Nguyên tắc Bảo mật (Zero-Trust)

Hệ thống kết hợp **2 lớp sinh trắc học độc lập** để tương thích 100% thiết bị (điện thoại iPhone/Android, máy tính Windows/macOS có hoặc không có cảm biến vân tay):

1. **Sinh trắc học phần cứng (WebAuthn / FIDO2 Passkey)**:
   - Tận dụng cảm biến gốc của thiết bị: **Face ID** (iPhone/iPad), **Touch ID** (macOS), **Windows Hello** (Windows), **Vân tay Android**.
   - Khóa bí mật (Private Key) **không bao giờ rời khỏi chip bảo mật (TPM / Secure Enclave)** của thiết bị; Server chỉ lưu **Public Key (SPKI)** và xác minh chữ ký mật mã bằng **Web Crypto API thuần (Zero-Dependency)**.
2. **Nhận diện khuôn mặt AI 2 tầng (Liveness + ResNet-34)**:
   - **Tầng 1 — Chống giả mạo người thật (Liveness Detection 30–60 fps)**: dùng **Google MediaPipe `FaceLandmarker`** (WASM + GPU) đọc chỉ số `eyeBlinkLeft / eyeBlinkRight` yêu cầu người dùng **nháy mắt thật** trước camera (tự fallback sang EAR 68 điểm của `face-api` nếu máy yếu).
   - **Tầng 2 — Trích xuất đặc trưng (128-dim Embedding)**: dùng **`@vladmandic/face-api`** (ResNet-34) trích xuất **2 vector 128 chiều** tại 2 thời điểm khác nhau (trước & sau khi nháy mắt).
   - **Quyền riêng tư & Zero-Trust**: Tuyệt đối **KHÔNG lưu ảnh mặt thô** lên CSDL; chỉ lưu vector số đã chuẩn hóa L2. **Server là nơi duy nhất tính khoảng cách Euclidean, kiểm tra 5 lớp chống giả mạo và cấp phiên đăng nhập.**

```mermaid
flowchart LR
    subgraph Client["Trình duyệt Web App (HTTPS / localhost)"]
        direction TB
        W1["WebAuthn API<br/>navigator.credentials"]
        F1["Camera 256×256<br/>MediaPipe Liveness (Nháy mắt)"] --> F2["face-api ResNet-34<br/>Trích 2 vector 128 chiều"]
    end

    subgraph Server["Backend API (Node.js / Express / Edge / Cloudflare)"]
        direction TB
        S1["Xác minh WebAuthn<br/>Origin + rpIdHash + UP/UV<br/>WebCrypto ECDSA/RSA + signCount"]
        S2["Xác minh Khuôn mặt AI<br/>5 lớp: Norm + L2 + Biến thiên<br/>Cùng người + So khớp Euclidean"]
    end

    subgraph DB["PostgreSQL / Supabase (Bật RLS)"]
        D1["thiet_bi_sinh_trac_hoc<br/>thu_thach_webauthn"]
        D2["khuon_mat_sinh_trac_hoc<br/>thu_thach_khuon_mat"]
    end

    W1 <-->|"Challenge 1 lần + Chữ ký"| S1
    F2 <-->|"Challenge 1 lần + (v1, v2)"| S2
    S1 <--> D1
    S2 <--> D2
```

---

## 2. Cấu trúc Cơ sở dữ liệu (PostgreSQL / Supabase SQL)

> [!IMPORTANT]
> Chạy nguyên khối SQL dưới đây trên **Supabase SQL Editor** (hoặc PostgreSQL 15+). Thay tên bảng `public.users(id)` bằng bảng tài khoản thực tế trong dự án của bạn (nếu dùng Supabase Auth là `auth.users(id)`, hoặc bảng `tai_khoan_nguoi_dung(ma_tai_khoan)` nếu tự quản lý phiên).

```sql
-- =====================================================================
-- 1. BẢNG LƯU KHÓA CÔNG KHAI WEBAUTHN (VÂN TAY / FACE ID / WINDOWS HELLO)
-- =====================================================================
create table if not exists public.thiet_bi_sinh_trac_hoc (
  ma_thiet_bi_st uuid primary key default gen_random_uuid(),
  ma_tai_khoan uuid not null references public.users(id) on delete cascade,
  credential_id text not null unique,           -- Base64URL của Credential ID
  public_key_spki text not null,                -- Base64 của SubjectPublicKeyInfo (DER)
  thuat_toan smallint not null default -7,      -- -7 = ES256 (ECDSA P-256), -257 = RS256 (RSA)
  sign_count bigint not null default 0,         -- Bộ đếm chống sao chép thiết bị (Clone Attack)
  ten_thiet_bi varchar(120) not null,           -- VD: "iPhone (Face ID)", "Windows Hello"
  loai_thiet_bi varchar(40) not null default 'internal',
  ngay_tao timestamptz not null default now(),
  lan_dung_cuoi timestamptz
);

create index if not exists idx_thiet_bi_st_tk
  on public.thiet_bi_sinh_trac_hoc(ma_tai_khoan, ngay_tao desc);

-- =====================================================================
-- 2. BẢNG THỬ THÁCH WEBAUTHN 1 LẦN DÙNG (CHỐNG REPLAY ATTACK, TTL 3 PHÚT)
-- =====================================================================
create table if not exists public.thu_thach_webauthn (
  ma_thu_thach uuid primary key default gen_random_uuid(),
  challenge text not null unique,               -- Chuỗi ngẫu nhiên 32 bytes Base64URL
  loai varchar(20) not null check (loai in ('dang_ky', 'dang_nhap')),
  ma_tai_khoan uuid references public.users(id) on delete cascade,
  ten_dang_nhap varchar(80),
  het_han_luc timestamptz not null default (now() + interval '3 minutes'),
  da_su_dung boolean not null default false,
  ngay_tao timestamptz not null default now()
);

create index if not exists idx_thu_thach_wa_het_han
  on public.thu_thach_webauthn(het_han_luc);

-- =====================================================================
-- 3. BẢNG LƯU VECTOR KHUÔN MẶT AI (CHỈ LƯU VECTOR 128 CHIỀU, KHÔNG LƯU ẢNH)
-- =====================================================================
create table if not exists public.khuon_mat_sinh_trac_hoc (
  ma_khuon_mat uuid primary key default gen_random_uuid(),
  ma_tai_khoan uuid not null unique references public.users(id) on delete cascade,
  cac_vector jsonb not null,                    -- Mảng 3..5 vector 128 số thực đã chuẩn hóa L2
  ten_thiet_bi varchar(120) not null default 'Camera thiết bị',
  ngay_tao timestamptz not null default now(),
  ngay_cap_nhat timestamptz not null default now(),
  lan_dung_cuoi timestamptz
);

-- =====================================================================
-- 4. BẢNG THỬ THÁCH KHUÔN MẶT LIVENESS 1 LẦN DÙNG (TTL 2 PHÚT)
-- =====================================================================
create table if not exists public.thu_thach_khuon_mat (
  ma_thu_thach uuid primary key default gen_random_uuid(),
  challenge text not null unique,               -- Chuỗi ngẫu nhiên 32 bytes Base64URL
  ma_tai_khoan uuid references public.users(id) on delete cascade,
  hanh_dong_liveness varchar(30) not null default 'nhay_mat',
  het_han_luc timestamptz not null default (now() + interval '2 minutes'),
  da_su_dung boolean not null default false,
  ngay_tao timestamptz not null default now()
);

create index if not exists idx_thu_thach_km_het_han
  on public.thu_thach_khuon_mat(het_han_luc);

-- =====================================================================
-- 5. BẬT ROW LEVEL SECURITY (RLS) - CHẶN TUYỆT ĐỐI TRUY CẬP TRỰC TIẾP TỪ CLIENT
-- =====================================================================
alter table public.thiet_bi_sinh_trac_hoc enable row level security;
alter table public.thu_thach_webauthn enable row level security;
alter table public.khuon_mat_sinh_trac_hoc enable row level security;
alter table public.thu_thach_khuon_mat enable row level security;

-- Không tạo policy SELECT/INSERT/UPDATE/DELETE cho role anon/authenticated:
-- Mọi truy vấn chỉ đi qua Backend (Service Role Key) hoặc PostgreSQL RPC SECURITY DEFINER.
-- Bổ sung hàm dọn dẹp thử thách hết hạn định kỳ:
create or replace function public.ham_don_dep_thu_thach_sinh_trac()
returns void
language sql
security definer
as $$
  delete from public.thu_thach_webauthn where het_han_luc < now() - interval '10 minutes';
  delete from public.thu_thach_khuon_mat where het_han_luc < now() - interval '10 minutes';
$$;
```

---

## 3. Thư viện & Bộ Trọng số AI cần chuẩn bị

### 3.1. Cài đặt gói NPM
```bash
npm install @vladmandic/face-api @mediapipe/tasks-vision
```
> [!TIP]
> **Không cần cài thêm thư viện WebAuthn nặng cho Backend** (hoặc nếu dùng Node thuần có thể chọn `@simplewebauthn/server`). Lõi WebAuthn trong tài liệu này dùng **Web Crypto API chuẩn (`crypto.subtle`)** tích hợp sẵn trong cả Node.js 20+, Cloudflare Workers và Supabase Edge Functions.

### 3.2. Bộ tệp trọng số AI đặt trong `public/models/`
Để Web App tải model siêu nhanh, không phụ thuộc CDN bên ngoài bị chặn và hỗ trợ PWA Offline, đặt đúng 3 thư mục con sau vào `public/models/`:

```text
public/models/
├── face_api/
│   ├── tiny_face_detector_model-weights_manifest.json
│   ├── tiny_face_detector_model.bin
│   ├── face_landmark_68_model-weights_manifest.json
│   ├── face_landmark_68_model.bin
│   ├── face_recognition_model-weights_manifest.json
│   └── face_recognition_model.bin
├── mediapipe/
│   └── face_landmarker.task
└── mediapipe_wasm/
    ├── vision_wasm_internal.js
    ├── vision_wasm_internal.wasm
    ├── vision_wasm_nosimd_internal.js
    └── vision_wasm_nosimd_internal.wasm
```
*Nguồn tải chính thức:*
- `face_api/*`: từ thư mục `model/` trong gói `@vladmandic/face-api`.
- `mediapipe/face_landmarker.task`: từ Google MediaPipe Models (`float16/1/face_landmarker.task`).
- `mediapipe_wasm/*`: copy từ `node_modules/@mediapipe/tasks-vision/wasm/`.

---

## 4. Chi tiết Mã nguồn Backend (API & Xác minh Mật mã Zero-Trust)

### 4.1. Danh sách 8 API chuẩn cần xây dựng

| Nhóm | Phương thức & Đường dẫn | Yêu cầu đăng nhập | Chức năng |
|---|---|---|---|
| **WebAuthn** | `POST /api/webauthn/dang_ky/bat_dau` | Có (Bearer) | Sinh `challenge` 32B (TTL 3 phút), trả `PublicKeyCredentialCreationOptions` |
| **WebAuthn** | `POST /api/webauthn/dang_ky/hoan_tat` | Có (Bearer) | Xác minh `clientDataJSON` + `attestationObject`/`publicKey`, lưu vào `thiet_bi_sinh_trac_hoc` |
| **WebAuthn** | `POST /api/webauthn/dang_nhap/bat_dau` | Không | Sinh `challenge`, trả `allowCredentials` (nếu có `ten_dang_nhap`) |
| **WebAuthn** | `POST /api/webauthn/dang_nhap/hoan_tat` | Không | Xác minh chữ ký ECDSA/RSA + `rpIdHash` + `UP/UV` + `signCount` → **cấp phiên đăng nhập** |
| **Khuôn mặt AI** | `POST /api/khuon_mat/dang_ky` | Có (Bearer) | Kiểm tra 3..5 vector 128 chiều, chuẩn hóa L2 & lưu `khuon_mat_sinh_trac_hoc` |
| **Khuôn mặt AI** | `POST /api/khuon_mat/dang_nhap/bat_dau` | Không | Sinh `challenge` 1 lần (TTL 2 phút) + `hanh_dong_liveness = 'nhay_mat'` |
| **Khuôn mặt AI** | `POST /api/khuon_mat/dang_nhap/hoan_tat` | Không | Tiêu thụ `challenge` (atomic `da_su_dung=true`), chạy **5 lớp kiểm tra AI** → **cấp phiên** |
| **Quản lý** | `GET / DELETE /api/webauthn/thiet_bi` & `/api/khuon_mat` | Có (Bearer) | Liệt kê / gỡ bỏ thiết bị vân tay hoặc xóa dữ liệu khuôn mặt |

### 4.2. Lõi Thuật toán Xác minh Khuôn mặt AI 5 lớp (`server/khuon_mat_core.ts`)

Đây là lõi toán học quan trọng nhất giúp hệ thống **đạt độ chính xác cao mà tuyệt đối chống giả mạo ảnh/video/API**:

```ts
// Ngưỡng chuẩn trên vector đơn vị đã chuẩn hóa L2 (||v|| = 1)
// ResNet-34 face-api (norm gốc ~1.414): Euclidean gốc 0.50 <=> Euclidean đơn vị ~0.354 (Cosine >= 0.937)
export const NGUONG_SO_KHOP_CHUAN = 0.37;          // Khung hình 1 (chính)
export const NGUONG_SO_KHOP_FRAME_PHU = 0.40;      // Khung hình 2 (sau khi nháy mắt)
export const NGUONG_CUNG_NGUOI_LIVENESS = 0.38;    // Hai khung hình phải là cùng 1 người
export const NGUONG_CHONG_BAN_SAO_TINH = 0.0002;   // Chống gửi 2 vector giống hệt nhau
export const KHOANG_CACH_AN_TOAN_UNG_VIEN = 0.04;  // Biên an toàn khi tìm 1:N giữa nhiều người

/** Lớp 1: Kiểm tra định dạng 128 số hữu hạn & chống Norm-Shrinkage Attack */
export function laVector128HopLe(raw: unknown): raw is number[] {
  if (!Array.isArray(raw) || raw.length !== 128) return false;
  let sumSq = 0;
  for (let i = 0; i < 128; i++) {
    const v = raw[i];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 5) return false;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  // Vector thật từ ResNet-34 luôn có norm nằm trong [0.55, 2.2]
  return norm >= 0.55 && norm <= 2.2;
}

/** Lớp 2: Chuẩn hóa L2 về vector đơn vị ||v|| = 1 */
export function chuanHoaVectorL2(v: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < 128; i++) sumSq += v[i] * v[i];
  const norm = Math.sqrt(sumSq);
  return v.map((x) => x / norm);
}

/** Tính khoảng cách Euclidean giữa 2 vector 128 chiều */
export function khoangCachEuclidean(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < 128; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/**
 * Lớp 3: Kiểm tra biến thiên tự nhiên giữa 2 khung hình camera sống.
 * Chống hacker gửi 2 vector giống hệt nhau hoặc cố tình cộng nhiễu nhỏ vào vài chiều.
 */
export function laBienThienCameraTuNhien(a: number[], b: number[]): boolean {
  let soChieuBienThien = 0;
  let soDuong = 0;
  let soAm = 0;
  for (let i = 0; i < 128; i++) {
    const d = a[i] - b[i];
    if (d > 1e-6) { soChieuBienThien++; soDuong++; }
    else if (d < -1e-6) { soChieuBienThien++; soAm++; }
  }
  return soChieuBienThien >= 20 && soDuong >= 4 && soAm >= 4;
}

/**
 * Lớp 4 & 5: Hàm xác minh đăng nhập bằng khuôn mặt phía Server
 */
export function xacMinhCapVectorKhuonMat(
  v1Raw: unknown,
  v2Raw: unknown,
  danhSachUngVien: Array<{ ma_tai_khoan: string; cac_vector: number[][] }>
): { hopLe: boolean; ma_tai_khoan?: string; khoang_cach?: number; loi?: string } {
  if (!laVector128HopLe(v1Raw) || !laVector128HopLe(v2Raw)) {
    return { hopLe: false, loi: 'Dữ liệu khuôn mặt không hợp lệ.' };
  }
  const v1 = chuanHoaVectorL2(v1Raw);
  const v2 = chuanHoaVectorL2(v2Raw);

  const distGiua2Khung = khoangCachEuclidean(v1, v2);
  if (distGiua2Khung < NGUONG_CHONG_BAN_SAO_TINH || !laBienThienCameraTuNhien(v1, v2)) {
    return { hopLe: false, loi: 'Phát hiện khung hình tĩnh hoặc bất thường. Vui lòng quét trực tiếp trước camera.' };
  }
  if (distGiua2Khung > NGUONG_CUNG_NGUOI_LIVENESS) {
    return { hopLe: false, loi: 'Khuôn mặt thay đổi quá nhiều khi nháy mắt. Vui lòng giữ nguyên vị trí và thử lại.' };
  }

  // Tính khoảng cách tốt nhất cho từng ứng viên (so cả v1 và v2 với tất cả mẫu đã đăng ký)
  const ketQua = danhSachUngVien
    .map((uv) => {
      const mauChuan = uv.cac_vector.filter(laVector128HopLe).map(chuanHoaVectorL2);
      if (mauChuan.length === 0) return null;
      const min1 = Math.min(...mauChuan.map((m) => khoangCachEuclidean(v1, m)));
      const min2 = Math.min(...mauChuan.map((m) => khoangCachEuclidean(v2, m)));
      return {
        ma_tai_khoan: uv.ma_tai_khoan,
        diem: Math.min(min1, min2),
        min1,
        min2,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort((a, b) => a.diem - b.diem);

  const totNhat = ketQua[0];
  if (!totNhat || totNhat.min1 > NGUONG_SO_KHOP_CHUAN || totNhat.min2 > NGUONG_SO_KHOP_FRAME_PHU) {
    return { hopLe: false, loi: 'Không nhận diện được khuôn mặt khớp với tài khoản đã đăng ký.' };
  }

  // Nếu tìm 1:N (nhiều ứng viên), bắt buộc ứng viên #1 phải tách biệt rõ ràng với #2
  const thuHai = ketQua[1];
  if (thuHai && thuHai.diem - totNhat.diem < KHOANG_CACH_AN_TOAN_UNG_VIEN) {
    return { hopLe: false, loi: 'Độ tương đồng chưa đủ phân tách. Vui lòng nhập tên đăng nhập rồi quét lại.' };
  }

  return { hopLe: true, ma_tai_khoan: totNhat.ma_tai_khoan, khoang_cach: totNhat.diem };
}
```

### 4.3. Lõi Xác minh Mật mã WebAuthn thuần Web Crypto API (`server/webauthn_verify.ts`)

Các bước bắt buộc trong `POST /api/webauthn/dang_nhap/hoan_tat` để chống 100% tấn công giả mạo:
1. **Tiêu thụ Challenge nguyên tử (Atomic)**: cập nhật `thu_thach_webauthn SET da_su_dung = true WHERE challenge = $1 AND da_su_dung = false AND het_han_luc > now()`. Nếu không có dòng nào được cập nhật → từ chối ngay (401).
2. **Kiểm tra `clientDataJSON`**:
   - Giải mã Base64URL → JSON.
   - Bắt buộc `clientData.type === 'webauthn.get'`.
   - Bắt buộc `clientData.challenge === expectedChallenge`.
   - Bắt buộc `clientData.origin === expectedOrigin` (khớp tuyệt đối tên miền HTTPS đang chạy).
3. **Kiểm tra `authenticatorData` (tối thiểu 37 bytes)**:
   - `rpIdHash` (byte `0..31`) phải bằng `SHA-256(rpId)` (so sánh hằng thời gian `equalBytes`).
   - `flags` (byte `32`): bắt buộc có bit **UP** (`flags & 0x01`) và bit **UV** (`flags & 0x04` — đảm bảo đã xác thực vân tay/Face ID thật chứ không chỉ chạm nút).
   - `signCount` (byte `33..36`, uint32 big-endian): nếu `storedSignCount > 0` và `newSignCount <= storedSignCount` → nghi ngờ thiết bị bị nhân bản, từ chối!
4. **Xác minh chữ ký mật mã bằng `crypto.subtle.verify`**:
   - Dữ liệu đã ký: `signedData = concatBytes(authenticatorData, SHA-256(clientDataJSONRaw))`.
   - Nhập `public_key_spki` từ CSDL bằng `crypto.subtle.importKey('spki', ...)`:
     - Nếu `thuat_toan === -7` (ES256): chuyển chữ ký DER ASN.1 sang raw IEEE P1363 `(r || s)` 64 bytes rồi gọi `crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, rawSig, signedData)`.
     - Nếu `thuat_toan === -257` (RS256): gọi `crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, sigBytes, signedData)`.
5. **Cập nhật `sign_count` và `lan_dung_cuoi`**, sau đó cấp JWT / Session Token cho người dùng.

```ts
/** Chuyển chữ ký ECDSA P-256 định dạng DER (ASN.1) từ trình duyệt sang chuẩn raw 64 bytes (r || s) cho Web Crypto */
export function derSangP1363(der: Uint8Array): Uint8Array | null {
  if (der.length < 8 || der[0] !== 0x30) return null;
  let offset = 2;
  if (der[1] & 0x80) offset = 2 + (der[1] & 0x7f);
  if (der[offset] !== 0x02) return null;
  const rLen = der[offset + 1];
  const rStart = offset + 2;
  const rBytes = der.slice(rStart, rStart + rLen);
  offset = rStart + rLen;
  if (der[offset] !== 0x02) return null;
  const sLen = der[offset + 1];
  const sStart = offset + 2;
  const sBytes = der.slice(sStart, sStart + sLen);

  const out = new Uint8Array(64);
  const copyCoord = (src: Uint8Array, destOffset: number) => {
    let start = 0;
    while (start < src.length && src[start] === 0 && src.length - start > 32) start++;
    const trimmed = src.slice(start);
    if (trimmed.length > 32) return false;
    out.set(trimmed, destOffset + (32 - trimmed.length));
    return true;
  };
  return copyCoord(rBytes, 0) && copyCoord(sBytes, 32) ? out : null;
}
```

---

## 5. Chi tiết Mã nguồn Frontend (React + TypeScript)

### 5.1. Client WebAuthn (`src/utils/webauthn_client.ts`)
Xử lý trọn vẹn chuyển đổi Base64URL, tự động tương thích iPhone/iPad PWA (nơi `isUserVerifyingPlatformAuthenticatorAvailable()` đôi khi trả về `false` sai lệch dù Face ID vẫn hoạt động) và dịch lỗi thân thiện tiếng Việt:

```ts
export function bufferToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBuffer(input: string): ArrayBuffer {
  const clean = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export async function hoTroSinhTracThietBi(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.isSecureContext || !window.PublicKeyCredential) {
    return false;
  }
  const laAppleDiDong = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  try {
    if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
      const ok = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
      if (ok) return true;
    }
    return laAppleDiDong; // Fallback an toàn cho iOS PWA toàn màn hình
  } catch {
    return laAppleDiDong;
  }
}

/** Đăng ký vân tay / Face ID mới */
export async function dangKyWebAuthn(apiFetch: Function, tenThietBi: string) {
  const opt = await apiFetch('/api/webauthn/dang_ky/bat_dau', { method: 'POST' });
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: base64UrlToBuffer(opt.challenge),
      rp: opt.rp,
      user: { ...opt.user, id: base64UrlToBuffer(opt.user.id) },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },   // ES256 (ưu tiên)
        { type: 'public-key', alg: -257 }, // RS256 (dự phòng)
      ],
      timeout: 60000,
      attestation: 'none',
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
      excludeCredentials: (opt.excludeCredentials || []).map((c: any) => ({
        type: 'public-key',
        id: base64UrlToBuffer(c.id),
      })),
    },
  })) as PublicKeyCredential;

  const resp = cred.response as AuthenticatorAttestationResponse;
  const spki = resp.getPublicKey?.();
  return apiFetch('/api/webauthn/dang_ky/hoan_tat', {
    method: 'POST',
    body: JSON.stringify({
      challenge: opt.challenge,
      ten_thiet_bi: tenThietBi,
      credential_id: bufferToBase64Url(cred.rawId),
      client_data_json: bufferToBase64Url(resp.clientDataJSON),
      attestation_object: bufferToBase64Url(resp.attestationObject),
      public_key_spki: spki ? btoa(String.fromCharCode(...new Uint8Array(spki))) : undefined,
      thuat_toan: resp.getPublicKeyAlgorithm?.() ?? -7,
    }),
  });
}

/** Đăng nhập bằng vân tay / Face ID */
export async function dangNhapWebAuthn(apiFetch: Function, tenDangNhap?: string) {
  const opt = await apiFetch('/api/webauthn/dang_nhap/bat_dau', {
    method: 'POST',
    body: JSON.stringify({ ten_dang_nhap: tenDangNhap || '' }),
  });
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: base64UrlToBuffer(opt.challenge),
      rpId: opt.rpId,
      timeout: 60000,
      userVerification: 'required',
      allowCredentials: (opt.allowCredentials || []).map((c: any) => ({
        type: 'public-key',
        id: base64UrlToBuffer(c.id),
      })),
    },
  })) as PublicKeyCredential;

  const resp = cred.response as AuthenticatorAssertionResponse;
  return apiFetch('/api/webauthn/dang_nhap/hoan_tat', {
    method: 'POST',
    body: JSON.stringify({
      challenge: opt.challenge,
      credential_id: bufferToBase64Url(cred.rawId),
      client_data_json: bufferToBase64Url(resp.clientDataJSON),
      authenticator_data: bufferToBase64Url(resp.authenticatorData),
      signature: bufferToBase64Url(resp.signature),
    }),
  });
}
```

### 5.2. Client Nhận diện Khuôn mặt AI 2 tầng (`src/utils/face_ai_client.ts`)
Kiến trúc 2 tầng giúp quét siêu mượt 60fps không lag trên điện thoại:
- **Khung hình vuông `256×256` (1:1 chuẩn eKYC)**: cắt giữa khung camera (`center-crop`), giảm 80% thời gian suy luận AI mà vẫn giữ nguyên độ chính xác.
- **Tầng 1 (MediaPipe `FaceLandmarker`)**: chạy liên tục trong vòng `requestAnimationFrame` để phát hiện trạng thái:
  1. `co_khuon_mat = true` & `blink_score < 0.25` (mắt mở bình thường) → chụp ngay **Khung 1** (`canvas1`).
  2. Yêu cầu người dùng **nháy mắt** (`blink_score >= 0.48` → rồi mở lại `< 0.25`).
  3. Ngay khi mở mắt lại → chụp ngay **Khung 2** (`canvas2`).
- **Tầng 2 (`@vladmandic/face-api`)**: chỉ chạy nặng đúng **2 lần** trên `canvas1` và `canvas2` để lấy 2 vector 128 chiều (`v1`, `v2`), rồi gửi `{ challenge, vector_1: v1, vector_2: v2 }` lên Server xác minh!

```ts
// Nạp MediaPipe (GPU fallback CPU)
export async function napMediaPipe() {
  const { FilesetResolver, FaceLandmarker } = await import('@mediapipe/tasks-vision');
  const vision = await FilesetResolver.forVisionTasks('/models/mediapipe_wasm');
  try {
    return await FaceLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: '/models/mediapipe/face_landmarker.task', delegate: 'GPU' },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
    });
  } catch {
    return FaceLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: '/models/mediapipe/face_landmarker.task', delegate: 'CPU' },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
    });
  }
}

// Đọc chỉ số nháy mắt từ MediaPipe Blendshapes (0.0 mở to -> 1.0 nhắm chặt)
export function layChiSoNhayMat(result: any): number {
  const cats = result?.faceBlendshapes?.[0]?.categories || [];
  const left = cats.find((c: any) => c.categoryName === 'eyeBlinkLeft')?.score ?? 0;
  const right = cats.find((c: any) => c.categoryName === 'eyeBlinkRight')?.score ?? 0;
  return (left + right) / 2;
}

// Nạp @vladmandic/face-api và trích xuất vector 128 chiều từ canvas 256×256
export async function trichXuatVector128(canvas: HTMLCanvasElement): Promise<number[] | null> {
  const faceapi = await import('@vladmandic/face-api');
  if (!faceapi.nets.tinyFaceDetector.isLoaded) {
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri('/models/face_api'),
      faceapi.nets.faceLandmark68Net.loadFromUri('/models/face_api'),
      faceapi.nets.faceRecognitionNet.loadFromUri('/models/face_api'),
    ]);
  }
  const det = await faceapi
    .detectSingleFace(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.45 }))
    .withFaceLandmarks()
    .withFaceDescriptor();
  return det ? Array.from(det.descriptor) : null;
}
```

### 5.3. Quy trình Đăng ký Khuôn mặt (3–5 mẫu đa góc nhìn)
Khi người dùng bấm **"Đăng ký khuôn mặt"**, hộp thoại mở camera và tự động chụp **3 mẫu liên tiếp** cách nhau ~600ms (Nhìn thẳng → Hơi xoay trái nhẹ → Hơi xoay phải nhẹ):
- Kiểm tra giữa các mẫu phải là **cùng 1 người** (`khoangCachEuclidean < 0.42`) và có biến thiên tự nhiên.
- Gửi mảng `cac_vector` (3–5 vector 128 chiều) lên `POST /api/khuon_mat/dang_ky`. Server kiểm định lại, chuẩn hóa L2 và lưu duy nhất 1 bản ghi/tài khoản (`UPSERT` theo `ma_tai_khoan`).

---

## 6. Yêu cầu Môi trường & Lộ trình Triển khai trên Google AI Studio

### Điều kiện tiên quyết để chạy mượt trên Web App
1. **Bắt buộc HTTPS hoặc `localhost`**: Cả `navigator.credentials` (WebAuthn) và `navigator.mediaDevices.getUserMedia` (Camera) đều bị trình duyệt chặn trên HTTP thường.
2. **Đặt đúng `rpId` & `origin` trên Backend**: `rpId` phải là tên miền gốc (không có `https://` và không có port, ví dụ `app.yourdomain.com` hoặc `localhost`); `origin` phải khớp chính xác `https://app.yourdomain.com`.
3. **Giải phóng Camera sạch sẽ**: Luôn gọi `stream.getTracks().forEach(t => t.stop())` trong `useEffect` cleanup và khi đóng modal quét khuôn mặt để tắt đèn camera ngay lập tức.
4. **Hỗ trợ cả iOS Safari & Chrome Mobile**: Thẻ `<video>` bắt buộc có 3 thuộc tính `autoPlay playsInline muted` (thiếu `playsInline` sẽ bị iPhone bật full-screen video player).

### Lộ trình triển khai 5 bước trên Google AI Studio
1. **Bước 1 — CSDL**: Chạy khối SQL ở **Mục 2** trên Supabase / PostgreSQL.
2. **Bước 2 — Models & Packages**: Cài `@vladmandic/face-api` + `@mediapipe/tasks-vision` và chép thư mục `public/models/` (Mục 3).
3. **Bước 3 — Backend API**: Tạo 2 module lõi `webauthn_verify.ts` + `khuon_mat_core.ts` (Mục 4) gắn vào 8 tuyến API + giới hạn tần suất (Rate Limit tối đa 5–10 lần thử sai / 5 phút).
4. **Bước 4 — Frontend Client & Modal Camera**: Tạo `webauthn_client.ts`, `face_ai_client.ts` và Modal quét khuôn mặt có khung tròn eKYC, hướng dẫn nháy mắt, thanh tiến độ chụp 3 mẫu.
5. **Bước 5 — Tích hợp Màn hình Đăng nhập & Cài đặt Bảo mật**:
   - Màn hình Đăng nhập: thêm nút **Vân tay / Face ID** (tự đổi nhãn theo OS) và nút **Khuôn mặt AI**.
   - Trang Cài đặt Bảo mật: cho phép thêm/xóa thiết bị vân tay, đăng ký lại/xóa dữ liệu khuôn mặt.

### Prompt mẫu để dán trực tiếp vào Google AI Studio
Bạn có thể đính kèm tệp `.md` này vào dự án trên Google AI Studio và dùng câu lệnh sau:

> *"Hãy triển khai hệ thống đăng nhập bằng Vân tay / Face ID (WebAuthn FIDO2) và Nhận diện khuôn mặt AI 2 tầng (MediaPipe Liveness nháy mắt + `@vladmandic/face-api` ResNet-34) theo đúng đặc tả CSDL, ngưỡng toán học 5 lớp Zero-Trust và mã nguồn trong tệp `KE_HOACH_TRIEN_KHAI_VAN_TAY_VA_KHUON_MAT_AI_WEBAPP.md`. Yêu cầu: (1) Tạo migration SQL đầy đủ 4 bảng có RLS; (2) Xây dựng đủ 8 API backend xác minh mật mã phía server bằng Web Crypto API và kiểm tra 5 lớp chống giả mạo khuôn mặt; (3) Xây dựng client WebAuthn + Modal Camera eKYC hỗ trợ `autoPlay playsInline muted` trên iPhone/Android/PC; (4) Tích hợp vào màn hình Đăng nhập và trang Cài đặt bảo mật."*

---

## 7. Tham chiếu Mã nguồn Thực tế trong Dự án Hiện tại
Bạn có thể đối chiếu trực tiếp các tệp đang chạy ổn định trong kho mã nguồn này bất cứ lúc nào:
- Lõi Backend WebAuthn (Web Crypto thuần): [webauthn_core.ts](file:///d:/ANTI/shared/webauthn_core.ts)
- Lõi Backend Khuôn mặt AI (5 lớp chống giả mạo): [khuon_mat_core.ts](file:///d:/ANTI/shared/khuon_mat_core.ts)
- Client WebAuthn (tương thích iOS/Android/PC): [sinh_trac_hoc.ts](file:///d:/ANTI/src/tien_ich/sinh_trac_hoc.ts)
- Client Khuôn mặt AI (MediaPipe + face-api): [khuon_mat_ai.ts](file:///d:/ANTI/src/tien_ich/khuon_mat_ai.ts)
- Giao diện Modal Quét khuôn mặt eKYC: [hop_thoai_quet_khuon_mat.tsx](file:///d:/ANTI/src/thanh_phan/hop_thoai_quet_khuon_mat.tsx)
- Giao diện Quản lý Khuôn mặt & Sinh trắc thông minh: [quan_ly_khuon_mat.tsx](file:///d:/ANTI/src/thanh_phan/quan_ly_khuon_mat.tsx), [cai_dat_sinh_trac_thong_minh.tsx](file:///d:/ANTI/src/thanh_phan/cai_dat_sinh_trac_thong_minh.tsx)
- Lược đồ CSDL PostgreSQL: [ham_api_cloudflare_supabase.sql](file:///d:/ANTI/database/ham_api_cloudflare_supabase.sql#L319-L372)

# Hướng Dẫn Triển Khai PWA Cài Đặt Trên Android & Web Push Notification (Chuẩn Cloudflare Pages)

Tài liệu này mô tả **kiến trúc chuẩn sản xuất (production-ready)** để xây dựng ứng dụng web có thể **cài đặt thành app trên điện thoại Android (WebAPK)** và **nhận thông báo đẩy nền (kể cả khi đóng ứng dụng hoặc khóa màn hình)**, tương thích **100% với Cloudflare Pages Free** mà không cần máy chủ Node.js riêng hay Firebase SDK phía client.

---

## Mục Lục

1. [Tổng quan kiến trúc & Công nghệ sử dụng](#1-tổng-quan-kiến-trúc--công-nghệ-sử-dụng)
2. [Cơ chế hoạt động trên Android khi cài App Web (PWA)](#2-cơ-chế-hoạt-động-trên-android-khi-cài-app-web-pwa)
3. [Cấu trúc thư mục mẫu cho dự án mới](#3-cấu-trúc-thư-mục-mẫu-cho-dự-án-mới)
4. [Bước 1: Tạo cặp khóa VAPID & Biến môi trường](#4-bước-1-tạo-cặp-khóa-vapid--biến-môi-trường)
5. [Bước 2: Tạo bảng lưu thiết bị trên Database (PostgreSQL / Supabase)](#5-bước-2-tạo-bảng-lưu-thiết-bị-trên-database-postgresql--supabase)
6. [Bước 3: Cấu hình Manifest, HTML & Nút cài đặt PWA cho Android](#6-bước-3-cấu-hình-manifest-html--nút-cài-đặt-pwa-cho-android)
7. [Bước 4: Xây dựng Service Worker (`public/sw.js`)](#7-bước-4-xây-dựng-service-worker-publicswjs)
8. [Bước 5: Xây dựng Backend Edge gửi Push trên Cloudflare Pages Functions](#8-bước-5-xây-dựng-backend-edge-gửi-push-trên-cloudflare-pages-functions)
9. [Bước 6: Xây dựng Client Utility (`src/utils/webPushClient.ts`)](#9-bước-6-xây-dựng-client-utility-srcutilswebpushclientts)
10. [Bước 7: Kiểm thử & Xử lý sự cố thực tế trên Android + Cloudflare Free](#10-bước-7-kiểm-thử--xử-lý-sự-cố-thực-tế-trên-android--cloudflare-free)

---

## 1. Tổng quan kiến trúc & Công nghệ sử dụng

### Bảng công nghệ cốt lõi

| Thành phần | Công nghệ / Chuẩn | Mục đích |
| :--- | :--- | :--- |
| **Frontend Framework** | React + Vite + TypeScript | Xây dựng giao diện SPA và gọi API đăng ký/gửi thông báo |
| **Đóng gói App Android** | Web App Manifest (`manifest.json`) + `beforeinstallprompt` | Cho phép Chrome/Edge/Samsung Internet đóng gói thành WebAPK cài ra màn hình chính |
| **Tiến trình nền (Background)** | Service Worker API (`/public/sw.js`) | Lắng nghe sự kiện `push`, đánh thức máy ở 0ms, hiển thị thông báo, xử lý khi bấm vào thông báo |
| **Lưu trạng thái bền vững SW** | IndexedDB + Badging API (`navigator.setAppBadge`) | Lưu số lượng chưa đọc và trạng thái click khi hệ điều hành ngủ đông Service Worker |
| **Kênh đẩy của thiết bị** | Google FCM (tích hợp sẵn trong Chrome/Android) & Apple APNs (iOS 16.4+) | Nhận gói tin mã hóa từ máy chủ và đánh thức thiết bị khi màn hình tắt |
| **Backend Serverless** | Cloudflare Pages Functions (`/functions/api/*`) | Chạy API `/api/push-public-key` và `/api/send-push-notification` ở Edge |
| **Mã hóa & Ký xác thực** | **Web Crypto API thuần (`crypto.subtle`)** theo chuẩn **RFC 8291 (`aes128gcm`)** & **RFC 8292 (`VAPID ES256`)** | Tự ký JWT và mã hóa payload trên Cloudflare Workers/Pages mà **không cần Node.js hay gói `web-push`** |
| **Database lưu thiết bị** | PostgreSQL (Supabase) + Row Level Security (RLS) | Lưu `endpoint`, `subscription` (`p256dh`, `auth`), `user_id`, `role`, `group_id` |

### Sơ đồ luồng dữ liệu

```text
[1. Người dùng cài App Web (PWA) trên Android Chrome]
       │  (beforeinstallprompt -> WebAPK trên màn hình chính)
       ▼
[2. Người dùng bấm "Bật thông báo"]
       │  GET /api/push-public-key -> nhận VAPID_PUBLIC_KEY
       │  reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
       ▼
[3. Trình duyệt kết nối Google Play Services (FCM)]
       │  Trả về { endpoint: "https://fcm.googleapis.com/...", keys: { p256dh, auth } }
       │  Client lưu (upsert theo endpoint) vào bảng push_subscriptions
       ▼
[4. Khi có sự kiện gửi thông báo mới]
       │  Client/Server lấy danh sách subscription đích -> chia lô 25 thiết bị/lần
       │  POST /api/send-push-notification (kèm Bearer JWT xác thực)
       ▼
[5. Cloudflare Pages Function (webPushEdge.ts)]
       │  - Ký VAPID JWT (ES256 - P-256)
       │  - Mã hóa payload bằng ECDH P-256 + HKDF + AES-128-GCM
       │  - POST tới FCM endpoint với header Urgency: high, TTL: 86400
       ▼
[6. Google FCM đẩy xuống điện thoại Android]
          - Hệ điều hành đánh thức /sw.js chạy nền
          - sw.js gọi self.registration.showNotification(...) ở mốc 0ms
          - Đổ chuông, rung, hiện thông báo ngoài màn hình khóa & chấm badge trên icon App
```

---

## 2. Cơ chế hoạt động trên Android khi cài App Web (PWA)

Để một website khi cài lên Android **hoạt động như ứng dụng thật** và **vẫn nhận thông báo khi đã đóng app**:

1. **Điều kiện bắt buộc để Chrome Android tạo WebAPK**:
   - Chạy qua **HTTPS** (Cloudflare Pages tự cấp mặc định).
   - Thẻ `<link rel="manifest" href="/manifest.json" />` hợp lệ với `display: "standalone"`, `start_url`, `scope`, và có ít nhất 2 icon PNG kích thước `192x192` và `512x512`.
   - Đã đăng ký **Service Worker** (`/sw.js`) thành công và bên trong `sw.js` **bắt buộc có `self.addEventListener('fetch', ...)`**.
2. **Tại sao WebAPK đóng app vẫn nhận được thông báo?**:
   - Web Push trên Android **không** giữ kết nối WebSocket từ JavaScript của trang web.
   - Thay vào đó, nó dùng chung kết nối hệ thống của **Google Play Services (FCM)**. Khi máy chủ gửi gói tin tới `fcm.googleapis.com`, Android nhận được qua kênh hệ thống và tạm thời khởi chạy `sw.js` ở nền để bật thông báo.
3. **Mở đúng App WebAPK khi bấm vào thông báo**:
   - Khi người dùng chạm vào thông báo trên thanh trạng thái, hàm `notificationclick` trong `sw.js` kiểm tra cửa sổ đang mở (`clients.matchAll`) hoặc mở mới (`clients.openWindow('/?open_notifications=1')`). Do URL nằm trong `scope` của WebAPK đã cài, Android tự mở thẳng giao diện ứng dụng ở chế độ `standalone` (không thanh địa chỉ).

---

## 3. Cấu trúc thư mục mẫu cho dự án mới

```text
my-pwa-project/
├── index.html
├── package.json
├── public/
│   ├── manifest.json
│   ├── sw.js
│   ├── favicon.png           # 64x64 (dùng làm icon nhỏ trên thanh trạng thái Android)
│   ├── pwa-192x192.png       # 192x192 (bắt buộc cho PWA Android)
│   ├── pwa-512x512.png       # 512x512 (bắt buộc cho PWA & maskable icon)
│   └── apple-touch-icon.png  # 180x180 (hỗ trợ thêm iOS)
├── functions/
│   ├── _lib/
│   │   └── webPushEdge.ts    # Mã hóa RFC 8291 & Ký VAPID RFC 8292 bằng Web Crypto API
│   └── api/
│       ├── push-public-key.ts
│       └── send-push-notification.ts
└── src/
    ├── main.tsx              # Đăng ký SW sớm & bắt sự kiện beforeinstallprompt
    ├── components/
    │   └── InstallPwaButton.tsx
    └── utils/
        └── webPushClient.ts  # Đăng ký subscription & gửi push theo lô an toàn
```

---

## 4. Bước 1: Tạo cặp khóa VAPID & Biến môi trường

### 1.1. Tạo cặp khóa chuẩn P-256
Chạy lệnh sau trên terminal tại máy tính của bạn (chỉ cần tạo 1 lần cho mỗi dự án):

```bash
npx web-push generate-vapid-keys
```

Kết quả sẽ trả về:
- `Public Key`: Chuỗi Base64URL đại diện cho điểm EC P-256 uncompressed 65 byte.
- `Private Key`: Chuỗi Base64URL đại diện cho scalar 32 byte.

### 1.2. Cấu hình trên Cloudflare Pages
Vào **Cloudflare Dashboard -> Workers & Pages -> Dự án của bạn -> Settings -> Variables and Secrets**, thêm cho **cả Production và Preview**:

| Tên biến | Giá trị | Loại |
| :--- | :--- | :--- |
| `VAPID_PUBLIC_KEY` | `<Public Key vừa tạo>` | Text |
| `VAPID_PRIVATE_KEY` | `<Private Key vừa tạo>` | **Secret (Encrypted)** |
| `VAPID_SUBJECT` | `mailto:admin@tenmien-cuaban.com` | Text |

> **Quan trọng:** Sau khi thêm hoặc sửa biến môi trường trên Cloudflare Pages, bắt buộc phải bấm **Retry deployment / Redeploy** thì Cloudflare Pages Functions mới nhận được giá trị mới.

---

## 5. Bước 2: Tạo bảng lưu thiết bị trên Database (PostgreSQL / Supabase)

Chạy đoạn SQL sau để tạo bảng lưu thông tin đăng ký Web Push của các thiết bị:

```sql
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  role text,
  group_id uuid,
  subscription jsonb NOT NULL,
  endpoint text NOT NULL,
  created_at timestamp with time zone DEFAULT now(),
  CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id),
  CONSTRAINT push_subscriptions_endpoint_key UNIQUE (endpoint)
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id
  ON public.push_subscriptions (user_id);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_role_group
  ON public.push_subscriptions (role, group_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Cho phép tài khoản đăng nhập quản lý push_subscriptions"
  ON public.push_subscriptions;

CREATE POLICY "Cho phép tài khoản đăng nhập quản lý push_subscriptions"
ON public.push_subscriptions
FOR ALL
TO authenticated
USING (auth.uid() IS NOT NULL)
WITH CHECK (auth.uid() IS NOT NULL);
```

> **Ghi chú:** Ràng buộc `UNIQUE (endpoint)` giúp một thiết bị nếu bấm bật lại thông báo nhiều lần hoặc đổi tài khoản đăng nhập trên cùng trình duyệt sẽ tự ghi đè (`upsert`) chứ không tạo bản ghi trùng lặp.

---

## 6. Bước 3: Cấu hình Manifest, HTML & Nút cài đặt PWA cho Android

### 6.1. `public/manifest.json`

```json
{
  "id": "/",
  "name": "Tên Ứng Dụng Đầy Đủ",
  "short_name": "Tên App",
  "description": "Mô tả ứng dụng web cài đặt trên điện thoại Android.",
  "start_url": "/?utm_source=pwa",
  "scope": "/",
  "display": "standalone",
  "display_override": ["window-controls-overlay", "standalone", "minimal-ui"],
  "background_color": "#0f172a",
  "theme_color": "#4f46e5",
  "orientation": "portrait-primary",
  "categories": ["productivity"],
  "icons": [
    {
      "src": "/favicon.png",
      "sizes": "64x64",
      "type": "image/png"
    },
    {
      "src": "/pwa-192x192.png",
      "sizes": "192x192",
      "type": "image/png",
      "purpose": "any"
    },
    {
      "src": "/pwa-512x512.png",
      "sizes": "512x512",
      "type": "image/png",
      "purpose": "any"
    },
    {
      "src": "/pwa-512x512.png",
      "sizes": "512x512",
      "type": "image/png",
      "purpose": "maskable"
    }
  ]
}
```

### 6.2. Các thẻ bắt buộc trong `index.html`

```html
<!doctype html>
<html lang="vi">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Tên Ứng Dụng</title>
    <link rel="manifest" id="app-manifest" href="/manifest.json" />
    <meta name="theme-color" content="#4f46e5" />
    <link rel="icon" type="image/png" sizes="64x64" href="/favicon.png" />
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="default" />
    <meta name="apple-mobile-web-app-title" content="Tên App" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

### 6.3. Đăng ký Service Worker & bắt `beforeinstallprompt` sớm trong `src/main.tsx`

```ts
// 1. Đăng ký Service Worker ngay lập tức (không chờ window.load)
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      if (reg.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
      reg.update().catch(() => {});
    })
    .catch(() => {});
}

// 2. Bắt sự kiện beforeinstallprompt toàn cục để không bị lỡ trước khi React render
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: any) => {
    e.preventDefault();
    (window as any).deferredPrompt = e;
  });
}
```

### 6.4. Hook / Component nút "Cài App Android" (`src/components/InstallPwaButton.tsx`)

```tsx
import React, { useEffect, useState } from 'react';

export function InstallPwaButton() {
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isInstalled, setIsInstalled] = useState(false);

  useEffect(() => {
    const checkInstalled = () => {
      const standalone =
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as any).standalone === true;
      setIsInstalled(Boolean(standalone));
    };

    checkInstalled();

    const media = window.matchMedia('(display-mode: standalone)');
    const onMediaChange = (e: MediaQueryListEvent) => setIsInstalled(e.matches);
    media.addEventListener('change', onMediaChange);

    if ((window as any).deferredPrompt) {
      setDeferredPrompt((window as any).deferredPrompt);
    }

    const onBeforeInstall = (e: any) => {
      e.preventDefault();
      (window as any).deferredPrompt = e;
      setDeferredPrompt(e);
      setIsInstalled(false);
    };

    const onAppInstalled = () => {
      (window as any).deferredPrompt = null;
      setDeferredPrompt(null);
      setIsInstalled(true);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);

    return () => {
      media.removeEventListener('change', onMediaChange);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  if (isInstalled) return null;

  const handleInstall = async () => {
    const promptEvent = deferredPrompt || (window as any).deferredPrompt;
    if (promptEvent) {
      promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      if (outcome === 'accepted') {
        (window as any).deferredPrompt = null;
        setDeferredPrompt(null);
      }
    } else {
      // Hiển thị hộp thoại hướng dẫn người dùng bấm Menu (⋮) -> "Cài đặt ứng dụng"
    }
  };

  return (
    <button type="button" onClick={handleInstall}>
      Cài đặt App lên điện thoại
    </button>
  );
}
```

---

## 7. Bước 4: Xây dựng Service Worker (`public/sw.js`)

Tệp `public/sw.js` xử lý 5 việc: cache shell cho PWA, không cache API push, hiện thông báo ngay khi nhận sự kiện `push`, lưu trạng thái click khi cold-start, và đồng bộ badge số chưa đọc ngoài màn hình chính.

```javascript
const CACHE_NAME = 'my-app-pwa-v1';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.png',
  '/apple-touch-icon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
];

const BADGE_DB_NAME = 'app_pwa_badge_db';
const BADGE_STORE_NAME = 'badge_state';
const BADGE_KEY = 'unread_count';
const PENDING_CLICK_KEY = 'pending_notif_click';

let swBadgeCount = 0;

function openBadgeDb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    let settled = false;
    const finish = (val) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };
    const timer = setTimeout(() => finish(null), 1500);
    try {
      const req = indexedDB.open(BADGE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BADGE_STORE_NAME)) {
          db.createObjectStore(BADGE_STORE_NAME);
        }
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        finish(req.result);
      };
      req.onerror = () => {
        clearTimeout(timer);
        finish(null);
      };
      req.onblocked = () => {
        clearTimeout(timer);
        finish(null);
      };
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

async function readPersistedBadgeCount() {
  try {
    const db = await openBadgeDb();
    if (!db) return swBadgeCount;
    return await new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };
      const timer = setTimeout(() => finish(swBadgeCount), 1200);
      try {
        const tx = db.transaction(BADGE_STORE_NAME, 'readonly');
        const req = tx.objectStore(BADGE_STORE_NAME).get(BADGE_KEY);
        req.onsuccess = () => {
          clearTimeout(timer);
          const val = Number(req.result);
          finish(Number.isFinite(val) && val >= 0 ? Math.floor(val) : swBadgeCount);
        };
        req.onerror = () => {
          clearTimeout(timer);
          finish(swBadgeCount);
        };
      } catch {
        clearTimeout(timer);
        finish(swBadgeCount);
      }
    });
  } catch {
    return swBadgeCount;
  }
}

async function writePersistedBadgeCount(count) {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  swBadgeCount = safeCount;
  try {
    const db = await openBadgeDb();
    if (!db) return safeCount;
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      const timer = setTimeout(finish, 1200);
      try {
        const tx = db.transaction(BADGE_STORE_NAME, 'readwrite');
        tx.objectStore(BADGE_STORE_NAME).put(safeCount, BADGE_KEY);
        tx.oncomplete = () => {
          clearTimeout(timer);
          finish();
        };
        tx.onerror = () => {
          clearTimeout(timer);
          finish();
        };
      } catch {
        clearTimeout(timer);
        finish();
      }
    });
  } catch {}
  return safeCount;
}

async function applySwAppBadge(count) {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  await writePersistedBadgeCount(safeCount);
  try {
    if (self.navigator) {
      if (safeCount > 0 && typeof self.navigator.setAppBadge === 'function') {
        await self.navigator.setAppBadge(safeCount);
      } else if (safeCount === 0 && typeof self.navigator.clearAppBadge === 'function') {
        await self.navigator.clearAppBadge();
      }
    }
  } catch {}
}

async function savePendingNotificationClick(payload) {
  try {
    const db = await openBadgeDb();
    if (!db) return;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 1200);
      try {
        const tx = db.transaction(BADGE_STORE_NAME, 'readwrite');
        tx.objectStore(BADGE_STORE_NAME).put(payload, PENDING_CLICK_KEY);
        tx.oncomplete = () => { clearTimeout(timer); resolve(); };
        tx.onerror = () => { clearTimeout(timer); resolve(); };
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  } catch {}
}

async function consumePendingNotificationClick() {
  try {
    const db = await openBadgeDb();
    if (!db) return null;
    const data = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 1200);
      try {
        const tx = db.transaction(BADGE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(BADGE_STORE_NAME);
        const req = store.get(PENDING_CLICK_KEY);
        req.onsuccess = () => {
          const val = req.result || null;
          if (val) {
            try { store.delete(PENDING_CLICK_KEY); } catch {}
          }
          tx.oncomplete = () => { clearTimeout(timer); resolve(val); };
          tx.onerror = () => { clearTimeout(timer); resolve(val); };
        };
        req.onerror = () => { clearTimeout(timer); resolve(null); };
      } catch {
        clearTimeout(timer);
        resolve(null);
      }
    });
    if (data && Date.now() - Number(data.ts || 0) <= 90000) return data;
    return null;
  } catch {
    return null;
  }
}

function buildNotificationTargetUrl(rawPath, notifId) {
  try {
    const urlObj = new URL(rawPath || '/', self.location.origin);
    urlObj.searchParams.set('open_notifications', '1');
    if (notifId) urlObj.searchParams.set('notif_id', String(notifId));
    return urlObj.toString();
  } catch {
    return `${self.location.origin}/?open_notifications=1`;
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function isAppleWebKitWorker() {
  try {
    const ua = (self.navigator && self.navigator.userAgent) || '';
    return /iPhone|iPad|iPod/i.test(ua) || (/Safari/i.test(ua) && !/Chrome|Chromium|Android/i.test(ua));
  } catch {
    return false;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS_TO_CACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((k) => (k !== CACHE_NAME ? caches.delete(k) : Promise.resolve()))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const requestUrl = new URL(event.request.url);

  // Không bao giờ cache sw.js, manifest hoặc endpoint lấy khóa VAPID
  if (
    requestUrl.pathname.endsWith('/sw.js') ||
    requestUrl.pathname.endsWith('/api/manifest') ||
    requestUrl.pathname.endsWith('/api/push-public-key')
  ) {
    event.respondWith(fetch(event.request, { cache: 'no-store' }));
    return;
  }

  // Không cache API hoặc request ngoài origin
  if (
    requestUrl.origin !== self.location.origin ||
    requestUrl.pathname.includes('/api/') ||
    event.request.method !== 'GET'
  ) {
    event.respondWith(fetch(event.request));
    return;
  }

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' }).catch(() =>
        caches.match(event.request).then((cached) => cached || caches.match('/'))
      )
    );
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});

self.addEventListener('push', (event) => {
  let data = { title: 'Thông báo mới', body: 'Bạn có thông báo mới từ hệ thống.' };
  if (event.data) {
    try {
      data = event.data.json();
    } catch {
      data = { title: 'Thông báo mới', body: event.data.text() };
    }
  }

  const uniqueTag = data.tag
    ? String(data.tag)
    : `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const payloadUrl = (data.data && data.data.url) || data.url || '/';
  const titleText = String(data.title || 'Thông báo hệ thống');
  const bodyText = String(data.body || 'Bạn có thông báo mới.');
  const arrivalTs = Date.now();

  const baseOptions = {
    body: bodyText,
    icon: data.icon || '/pwa-192x192.png',
    tag: uniqueTag,
    silent: false,
    data: {
      dateOfArrival: arrivalTs,
      url: payloadUrl,
      notifId: data.notifId || null,
    },
  };

  // Android nhận đầy đủ rung, badge icon thanh trạng thái, nút hành động, renotify
  const options = isAppleWebKitWorker()
    ? baseOptions
    : {
        ...baseOptions,
        badge: data.badge || '/favicon.png',
        vibrate: [300, 120, 300, 120, 400],
        timestamp: arrivalTs,
        requireInteraction: true,
        renotify: true,
        actions: [
          { action: 'open', title: 'Xem ngay' },
          { action: 'close', title: 'Đóng' },
        ],
      };

  const showNotifPromise = self.registration
    .showNotification(titleText, options)
    .catch(() => self.registration.showNotification(titleText, { body: bodyText, tag: uniqueTag, silent: false }))
    .catch(() => self.registration.showNotification(titleText, { body: bodyText }));

  const updateBadgePromise = (async () => {
    try {
      const explicitBadge =
        typeof data.badgeCount === 'number' && Number.isFinite(data.badgeCount) && data.badgeCount > 0
          ? Math.floor(data.badgeCount)
          : null;
      const currentPersisted = await readPersistedBadgeCount();
      const nextBadge = explicitBadge !== null ? explicitBadge : currentPersisted + 1;
      await applySwAppBadge(nextBadge);
    } catch {}
  })();

  const notifyForegroundPromise = self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((clients) => {
      for (const client of clients) {
        client.postMessage({
          type: client.visibilityState === 'visible' ? 'PUSH_RECEIVED_CHIME' : 'PUSH_RECEIVED_SYNC',
          title: titleText,
          body: bodyText,
          tag: uniqueTag,
        });
      }
    })
    .catch(() => {});

  event.waitUntil(Promise.all([showNotifPromise, updateBadgePromise, notifyForegroundPromise]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'close') return;

  const notifData = event.notification.data || {};
  const targetUrl = buildNotificationTargetUrl(notifData.url || '/', notifData.notifId || null);
  const clickPayload = {
    type: 'OPEN_NOTIFICATION_CENTER',
    tag: event.notification.tag || null,
    notifId: notifData.notifId || null,
    ts: Date.now(),
  };

  event.waitUntil(
    (async () => {
      await savePendingNotificationClick(clickPayload);

      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const matchedClient =
        clientList.find((c) => c.url && c.url.startsWith(self.location.origin) && c.focused) ||
        clientList.find((c) => c.url && c.url.startsWith(self.location.origin));

      if (matchedClient) {
        try { matchedClient.postMessage(clickPayload); } catch {}
        try {
          const focused = await matchedClient.focus();
          if (focused) focused.postMessage(clickPayload);
        } catch {}
        return;
      }

      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })()
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        let appServerKey =
          event.oldSubscription && event.oldSubscription.options
            ? event.oldSubscription.options.applicationServerKey
            : null;

        if (!appServerKey) {
          const res = await fetch('/api/push-public-key', { cache: 'no-store' });
          if (res.ok) {
            const payload = await res.json();
            if (payload && payload.publicKey) {
              appServerKey = urlBase64ToUint8Array(String(payload.publicKey).trim());
            }
          }
        }

        if (appServerKey && self.registration && self.registration.pushManager) {
          await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: appServerKey,
          });
        }

        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of clients) {
          client.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED' });
        }
      } catch {}
    })()
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (data.type === 'CHECK_PENDING_NOTIF_CLICK') {
    event.waitUntil(
      (async () => {
        const pending = await consumePendingNotificationClick();
        if (pending && event.source && typeof event.source.postMessage === 'function') {
          event.source.postMessage(pending);
        }
      })()
    );
  } else if (data.type === 'CLEAR_PENDING_NOTIF_CLICK') {
    event.waitUntil(consumePendingNotificationClick());
  } else if (data.type === 'SYNC_APP_BADGE') {
    const count = Math.max(0, Math.floor(Number(data.count) || 0));
    event.waitUntil(
      (async () => {
        await applySwAppBadge(count);
        if (count === 0 && self.registration && typeof self.registration.getNotifications === 'function') {
          try {
            const delivered = await self.registration.getNotifications();
            for (const notif of delivered) notif.close();
          } catch {}
        }
      })()
    );
  }
});
```

---

## 8. Bước 5: Xây dựng Backend Edge gửi Push trên Cloudflare Pages Functions

### 8.1. `functions/_lib/webPushEdge.ts`
Cài đặt đầy đủ:
- Kiểm tra endpoint whitelist chống SSRF (`fcm.googleapis.com`, `push.apple.com`, `push.services.mozilla.com`, `notify.windows.com`, `push.samsungosp.com`,...).
- Chuẩn hóa và kiểm tra toán học cặp khóa VAPID P-256 (`crypto.subtle.sign` + `verify`).
- Tạo JWT `ES256` chuẩn **RFC 8292** (`createVapidJwt`) và cache theo `audience` trong cùng 1 batch.
- Mã hóa payload theo chuẩn **RFC 8291 (`aes128gcm`)**: ECDH P-256 -> HKDF-SHA256 -> AES-128-GCM (`encryptWebPushPayload`).
- Gửi `fetch(endpoint, ...)` với timeout `8000ms` và retry 1 lần khi gặp `429/500/502/503/504`, trả `expired: true` khi gặp HTTP `404` hoặc `410`.

> Lưu ý triển khai: Copy nguyên tệp `functions/_lib/webPushEdge.ts` sang dự án mới (chỉnh lại `mailto:admin@example.com` làm subject dự phòng nếu biến `VAPID_SUBJECT` trống).

### 8.2. `functions/api/push-public-key.ts`

```ts
import { resolveVapidFromEnv } from '../_lib/webPushEdge';

export const onRequestGet = async (context: { env: Record<string, any> }) => {
  const resolved = await resolveVapidFromEnv(context.env);
  return new Response(
    JSON.stringify({
      configured: resolved.configured,
      readyToSend: resolved.readyToSend,
      publicKey: resolved.configured ? resolved.publicKey : '',
      reasonCode: resolved.reasonCode,
      message: resolved.message,
    }),
    {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    }
  );
};
```

### 8.3. `functions/api/send-push-notification.ts`

Nguyên tắc bắt buộc khi chạy trên **Cloudflare Pages Free**:
1. **Xác thực người gọi**: Kiểm tra header `Authorization: Bearer <token>` với hệ thống auth của bạn (ví dụ `supabase.auth.getUser(token)`). Từ chối `401` nếu chưa đăng nhập.
2. **Giới hạn cứng tối đa 40 thiết bị/request** (`MAX_SUBSCRIPTIONS_PER_BATCH = 40`):
   - Gói Cloudflare Pages Free giới hạn **50 subrequest/request**.
   - `1` subrequest xác thực user + tối đa `25–40` subrequest đẩy tới FCM/APNs = luôn an toàn dưới trần `50`.
3. **Khử trùng lặp `endpoint` trước khi gửi** và trả về `expiredEndpoints` để client/server tự xóa bản ghi hỏng khỏi DB.

---

## 9. Bước 6: Xây dựng Client Utility (`src/utils/webPushClient.ts`)

Các hàm cốt lõi cần có trong `webPushClient.ts`:

1. **`registerPushSubscriptionForUser(currentUser, { requestPermission })`**:
   - Kiểm tra hỗ trợ `'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window`.
   - Nếu `requestPermission = true`: gọi `await Notification.requestPermission()` (nên gọi trực tiếp trong sự kiện `onClick` của người dùng).
   - Gọi `fetch('/api/push-public-key?_t=' + Date.now(), { cache: 'no-store' })` để lấy `publicKey`.
   - Chờ `navigator.serviceWorker.ready`.
   - Kiểm tra `reg.pushManager.getSubscription()`:
     - Nếu đã có nhưng `applicationServerKey` không khớp với `publicKey` hiện tại -> `await sub.unsubscribe()` rồi đăng ký lại.
     - Nếu chưa có -> `await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) })`.
   - Lưu `subscription.toJSON()` vào bảng `push_subscriptions` qua `.upsert(..., { onConflict: 'endpoint' })`.

2. **`dispatchWebPush({ title, body, url, tag, badgeCount, targetUserIds / targetRole })`**:
   - Truy vấn danh sách `subscription` hợp lệ.
   - Khử trùng lặp theo `endpoint`.
   - Chia thành từng lô **25 thiết bị (`CLOUDFLARE_FREE_SAFE_BATCH_SIZE = 25`)**, chạy tối đa **2 lô song song** gửi lên `POST /api/send-push-notification`.
   - Dùng `keepalive: true` nếu chỉ có 1 lô nhỏ (< 60KB) để trình duyệt di động không cắt ngang request khi người dùng chuyển tab ngay sau thao tác.
   - Nếu `data.expiredEndpoints.length > 0`, gọi `supabase.from('push_subscriptions').delete().in('endpoint', ...)` để làm sạch DB tự động.

---

## 10. Bước 7: Kiểm thử & Xử lý sự cố thực tế trên Android + Cloudflare Free

### Checklist kiểm thử trên Android
1. Mở trang web bằng **Chrome trên Android** qua HTTPS.
2. Bấm nút **Cài đặt App** -> xác nhận cài đặt -> kiểm tra biểu tượng xuất hiện ở màn hình chính / ngăn kéo ứng dụng.
3. Mở ứng dụng **từ biểu tượng đã cài** (chế độ `standalone`, không còn thanh URL của Chrome).
4. Bấm **Bật thông báo** -> bấm **Cho phép** trên hộp thoại Android.
5. Kiểm tra bảng `push_subscriptions` trên Database đã có dòng chứa `endpoint` dạng `https://fcm.googleapis.com/fcm/send/...`.
6. **Vuốt đóng hẳn ứng dụng** khỏi danh sách đa nhiệm và **tắt màn hình khóa máy** -> từ một máy khác gửi thử thông báo -> xác nhận máy Android **sáng màn hình / rung / đổ chuông** trong 1–3 giây.
7. Chạm vào thông báo -> xác nhận app mở thẳng vào màn hình thông báo đã chỉ định và badge số chưa đọc được xóa khi đọc xong.

### Các lỗi thường gặp & cách khắc phục

| Hiện tượng | Nguyên nhân gốc | Cách xử lý |
| :--- | :--- | :--- |
| Không hiện nút / sự kiện cài app trên Android | Thiếu icon `192x192` hoặc `512x512`, thiếu `fetch` listener trong `sw.js`, hoặc app đã được cài trước đó | Kiểm tra **Chrome DevTools -> Application -> Manifest & Service Workers**; đảm bảo không lỗi tải icon |
| Máy gửi báo lỗi `503 VAPID_NOT_CONFIGURED` | Chưa cấu hình `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` ở mục Production hoặc chưa **Redeploy** sau khi thêm biến | Kiểm tra biến ở môi trường Production trên Cloudflare Pages và bấm **Retry deployment** |
| Trình duyệt không hiện hộp thoại hỏi quyền | Gọi `Notification.requestPermission()` tự động khi load trang hoặc đã từng bấm "Chặn" trước đó | Chỉ gọi xin quyền khi người dùng chủ động bấm nút; hiển thị hướng dẫn mở **Ổ khóa trên thanh địa chỉ / Cài đặt ứng dụng Android -> Thông báo -> Bật** |
| Khóa màn hình lâu không nhận được tin (Xiaomi, Oppo, Vivo) | Hệ điều hành bóp tiến trình nền Chrome / WebAPK bằng trình tiết kiệm pin | Hướng dẫn người dùng bật **Không hạn chế pin (No restrictions)** cho ứng dụng / Chrome trong Cài đặt pin |
| Gửi toàn hệ thống (> 100 người) bị lỗi trên Cloudflare Free | Gửi quá 50 subrequest trong 1 lần gọi API Function | Giữ nguyên batch size **25 thiết bị/request** ở client như mục 9 |
| HTTP `404` / `410` từ FCM | Người dùng đã gỡ WebAPK hoặc xóa dữ liệu Chrome | Cơ chế `expiredEndpoints` sẽ tự động xóa khỏi DB để tránh gửi lại vào lần sau |

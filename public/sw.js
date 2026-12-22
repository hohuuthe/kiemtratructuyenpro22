// Service Worker for HỆ THỐNG KIỂM TRA TRỰC TUYẾN
// v5: Hỗ trợ đầy đủ PWA Android/iOS + Web Push Notification (push, notificationclick, pushsubscriptionchange, App Badge & Cold-Start recovery)
const CACHE_NAME = 'online-exam-system-v5';
const FACE_MODELS_CACHE = 'kttt-face-models-v3';
const STATIC_PRECACHE = [
  '/',
  '/index.html',
  '/favicon.png',
  '/apple-touch-icon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png'
];

const BADGE_DB_NAME = 'app_pwa_badge_db';
const BADGE_STORE_NAME = 'state';
const BADGE_KEY = 'badge_count';
const PENDING_NOTIF_CLICK_KEY = 'pending_notif_click';

let fallbackBadgeCount = 0;

function openBadgeDb() {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(BADGE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BADGE_STORE_NAME)) {
          db.createObjectStore(BADGE_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readBadgeCount() {
  const db = await openBadgeDb();
  if (!db) return fallbackBadgeCount;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(BADGE_STORE_NAME, 'readonly');
      const req = tx.objectStore(BADGE_STORE_NAME).get(BADGE_KEY);
      req.onsuccess = () => {
        const n = Number(req.result);
        resolve(Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallbackBadgeCount);
      };
      req.onerror = () => resolve(fallbackBadgeCount);
    } catch {
      resolve(fallbackBadgeCount);
    }
  });
}

async function writeBadgeCount(count) {
  const normalized = Number.isFinite(Number(count)) && Number(count) > 0 ? Math.floor(Number(count)) : 0;
  fallbackBadgeCount = normalized;
  const db = await openBadgeDb();
  if (!db) return normalized;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(BADGE_STORE_NAME, 'readwrite');
      tx.objectStore(BADGE_STORE_NAME).put(normalized, BADGE_KEY);
      tx.oncomplete = () => resolve(normalized);
      tx.onerror = () => resolve(normalized);
    } catch {
      resolve(normalized);
    }
  });
}

async function setPendingNotifClick(payload) {
  const db = await openBadgeDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(BADGE_STORE_NAME, 'readwrite');
      tx.objectStore(BADGE_STORE_NAME).put(
        {
          url: String(payload?.url || '/?open_notifications=1'),
          notifId: payload?.notifId ? String(payload.notifId) : '',
          timestamp: Date.now()
        },
        PENDING_NOTIF_CLICK_KEY
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function consumePendingNotifClick() {
  const db = await openBadgeDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(BADGE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(BADGE_STORE_NAME);
      const getReq = store.get(PENDING_NOTIF_CLICK_KEY);
      getReq.onsuccess = () => {
        const value = getReq.result || null;
        store.delete(PENDING_NOTIF_CLICK_KEY);
        // Only treat click as fresh within 90 seconds
        if (value && Date.now() - Number(value.timestamp || 0) < 90_000) {
          resolve(value);
        } else {
          resolve(null);
        }
      };
      getReq.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function applyAppBadge(count) {
  const normalized = await writeBadgeCount(count);
  try {
    if (normalized > 0) {
      if (typeof self.registration?.setAppBadge === 'function') {
        await self.registration.setAppBadge(normalized);
      } else if (typeof navigator !== 'undefined' && typeof navigator.setAppBadge === 'function') {
        await navigator.setAppBadge(normalized);
      }
    } else {
      if (typeof self.registration?.clearAppBadge === 'function') {
        await self.registration.clearAppBadge();
      } else if (typeof navigator !== 'undefined' && typeof navigator.clearAppBadge === 'function') {
        await navigator.clearAppBadge();
      }
    }
  } catch {
    // Ignore unsupported platform badge API errors
  }
  return normalized;
}

function urlBase64ToUint8Array(base64String) {
  const normalized = String(base64String || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const padding = '='.repeat((4 - (normalized.length % 4)) % 4);
  const rawData = atob(normalized + padding);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function sanitizeTargetUrl(rawUrl) {
  try {
    const str = String(rawUrl || '').trim();
    if (!str) return '/?open_notifications=1';
    const parsed = new URL(str, self.location.origin);
    if (parsed.origin !== self.location.origin) {
      return '/?open_notifications=1';
    }
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return '/?open_notifications=1';
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        STATIC_PRECACHE.map((url) =>
          cache.add(new Request(url, { cache: 'reload' }))
        )
      )
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter((name) => name !== CACHE_NAME && name !== FACE_MODELS_CACHE)
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('push', (event) => {
  let payload = {
    id: '',
    title: 'Hệ thống Kiểm tra Trực tuyến',
    body: 'Bạn có một thông báo mới.',
    url: '/?open_notifications=1',
    tag: 'system-notif'
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          ...payload,
          ...parsed,
          title: String(parsed.title || payload.title),
          body: String(parsed.body || payload.body),
          url: sanitizeTargetUrl(parsed.url || payload.url),
          tag: String(parsed.tag || payload.tag)
        };
      }
    } catch {
      try {
        const text = event.data.text();
        if (text) payload.body = String(text);
      } catch {
        // Keep defaults
      }
    }
  }

  const notificationOptions = {
    body: payload.body,
    icon: '/pwa-192x192.png',
    badge: '/favicon.png',
    tag: payload.tag || 'system-notif',
    renotify: true,
    vibrate: [200, 100, 200],
    timestamp: Date.now(),
    data: {
      url: sanitizeTargetUrl(payload.url),
      notifId: payload.id || ''
    },
    actions: [{ action: 'open', title: 'Xem ngay' }]
  };

  // Hiển thị thông báo ở mốc 0ms để đảm bảo Android/iOS không thu hồi quyền push
  const showPromise = self.registration
    .showNotification(payload.title, notificationOptions)
    .catch(() =>
      // Fallback cho Safari/WebKit khi không hỗ trợ actions/vibrate
      self.registration.showNotification(payload.title, {
        body: payload.body,
        icon: '/pwa-192x192.png',
        tag: payload.tag || 'system-notif',
        data: {
          url: sanitizeTargetUrl(payload.url),
          notifId: payload.id || ''
        }
      })
    );

  const badgeAndSyncPromise = (async () => {
    const currentCount = await readBadgeCount();
    const nextCount = Number.isFinite(Number(payload.unreadCount))
      ? Number(payload.unreadCount)
      : currentCount + 1;
    await applyAppBadge(nextCount);

    try {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true
      });
      for (const client of windowClients) {
        client.postMessage({
          type: 'PUSH_RECEIVED_SYNC',
          payload,
          badgeCount: nextCount
        });
        if (client.visibilityState === 'visible') {
          client.postMessage({
            type: 'PUSH_RECEIVED_CHIME',
            payload
          });
        }
      }
    } catch {
      // Ignore broadcast errors
    }
  })();

  event.waitUntil(Promise.allSettled([showPromise, badgeAndSyncPromise]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const notifData = event.notification.data || {};
  const targetUrl = sanitizeTargetUrl(notifData.url || '/?open_notifications=1');
  const notifId = String(notifData.notifId || '');

  event.waitUntil(
    (async () => {
      await setPendingNotifClick({ url: targetUrl, notifId });

      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true
      });

      const sameOriginClient = windowClients.find((c) => {
        try {
          return new URL(c.url).origin === self.location.origin;
        } catch {
          return false;
        }
      });

      if (sameOriginClient) {
        try {
          await sameOriginClient.focus();
        } catch {
          // Some browsers restrict focus
        }
        sameOriginClient.postMessage({
          type: 'OPEN_NOTIFICATION_CENTER',
          url: targetUrl,
          notifId
        });
        return;
      }

      if (typeof self.clients.openWindow === 'function') {
        await self.clients.openWindow(targetUrl);
      }
    })()
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const res = await fetch('/api/push-public-key', { cache: 'no-store' });
        if (!res.ok) return;
        const json = await res.json();
        if (!json?.configured || !json?.publicKey) return;

        const newSub = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(json.publicKey)
        });

        const windowClients = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true
        });
        for (const client of windowClients) {
          client.postMessage({
            type: 'PUSH_SUBSCRIPTION_CHANGED',
            subscription: newSub.toJSON()
          });
        }
      } catch {
        // Client will re-sync on next app open
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'SYNC_APP_BADGE') {
    event.waitUntil(applyAppBadge(data.count ?? 0));
    return;
  }

  if (data.type === 'CHECK_PENDING_NOTIF_CLICK') {
    event.waitUntil(
      (async () => {
        const pending = await consumePendingNotifClick();
        if (pending && event.source && typeof event.source.postMessage === 'function') {
          event.source.postMessage({
            type: 'OPEN_NOTIFICATION_CENTER',
            url: pending.url,
            notifId: pending.notifId
          });
        }
      })()
    );
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== 'GET') return;

  const isApiRequest =
    url.pathname.startsWith('/api/') ||
    url.pathname.includes('/api/') ||
    url.hostname.includes('supabase.co') ||
    url.hostname.includes('googleapis.com') ||
    url.hostname.includes('cloudflare.com') ||
    url.protocol.startsWith('ws') ||
    request.headers.get('Upgrade') === 'websocket';

  const isViteDevRequest =
    url.origin === self.location.origin && (
      url.pathname.startsWith('/@vite/') ||
      url.pathname.startsWith('/@fs/') ||
      url.pathname.startsWith('/@id/') ||
      url.pathname === '/@react-refresh' ||
      url.pathname === '/__vite_ping' ||
      url.pathname.startsWith('/node_modules/') ||
      url.pathname.startsWith('/src/')
    );

  // Không bao giờ cache sw.js, manifest hoặc các API request
  const isNoStoreAsset =
    url.origin === self.location.origin && (
      url.pathname.endsWith('/sw.js') ||
      url.pathname.endsWith('/manifest.json') ||
      url.pathname === '/version.json'
    );

  if (isApiRequest || isViteDevRequest) return;

  if (isNoStoreAsset) {
    event.respondWith(
      fetch(new Request(request, { cache: 'no-store' }))
        .catch(() => new Response(
          JSON.stringify({ offline: true }),
          {
            status: 503,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store'
            }
          }
        ))
    );
    return;
  }

  // Navigation luôn network-first + no-store để reload thực sự lấy index mới.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(new Request(request, { cache: 'no-store' }))
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', clone));
          }
          return networkResponse;
        })
        .catch(async () => {
          const fallbackIndex = await caches.match('/index.html');
          if (fallbackIndex) return fallbackIndex;
          return new Response(
            'Mất kết nối mạng. Vui lòng kiểm tra lại đường truyền internet.',
            {
              status: 503,
              statusText: 'Service Unavailable',
              headers: new Headers({ 'Content-Type': 'text/plain; charset=utf-8' })
            }
          );
        })
    );
    return;
  }

  // Mô hình AI bất biến (không precache trong install): Cache-First tuyệt đối để mở lại <0.5s.
  if (url.origin === self.location.origin && url.pathname.startsWith('/models/')) {
    const minValidBytes = url.pathname.endsWith('.bin') ? 1000 : 10;
    event.respondWith(
      caches.open(FACE_MODELS_CACHE).then(async (cache) => {
        const cached = await cache.match(url.pathname);
        if (cached && cached.ok) {
          const cachedCt = String(cached.headers.get('content-type') || '').toLowerCase();
          if (cachedCt.includes('text/html')) {
            await cache.delete(url.pathname).catch(() => {});
          } else {
            return cached;
          }
        }
        const networkResponse = await fetch(request, { cache: 'force-cache' });
        if (networkResponse && networkResponse.ok) {
          const netCt = String(networkResponse.headers.get('content-type') || '').toLowerCase();
          if (!netCt.includes('text/html')) {
            try {
              const cleanHeaders = new Headers(networkResponse.headers);
              cleanHeaders.delete('content-encoding');
              cleanHeaders.delete('content-length');
              const buf = await networkResponse.clone().arrayBuffer();
              if (buf.byteLength >= minValidBytes) {
                cleanHeaders.set('Content-Length', String(buf.byteLength));
                await cache.put(url.pathname, new Response(buf, { status: 200, headers: cleanHeaders }));
              }
            } catch {}
          }
        }
        return networkResponse;
      })
    );
    return;
  }

  // Tài nguyên tĩnh: network-first, cache chỉ làm phương án offline.
  event.respondWith(
    fetch(request)
      .then((networkResponse) => {
        if (
          networkResponse &&
          (networkResponse.status === 200 || networkResponse.type === 'opaque')
        ) {
          const responseClone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            if (url.protocol.startsWith('http')) {
              cache.put(request, responseClone);
            }
          });
        }
        return networkResponse;
      })
      .catch(async () => {
        const cachedResponse = await caches.match(request);
        if (cachedResponse) return cachedResponse;

        return new Response(
          'Mất kết nối mạng. Vui lòng kiểm tra lại đường truyền internet.',
          {
            status: 503,
            statusText: 'Service Unavailable',
            headers: new Headers({ 'Content-Type': 'text/plain; charset=utf-8' })
          }
        );
      })
  );
});

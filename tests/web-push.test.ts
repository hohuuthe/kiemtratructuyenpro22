import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_SUBSCRIPTIONS_PER_BATCH,
  base64UrlToUint8Array,
  uint8ArrayToBase64Url,
  validatePushEndpoint,
  validatePushSubscriptionObject,
  inspectAndLoadVapidConfig,
  createVapidAuthorizationHeader,
  encryptWebPushPayload,
  sendWebPushBatch
} from '../functions/_lib/webPushEdge';
import { ensurePushNotificationTables, sanitizeNotificationUrl } from '../functions/_lib/pushSchema';
import { onRequestDelete as deleteNotificationsHandler } from '../functions/api/notifications';
import { signAuthSession } from '../functions/api/exam/utils';
import { chunkSubscriptionsForCloudflare, CLOUDFLARE_FREE_SAFE_BATCH_SIZE } from '../src/utils/webPushClient';

async function generateVapidKeyPair() {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const jwkPriv = await crypto.subtle.exportKey('jwk', kp.privateKey);
  return {
    publicKey: uint8ArrayToBase64Url(pubRaw),
    privateKey: String(jwkPriv.d),
    rawKeyPair: kp
  };
}

async function generateSubscriberKeys() {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    p256dh: uint8ArrayToBase64Url(pubRaw),
    auth: uint8ArrayToBase64Url(auth),
    uaPublicBytes: pubRaw,
    authBytes: auth,
    uaPrivateKey: kp.privateKey
  };
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer.slice(keyBytes.byteOffset, keyBytes.byteOffset + keyBytes.byteLength) as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
  );
  return new Uint8Array(sig);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

test('RFC 8292 VAPID: generates, validates, signs ES256 JWT and verifies signature', async () => {
  const { publicKey, privateKey, rawKeyPair } = await generateVapidKeyPair();
  const loaded = await inspectAndLoadVapidConfig({
    VAPID_PUBLIC_KEY: publicKey,
    VAPID_PRIVATE_KEY: privateKey,
    VAPID_SUBJECT: 'mailto:admin@school.edu.vn'
  });

  assert.equal(loaded.status.configured, true);
  assert.equal(loaded.status.readyToSend, true);
  assert.equal(loaded.status.reasonCode, 'READY');
  assert.ok(loaded.validated);

  const authHeader = await createVapidAuthorizationHeader('https://fcm.googleapis.com', loaded.validated!);
  assert.ok(authHeader.startsWith('vapid t='), 'Header must use RFC 8292 vapid scheme');
  assert.ok(authHeader.includes(`, k=${publicKey}`));

  const token = authHeader.slice('vapid t='.length, authHeader.indexOf(', k='));
  const [headerB64, payloadB64, sigB64] = token.split('.');
  assert.ok(headerB64 && payloadB64 && sigB64);

  const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(headerB64)));
  const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64)));
  assert.equal(header.alg, 'ES256');
  assert.equal(header.typ, 'JWT');
  assert.equal(payload.aud, 'https://fcm.googleapis.com');
  assert.equal(payload.sub, 'mailto:admin@school.edu.vn');
  assert.ok(payload.exp > Math.floor(Date.now() / 1000));

  const sigBytes = base64UrlToUint8Array(sigB64);
  assert.equal(sigBytes.length, 64, 'ES256 JWT signature must be 64-byte IEEE P1363');

  const verified = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    rawKeyPair.publicKey,
    sigBytes.buffer.slice(sigBytes.byteOffset, sigBytes.byteOffset + sigBytes.byteLength) as ArrayBuffer,
    new TextEncoder().encode(`${headerB64}.${payloadB64}`)
  );
  assert.equal(verified, true, 'VAPID JWT signature must verify cryptographically');
});

test('VAPID config rejects mismatched keys, missing keys, and invalid subject', async () => {
  const missing = await inspectAndLoadVapidConfig({});
  assert.equal(missing.status.configured, false);
  assert.equal(missing.status.reasonCode, 'MISSING_KEYS');

  const kp1 = await generateVapidKeyPair();
  const kp2 = await generateVapidKeyPair();
  const mismatch = await inspectAndLoadVapidConfig({
    VAPID_PUBLIC_KEY: kp1.publicKey,
    VAPID_PRIVATE_KEY: kp2.privateKey,
    VAPID_SUBJECT: 'mailto:test@example.com'
  });
  assert.equal(mismatch.status.configured, false);
  assert.equal(mismatch.status.reasonCode, 'KEYPAIR_MISMATCH');

  const badSubj = await inspectAndLoadVapidConfig({
    VAPID_PUBLIC_KEY: kp1.publicKey,
    VAPID_PRIVATE_KEY: kp1.privateKey,
    VAPID_SUBJECT: 'ftp://invalid'
  });
  assert.equal(badSubj.status.configured, false);
  assert.equal(badSubj.status.reasonCode, 'INVALID_SUBJECT');
});

test('RFC 8291 aes128gcm: encrypts and decrypts Vietnamese payload byte-for-byte', async () => {
  const sub = await generateSubscriberKeys();
  const originalPayload = JSON.stringify({
    id: 'notif_test_1',
    title: 'Thông báo mở đề kiểm tra Toán 12',
    body: 'Đề kiểm tra giữa kỳ đã mở từ 08:00. Học sinh vào làm bài đúng giờ!',
    url: '/?open_notifications=1&notif_id=notif_test_1'
  });

  const encrypted = await encryptWebPushPayload(originalPayload, {
    p256dh: sub.p256dh,
    auth: sub.auth
  });

  // Parse RFC 8188 aes128gcm header: salt(16) || rs(4) || idlen(1) || asPublic(65) || ciphertext
  assert.ok(encrypted.length > 86 + 16);
  const salt = encrypted.subarray(0, 16);
  const rs = new DataView(encrypted.buffer, encrypted.byteOffset + 16, 4).getUint32(0, false);
  assert.equal(rs, 4096);
  const idlen = encrypted[20];
  assert.equal(idlen, 65);
  const asPublicBytes = encrypted.subarray(21, 21 + idlen);
  assert.equal(asPublicBytes[0], 0x04);
  const ciphertext = encrypted.subarray(21 + idlen);

  // Decrypt as User Agent (browser)
  const asPublicKey = await crypto.subtle.importKey(
    'raw',
    asPublicBytes.buffer.slice(asPublicBytes.byteOffset, asPublicBytes.byteOffset + asPublicBytes.byteLength) as ArrayBuffer,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: asPublicKey }, sub.uaPrivateKey, 256)
  );
  const te = new TextEncoder();
  const prkKey = await hmacSha256(sub.authBytes, sharedSecret);
  const ikm = await hmacSha256(
    prkKey,
    concatBytes(te.encode('WebPush: info\0'), sub.uaPublicBytes, asPublicBytes, new Uint8Array([0x01]))
  );
  const prk = await hmacSha256(salt, ikm);
  const cek = (await hmacSha256(prk, concatBytes(te.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([0x01])))).subarray(0, 16);
  const nonce = (await hmacSha256(prk, concatBytes(te.encode('Content-Encoding: nonce\0'), new Uint8Array([0x01])))).subarray(0, 12);

  const aesKey = await crypto.subtle.importKey(
    'raw',
    cek.buffer.slice(cek.byteOffset, cek.byteOffset + cek.byteLength) as ArrayBuffer,
    { name: 'AES-GCM' },
    false,
    ['decrypt']
  );
  const decryptedBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce.buffer.slice(nonce.byteOffset, nonce.byteOffset + nonce.byteLength) as ArrayBuffer },
    aesKey,
    ciphertext.buffer.slice(ciphertext.byteOffset, ciphertext.byteOffset + ciphertext.byteLength) as ArrayBuffer
  );
  const decryptedBytes = new Uint8Array(decryptedBuf);
  assert.equal(decryptedBytes[decryptedBytes.length - 1], 0x02, 'Final RFC 8188 delimiter must be 0x02');
  const decodedText = new TextDecoder().decode(decryptedBytes.subarray(0, decryptedBytes.length - 1));
  assert.equal(decodedText, originalPayload);
});

test('SSRF endpoint validation allows official push hosts and blocks local/private/untrusted targets', () => {
  const validEndpoints = [
    'https://fcm.googleapis.com/fcm/send/abc123',
    'https://web.push.apple.com/QABCD1234',
    'https://updates.push.services.mozilla.com/wpush/v2/xyz',
    'https://wns2-bl2p.notify.windows.com/w/?token=123',
    'https://ap.push.samsungosp.com/v1/abc'
  ];
  for (const ep of validEndpoints) {
    assert.equal(validatePushEndpoint(ep).valid, true, `Should allow ${ep}`);
  }

  const blockedEndpoints = [
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://localhost/push',
    'https://127.0.0.1/push',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.5/internal',
    'https://[::1]/push',
    'https://evil.example.com/steal',
    'https://user:pass@fcm.googleapis.com/send/abc',
    'https://fcm.googleapis.com:8443/send/abc'
  ];
  for (const ep of blockedEndpoints) {
    assert.equal(validatePushEndpoint(ep).valid, false, `Should block ${ep}`);
  }
});

test('sendWebPushBatch enforces deduplication, 40-sub cap, 503 retry, and 410 expiry detection', async () => {
  const vapid = await generateVapidKeyPair();
  const sub1 = await generateSubscriberKeys();
  const sub2 = await generateSubscriberKeys();
  const sub3 = await generateSubscriberKeys();

  const env = {
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: 'mailto:admin@school.edu.vn'
  };

  let sub2Attempts = 0;
  const capturedHeaders: Record<string, string>[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const hdrs = (init?.headers || {}) as Record<string, string>;
    capturedHeaders.push(hdrs);

    if (url.endsWith('/ok')) {
      return new Response(null, { status: 201 });
    }
    if (url.endsWith('/retry-ok')) {
      sub2Attempts += 1;
      return new Response(null, { status: sub2Attempts === 1 ? 503 : 201 });
    }
    if (url.endsWith('/gone')) {
      return new Response('Gone', { status: 410 });
    }
    return new Response('OK', { status: 201 });
  };

  const subs = [
    { endpoint: 'https://fcm.googleapis.com/fcm/send/ok', keys: { p256dh: sub1.p256dh, auth: sub1.auth } },
    // Duplicate of sub1 should be deduplicated
    { endpoint: 'https://fcm.googleapis.com/fcm/send/ok', keys: { p256dh: sub1.p256dh, auth: sub1.auth } },
    { endpoint: 'https://fcm.googleapis.com/fcm/send/retry-ok', keys: { p256dh: sub2.p256dh, auth: sub2.auth } },
    { endpoint: 'https://fcm.googleapis.com/fcm/send/gone', keys: { p256dh: sub3.p256dh, auth: sub3.auth } }
  ];

  const batch = await sendWebPushBatch(
    subs,
    { title: 'Test', body: 'Hello' },
    env,
    { urgency: 'high', ttl: 86400, fetchImpl: mockFetch }
  );

  assert.equal(batch.sent, 2, 'sub1 + retried sub2 should succeed');
  assert.equal(batch.failed, 1, 'sub3 (410 Gone) should fail');
  assert.deepEqual(batch.expiredEndpoints, ['https://fcm.googleapis.com/fcm/send/gone']);
  assert.equal(sub2Attempts, 2, '503 should retry exactly once');
  assert.equal(capturedHeaders[0]['Content-Encoding'], 'aes128gcm');
  assert.equal(capturedHeaders[0]['Urgency'], 'high');
  assert.ok(capturedHeaders[0]['Authorization'].startsWith('vapid t='));

  // Enforce server batch cap <= 40 and client chunking == 25
  const fiftySubs = Array.from({ length: 50 }, (_, i) => ({
    endpoint: `https://fcm.googleapis.com/fcm/send/dev-${i}`,
    keys: { p256dh: sub1.p256dh, auth: sub1.auth }
  }));
  const clientChunks = chunkSubscriptionsForCloudflare(fiftySubs);
  assert.equal(CLOUDFLARE_FREE_SAFE_BATCH_SIZE, 25);
  assert.equal(clientChunks.length, 2);
  assert.equal(clientChunks[0].length, 25);

  const cappedResult = await sendWebPushBatch(fiftySubs, { title: 'Cap', body: 'Check' }, env, { fetchImpl: mockFetch });
  assert.equal(cappedResult.sent, MAX_SUBSCRIPTIONS_PER_BATCH);
  assert.equal(MAX_SUBSCRIPTIONS_PER_BATCH, 40);
});

test('URL sanitization and subscription validation block unsafe inputs', () => {
  assert.equal(sanitizeNotificationUrl('/?open_notifications=1'), '/?open_notifications=1');
  assert.equal(sanitizeNotificationUrl('javascript:alert(1)'), '/?open_notifications=1');
  assert.equal(sanitizeNotificationUrl('//evil.com/phish'), '/?open_notifications=1');
  assert.equal(sanitizeNotificationUrl('https://evil.com/phish'), '/?open_notifications=1');

  const badSub = validatePushSubscriptionObject({
    endpoint: 'https://fcm.googleapis.com/fcm/send/x',
    keys: { p256dh: 'AAAA', auth: 'BBBB' }
  });
  assert.equal(badSub.valid, false);
});

test('PWA manifest, icons, Service Worker, headers, and .env.example meet production checklist', () => {
  const root = process.cwd();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public/manifest.json'), 'utf8'));
  assert.equal(manifest.id, '/');
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.short_name && manifest.short_name.length <= 12, 'short_name must be <= 12 chars');
  assert.ok(manifest.icons.some((i: any) => i.sizes === '192x192' && i.purpose === 'any'));
  assert.ok(manifest.icons.some((i: any) => i.sizes === '192x192' && i.purpose === 'maskable'));
  assert.ok(manifest.icons.some((i: any) => i.sizes === '512x512' && i.purpose === 'any'));
  assert.ok(manifest.icons.some((i: any) => i.sizes === '512x512' && i.purpose === 'maskable'));

  for (const icon of ['public/favicon.png', 'public/apple-touch-icon.png', 'public/pwa-192x192.png', 'public/pwa-512x512.png']) {
    assert.ok(fs.existsSync(path.join(root, icon)), `${icon} must exist`);
  }

  const sw = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
  assert.ok(sw.includes("addEventListener('push'"));
  assert.ok(sw.includes("addEventListener('notificationclick'"));
  assert.ok(sw.includes("addEventListener('pushsubscriptionchange'"));
  assert.ok(sw.includes("addEventListener('fetch'"));
  assert.ok(sw.includes('showNotification'));
  assert.ok(sw.includes('SYNC_APP_BADGE'));

  const headers = fs.readFileSync(path.join(root, 'public/_headers'), 'utf8');
  assert.ok(headers.includes('/sw.js'));
  assert.ok(headers.includes('/manifest.json'));

  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  assert.ok(envExample.includes('VAPID_PUBLIC_KEY='));
  assert.ok(envExample.includes('VAPID_PRIVATE_KEY='));
  assert.ok(envExample.includes('VAPID_SUBJECT='));
});

test('ensurePushNotificationTables deduplicates concurrent callers and handles pg_type_typname_nsp_index race', async () => {
  let ddlCalls = 0;
  const mockDb = {
    connectionUrl: 'postgres://test-concurrent-race-' + Date.now(),
    prepare(sql: string) {
      return {
        async first() {
          return { cnt: 0 };
        },
        async run() {
          if (sql.trim().startsWith('CREATE')) {
            ddlCalls += 1;
            await new Promise((r) => setTimeout(r, 10));
            if (ddlCalls === 1) {
              throw new Error('duplicate key value violates unique constraint "pg_type_typname_nsp_index"');
            }
          }
          return { success: true };
        }
      };
    }
  };

  await Promise.all([
    ensurePushNotificationTables(mockDb),
    ensurePushNotificationTables(mockDb),
    ensurePushNotificationTables(mockDb)
  ]);

  assert.equal(ddlCalls, 9, '3 concurrent callers should share a single 9-statement DDL initialization');
});

test('DELETE /api/notifications enforces Admin RBAC, validates batch IDs, and deletes notifications + read receipts with parameterized SQL', async () => {
  const secret = 'test-notif-delete-secret-2026-abcdef123456';
  const adminAccount = {
    id: 'adm-1',
    user_id: 'adm-1',
    username: 'admin',
    password: 'pbkdf2:sha256:100000:aa:bb',
    role: 'admin',
    is_active: 1,
    expiry_date: null,
    full_name: 'Quản trị viên',
    target_audience: 'Quản trị viên',
    donvi: '',
    lop: '',
    profile_vip: 0,
    profile_active: 1,
    profile_expiry_date: null
  };
  const teacherAccount = {
    ...adminAccount,
    id: 'gv-1',
    user_id: 'gv-1',
    username: 'giaovien',
    role: 'teacher',
    target_audience: 'Giáo viên',
    full_name: 'Giáo viên A'
  };

  let notificationsStore = [
    { id: 'n-1', title: 'Tin 1', body: 'Nội dung 1', url: '/?open_notifications=1', tag: 't1', sender_id: 'adm-1', sender_name: 'Admin', sender_role: 'admin', target_type: 'all', target_value: '', sent_count: 1, failed_count: 0, expired_count: 0, created_at: '2026-12-16T10:00:00Z', is_read: 1 },
    { id: 'n-2', title: 'Tin 2', body: 'Nội dung 2', url: '/?open_notifications=1', tag: 't2', sender_id: 'adm-1', sender_name: 'Admin', sender_role: 'admin', target_type: 'all', target_value: '', sent_count: 2, failed_count: 0, expired_count: 0, created_at: '2026-12-16T11:00:00Z', is_read: 0 },
    { id: 'n-3', title: 'Tin 3', body: 'Nội dung 3', url: '/?open_notifications=1', tag: 't3', sender_id: 'adm-1', sender_name: 'Admin', sender_role: 'admin', target_type: 'all', target_value: '', sent_count: 3, failed_count: 0, expired_count: 0, created_at: '2026-12-16T12:00:00Z', is_read: 0 }
  ];
  let readsDeletedFor: string[] = [];

  const mockDb = {
    connectionUrl: 'postgres://test-notif-delete-' + Date.now(),
    prepare(sql: string) {
      const normalized = sql.trim();
      return {
        async first() {
          if (normalized.includes('information_schema.columns')) return { ok: 1 };
          if (normalized.includes('information_schema.tables')) return { cnt: 3 };
          return null;
        },
        bind(...args: any[]) {
          return {
            async first() {
              if (normalized.includes('FROM accounts')) {
                return args[0] === 'adm-1' ? { ...adminAccount } : args[0] === 'gv-1' ? { ...teacherAccount } : null;
              }
              return null;
            },
            async all() {
              if (normalized.includes('FROM push_notifications')) {
                return { results: [...notificationsStore] };
              }
              return { results: [] };
            },
            async run() {
              if (normalized.startsWith('DELETE FROM push_notification_reads')) {
                readsDeletedFor = args.map(String);
                return { meta: { changes: args.length } };
              }
              if (normalized.startsWith('DELETE FROM push_notifications')) {
                const delSet = new Set(args.map(String));
                const before = notificationsStore.length;
                notificationsStore = notificationsStore.filter((n) => !delSet.has(n.id));
                return { meta: { changes: before - notificationsStore.length } };
              }
              return { meta: { changes: 0 } };
            }
          };
        }
      };
    }
  };

  const adminToken = await signAuthSession(adminAccount, { id: 'adm-1', role: 'admin', target_audience: 'Quản trị viên' }, secret, mockDb.connectionUrl);
  const teacherToken = await signAuthSession(teacherAccount, { id: 'gv-1', role: 'teacher', target_audience: 'Giáo viên' }, secret, mockDb.connectionUrl);

  // 1. Unauthenticated -> 401
  const unauthRes = await deleteNotificationsHandler({
    request: new Request('https://testpro.id.vn/api/notifications', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: ['n-1'] })
    }),
    env: { DB: mockDb, JWT_SECRET: secret }
  } as any);
  assert.equal(unauthRes.status, 401);

  // 2. Non-admin (teacher) -> 403
  const forbiddenRes = await deleteNotificationsHandler({
    request: new Request('https://testpro.id.vn/api/notifications', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherToken}` },
      body: JSON.stringify({ ids: ['n-1', 'n-2'] })
    }),
    env: { DB: mockDb, JWT_SECRET: secret }
  } as any);
  assert.equal(forbiddenRes.status, 403);
  assert.equal(notificationsStore.length, 3);

  // 3. Admin with empty IDs -> 400
  const emptyRes = await deleteNotificationsHandler({
    request: new Request('https://testpro.id.vn/api/notifications', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ ids: [] })
    }),
    env: { DB: mockDb, JWT_SECRET: secret }
  } as any);
  assert.equal(emptyRes.status, 400);

  // 4. Admin bulk deletes multiple messages (with duplicate ID deduplicated) -> 200
  const okRes = await deleteNotificationsHandler({
    request: new Request('https://testpro.id.vn/api/notifications', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ ids: ['n-1', 'n-3', 'n-1'] })
    }),
    env: { DB: mockDb, JWT_SECRET: secret }
  } as any);
  assert.equal(okRes.status, 200);
  const okJson: any = await okRes.json();
  assert.equal(okJson.data?.deletedCount, 2);
  assert.deepEqual(readsDeletedFor, ['n-1', 'n-3']);
  assert.equal(okJson.data?.items?.length, 1);
  assert.equal(okJson.data?.items?.[0]?.id, 'n-2');
});


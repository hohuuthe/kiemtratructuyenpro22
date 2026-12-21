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
import { PGlite } from '@electric-sql/pglite';
import { convertSqliteToPostgres } from '../src/neon-adapter';
import { ensurePushNotificationTables, sanitizeNotificationUrl } from '../functions/_lib/pushSchema';
import {
  onRequestGet as getNotificationsHandler,
  onRequestDelete as deleteNotificationsHandler
} from '../functions/api/notifications';
import { signAuthSession } from '../functions/api/exam/utils';
import {
  chunkSubscriptionsForCloudflare,
  CLOUDFLARE_FREE_SAFE_BATCH_SIZE,
  deleteNotificationsAdmin
} from '../src/utils/webPushClient';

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

function createPgliteD1Adapter(pg: PGlite, connectionUrl: string) {
  return {
    connectionUrl,
    prepare(sql: string) {
      const pgSql = convertSqliteToPostgres(sql);
      const exec = async (args: any[]) => {
        const res = await pg.query(pgSql, args);
        return {
          results: res.rows || [],
          meta: { changes: Number(res.affectedRows ?? res.rows?.length ?? 0) }
        };
      };
      return {
        first: async () => (await exec([])).results[0] ?? null,
        all: async () => exec([]),
        run: async () => exec([]),
        bind(...args: any[]) {
          return {
            first: async () => (await exec(args)).results[0] ?? null,
            all: async () => exec(args),
            run: async () => exec(args)
          };
        }
      };
    }
  };
}

test('PostgreSQL integration: GET /api/notifications?scope=admin_db + bulk DELETE manages all DB notifications safely with RBAC', async () => {
  const pg = new PGlite();
  await pg.exec(`
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      username TEXT,
      password TEXT,
      role TEXT,
      is_active INTEGER,
      expiry_date TEXT
    );
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      full_name TEXT,
      target_audience TEXT,
      donvi TEXT,
      lop TEXT,
      is_vip INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      expiry_date TEXT
    );
    INSERT INTO accounts (id, user_id, username, password, role, is_active) VALUES
      ('adm-pg', 'adm-pg', 'admin', 'pbkdf2:sha256:100000:aa:bb', 'admin', 1),
      ('gv-pg', 'gv-pg', 'teacher', 'pbkdf2:sha256:100000:cc:dd', 'teacher', 1);
    INSERT INTO users (id, full_name, target_audience, donvi, lop, is_active) VALUES
      ('adm-pg', 'Quản trị viên', 'Quản trị viên', '', '', 1),
      ('gv-pg', 'Giáo viên A', 'Giáo viên', 'THPT A', '', 1);
  `);

  const db = createPgliteD1Adapter(pg, 'postgres://pglite-admin-db-' + Date.now());
  await ensurePushNotificationTables(db);

  // Seed diverse notification types including teacher self-test & explicit batch
  await pg.exec(`
    INSERT INTO push_notifications (id, title, body, url, tag, sender_id, sender_name, sender_role, target_type, target_value, sent_count, failed_count, expired_count, created_at) VALUES
      ('db-1', 'Thông báo toàn trường', 'Lịch họp đầu tuần', '/?open_notifications=1', 'all', 'adm-pg', 'Admin', 'admin', 'all', '', 20, 1, 0, '2026-12-10T08:00:00Z'),
      ('db-2', 'Thử nghiệm riêng GV', 'Test cá nhân 100% đạt', '/?open_notifications=1', 'self-test', 'gv-pg', 'Giáo viên A', 'teacher', 'self', 'gv-pg', 1, 0, 0, '2026-12-11T08:00:00Z'),
      ('db-3', 'Nhắc thi Toán 12A1', 'Hạn cuối tối nay', '/?open_notifications=1', 'exam_reminder', 'system-cron', 'Hệ thống', 'admin', 'lop_list', '12A1, 12A2', 45, 0, 2, '2026-12-12T08:00:00Z'),
      ('db-4', 'Thông báo chỉ định', 'Gửi theo danh sách thiết bị', '/?open_notifications=1', 'explicit', 'adm-pg', 'Admin', 'admin', 'explicit', '', 3, 0, 0, '2026-12-13T08:00:00Z');
    INSERT INTO push_notification_reads (notification_id, user_id, read_at) VALUES
      ('db-1', 'hs-1', '2026-12-10T09:00:00Z'),
      ('db-1', 'hs-2', '2026-12-10T09:05:00Z'),
      ('db-3', 'hs-1', '2026-12-12T09:00:00Z');
  `);

  const secret = 'pg-notif-admin-db-secret-2026-xyz123456';
  const adminAccount = {
    id: 'adm-pg',
    user_id: 'adm-pg',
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
    id: 'gv-pg',
    user_id: 'gv-pg',
    username: 'teacher',
    password: 'pbkdf2:sha256:100000:cc:dd',
    role: 'teacher',
    is_active: 1,
    expiry_date: null,
    full_name: 'Giáo viên A',
    target_audience: 'Giáo viên',
    donvi: 'THPT A',
    lop: '',
    profile_vip: 0,
    profile_active: 1,
    profile_expiry_date: null
  };
  const adminToken = await signAuthSession(adminAccount, { id: 'adm-pg', role: 'admin', target_audience: 'Quản trị viên' }, secret, db.connectionUrl);
  const teacherToken = await signAuthSession(teacherAccount, { id: 'gv-pg', role: 'teacher', target_audience: 'Giáo viên' }, secret, db.connectionUrl);

  // 1. Non-admin (teacher) cannot query scope=admin_db -> 403
  const forbiddenGet = await getNotificationsHandler({
    request: new Request('https://testpro.id.vn/api/notifications?scope=admin_db', {
      headers: { Authorization: `Bearer ${teacherToken}` }
    }),
    env: { DB: db, JWT_SECRET: secret }
  } as any);
  assert.equal(forbiddenGet.status, 403);

  // 2. Admin queries all DB notifications (includes teacher 'self' & 'explicit' & 'lop_list')
  const adminGetAll = await getNotificationsHandler({
    request: new Request('https://testpro.id.vn/api/notifications?scope=admin_db&page=1&pageSize=10', {
      headers: { Authorization: `Bearer ${adminToken}` }
    }),
    env: { DB: db, JWT_SECRET: secret }
  } as any);
  assert.equal(adminGetAll.status, 200);
  const allJson: any = await adminGetAll.json();
  assert.equal(allJson.data.totalAll, 4);
  assert.equal(allJson.data.total, 4);
  assert.deepEqual(allJson.data.items.map((x: any) => x.id), ['db-4', 'db-3', 'db-2', 'db-1']);
  const db1 = allJson.data.items.find((x: any) => x.id === 'db-1');
  assert.equal(db1.readCount, 2);

  // 3. Search with literal '%' character safely escaped + targetType filter
  const searchGet = await getNotificationsHandler({
    request: new Request('https://testpro.id.vn/api/notifications?scope=admin_db&q=100%25&targetType=self', {
      headers: { Authorization: `Bearer ${adminToken}` }
    }),
    env: { DB: db, JWT_SECRET: secret }
  } as any);
  assert.equal(searchGet.status, 200);
  const searchJson: any = await searchGet.json();
  assert.equal(searchJson.data.totalAll, 4);
  assert.equal(searchJson.data.total, 1);
  assert.equal(searchJson.data.items[0].id, 'db-2');

  // 4. Bulk delete selected DB items across diverse targetTypes
  const delRes = await deleteNotificationsHandler({
    request: new Request('https://testpro.id.vn/api/notifications', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ ids: ['db-1', 'db-2', 'db-4'] })
    }),
    env: { DB: db, JWT_SECRET: secret }
  } as any);
  assert.equal(delRes.status, 200);
  const delJson: any = await delRes.json();
  assert.equal(delJson.data.deletedCount, 3);

  // Verify DB state directly in PostgreSQL
  const remainRows = await pg.query('SELECT id FROM push_notifications ORDER BY id');
  assert.deepEqual(remainRows.rows.map((r: any) => r.id), ['db-3']);
  const remainReads = await pg.query('SELECT notification_id FROM push_notification_reads ORDER BY notification_id');
  assert.deepEqual(remainReads.rows.map((r: any) => r.notification_id), ['db-3']);

  await pg.close();
});

test('deleteNotificationsAdmin chunks selections over 100 IDs into sequential 100-item DELETE batches', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = (globalThis as any).window;
  const origLocalStorage = (globalThis as any).localStorage;

  const sentBatches: string[][] = [];
  (globalThis as any).localStorage = {
    getItem: (k: string) => (k === 'auth_token' ? 'fake-admin-jwt' : null)
  };
  (globalThis as any).window = {};
  globalThis.fetch = (async (_url: any, init?: any) => {
    const body = JSON.parse(String(init?.body || '{}'));
    sentBatches.push(body.ids);
    return new Response(
      JSON.stringify({
        data: { items: [], unreadCount: 0, deletedCount: body.ids.length },
        error: null
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as any;

  try {
    const ids = Array.from({ length: 125 }, (_, i) => `notif-${i + 1}`);
    const res = await deleteNotificationsAdmin(ids);
    assert.equal(res.ok, true);
    assert.equal(res.deletedCount, 125);
    assert.equal(sentBatches.length, 2);
    assert.equal(sentBatches[0].length, 100);
    assert.equal(sentBatches[1].length, 25);
  } finally {
    globalThis.fetch = origFetch;
    (globalThis as any).window = origWindow;
    (globalThis as any).localStorage = origLocalStorage;
  }
});

test('Push Notification Center UI includes Admin DB management tab for multi-select & delete', () => {
  const uiJs = fs.readFileSync(path.resolve('src/push-notifications-ui.js'), 'utf8');
  assert.match(uiJs, /switchTab\('db_admin'\)/);
  assert.match(uiJs, /renderDbAdminTab\(\)/);
  assert.match(uiJs, /toggleSelectAllDbPage\(\)/);
  assert.match(uiJs, /confirmDeleteSelectedDbNotifications\(\)/);
  assert.match(uiJs, /fetchAdminDbNotifications/);
});


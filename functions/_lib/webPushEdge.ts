/**
 * Pure Web Crypto API Web Push Engine (RFC 8291 aes128gcm + RFC 8292 VAPID ES256).
 * Zero Node.js native/web-push dependency — runs identically on Cloudflare Pages Workers & Node.js 22+.
 */

export const MAX_SUBSCRIPTIONS_PER_BATCH = 40;
export const MAX_PAYLOAD_BYTES = 3800;
const PUSH_FETCH_TIMEOUT_MS = 8000;
const VAPID_JWT_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionPayload {
  endpoint: string;
  expirationTime?: number | null;
  keys: PushSubscriptionKeys;
}

export interface VapidEnv {
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

export interface VapidStatus {
  configured: boolean;
  readyToSend: boolean;
  publicKey: string | null;
  subject: string | null;
  reasonCode:
    | 'READY'
    | 'MISSING_KEYS'
    | 'MISSING_PUBLIC_KEY'
    | 'MISSING_PRIVATE_KEY'
    | 'INVALID_PUBLIC_KEY'
    | 'INVALID_PRIVATE_KEY'
    | 'INVALID_SUBJECT'
    | 'KEYPAIR_MISMATCH'
    | 'CRYPTO_UNAVAILABLE';
  message: string;
}

export interface PushSendOptions {
  ttl?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  topic?: string;
  fetchImpl?: typeof fetch;
}

export interface SinglePushResult {
  endpoint: string;
  ok: boolean;
  status: number;
  expired: boolean;
  reason?: string;
}

export interface BatchPushResult {
  sent: number;
  failed: number;
  expiredEndpoints: string[];
  results: SinglePushResult[];
}

interface ValidatedVapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
  signingKey: CryptoKey;
  fingerprint: string;
}

const textEncoder = new TextEncoder();

// Caches to avoid re-importing/re-verifying keys and re-signing JWTs on every subrequest in a batch
const vapidValidationCache = new Map<string, { status: VapidStatus; validated?: ValidatedVapidKeys }>();
const vapidJwtCache = new Map<string, { headerValue: string; expiresAtMs: number }>();

export function normalizeBase64Url(input: string): string {
  return String(input || '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const normalized = normalizeBase64Url(base64Url);
  if (!normalized || !/^[A-Za-z0-9_-]+$/.test(normalized)) {
    throw new Error('Invalid base64url string');
  }
  const padding = '='.repeat((4 - (normalized.length % 4)) % 4);
  const base64 = normalized.replace(/-/g, '+').replace(/_/g, '/') + padding;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const arr of arrays) total += arr.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * Validate push endpoint against official browser push service allowlist to prevent SSRF.
 */
export function validatePushEndpoint(endpoint: string): { valid: boolean; origin?: string; reason?: string } {
  if (!endpoint || typeof endpoint !== 'string') {
    return { valid: false, reason: 'Missing endpoint' };
  }
  if (endpoint.length > 2048) {
    return { valid: false, reason: 'Endpoint exceeds maximum length' };
  }

  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return { valid: false, reason: 'Malformed endpoint URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Push endpoint must use HTTPS' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Push endpoint must not include credentials' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { valid: false, reason: 'Push endpoint must use standard HTTPS port' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return { valid: false, reason: 'Disallowed local host' };
  }

  // Block raw IPv4 and IPv6 literals (including loopback 127.x, private 10.x/192.168.x/172.16-31.x, cloud metadata 169.254.169.254)
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':') || host.startsWith('[')) {
    return { valid: false, reason: 'IP literal push endpoints are blocked' };
  }

  const allowedExact = new Set([
    'fcm.googleapis.com',
    'android.googleapis.com',
    'updates.push.services.mozilla.com',
    'web.push.apple.com',
    'api.push.apple.com'
  ]);

  const allowedSuffixes = [
    '.push.services.mozilla.com',
    '.push.apple.com',
    '.notify.windows.com',
    '.push.samsungosp.com',
    '.push.opera.com',
    '.webpush.yandex.net'
  ];

  const isAllowed =
    allowedExact.has(host) ||
    allowedSuffixes.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);

  if (!isAllowed) {
    return { valid: false, reason: `Push endpoint host is not in trusted allowlist: ${host}` };
  }

  return { valid: true, origin: parsed.origin };
}

export function validatePushSubscriptionObject(sub: any): { valid: boolean; normalized?: PushSubscriptionPayload; reason?: string } {
  if (!sub || typeof sub !== 'object') {
    return { valid: false, reason: 'Subscription must be an object' };
  }
  const endpoint = String(sub.endpoint || '').trim();
  const endpointCheck = validatePushEndpoint(endpoint);
  if (!endpointCheck.valid) {
    return { valid: false, reason: endpointCheck.reason };
  }
  const p256dh = normalizeBase64Url(sub.keys?.p256dh || '');
  const auth = normalizeBase64Url(sub.keys?.auth || '');
  if (!p256dh || !auth) {
    return { valid: false, reason: 'Missing subscription encryption keys (p256dh / auth)' };
  }
  try {
    const p256dhBytes = base64UrlToUint8Array(p256dh);
    const authBytes = base64UrlToUint8Array(auth);
    if (p256dhBytes.length !== 65 || p256dhBytes[0] !== 0x04) {
      return { valid: false, reason: 'Invalid p256dh public key format (expected 65-byte uncompressed P-256 point)' };
    }
    if (authBytes.length !== 16) {
      return { valid: false, reason: 'Invalid auth secret length (expected 16 bytes)' };
    }
  } catch (err: any) {
    return { valid: false, reason: err?.message || 'Invalid base64url subscription keys' };
  }

  return {
    valid: true,
    normalized: {
      endpoint,
      expirationTime: typeof sub.expirationTime === 'number' ? sub.expirationTime : null,
      keys: { p256dh, auth }
    }
  };
}

function isValidVapidSubject(subject: string): boolean {
  if (!subject) return false;
  if (subject.startsWith('mailto:')) {
    const email = subject.slice('mailto:'.length).trim();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }
  try {
    const url = new URL(subject);
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function inspectAndLoadVapidConfig(env: VapidEnv): Promise<{ status: VapidStatus; validated?: ValidatedVapidKeys }> {
  const rawPub = normalizeBase64Url(env?.VAPID_PUBLIC_KEY || '');
  const rawPriv = normalizeBase64Url(env?.VAPID_PRIVATE_KEY || '');
  const rawSubject = String(env?.VAPID_SUBJECT || '').trim() || 'mailto:admin@example.com';

  if (!rawPub && !rawPriv) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        publicKey: null,
        subject: null,
        reasonCode: 'MISSING_KEYS',
        message: 'Chưa cấu hình VAPID_PUBLIC_KEY và VAPID_PRIVATE_KEY trên máy chủ.'
      }
    };
  }
  if (!rawPub) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        publicKey: null,
        subject: null,
        reasonCode: 'MISSING_PUBLIC_KEY',
        message: 'Thiếu biến môi trường VAPID_PUBLIC_KEY trên máy chủ.'
      }
    };
  }
  if (!rawPriv) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        publicKey: rawPub,
        subject: null,
        reasonCode: 'MISSING_PRIVATE_KEY',
        message: 'Thiếu biến môi trường VAPID_PRIVATE_KEY trên máy chủ.'
      }
    };
  }

  if (!isValidVapidSubject(rawSubject)) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        publicKey: rawPub,
        subject: rawSubject,
        reasonCode: 'INVALID_SUBJECT',
        message: 'VAPID_SUBJECT phải có dạng mailto:email@domain.com hoặc https://domain.com.'
      }
    };
  }

  if (!globalThis.crypto?.subtle) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        publicKey: rawPub,
        subject: rawSubject,
        reasonCode: 'CRYPTO_UNAVAILABLE',
        message: 'Môi trường không hỗ trợ Web Crypto API.'
      }
    };
  }

  const cacheKey = `${rawPub}|${rawPriv.slice(0, 8)}|${rawPriv.length}|${rawSubject}`;
  const cached = vapidValidationCache.get(cacheKey);
  if (cached) return cached;

  let pubBytes: Uint8Array;
  try {
    pubBytes = base64UrlToUint8Array(rawPub);
  } catch {
    return {
      status: {
        configured: false,
        readyToSend: false,
        publicKey: null,
        subject: rawSubject,
        reasonCode: 'INVALID_PUBLIC_KEY',
        message: 'VAPID_PUBLIC_KEY không đúng định dạng base64url.'
      }
    };
  }

  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        publicKey: null,
        subject: rawSubject,
        reasonCode: 'INVALID_PUBLIC_KEY',
        message: 'VAPID_PUBLIC_KEY phải là khóa công khai P-256 uncompressed 65 byte (bắt đầu bằng 0x04).'
      }
    };
  }

  let privBytes: Uint8Array;
  try {
    privBytes = base64UrlToUint8Array(rawPriv);
  } catch {
    return {
      status: {
        configured: false,
        readyToSend: false,
        publicKey: rawPub,
        subject: rawSubject,
        reasonCode: 'INVALID_PRIVATE_KEY',
        message: 'VAPID_PRIVATE_KEY không đúng định dạng base64url.'
      }
    };
  }

  if (privBytes.length !== 32) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        publicKey: rawPub,
        subject: rawSubject,
        reasonCode: 'INVALID_PRIVATE_KEY',
        message: 'VAPID_PRIVATE_KEY phải là khóa bí mật P-256 32 byte.'
      }
    };
  }

  const x = uint8ArrayToBase64Url(pubBytes.subarray(1, 33));
  const y = uint8ArrayToBase64Url(pubBytes.subarray(33, 65));
  const d = uint8ArrayToBase64Url(privBytes);

  try {
    const signingKey = await globalThis.crypto.subtle.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x, y, d, ext: false },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign']
    );

    const verifyKey = await globalThis.crypto.subtle.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x, y, ext: true },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );

    // Self-check keypair match via actual ECDSA sign + verify
    const probe = textEncoder.encode('vapid-keypair-probe');
    const sig = await globalThis.crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signingKey, probe);
    const verified = await globalThis.crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifyKey, sig, probe);

    if (!verified) {
      return {
        status: {
          configured: false,
          readyToSend: false,
          publicKey: rawPub,
          subject: rawSubject,
          reasonCode: 'KEYPAIR_MISMATCH',
          message: 'Cặp khóa VAPID_PUBLIC_KEY và VAPID_PRIVATE_KEY không khớp nhau.'
        }
      };
    }

    const result = {
      status: {
        configured: true,
        readyToSend: true,
        publicKey: rawPub,
        subject: rawSubject,
        reasonCode: 'READY' as const,
        message: 'Hệ thống Web Push (VAPID) đã sẵn sàng.'
      },
      validated: {
        publicKey: rawPub,
        privateKey: rawPriv,
        subject: rawSubject,
        signingKey,
        fingerprint: cacheKey
      }
    };
    vapidValidationCache.set(cacheKey, result);
    return result;
  } catch (err: any) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        publicKey: rawPub,
        subject: rawSubject,
        reasonCode: 'KEYPAIR_MISMATCH',
        message: 'Không thể nạp cặp khóa VAPID P-256: ' + (err?.message || 'Khóa không hợp lệ')
      }
    };
  }
}

/**
 * Convert DER-encoded ECDSA signature to raw 64-byte IEEE P1363 (r || s) if needed.
 * Standard Web Crypto returns 64-byte raw format already.
 */
function ensureP1363Signature(sig: Uint8Array): Uint8Array {
  if (sig.length === 64) return sig;
  if (sig.length > 64 && sig[0] === 0x30) {
    let offset = 2;
    if (sig[1] & 0x80) offset += sig[1] & 0x7f;
    if (sig[offset] !== 0x02) throw new Error('Unexpected DER signature');
    const rLen = sig[offset + 1];
    const rBytes = sig.subarray(offset + 2, offset + 2 + rLen);
    offset = offset + 2 + rLen;
    if (sig[offset] !== 0x02) throw new Error('Unexpected DER signature');
    const sLen = sig[offset + 1];
    const sBytes = sig.subarray(offset + 2, offset + 2 + sLen);
    const out = new Uint8Array(64);
    const rTrim = rBytes.length > 32 ? rBytes.subarray(rBytes.length - 32) : rBytes;
    const sTrim = sBytes.length > 32 ? sBytes.subarray(sBytes.length - 32) : sBytes;
    out.set(rTrim, 32 - rTrim.length);
    out.set(sTrim, 64 - sTrim.length);
    return out;
  }
  throw new Error(`Invalid ES256 signature length: ${sig.length}`);
}

/**
 * Build RFC 8292 VAPID Authorization header with short-lived per-origin cache.
 */
export async function createVapidAuthorizationHeader(
  audienceOrigin: string,
  vapid: ValidatedVapidKeys
): Promise<string> {
  const nowMs = Date.now();
  const cacheKey = `${vapid.fingerprint}::${audienceOrigin}`;
  const cached = vapidJwtCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs + 30_000) {
    return cached.headerValue;
  }

  const headerB64 = uint8ArrayToBase64Url(textEncoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(nowMs / 1000) + 12 * 3600;
  const payloadB64 = uint8ArrayToBase64Url(
    textEncoder.encode(JSON.stringify({ aud: audienceOrigin, exp, sub: vapid.subject }))
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const signatureBuf = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    vapid.signingKey,
    textEncoder.encode(signingInput)
  );
  const signatureBytes = ensureP1363Signature(new Uint8Array(signatureBuf));
  const jwt = `${signingInput}.${uint8ArrayToBase64Url(signatureBytes)}`;
  const headerValue = `vapid t=${jwt}, k=${vapid.publicKey}`;

  vapidJwtCache.set(cacheKey, {
    headerValue,
    expiresAtMs: nowMs + VAPID_JWT_CACHE_TTL_MS
  });
  return headerValue;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, toArrayBuffer(data));
  return new Uint8Array(sig);
}

/**
 * RFC 8291 (aes128gcm) Web Push payload encryption using pure Web Crypto API.
 */
export async function encryptWebPushPayload(
  payloadText: string,
  keys: PushSubscriptionKeys
): Promise<Uint8Array> {
  const plaintextBytes = textEncoder.encode(payloadText);
  if (plaintextBytes.length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Push payload exceeds ${MAX_PAYLOAD_BYTES} bytes limit`);
  }

  const uaPublicBytes = base64UrlToUint8Array(keys.p256dh);
  const authSecretBytes = base64UrlToUint8Array(keys.auth);

  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error('Invalid subscriber p256dh public key');
  }
  if (authSecretBytes.length !== 16) {
    throw new Error('Invalid subscriber auth secret');
  }

  // Import subscriber's P-256 public key for ECDH
  const uaPublicKey = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(uaPublicBytes),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  // Generate ephemeral application server ECDH P-256 keypair
  const localKeyPair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );

  const asPublicRaw = await globalThis.crypto.subtle.exportKey('raw', localKeyPair.publicKey);
  const asPublicBytes = new Uint8Array(asPublicRaw);

  // Shared ECDH secret (32 bytes)
  const sharedBits = await globalThis.crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaPublicKey },
    localKeyPair.privateKey,
    256
  );
  const ecdhSecret = new Uint8Array(sharedBits);

  // 16-byte random salt
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));

  // RFC 8291 Section 3.3:
  // PRK_key = HMAC-SHA-256(auth_secret, ecdh_secret)
  // key_info = "WebPush: info\0" || ua_public || as_public
  // IKM = HMAC-SHA-256(PRK_key, key_info || 0x01)
  const prkKey = await hmacSha256(authSecretBytes, ecdhSecret);
  const keyInfo = concatBytes(
    textEncoder.encode('WebPush: info\0'),
    uaPublicBytes,
    asPublicBytes,
    new Uint8Array([0x01])
  );
  const ikm = await hmacSha256(prkKey, keyInfo);

  // RFC 8291 Section 3.4:
  // PRK = HMAC-SHA-256(salt, IKM)
  // CEK = HMAC-SHA-256(PRK, "Content-Encoding: aes128gcm\0" || 0x01)[0..15]
  // NONCE = HMAC-SHA-256(PRK, "Content-Encoding: nonce\0" || 0x01)[0..11]
  const prk = await hmacSha256(salt, ikm);
  const cekFull = await hmacSha256(
    prk,
    concatBytes(textEncoder.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([0x01]))
  );
  const cek = cekFull.subarray(0, 16);

  const nonceFull = await hmacSha256(
    prk,
    concatBytes(textEncoder.encode('Content-Encoding: nonce\0'), new Uint8Array([0x01]))
  );
  const nonce = nonceFull.subarray(0, 12);

  // AES-128-GCM encrypt (plaintext || 0x02 delimiter for final record)
  const paddedPlaintext = concatBytes(plaintextBytes, new Uint8Array([0x02]));
  const aesKey = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(cek),
    { name: 'AES-GCM' },
    false,
    ['encrypt']
  );

  const ciphertextBuf = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(nonce) },
    aesKey,
    toArrayBuffer(paddedPlaintext)
  );
  const ciphertext = new Uint8Array(ciphertextBuf);

  // RFC 8188 aes128gcm header: salt(16) || rs(4 BE) || idlen(1) || keyid(asPublic, 65)
  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, 4096, false);
  const idLenBytes = new Uint8Array([asPublicBytes.length]);

  return concatBytes(salt, rsBytes, idLenBytes, asPublicBytes, ciphertext);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function sendWebPushToSubscription(
  subscription: PushSubscriptionPayload,
  payloadObject: Record<string, any>,
  env: VapidEnv,
  options: PushSendOptions = {}
): Promise<SinglePushResult> {
  const endpointCheck = validatePushEndpoint(subscription?.endpoint);
  if (!endpointCheck.valid || !endpointCheck.origin) {
    return {
      endpoint: String(subscription?.endpoint || ''),
      ok: false,
      status: 400,
      expired: false,
      reason: endpointCheck.reason || 'Invalid push endpoint'
    };
  }

  const { status: vapidStatus, validated } = await inspectAndLoadVapidConfig(env);
  if (!vapidStatus.readyToSend || !validated) {
    return {
      endpoint: subscription.endpoint,
      ok: false,
      status: 503,
      expired: false,
      reason: vapidStatus.message
    };
  }

  const subCheck = validatePushSubscriptionObject(subscription);
  if (!subCheck.valid || !subCheck.normalized) {
    return {
      endpoint: subscription.endpoint,
      ok: false,
      status: 400,
      expired: false,
      reason: subCheck.reason || 'Invalid subscription keys'
    };
  }

  let encryptedBody: Uint8Array;
  try {
    const payloadJson = JSON.stringify(payloadObject || {});
    encryptedBody = await encryptWebPushPayload(payloadJson, subCheck.normalized.keys);
  } catch (err: any) {
    return {
      endpoint: subscription.endpoint,
      ok: false,
      status: 400,
      expired: false,
      reason: err?.message || 'Encryption error'
    };
  }

  const authorization = await createVapidAuthorizationHeader(endpointCheck.origin, validated);
  const ttl = Math.max(60, Math.min(2419200, Math.round(Number(options.ttl ?? 86400))));
  const urgency = options.urgency || 'high';
  const headers: Record<string, string> = {
    Authorization: authorization,
    TTL: String(ttl),
    Urgency: urgency,
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream'
  };

  if (options.topic && /^[A-Za-z0-9_-]{1,32}$/.test(options.topic)) {
    headers.Topic = options.topic;
  }

  const fetchImpl = options.fetchImpl || fetch;
  let lastStatus = 0;
  let lastReason = 'Unknown network error';

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetchWithTimeout(
        subCheck.normalized.endpoint,
        {
          method: 'POST',
          headers,
          body: toArrayBuffer(encryptedBody)
        },
        PUSH_FETCH_TIMEOUT_MS,
        fetchImpl
      );

      lastStatus = response.status;
      if (response.status >= 200 && response.status < 300) {
        return {
          endpoint: subCheck.normalized.endpoint,
          ok: true,
          status: response.status,
          expired: false
        };
      }

      if (response.status === 404 || response.status === 410) {
        return {
          endpoint: subCheck.normalized.endpoint,
          ok: false,
          status: response.status,
          expired: true,
          reason: `Subscription expired (HTTP ${response.status})`
        };
      }

      const errBody = await response.text().catch(() => '');
      lastReason = `Push service HTTP ${response.status}${errBody ? `: ${errBody.slice(0, 160)}` : ''}`;

      if (attempt === 0 && RETRYABLE_HTTP_STATUSES.has(response.status)) {
        await new Promise((resolve) => setTimeout(resolve, 350));
        continue;
      }

      return {
        endpoint: subCheck.normalized.endpoint,
        ok: false,
        status: response.status,
        expired: false,
        reason: lastReason
      };
    } catch (err: any) {
      lastStatus = 0;
      lastReason = err?.name === 'AbortError'
        ? `Push request timed out after ${PUSH_FETCH_TIMEOUT_MS}ms`
        : (err?.message || 'Network failure');

      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 350));
        continue;
      }
    }
  }

  return {
    endpoint: subCheck.normalized.endpoint,
    ok: false,
    status: lastStatus,
    expired: false,
    reason: lastReason
  };
}

export async function sendWebPushBatch(
  subscriptions: PushSubscriptionPayload[],
  payloadObject: Record<string, any>,
  env: VapidEnv,
  options: PushSendOptions = {}
): Promise<BatchPushResult> {
  // Deduplicate by endpoint and cap strictly at MAX_SUBSCRIPTIONS_PER_BATCH
  const uniqueMap = new Map<string, PushSubscriptionPayload>();
  for (const sub of subscriptions || []) {
    const endpoint = String(sub?.endpoint || '').trim();
    if (endpoint && !uniqueMap.has(endpoint)) {
      uniqueMap.set(endpoint, sub);
      if (uniqueMap.size >= MAX_SUBSCRIPTIONS_PER_BATCH) break;
    }
  }

  const deduped = Array.from(uniqueMap.values());
  if (deduped.length === 0) {
    return { sent: 0, failed: 0, expiredEndpoints: [], results: [] };
  }

  // Warm VAPID validation once before parallel dispatch
  const { status: vapidStatus } = await inspectAndLoadVapidConfig(env);
  if (!vapidStatus.readyToSend) {
    return {
      sent: 0,
      failed: deduped.length,
      expiredEndpoints: [],
      results: deduped.map((sub) => ({
        endpoint: sub.endpoint,
        ok: false,
        status: 503,
        expired: false,
        reason: vapidStatus.message
      }))
    };
  }

  const results = await Promise.all(
    deduped.map((sub) => sendWebPushToSubscription(sub, payloadObject, env, options))
  );

  let sent = 0;
  let failed = 0;
  const expiredEndpoints: string[] = [];

  for (const res of results) {
    if (res.ok) {
      sent += 1;
    } else {
      failed += 1;
      if (res.expired && res.endpoint) {
        expiredEndpoints.push(res.endpoint);
      }
    }
  }

  return { sent, failed, expiredEndpoints, results };
}

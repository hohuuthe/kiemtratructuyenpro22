/**
 * Pure Web Crypto API Firebase Cloud Messaging (FCM) HTTP v1 Engine.
 * Zero Node.js native/firebase-admin dependency — runs identically on Cloudflare Pages Workers & Node.js 22+.
 * Delivers high-priority OS-level Android notifications even when the APK is closed, swiped away, or screen is off.
 */

import { uint8ArrayToBase64Url } from './webPushEdge';

export const FCM_ENDPOINT_PREFIX = 'fcm://';
export const ANDROID_HIGH_PRIORITY_CHANNEL_ID = 'kttt_thong_bao_quan_trong';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FCM_FETCH_TIMEOUT_MS = 8000;
const ACCESS_TOKEN_SAFETY_MARGIN_MS = 5 * 60 * 1000; // refresh 5 mins early
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

export interface FcmEnv {
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  FCM_SERVICE_ACCOUNT_JSON?: string;
}

export interface FcmServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface FcmConfigStatus {
  configured: boolean;
  readyToSend: boolean;
  projectId: string | null;
  reasonCode: 'READY' | 'MISSING_CONFIG' | 'INVALID_JSON' | 'INVALID_FIELDS' | 'INVALID_PRIVATE_KEY' | 'CRYPTO_UNAVAILABLE';
  message: string;
}

interface ValidatedFcmAccount {
  projectId: string;
  clientEmail: string;
  privateKey: CryptoKey;
  fingerprint: string;
}

export interface FcmSendResult {
  endpoint: string;
  token: string;
  ok: boolean;
  status: number;
  expired: boolean;
  reason?: string;
}

export interface FcmBatchResult {
  sent: number;
  failed: number;
  expiredEndpoints: string[];
  results: FcmSendResult[];
}

export interface FcmSendOptions {
  ttl?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  fetchImpl?: typeof fetch;
}

const textEncoder = new TextEncoder();
const fcmConfigCache = new Map<string, { status: FcmConfigStatus; validated?: ValidatedFcmAccount }>();
const oauthTokenCache = new Map<string, { accessToken: string; expiresAtMs: number }>();

export function isFcmEndpoint(endpoint: string): boolean {
  return typeof endpoint === 'string' && endpoint.startsWith(FCM_ENDPOINT_PREFIX);
}

export function extractFcmTokenFromEndpoint(endpoint: string): string {
  if (!isFcmEndpoint(endpoint)) return '';
  return endpoint.slice(FCM_ENDPOINT_PREFIX.length).trim();
}

export function validateFcmRegistrationToken(rawToken: unknown): {
  valid: boolean;
  token?: string;
  endpoint?: string;
  reason?: string;
} {
  const token = String(rawToken || '').trim();
  if (!token) {
    return { valid: false, reason: 'Thiếu FCM registration token.' };
  }
  if (token.length < 40 || token.length > 512) {
    return { valid: false, reason: 'Độ dài FCM token không hợp lệ.' };
  }
  if (!/^[A-Za-z0-9_:-]+$/.test(token)) {
    return { valid: false, reason: 'FCM token chứa ký tự không hợp lệ.' };
  }
  return {
    valid: true,
    token,
    endpoint: `${FCM_ENDPOINT_PREFIX}${token}`
  };
}

function decodeServiceAccountRaw(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{')) return trimmed;
  try {
    // Support base64-encoded service account JSON for easier Cloudflare/GitHub env setup
    const normalized = trimmed.replace(/\s+/g, '');
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return trimmed;
  }
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const cleaned = String(pem || '')
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN [A-Z ]+-----/g, '')
    .replace(/-----END [A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  if (!cleaned) {
    throw new Error('Empty PEM private key');
  }
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function inspectAndLoadFcmConfig(
  env: FcmEnv
): Promise<{ status: FcmConfigStatus; validated?: ValidatedFcmAccount }> {
  const raw = String(env?.FIREBASE_SERVICE_ACCOUNT_JSON || env?.FCM_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        projectId: null,
        reasonCode: 'MISSING_CONFIG',
        message: 'Chưa cấu hình FIREBASE_SERVICE_ACCOUNT_JSON trên máy chủ để gửi FCM Android.'
      }
    };
  }

  if (!globalThis.crypto?.subtle) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        projectId: null,
        reasonCode: 'CRYPTO_UNAVAILABLE',
        message: 'Môi trường không hỗ trợ Web Crypto API cho FCM.'
      }
    };
  }

  const cacheKey = `${raw.length}:${raw.slice(0, 24)}:${raw.slice(-24)}`;
  const cached = fcmConfigCache.get(cacheKey);
  if (cached) return cached;

  let parsed: FcmServiceAccount;
  try {
    const decoded = decodeServiceAccountRaw(raw);
    parsed = JSON.parse(decoded);
  } catch {
    return {
      status: {
        configured: false,
        readyToSend: false,
        projectId: null,
        reasonCode: 'INVALID_JSON',
        message: 'FIREBASE_SERVICE_ACCOUNT_JSON không đúng định dạng JSON hoặc Base64 JSON.'
      }
    };
  }

  const projectId = String(parsed?.project_id || '').trim();
  const clientEmail = String(parsed?.client_email || '').trim();
  const privateKeyPem = String(parsed?.private_key || '').trim();

  if (
    !projectId ||
    !/^[a-z0-9-]{4,64}$/.test(projectId) ||
    !clientEmail ||
    !clientEmail.includes('@') ||
    !privateKeyPem.includes('PRIVATE KEY')
  ) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        projectId: projectId || null,
        reasonCode: 'INVALID_FIELDS',
        message: 'FIREBASE_SERVICE_ACCOUNT_JSON thiếu project_id, client_email hoặc private_key hợp lệ.'
      }
    };
  }

  try {
    const pkcs8 = pemToArrayBuffer(privateKeyPem);
    const privateKey = await globalThis.crypto.subtle.importKey(
      'pkcs8',
      pkcs8,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );

    const result = {
      status: {
        configured: true,
        readyToSend: true,
        projectId,
        reasonCode: 'READY' as const,
        message: `Firebase Cloud Messaging (FCM v1 - ${projectId}) đã sẵn sàng.`
      },
      validated: {
        projectId,
        clientEmail,
        privateKey,
        fingerprint: `${projectId}:${clientEmail}:${cacheKey}`
      }
    };
    fcmConfigCache.set(cacheKey, result);
    return result;
  } catch (err: any) {
    return {
      status: {
        configured: false,
        readyToSend: false,
        projectId,
        reasonCode: 'INVALID_PRIVATE_KEY',
        message: 'Không thể nạp private_key RSA PKCS#8 của Firebase Service Account: ' + (err?.message || 'Lỗi khóa')
      }
    };
  }
}

export async function createGoogleServiceAccountJwt(
  account: ValidatedFcmAccount,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<string> {
  const headerB64 = uint8ArrayToBase64Url(textEncoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claimB64 = uint8ArrayToBase64Url(
    textEncoder.encode(
      JSON.stringify({
        iss: account.clientEmail,
        scope: FCM_SCOPE,
        aud: GOOGLE_TOKEN_URL,
        iat: nowSec,
        exp: nowSec + 3600
      })
    )
  );
  const signingInput = `${headerB64}.${claimB64}`;
  const sigBuf = await globalThis.crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    account.privateKey,
    textEncoder.encode(signingInput)
  );
  const sigB64 = uint8ArrayToBase64Url(new Uint8Array(sigBuf));
  return `${signingInput}.${sigB64}`;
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

async function getFcmAccessToken(
  account: ValidatedFcmAccount,
  fetchImpl: typeof fetch
): Promise<string> {
  const nowMs = Date.now();
  const cached = oauthTokenCache.get(account.fingerprint);
  if (cached && cached.expiresAtMs > nowMs + ACCESS_TOKEN_SAFETY_MARGIN_MS) {
    return cached.accessToken;
  }

  const assertion = await createGoogleServiceAccountJwt(account, Math.floor(nowMs / 1000));
  const formBody = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion
  }).toString();

  const res = await fetchWithTimeout(
    GOOGLE_TOKEN_URL,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody
    },
    FCM_FETCH_TIMEOUT_MS,
    fetchImpl
  );

  const json: any = await res.json().catch(() => null);
  if (!res.ok || !json?.access_token) {
    throw new Error(json?.error_description || json?.error || `Google OAuth2 HTTP ${res.status}`);
  }

  const expiresInSec = Math.max(300, Number(json.expires_in || 3600));
  oauthTokenCache.set(account.fingerprint, {
    accessToken: String(json.access_token),
    expiresAtMs: nowMs + expiresInSec * 1000
  });
  return String(json.access_token);
}

function isFcmTokenExpiredResponse(status: number, bodyText: string): boolean {
  if (status === 404 || status === 410) return true;
  if (status === 400 && /UNREGISTERED|INVALID_ARGUMENT|registration token is not a valid/i.test(bodyText)) {
    return true;
  }
  return /UNREGISTERED/i.test(bodyText);
}

export async function sendFcmToToken(
  token: string,
  payloadObject: Record<string, any>,
  account: ValidatedFcmAccount,
  accessToken: string,
  options: FcmSendOptions = {}
): Promise<FcmSendResult> {
  const endpoint = `${FCM_ENDPOINT_PREFIX}${token}`;
  const fetchImpl = options.fetchImpl || fetch;
  const ttlSec = Math.max(60, Math.min(2419200, Math.round(Number(options.ttl ?? 86400))));
  const title = String(payloadObject?.title || 'Hệ thống Kiểm tra Trực tuyến').slice(0, 120);
  const body = String(payloadObject?.body || 'Bạn có một thông báo mới.').slice(0, 500);
  const notifId = String(payloadObject?.id || '');
  const url = String(payloadObject?.url || '/?open_notifications=1');
  const tag = String(payloadObject?.tag || 'system-notif');

  const fcmBody = {
    message: {
      token,
      notification: {
        title,
        body
      },
      data: {
        id: notifId,
        notifId,
        title,
        body,
        url,
        tag,
        createdAt: String(payloadObject?.createdAt || new Date().toISOString())
      },
      android: {
        priority: options.urgency === 'low' || options.urgency === 'very-low' ? 'NORMAL' : 'HIGH',
        ttl: `${ttlSec}s`,
        notification: {
          channel_id: ANDROID_HIGH_PRIORITY_CHANNEL_ID,
          sound: 'default',
          default_sound: true,
          default_vibrate_timings: true,
          notification_priority: 'PRIORITY_MAX',
          visibility: 'PUBLIC',
          tag: tag || undefined,
          click_action: 'FCM_PLUGIN_ACTIVITY'
        }
      }
    }
  };

  const apiUrl = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.projectId)}/messages:send`;
  let lastStatus = 0;
  let lastReason = 'Unknown FCM error';

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetchWithTimeout(
        apiUrl,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json; charset=utf-8'
          },
          body: JSON.stringify(fcmBody)
        },
        FCM_FETCH_TIMEOUT_MS,
        fetchImpl
      );

      lastStatus = response.status;
      if (response.status >= 200 && response.status < 300) {
        return { endpoint, token, ok: true, status: response.status, expired: false };
      }

      const errBody = await response.text().catch(() => '');
      if (isFcmTokenExpiredResponse(response.status, errBody)) {
        return {
          endpoint,
          token,
          ok: false,
          status: response.status,
          expired: true,
          reason: `FCM token expired/unregistered (HTTP ${response.status})`
        };
      }

      lastReason = `FCM HTTP ${response.status}${errBody ? `: ${errBody.slice(0, 160)}` : ''}`;
      if (attempt === 0 && RETRYABLE_HTTP_STATUSES.has(response.status)) {
        await new Promise((resolve) => setTimeout(resolve, 350));
        continue;
      }

      return { endpoint, token, ok: false, status: response.status, expired: false, reason: lastReason };
    } catch (err: any) {
      lastStatus = 0;
      lastReason =
        err?.name === 'AbortError'
          ? `FCM request timed out after ${FCM_FETCH_TIMEOUT_MS}ms`
          : err?.message || 'FCM network error';
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 350));
        continue;
      }
    }
  }

  return { endpoint, token, ok: false, status: lastStatus, expired: false, reason: lastReason };
}

export async function sendFcmBatch(
  tokens: string[],
  payloadObject: Record<string, any>,
  env: FcmEnv,
  options: FcmSendOptions = {}
): Promise<FcmBatchResult> {
  const uniqueTokens = Array.from(
    new Set(
      (tokens || [])
        .map((t) => validateFcmRegistrationToken(t))
        .filter((v) => v.valid && v.token)
        .map((v) => v.token!)
    )
  ).slice(0, 40);

  if (uniqueTokens.length === 0) {
    return { sent: 0, failed: 0, expiredEndpoints: [], results: [] };
  }

  const { status, validated } = await inspectAndLoadFcmConfig(env);
  if (!status.readyToSend || !validated) {
    return {
      sent: 0,
      failed: uniqueTokens.length,
      expiredEndpoints: [],
      results: uniqueTokens.map((token) => ({
        endpoint: `${FCM_ENDPOINT_PREFIX}${token}`,
        token,
        ok: false,
        status: 503,
        expired: false,
        reason: status.message
      }))
    };
  }

  const fetchImpl = options.fetchImpl || fetch;
  let accessToken: string;
  try {
    accessToken = await getFcmAccessToken(validated, fetchImpl);
  } catch (err: any) {
    const reason = 'Không thể lấy Google OAuth2 token cho FCM: ' + (err?.message || 'OAuth error');
    return {
      sent: 0,
      failed: uniqueTokens.length,
      expiredEndpoints: [],
      results: uniqueTokens.map((token) => ({
        endpoint: `${FCM_ENDPOINT_PREFIX}${token}`,
        token,
        ok: false,
        status: 502,
        expired: false,
        reason
      }))
    };
  }

  const results = await Promise.all(
    uniqueTokens.map((token) => sendFcmToToken(token, payloadObject, validated, accessToken, options))
  );

  let sent = 0;
  let failed = 0;
  const expiredEndpoints: string[] = [];
  for (const r of results) {
    if (r.ok) {
      sent += 1;
    } else {
      failed += 1;
      if (r.expired && r.endpoint) {
        expiredEndpoints.push(r.endpoint);
      }
    }
  }

  return { sent, failed, expiredEndpoints, results };
}

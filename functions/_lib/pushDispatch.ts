/**
 * Shared Edge Push Dispatch Core for Notification Center & Exam Push Reminders.
 * Ensures 100% identical VAPID/FCM validation, RFC 8291/8292 Web Push + FCM HTTP v1 delivery,
 * Cloudflare-safe batch chunking (<= 25 per batch, never truncated at 40), and expired cleanup.
 */

import {
  MAX_SUBSCRIPTIONS_PER_BATCH,
  inspectAndLoadVapidConfig,
  sendWebPushBatch,
  validatePushSubscriptionObject,
  type PushSubscriptionPayload,
  type VapidEnv,
  type VapidStatus
} from './webPushEdge';
import {
  inspectAndLoadFcmConfig,
  sendFcmBatch,
  isFcmEndpoint,
  extractFcmTokenFromEndpoint,
  validateFcmRegistrationToken,
  type FcmEnv,
  type FcmConfigStatus
} from './fcmEdge';

export const PUSH_DISPATCH_BATCH_SIZE = 25;

export interface PushChannelsStatus {
  vapidStatus: VapidStatus;
  fcmStatus: FcmConfigStatus;
  anyChannelReady: boolean;
}

export interface UnifiedPushDispatchParams {
  webSubs: PushSubscriptionPayload[];
  fcmTokens: string[];
  pushPayload: Record<string, any>;
  vapidEnv: VapidEnv;
  fcmEnv: FcmEnv;
  ttl?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  sendWebBatchFn?: typeof sendWebPushBatch;
  sendFcmBatchFn?: typeof sendFcmBatch;
}

export interface UnifiedPushDispatchResult {
  sent: number;
  failed: number;
  webSent: number;
  webFailed: number;
  androidFcmSent: number;
  androidFcmFailed: number;
  expiredEndpoints: string[];
}

export function chunkPushTargets<T>(items: T[], chunkSize = PUSH_DISPATCH_BATCH_SIZE): T[][] {
  const safeSize = Math.max(1, Math.min(MAX_SUBSCRIPTIONS_PER_BATCH, Math.floor(chunkSize || PUSH_DISPATCH_BATCH_SIZE)));
  const out: T[][] = [];
  for (let i = 0; i < (items || []).length; i += safeSize) {
    out.push(items.slice(i, i + safeSize));
  }
  return out;
}

export function extractSubscriptionsFromRows(
  rows: Array<{ endpoint?: unknown; subscription_json?: unknown }>
): { webSubs: PushSubscriptionPayload[]; fcmTokens: string[] } {
  const seenEndpoints = new Set<string>();
  const webSubs: PushSubscriptionPayload[] = [];
  const fcmTokens: string[] = [];

  for (const row of rows || []) {
    try {
      const endpointStr = String(row?.endpoint || '').trim();
      if (endpointStr && seenEndpoints.has(endpointStr)) {
        continue;
      }
      const parsed = JSON.parse(String(row?.subscription_json || '{}'));
      if (isFcmEndpoint(endpointStr) || parsed?.type === 'fcm') {
        const rawToken = parsed?.token || extractFcmTokenFromEndpoint(endpointStr);
        const fcmCheck = validateFcmRegistrationToken(rawToken);
        if (fcmCheck.valid && fcmCheck.token && fcmCheck.endpoint) {
          if (!seenEndpoints.has(fcmCheck.endpoint)) {
            seenEndpoints.add(fcmCheck.endpoint);
            fcmTokens.push(fcmCheck.token);
          }
        }
      } else {
        const checked = validatePushSubscriptionObject(parsed);
        if (checked.valid && checked.normalized) {
          if (!seenEndpoints.has(checked.normalized.endpoint)) {
            seenEndpoints.add(checked.normalized.endpoint);
            webSubs.push(checked.normalized);
          }
        }
      }
    } catch {
      // Ignore corrupted subscription record
    }
  }

  return { webSubs, fcmTokens };
}

export async function checkPushChannelsReady(
  vapidEnv: VapidEnv,
  fcmEnv: FcmEnv
): Promise<PushChannelsStatus> {
  const [{ status: vapidStatus }, { status: fcmStatus }] = await Promise.all([
    inspectAndLoadVapidConfig(vapidEnv),
    inspectAndLoadFcmConfig(fcmEnv)
  ]);
  return {
    vapidStatus,
    fcmStatus,
    anyChannelReady: Boolean(vapidStatus.readyToSend || fcmStatus.readyToSend)
  };
}

export async function deleteExpiredPushEndpoints(db: any, expiredEndpoints: string[]): Promise<void> {
  if (!db || !expiredEndpoints || expiredEndpoints.length === 0) return;
  const unique = Array.from(new Set(expiredEndpoints.filter(Boolean)));
  const chunkSize = 25;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const slice = unique.slice(i, i + chunkSize);
    const ph = slice.map(() => '?').join(', ');
    try {
      await db.prepare(`DELETE FROM push_subscriptions WHERE endpoint IN (${ph})`).bind(...slice).run();
    } catch (err) {
      console.warn('[WebPush] Failed to cleanup expired endpoints:', err);
    }
  }
}

export async function dispatchPushInBatches(
  params: UnifiedPushDispatchParams
): Promise<UnifiedPushDispatchResult> {
  const {
    webSubs,
    fcmTokens,
    pushPayload,
    vapidEnv,
    fcmEnv,
    ttl = 86400,
    urgency = 'high',
    sendWebBatchFn = sendWebPushBatch,
    sendFcmBatchFn = sendFcmBatch
  } = params;

  const webChunks = chunkPushTargets(webSubs, PUSH_DISPATCH_BATCH_SIZE);
  const fcmChunks = chunkPushTargets(fcmTokens, PUSH_DISPATCH_BATCH_SIZE);

  let webSent = 0;
  let webFailed = 0;
  let androidFcmSent = 0;
  let androidFcmFailed = 0;
  const expiredEndpoints: string[] = [];

  for (const chunk of webChunks) {
    const res = await sendWebBatchFn(chunk, pushPayload, vapidEnv, { ttl, urgency });
    webSent += Number(res?.sent || 0);
    webFailed += Number(res?.failed || 0);
    if (Array.isArray(res?.expiredEndpoints) && res.expiredEndpoints.length > 0) {
      expiredEndpoints.push(...res.expiredEndpoints);
    }
  }

  for (const chunk of fcmChunks) {
    const res = await sendFcmBatchFn(chunk, pushPayload, fcmEnv, { ttl, urgency });
    androidFcmSent += Number(res?.sent || 0);
    androidFcmFailed += Number(res?.failed || 0);
    if (Array.isArray(res?.expiredEndpoints) && res.expiredEndpoints.length > 0) {
      expiredEndpoints.push(...res.expiredEndpoints);
    }
  }

  return {
    sent: webSent + androidFcmSent,
    failed: webFailed + androidFcmFailed,
    webSent,
    webFailed,
    androidFcmSent,
    androidFcmFailed,
    expiredEndpoints: Array.from(new Set(expiredEndpoints))
  };
}

import {
  verifyAuthSession,
  getDynamicSecret,
  checkIsAdmin,
  checkIsTeacherOrAdmin,
  getEffectiveDb
} from './exam/utils';
import {
  ensurePushNotificationTables,
  ensureExamPushReminderTable,
  normalizeUserPushRole
} from '../_lib/pushSchema';
import {
  sendWebPushBatch,
  type PushSubscriptionPayload
} from '../_lib/webPushEdge';
import {
  sendFcmBatch
} from '../_lib/fcmEdge';
import {
  checkPushChannelsReady,
  deleteExpiredPushEndpoints,
  dispatchPushInBatches,
  extractSubscriptionsFromRows
} from '../_lib/pushDispatch';
import { canManageExamConfig } from '../../src/exam-config-deletion-policy';
import {
  normalizeExamPushConfig,
  resolveExamPushDueSlots,
  renderExamPushMessage,
  getVietnamTimeParts
} from '../../src/exam-push-config.js';

interface Env {
  NEON_DATABASE_URL?: string;
  DATABASE_URL?: string;
  JWT_SECRET?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  FCM_SERVICE_ACCOUNT_JSON?: string;
  PUSH_CRON_SECRET?: string;
  DB?: any;
}

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Tenant-Slug, X-Push-Cron-Secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
};

function jsonResponse(payload: any, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

function timingSafeEqualString(a: string, b: string): boolean {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const maxLen = Math.max(ab.length, bb.length);
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

const normalizeUnit = (value: any): string =>
  String(value || '').trim().toLocaleLowerCase('vi').replace(/\s+/g, ' ');

const normalizeLop = (value: any): string =>
  String(value || '').trim().toLowerCase().replace(/\s+/g, '');

function parseTargetClassList(raw: any): string[] {
  return [...new Set(
    String(raw || '')
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  )];
}

async function getTeacherAllowedClasses(db: any, teacherId: string): Promise<string[]> {
  if (!teacherId) return [];
  try {
    const res = await db
      .prepare(
        `SELECT DISTINCT class_name
         FROM teacher_classes
         WHERE teacher_id = ? AND class_name IS NOT NULL AND TRIM(class_name) != ''`
      )
      .bind(teacherId)
      .all();
    return (res?.results || [])
      .map((r: any) => String(r.class_name || '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function getCreatorProfile(db: any, creatorId: string): Promise<{ fullName: string; donvi: string; role: string }> {
  if (!creatorId) return { fullName: 'Hệ thống', donvi: '', role: 'teacher' };
  try {
    const row = await db
      .prepare(`SELECT full_name, username, donvi, role, target_audience FROM users WHERE id = ? LIMIT 1`)
      .bind(creatorId)
      .first();
    if (!row) return { fullName: 'Hệ thống', donvi: '', role: 'teacher' };
    return {
      fullName: String(row.full_name || row.username || 'Giáo viên'),
      donvi: String(row.donvi || '').trim(),
      role: normalizeUserPushRole(row)
    };
  } catch {
    return { fullName: 'Hệ thống', donvi: '', role: 'teacher' };
  }
}

// Expired endpoint cleanup provided by ../_lib/pushDispatch

async function getCompletedStudentIds(db: any, examId: string): Promise<Set<string>> {
  const completed = new Set<string>();
  try {
    const res = await db
      .prepare(
        `SELECT DISTINCT user_id
         FROM results
         WHERE exam_id = ?
           AND user_id IS NOT NULL
           AND TRIM(CAST(user_id AS TEXT)) != ''
           AND COALESCE(grading_status, 'FINAL') NOT IN ('IN_PROGRESS', 'ABANDONED')`
      )
      .bind(examId)
      .all();
    for (const row of res?.results || []) {
      const uid = String(row.user_id || '').trim();
      if (uid) completed.add(uid);
    }
  } catch (err) {
    console.warn('[ExamPush] Failed to query completed students:', err);
  }
  return completed;
}

export interface ExamPushDispatchOptions {
  db: any;
  env: Env;
  exam: any;
  mode: 'on_create' | 'reminder' | 'manual_now' | 'test_self';
  slotKey: string;
  sender?: { id: string; name: string; role: 'admin' | 'teacher' };
  nowIso?: string;
  sendWebBatchFn?: typeof sendWebPushBatch;
  sendFcmBatchFn?: typeof sendFcmBatch;
}

export async function dispatchExamPushNotification(options: ExamPushDispatchOptions) {
  const {
    db,
    env,
    exam,
    mode,
    slotKey,
    nowIso = new Date().toISOString(),
    sendWebBatchFn,
    sendFcmBatchFn
  } = options;

  const examId = String(exam?.id || '').trim();
  const config = normalizeExamPushConfig(exam?.push_notification_config ?? exam?.pushNotificationConfig, { strict: false });

  if (!examId) {
    return { skipped: true, reason: 'MISSING_EXAM_ID', sent: 0, failed: 0, targetDevices: 0, skippedCompletedCount: 0 };
  }
  if (mode !== 'test_self' && !config.enabled) {
    return { skipped: true, reason: 'PUSH_DISABLED', sent: 0, failed: 0, targetDevices: 0, skippedCompletedCount: 0 };
  }
  if (mode !== 'test_self' && exam.chedodethi === 'Cuộc thi trực tuyến' && exam.contest_status !== 'published') {
    return { skipped: true, reason: 'DRAFT_CONTEST', sent: 0, failed: 0, targetDevices: 0, skippedCompletedCount: 0 };
  }

  const vapidEnv = {
    VAPID_PUBLIC_KEY: env?.VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: env?.VAPID_PRIVATE_KEY,
    VAPID_SUBJECT: env?.VAPID_SUBJECT
  };
  const fcmEnv = {
    FIREBASE_SERVICE_ACCOUNT_JSON: env?.FIREBASE_SERVICE_ACCOUNT_JSON,
    FCM_SERVICE_ACCOUNT_JSON: env?.FCM_SERVICE_ACCOUNT_JSON
  };

  const hasCustomBatchHandlers = typeof sendWebBatchFn === 'function' || typeof sendFcmBatchFn === 'function';
  if (!hasCustomBatchHandlers) {
    const channels = await checkPushChannelsReady(vapidEnv, fcmEnv);
    if (!channels.anyChannelReady) {
      return {
        skipped: true,
        channelUnavailable: true,
        reason: channels.vapidStatus.reasonCode,
        error: channels.vapidStatus.message,
        vapidConfigured: false,
        fcmConfigured: channels.fcmStatus.readyToSend,
        sent: 0,
        failed: 0,
        targetDevices: 0,
        skippedCompletedCount: 0
      };
    }
  }

  const creatorId = String(exam.creator_id || exam.creatorId || '');
  const creatorProfile = await getCreatorProfile(db, creatorId);
  const senderId = options.sender?.id || creatorId || 'system';
  const senderName = options.sender?.name || creatorProfile.fullName || 'Hệ thống';
  const senderRole = options.sender?.role || (creatorProfile.role === 'admin' ? 'admin' : 'teacher');

  const safeRenderMode = mode === 'test_self' ? 'reminder' : mode;
  const rendered = renderExamPushMessage(config, exam, safeRenderMode);
  const baseUrl = `/?open_notifications=1&exam_id=${encodeURIComponent(examId)}`;
  const rawTag = `exam-${examId.slice(0, 12)}-${mode}-${Date.now().toString(36)}`
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 48) || 'exam-notif';
  const urgency = rendered.urgency === 'normal' ? 'normal' : 'high';

  // --- SELF-TEST MODE (100% identical to Notification Center's targetType='self') ---
  if (mode === 'test_self') {
    const selfRowsRes = await db
      .prepare(
        `SELECT endpoint, subscription_json
         FROM push_subscriptions
         WHERE user_id = ? OR account_id = ?
         ORDER BY created_at ASC, id ASC`
      )
      .bind(senderId, senderId)
      .all();

    const { webSubs, fcmTokens } = extractSubscriptionsFromRows(selfRowsRes?.results || []);
    const totalDevices = webSubs.length + fcmTokens.length;
    const notificationId = 'notif_' + crypto.randomUUID();

    await db
      .prepare(
        `INSERT INTO push_notifications (
           id, title, body, url, tag, sender_id, sender_name, sender_role,
           target_type, target_value, sent_count, failed_count, expired_count, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)
         ON CONFLICT (id) DO NOTHING`
      )
      .bind(
        notificationId,
        rendered.title,
        rendered.body,
        baseUrl,
        rawTag,
        senderId,
        senderName,
        senderRole,
        'self',
        senderId,
        nowIso
      )
      .run();

    const pushPayload = {
      id: notificationId,
      title: rendered.title,
      body: rendered.body,
      url: `${baseUrl}&notif_id=${encodeURIComponent(notificationId)}`,
      tag: rawTag,
      senderName,
      createdAt: nowIso
    };

    const dispatchRes = await dispatchPushInBatches({
      webSubs,
      fcmTokens,
      pushPayload,
      vapidEnv,
      fcmEnv,
      ttl: 86400,
      urgency,
      sendWebBatchFn: sendWebBatchFn || sendWebPushBatch,
      sendFcmBatchFn: sendFcmBatchFn || sendFcmBatch
    });

    if (dispatchRes.expiredEndpoints.length > 0) {
      await deleteExpiredPushEndpoints(db, dispatchRes.expiredEndpoints);
    }

    await db
      .prepare(
        `UPDATE push_notifications
         SET sent_count = ?, failed_count = ?, expired_count = ?
         WHERE id = ?`
      )
      .bind(dispatchRes.sent, dispatchRes.failed, dispatchRes.expiredEndpoints.length, notificationId)
      .run();

    return {
      skipped: false,
      slotKey,
      notificationId,
      title: rendered.title,
      body: rendered.body,
      targetDevices: totalDevices,
      sent: dispatchRes.sent,
      failed: dispatchRes.failed,
      webSent: dispatchRes.webSent,
      androidFcmSent: dispatchRes.androidFcmSent,
      expiredCount: dispatchRes.expiredEndpoints.length,
      skippedCompletedCount: 0
    };
  }

  // Atomic idempotency claim for (exam_id, slot_key) so duplicate cron/retry calls NEVER double-send.
  const logId = 'epush_' + crypto.randomUUID();
  const claimRes = await db
    .prepare(
      `INSERT INTO push_exam_reminder_logs (
         id, exam_id, slot_key, mode, notification_id, target_devices, sent_count, failed_count, skipped_completed_count, created_at
       ) VALUES (?, ?, ?, ?, '', 0, 0, 0, 0, ?)
       ON CONFLICT (exam_id, slot_key) DO NOTHING`
    )
    .bind(logId, examId, slotKey, mode, nowIso)
    .run();

  if (Number(claimRes?.meta?.changes ?? claimRes?.changes ?? 0) !== 1) {
    return {
      skipped: true,
      duplicate: true,
      reason: 'ALREADY_SENT_FOR_SLOT',
      slotKey,
      sent: 0,
      failed: 0,
      targetDevices: 0,
      skippedCompletedCount: 0
    };
  }

  const examMode = String(exam.chedodethi || 'Đề công khai').trim();
  const rawTargetLops = parseTargetClassList(exam.target_lop || exam.lop || '');
  const normalizedTargetLops = new Set(rawTargetLops.map(normalizeLop).filter(Boolean));
  let targetDonvi = String(exam.target_donvi || exam.donvi || '').trim();

  // Resolve allowed units from access_control if present
  const allowedUnits: string[] = [];
  if (exam.access_control) {
    try {
      const ac = typeof exam.access_control === 'string' ? JSON.parse(exam.access_control) : exam.access_control;
      if (ac?.allowedUnits) {
        const list = Array.isArray(ac.allowedUnits) ? ac.allowedUnits : [ac.allowedUnits];
        for (const u of list) {
          const cleaned = String(u || '').trim();
          if (cleaned) allowedUnits.push(cleaned);
        }
      }
    } catch {
      // ignore
    }
  }
  if (!targetDonvi && (examMode === 'Đề cho đơn vị' || examMode === 'Đề thi cho đơn vị')) {
    targetDonvi = creatorProfile.donvi;
  }
  const normalizedAllowedUnits = new Set(
    [targetDonvi, ...allowedUnits].map(normalizeUnit).filter(Boolean)
  );

  let effectiveClassSet = normalizedTargetLops;
  let effectiveUnitSet = normalizedAllowedUnits;
  let storedTargetType = 'role';
  let storedTargetValue = 'student';

  if (examMode === 'Đề cho đơn vị' || examMode === 'Đề thi cho đơn vị') {
    // Fail-closed: unit exam without configured unit sends to 0 devices rather than widening scope.
    if (effectiveUnitSet.size === 0) {
      return {
        skipped: true,
        reason: 'MISSING_TARGET_UNIT',
        slotKey,
        sent: 0,
        failed: 0,
        targetDevices: 0,
        skippedCompletedCount: 0
      };
    }
    if (rawTargetLops.length === 1) {
      storedTargetType = 'lop';
      storedTargetValue = rawTargetLops[0];
    } else if (rawTargetLops.length > 1) {
      storedTargetType = 'lop_list';
      storedTargetValue = rawTargetLops.join(', ');
    } else {
      storedTargetType = 'donvi';
      storedTargetValue = targetDonvi;
    }
  } else if (rawTargetLops.length > 0) {
    storedTargetType = rawTargetLops.length === 1 ? 'lop' : 'lop_list';
    storedTargetValue = rawTargetLops.join(', ');
  } else if (targetDonvi) {
    storedTargetType = 'donvi';
    storedTargetValue = targetDonvi;
  } else if (senderRole !== 'admin' && creatorId) {
    // Non-admin teacher public exam: scope to teacher's assigned classes or unit if configured.
    const teacherClasses = await getTeacherAllowedClasses(db, creatorId);
    if (teacherClasses.length > 0) {
      effectiveClassSet = new Set(teacherClasses.map(normalizeLop).filter(Boolean));
      storedTargetType = teacherClasses.length === 1 ? 'lop' : 'lop_list';
      storedTargetValue = teacherClasses.join(', ');
    } else if (creatorProfile.donvi) {
      effectiveUnitSet = new Set([normalizeUnit(creatorProfile.donvi)]);
      storedTargetType = 'donvi';
      storedTargetValue = creatorProfile.donvi;
    }
  }

  // Join live users profile so students whose lop/donvi updated after subscribing always match
  const subsRes = await db
    .prepare(
      `SELECT
         ps.user_id,
         ps.account_id,
         ps.role AS sub_role,
         ps.lop AS sub_lop,
         ps.donvi AS sub_donvi,
         ps.endpoint,
         ps.subscription_json,
         u.lop AS live_lop,
         u.donvi AS live_donvi,
         u.target_audience AS live_audience
       FROM push_subscriptions ps
       LEFT JOIN users u ON u.id = ps.user_id
       WHERE COALESCE(NULLIF(LOWER(TRIM(ps.role)), ''), 'student') IN ('student', 'user')
       ORDER BY ps.created_at ASC, ps.id ASC`
    )
    .all();

  const completedUserIds = config.onlyUncompleted ? await getCompletedStudentIds(db, examId) : new Set<string>();

  const matchedRows: Array<{ endpoint?: unknown; subscription_json?: unknown }> = [];
  const skippedCompletedUsers = new Set<string>();

  for (const row of subsRes?.results || []) {
    const effectiveRole = normalizeUserPushRole({
      role: row.sub_role ?? row.role,
      target_audience: row.live_audience ?? row.target_audience
    });
    if (effectiveRole !== 'student') {
      continue;
    }

    const subDonvi = normalizeUnit(row.live_donvi || row.sub_donvi || row.donvi || '');
    const subLop = normalizeLop(row.live_lop || row.sub_lop || row.lop || '');
    if (effectiveUnitSet.size > 0 && (!subDonvi || !effectiveUnitSet.has(subDonvi))) {
      continue;
    }
    if (effectiveClassSet.size > 0 && (!subLop || !effectiveClassSet.has(subLop))) {
      continue;
    }

    const uid = String(row.user_id || '').trim();
    const aid = String(row.account_id || '').trim();
    if (config.onlyUncompleted && ((uid && completedUserIds.has(uid)) || (aid && completedUserIds.has(aid)))) {
      skippedCompletedUsers.add(uid || aid);
      continue;
    }

    matchedRows.push(row);
  }

  const { webSubs, fcmTokens } = extractSubscriptionsFromRows(matchedRows);
  const totalDevices = webSubs.length + fcmTokens.length;
  const skippedCompletedCount = skippedCompletedUsers.size;

  // If every matching student has already completed the exam, skip creating spam inbox notification.
  if (totalDevices === 0 && config.onlyUncompleted && mode === 'reminder') {
    await db
      .prepare(
        `UPDATE push_exam_reminder_logs
         SET target_devices = 0, sent_count = 0, failed_count = 0, skipped_completed_count = ?
         WHERE id = ?`
      )
      .bind(skippedCompletedCount, logId)
      .run();
    return {
      skipped: false,
      slotKey,
      notificationId: '',
      targetDevices: 0,
      sent: 0,
      failed: 0,
      webSent: 0,
      androidFcmSent: 0,
      skippedCompletedCount
    };
  }

  const notificationId = 'notif_' + crypto.randomUUID();

  // Save in Notification Center inbox so students also see it when opening the app
  await db
    .prepare(
      `INSERT INTO push_notifications (
         id, title, body, url, tag, sender_id, sender_name, sender_role,
         target_type, target_value, sent_count, failed_count, expired_count, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)
       ON CONFLICT (id) DO NOTHING`
    )
    .bind(
      notificationId,
      rendered.title,
      rendered.body,
      baseUrl,
      rawTag,
      senderId,
      senderName,
      senderRole,
      storedTargetType,
      storedTargetValue,
      nowIso
    )
    .run();

  const pushPayload = {
    id: notificationId,
    title: rendered.title,
    body: rendered.body,
    url: `${baseUrl}&notif_id=${encodeURIComponent(notificationId)}`,
    tag: rawTag,
    senderName,
    createdAt: nowIso
  };

  const dispatchRes = await dispatchPushInBatches({
    webSubs,
    fcmTokens,
    pushPayload,
    vapidEnv,
    fcmEnv,
    ttl: 86400,
    urgency,
    sendWebBatchFn: sendWebBatchFn || sendWebPushBatch,
    sendFcmBatchFn: sendFcmBatchFn || sendFcmBatch
  });

  if (dispatchRes.expiredEndpoints.length > 0) {
    await deleteExpiredPushEndpoints(db, dispatchRes.expiredEndpoints);
  }

  await db
    .prepare(
      `UPDATE push_notifications
       SET sent_count = ?, failed_count = ?, expired_count = ?
       WHERE id = ?`
    )
    .bind(dispatchRes.sent, dispatchRes.failed, dispatchRes.expiredEndpoints.length, notificationId)
    .run();

  await db
    .prepare(
      `UPDATE push_exam_reminder_logs
       SET notification_id = ?, target_devices = ?, sent_count = ?, failed_count = ?, skipped_completed_count = ?
       WHERE id = ?`
    )
    .bind(notificationId, totalDevices, dispatchRes.sent, dispatchRes.failed, skippedCompletedCount, logId)
    .run();

  return {
    skipped: false,
    slotKey,
    notificationId,
    title: rendered.title,
    body: rendered.body,
    targetDevices: totalDevices,
    sent: dispatchRes.sent,
    failed: dispatchRes.failed,
    webSent: dispatchRes.webSent,
    androidFcmSent: dispatchRes.androidFcmSent,
    expiredCount: dispatchRes.expiredEndpoints.length,
    skippedCompletedCount
  };
}

export const onRequestOptions: PagesFunction<Env> = async () => {
  return new Response(null, { status: 204, headers: JSON_HEADERS });
};

/**
 * GET /api/exam-push-reminders?examId=...
 * Returns recent push dispatch logs for a specific exam (Teacher owner or Admin only).
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const db = context.env?.DB || getEffectiveDb(context);
    if (!db) return jsonResponse({ error: 'Database not configured.' }, 503);

    const authHeader = context.request.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) return jsonResponse({ error: 'Unauthorized' }, 401);
    const secret = await getDynamicSecret(db, context.env?.JWT_SECRET);
    const user = await verifyAuthSession(authHeader.slice(7).trim(), secret, db);
    if (!user || !user.id) return jsonResponse({ error: 'Phiên đăng nhập không hợp lệ.' }, 401);
    if (!checkIsTeacherOrAdmin(user)) return jsonResponse({ error: 'Không có quyền truy cập.' }, 403);

    await ensurePushNotificationTables(db);
    await ensureExamPushReminderTable(db);
    try {
      await db.prepare('SELECT push_notification_config FROM exam_configs LIMIT 0').all();
    } catch {
      await db.prepare('ALTER TABLE exam_configs ADD COLUMN IF NOT EXISTS push_notification_config TEXT').run();
    }
    const url = new URL(context.request.url);
    const examId = String(url.searchParams.get('examId') || '').trim();
    if (!examId) return jsonResponse({ error: 'Thiếu examId.' }, 400);

    const exam = await db
      .prepare(
        `SELECT id, name, creator_id, chedodethi, target_lop, lop, target_donvi, donvi,
                time_limit, tg_kt, access_control, push_notification_config, updated_at
         FROM exam_configs WHERE id = ?`
      )
      .bind(examId)
      .first();
    if (!exam) return jsonResponse({ error: 'Không tìm thấy đề thi.' }, 404);
    if (!canManageExamConfig(user, exam.creator_id, checkIsAdmin(user))) {
      return jsonResponse({ error: 'Bạn không có quyền xem lịch sử thông báo của đề thi này.' }, 403);
    }

    const logsRes = await db
      .prepare(
        `SELECT id, exam_id, slot_key, mode, notification_id, target_devices, sent_count, failed_count, skipped_completed_count, created_at
         FROM push_exam_reminder_logs
         WHERE exam_id = ?
         ORDER BY created_at DESC
         LIMIT 30`
      )
      .bind(examId)
      .all();

    const completedSet = await getCompletedStudentIds(db, examId);
    return jsonResponse({
      data: {
        examId,
        examName: String(exam.name || ''),
        chedodethi: String(exam.chedodethi || 'Đề công khai'),
        targetLop: String(exam.target_lop || exam.lop || ''),
        targetDonvi: String(exam.target_donvi || exam.donvi || ''),
        timeLimit: Number(exam.time_limit || 45) || 45,
        tgKt: String(exam.tg_kt || ''),
        updatedAt: String(exam.updated_at || ''),
        pushNotificationConfig: normalizeExamPushConfig(exam.push_notification_config, { strict: false }),
        completedStudentsCount: completedSet.size,
        logs: logsRes?.results || []
      },
      error: null
    });
  } catch (err: any) {
    console.error('[ExamPush] GET error:', err);
    return jsonResponse({ error: err?.message || 'Không thể tải lịch sử gửi thông báo đề thi.' }, 500);
  }
};

/**
 * POST /api/exam-push-reminders
 * Supports 3 modes:
 * - mode: 'on_create'  -> Teacher/Admin owner notifies students immediately after creating exam (idempotent per exam)
 * - mode: 'manual_now' -> Teacher/Admin owner manually triggers an immediate reminder to uncompleted students
 * - mode: 'cron'       -> Scheduled trigger (authenticated via X-Push-Cron-Secret or Admin Bearer token)
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const db = context.env?.DB || getEffectiveDb(context);
    if (!db) return jsonResponse({ error: 'Database not configured.' }, 503);

    await ensurePushNotificationTables(db);
    await ensureExamPushReminderTable(db);
    try {
      await db.prepare('SELECT push_notification_config FROM exam_configs LIMIT 0').all();
    } catch {
      await db.prepare('ALTER TABLE exam_configs ADD COLUMN IF NOT EXISTS push_notification_config TEXT').run();
    }

    let body: any = {};
    try {
      body = await context.request.json();
    } catch {
      body = {};
    }

    const mode = String(body?.mode || 'cron').trim().toLowerCase();

    // --- MODE: CRON (Scheduled daily reminders across all enabled exams) ---
    if (mode === 'cron') {
      const providedCronSecret = String(context.request.headers.get('X-Push-Cron-Secret') || '').trim();
      const expectedCronSecret = String(context.env?.PUSH_CRON_SECRET || '').trim();

      let authorized = false;
      if (expectedCronSecret && providedCronSecret && timingSafeEqualString(providedCronSecret, expectedCronSecret)) {
        authorized = true;
      } else {
        const authHeader = context.request.headers.get('Authorization') || '';
        if (authHeader.startsWith('Bearer ')) {
          const secret = await getDynamicSecret(db, context.env?.JWT_SECRET);
          const user = await verifyAuthSession(authHeader.slice(7).trim(), secret, db);
          if (user && checkIsAdmin(user)) {
            authorized = true;
          }
        }
      }

      if (!authorized) {
        return jsonResponse({ error: 'Unauthorized cron trigger.' }, 401);
      }

      const nowDate = body?.nowIso && !Number.isNaN(new Date(body.nowIso).getTime())
        ? new Date(body.nowIso)
        : new Date();
      const windowMinutes = Math.max(0, Math.min(60, Number(body?.windowMinutes ?? 14) || 14));
      const vnNow = getVietnamTimeParts(nowDate);

      const examsRes = await db
        .prepare(
          `SELECT id, name, creator_id, chedodethi, contest_status, target_lop, lop, target_donvi, donvi,
                  time_limit, tg_bd, tg_kt, access_control, push_notification_config, created_at
           FROM exam_configs
           WHERE push_notification_config IS NOT NULL AND TRIM(push_notification_config) != ''`
        )
        .all();

      const dispatched: any[] = [];
      let checkedExams = 0;
      let totalSent = 0;

      for (const exam of examsRes?.results || []) {
        checkedExams += 1;
        const dueSlots = resolveExamPushDueSlots(exam.push_notification_config, exam, nowDate, windowMinutes);
        for (const slot of dueSlots) {
          const result = await dispatchExamPushNotification({
            db,
            env: context.env,
            exam,
            mode: 'reminder',
            slotKey: slot.slotKey,
            nowIso: nowDate.toISOString()
          });
          if (!result.skipped) {
            totalSent += result.sent || 0;
            dispatched.push({ examId: exam.id, examName: exam.name, ...result });
          }
        }
      }

      return jsonResponse({
        data: {
          vietnamTime: vnNow.localIsoMinute,
          checkedExams,
          dispatchedCount: dispatched.length,
          totalSent,
          dispatched
        },
        error: null
      });
    }

    // --- MODE: UPDATE_CONFIG / ON_CREATE / MANUAL_NOW / TEST_SELF (Authenticated Teacher owner or Admin) ---
    if (mode !== 'update_config' && mode !== 'on_create' && mode !== 'manual_now' && mode !== 'test_self') {
      return jsonResponse({ error: 'Chế độ gửi thông báo đề thi không hợp lệ.' }, 400);
    }

    const authHeader = context.request.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) return jsonResponse({ error: 'Unauthorized' }, 401);
    const secret = await getDynamicSecret(db, context.env?.JWT_SECRET);
    const user = await verifyAuthSession(authHeader.slice(7).trim(), secret, db);
    if (!user || !user.id) return jsonResponse({ error: 'Phiên đăng nhập không hợp lệ.' }, 401);
    if (!checkIsTeacherOrAdmin(user)) {
      return jsonResponse({ error: 'Chỉ Giáo viên hoặc Quản trị viên mới được thao tác thông báo đề thi.' }, 403);
    }

    const examId = String(body?.examId || '').trim();
    if (!examId) return jsonResponse({ error: 'Thiếu mã đề thi (examId).' }, 400);

    const exam = await db
      .prepare(
        `SELECT id, name, creator_id, chedodethi, contest_status, target_lop, lop, target_donvi, donvi,
                time_limit, tg_bd, tg_kt, access_control, push_notification_config, created_at, updated_at
         FROM exam_configs
         WHERE id = ?`
      )
      .bind(examId)
      .first();

    if (!exam) return jsonResponse({ error: 'Không tìm thấy đề thi.' }, 404);
    const isAdmin = checkIsAdmin(user);
    if (!canManageExamConfig(user, exam.creator_id, isAdmin)) {
      return jsonResponse({ error: 'Bạn không có quyền quản lý thông báo cho đề thi của người khác.' }, 403);
    }

    if (mode === 'update_config') {
      const rawPushCfg = body?.pushNotificationConfig ?? body?.push_notification_config;
      if (rawPushCfg === undefined) {
        return jsonResponse({ error: 'Thiếu dữ liệu cấu hình thông báo (pushNotificationConfig).' }, 400);
      }
      let validatedConfig;
      try {
        validatedConfig = normalizeExamPushConfig(rawPushCfg, { strict: true });
      } catch (validationErr: any) {
        return jsonResponse({ error: validationErr?.message || 'Cấu hình thông báo không hợp lệ.' }, 400);
      }
      const nextUpdatedAt = new Date().toISOString() + '#' + crypto.randomUUID();
      await db
        .prepare('UPDATE exam_configs SET push_notification_config = ?, updated_at = ? WHERE id = ?')
        .bind(JSON.stringify(validatedConfig), nextUpdatedAt, examId)
        .run();

      return jsonResponse({
        data: {
          examId,
          pushNotificationConfig: validatedConfig,
          updated_at: nextUpdatedAt
        },
        error: null
      });
    }

    const config = normalizeExamPushConfig(exam.push_notification_config, { strict: false });
    if (mode !== 'test_self' && !config.enabled) {
      return jsonResponse({ error: 'Đề thi này chưa bật chế độ gửi thông báo đẩy.' }, 400);
    }
    if (mode === 'on_create' && !config.sendOnCreate) {
      return jsonResponse({
        data: { skipped: true, reason: 'SEND_ON_CREATE_DISABLED', sent: 0, targetDevices: 0 },
        error: null
      });
    }

    const nowIso = new Date().toISOString();
    // on_create is idempotent per exam; manual_now deduplicates per minute to prevent accidental double-clicks.
    const vn = getVietnamTimeParts(new Date(nowIso));
    const slotKey =
      mode === 'on_create'
        ? 'on_create'
        : mode === 'test_self'
          ? `test_self:${vn.localIsoMinute}`
          : `manual:${vn.localIsoMinute}`;

    const result: any = await dispatchExamPushNotification({
      db,
      env: context.env,
      exam,
      mode,
      slotKey,
      nowIso,
      sender: {
        id: String(user.user_id || user.id),
        name: String(user.full_name || user.username || 'Giáo viên'),
        role: isAdmin ? 'admin' : 'teacher'
      }
    });

    if (result?.channelUnavailable) {
      return jsonResponse(
        {
          error: result.error || 'Chưa cấu hình khóa gửi thông báo đẩy (VAPID / FCM) trên máy chủ.',
          reasonCode: result.reason,
          vapidConfigured: false,
          fcmConfigured: Boolean(result.fcmConfigured)
        },
        503
      );
    }

    return jsonResponse({ data: result, error: null });
  } catch (err: any) {
    console.error('[ExamPush] POST error:', err);
    return jsonResponse({ error: err?.message || 'Không thể xử lý gửi thông báo đề thi.' }, 500);
  }
};

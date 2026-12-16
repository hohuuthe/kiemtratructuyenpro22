import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXAM_PUSH_PRESET_TIMES,
  createDefaultExamPushConfig,
  normalizeExamPushConfig,
  normalizeDailyTimeSlot,
  resolveExamPushDueSlots,
  renderExamPushMessage,
  getVietnamTimeParts
} from '../src/exam-push-config.js';
import { normalizeExamConfigInput, ExamConfigInputError } from '../src/exam-config-contract.ts';
import { createEmptyExamDraft, mapStoredExamToDraft } from '../src/exam-editor-safety.js';
import { redactExamForPublic } from '../functions/api/exam/security.ts';
import { dispatchExamPushNotification, onRequestGet, onRequestPost } from '../functions/api/exam-push-reminders.ts';
import { signAuthSession } from '../functions/api/exam/utils.ts';

function createMockPushDb(seed: {
  exams?: any[];
  users?: any[];
  subscriptions?: any[];
  results?: any[];
} = {}) {
  const exams = [...(seed.exams || [])];
  const users = [...(seed.users || [])];
  const subscriptions = [...(seed.subscriptions || [])];
  const results = [...(seed.results || [])];
  const notifications: any[] = [];
  const reminderLogs: any[] = [];

  const db = {
    connectionUrl: 'mock://exam-push-' + Math.random().toString(36).slice(2),
    _tables: { exams, users, subscriptions, results, notifications, reminderLogs },
    prepare(sql: string) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      let boundParams: any[] = [];
      const stmt = {
        bind(...params: any[]) {
          boundParams = params;
          return stmt;
        },
        async first() {
          if (normalized.includes('information_schema.columns')) {
            return { ok: 1 };
          }
          if (normalized.includes('information_schema.tables')) {
            return { cnt: 3 };
          }
          if (normalized.includes('FROM accounts')) {
            return users.find((u) => String(u.id) === String(boundParams[0])) || null;
          }
          if (normalized.startsWith('SELECT id, name, creator_id') && normalized.includes('FROM exam_configs WHERE id = ?')) {
            return exams.find((e) => String(e.id) === String(boundParams[0])) || null;
          }
          if (normalized.startsWith('SELECT full_name, username, donvi') && normalized.includes('FROM users WHERE id = ?')) {
            return users.find((u) => String(u.id) === String(boundParams[0])) || null;
          }
          if (normalized.includes('FROM users') && normalized.includes('WHERE id = ?')) {
            return users.find((u) => String(u.id) === String(boundParams[0])) || null;
          }
          return null;
        },
        async all() {
          if (normalized.startsWith('SELECT push_notification_config FROM exam_configs')) {
            return { results: [] };
          }
          if (normalized.includes('FROM exam_configs') && normalized.includes('push_notification_config IS NOT NULL')) {
            return { results: exams.filter((e) => e.push_notification_config) };
          }
          if (normalized.includes('FROM push_subscriptions') && normalized.includes('WHERE user_id = ? OR account_id = ?')) {
            const uid = String(boundParams[0] || '');
            const aid = String(boundParams[1] || uid);
            return {
              results: subscriptions.filter(
                (s) => String(s.user_id || '') === uid || String(s.account_id || '') === aid
              )
            };
          }
          if (normalized.includes('FROM push_subscriptions ps') && normalized.includes('LEFT JOIN users u')) {
            const joined = subscriptions
              .filter((s) => {
                const rawRole = String(s.role ?? 'student').trim().toLowerCase() || 'student';
                return rawRole === 'student' || rawRole === 'user';
              })
              .map((s) => {
                const u = users.find((usr) => String(usr.id) === String(s.user_id)) || {};
                return {
                  user_id: s.user_id,
                  account_id: s.account_id,
                  sub_role: s.role,
                  sub_lop: s.lop,
                  sub_donvi: s.donvi,
                  endpoint: s.endpoint,
                  subscription_json: s.subscription_json,
                  live_lop: u.lop ?? null,
                  live_donvi: u.donvi ?? null,
                  live_audience: u.target_audience ?? null
                };
              });
            return { results: joined };
          }
          if (normalized.includes('FROM push_subscriptions') && normalized.includes("WHERE role = 'student'")) {
            return { results: subscriptions.filter((s) => s.role === 'student') };
          }
          if (normalized.includes('FROM results') && normalized.includes('WHERE exam_id = ?')) {
            const examId = String(boundParams[0]);
            const rows = results.filter(
              (r) =>
                String(r.exam_id) === examId &&
                r.user_id &&
                !['IN_PROGRESS', 'ABANDONED'].includes(String(r.grading_status || 'FINAL'))
            );
            return { results: rows.map((r) => ({ user_id: r.user_id })) };
          }
          if (normalized.includes('FROM teacher_classes')) {
            return { results: [] };
          }
          if (normalized.includes('FROM push_exam_reminder_logs')) {
            const examId = String(boundParams[0]);
            return { results: reminderLogs.filter((l) => String(l.exam_id) === examId) };
          }
          return { results: [] };
        },
        async run() {
          if (normalized.startsWith('INSERT INTO push_exam_reminder_logs')) {
            const [id, exam_id, slot_key, mode, created_at] = boundParams;
            const exists = reminderLogs.some((l) => l.exam_id === exam_id && l.slot_key === slot_key);
            if (exists) {
              return { meta: { changes: 0 }, changes: 0 };
            }
            reminderLogs.push({
              id,
              exam_id,
              slot_key,
              mode,
              notification_id: '',
              target_devices: 0,
              sent_count: 0,
              failed_count: 0,
              skipped_completed_count: 0,
              created_at
            });
            return { meta: { changes: 1 }, changes: 1 };
          }
          if (normalized.startsWith('INSERT INTO push_notifications')) {
            const [
              id, title, body, url, tag, sender_id, sender_name, sender_role,
              target_type, target_value, created_at
            ] = boundParams;
            notifications.push({
              id, title, body, url, tag, sender_id, sender_name, sender_role,
              target_type, target_value, sent_count: 0, failed_count: 0, expired_count: 0, created_at
            });
            return { meta: { changes: 1 } };
          }
          if (normalized.startsWith('UPDATE exam_configs SET push_notification_config')) {
            const [push_notification_config, updated_at, id] = boundParams;
            const rec = exams.find((e) => String(e.id) === String(id));
            if (rec) {
              rec.push_notification_config = push_notification_config;
              rec.updated_at = updated_at;
            }
            return { meta: { changes: rec ? 1 : 0 }, changes: rec ? 1 : 0 };
          }
          if (normalized.startsWith('UPDATE push_notifications')) {
            const [sent, failed, expired, id] = boundParams;
            const rec = notifications.find((n) => n.id === id);
            if (rec) {
              rec.sent_count = sent;
              rec.failed_count = failed;
              rec.expired_count = expired;
            }
            return { meta: { changes: rec ? 1 : 0 } };
          }
          if (normalized.startsWith('UPDATE push_exam_reminder_logs')) {
            if (normalized.includes('SET notification_id = ?')) {
              const [notification_id, target_devices, sent_count, failed_count, skipped_completed_count, id] = boundParams;
              const rec = reminderLogs.find((l) => l.id === id);
              if (rec) {
                Object.assign(rec, { notification_id, target_devices, sent_count, failed_count, skipped_completed_count });
              }
            } else {
              const [skipped_completed_count, id] = boundParams;
              const rec = reminderLogs.find((l) => l.id === id);
              if (rec) rec.skipped_completed_count = skipped_completed_count;
            }
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
      };
      return stmt;
    }
  };
  return db;
}

test('default exam push presets include all 8 requested daily times and normalize flexibly', () => {
  assert.deepEqual(EXAM_PUSH_PRESET_TIMES, [
    '06:30', '08:40', '11:30', '12:30', '14:40', '17:30', '19:00', '20:00'
  ]);
  assert.equal(normalizeDailyTimeSlot('6h30'), '06:30');
  assert.equal(normalizeDailyTimeSlot('8:40'), '08:40');
  assert.equal(normalizeDailyTimeSlot('25:00'), null);

  const cfg = normalizeExamPushConfig({
    enabled: true,
    sendOnCreate: true,
    onlyUncompleted: true,
    repeatDailyUntilCompleted: true,
    dailyTimes: ['20:00', '6:30', '14h40', '06:30'],
    daysOfWeek: [5, 1, 3],
    urgency: 'high',
    maxReminderDays: 7,
    endDate: '2026-12-31',
    customTitle: 'Nhắc {ten_de}',
    customBody: 'Hạn {han_nop}'
  }, { strict: true });

  assert.equal(cfg.enabled, true);
  assert.deepEqual(cfg.dailyTimes, ['06:30', '14:40', '20:00']);
  assert.deepEqual(cfg.daysOfWeek, [1, 3, 5]);
  assert.equal(cfg.maxReminderDays, 7);
});

test('normalizeExamConfigInput validates and persists push_notification_config, rejecting invalid times', () => {
  const basePayload = {
    name: 'Đề kiểm tra Toán 12',
    selected_lessons: ['Chương 1'],
    count_41: 10,
    push_notification_config: {
      enabled: true,
      sendOnCreate: true,
      onlyUncompleted: true,
      repeatDailyUntilCompleted: true,
      dailyTimes: ['06:30', '08:40', '14:40', '20:00']
    }
  };
  const normalized = normalizeExamConfigInput(basePayload);
  const parsedPush = JSON.parse(normalized.push_notification_config);
  assert.equal(parsedPush.enabled, true);
  assert.deepEqual(parsedPush.dailyTimes, ['06:30', '08:40', '14:40', '20:00']);

  assert.throws(
    () =>
      normalizeExamConfigInput({
        ...basePayload,
        push_notification_config: { enabled: true, dailyTimes: ['99:99'] }
      }),
    ExamConfigInputError
  );
});

test('Vietnam UTC+7 schedule matching triggers due slots and respects deadline, weekday & endDate', () => {
  const cfg = {
    ...createDefaultExamPushConfig(),
    enabled: true,
    dailyTimes: ['06:30', '08:40', '14:40', '20:00'],
    daysOfWeek: [1, 2, 3, 4, 5],
    stopAfterExamEnd: true,
    endDate: '2026-05-20'
  };

  // 2026-05-18 is Monday. 14:45 VN = 07:45 UTC
  const vn1445 = new Date('2026-05-18T07:45:00.000Z');
  const vnParts = getVietnamTimeParts(vn1445);
  assert.equal(vnParts.timeStr, '14:45');
  assert.equal(vnParts.dayOfWeek, 1);

  const due = resolveExamPushDueSlots(cfg, { tg_kt: '2026-05-19T23:59' }, vn1445, 14);
  assert.equal(due.length, 1);
  assert.equal(due[0].slotKey, '2026-05-18 14:40');

  // After exam tg_kt -> stops sending
  const afterExamEnd = resolveExamPushDueSlots(cfg, { tg_kt: '2026-05-18T14:00' }, vn1445, 14);
  assert.equal(afterExamEnd.length, 0);

  // Sunday (dayOfWeek 0) excluded when weekdays only
  const sunday1445 = new Date('2026-05-17T07:45:00.000Z');
  assert.equal(resolveExamPushDueSlots(cfg, {}, sunday1445, 14).length, 0);

  // Past endDate -> stops sending
  const pastEndDate = new Date('2026-05-21T07:45:00.000Z');
  assert.equal(resolveExamPushDueSlots(cfg, {}, pastEndDate, 14).length, 0);
});

test('renderExamPushMessage substitutes placeholders cleanly for on_create and reminder modes', () => {
  const exam = {
    name: 'Kiểm tra Giữa kỳ 1',
    time_limit: 45,
    tg_kt: '2026-10-20T21:00',
    target_lop: '12A1, 12A2'
  };
  const createdMsg = renderExamPushMessage({ enabled: true }, exam, 'on_create');
  assert.match(createdMsg.title, /Đề thi mới/);
  assert.match(createdMsg.body, /45 phút/);
  assert.match(createdMsg.body, /21:00 ngày 20\/10\/2026/);

  const customMsg = renderExamPushMessage(
    {
      enabled: true,
      customTitle: 'Lớp {lop}: Làm ngay {ten_de}',
      customBody: 'Thời gian {thoi_gian_lam_bai}p - Hạn {han_nop}'
    },
    exam,
    'reminder'
  );
  assert.equal(customMsg.title, 'Lớp 12A1, 12A2: Làm ngay Kiểm tra Giữa kỳ 1');
  assert.equal(customMsg.body, 'Thời gian 45p - Hạn 21:00 ngày 20/10/2026');
});

test('dispatchExamPushNotification excludes completed students, respects class scope, and is idempotent per slot', async () => {
  const validWebSub = JSON.stringify({
    endpoint: 'https://fcm.googleapis.com/fcm/send/example-web-endpoint-123456',
    keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) }
  });
  const validFcmToken = 'fcm_token_valid_example_' + 'x'.repeat(110);
  const db = createMockPushDb({
    users: [{ id: 't1', full_name: 'Thầy An', donvi: 'THPT A', role: 'teacher' }],
    exams: [
      {
        id: 'exam-1',
        name: 'Đề Ôn tập Chương 2',
        creator_id: 't1',
        chedodethi: 'Đề cho đơn vị',
        target_donvi: 'THPT A',
        target_lop: '12A1, 12A2',
        time_limit: 30,
        push_notification_config: JSON.stringify({
          enabled: true,
          sendOnCreate: true,
          onlyUncompleted: true,
          repeatDailyUntilCompleted: true,
          dailyTimes: ['06:30', '19:00']
        })
      }
    ],
    subscriptions: [
      // Student s1 (12A1, NOT completed) -> Web Push
      { user_id: 's1', account_id: 's1', role: 'student', donvi: 'THPT A', lop: '12A1', endpoint: 'https://fcm.googleapis.com/fcm/send/example-web-endpoint-123456', subscription_json: validWebSub },
      // Student s2 (12A2, NOT completed) -> Android FCM
      { user_id: 's2', account_id: 's2', role: 'student', donvi: 'THPT A', lop: '12A2', endpoint: 'fcm://' + validFcmToken, subscription_json: JSON.stringify({ type: 'fcm', token: validFcmToken }) },
      // Student s3 (12A1, ALREADY completed) -> MUST be skipped!
      { user_id: 's3', account_id: 's3', role: 'student', donvi: 'THPT A', lop: '12A1', endpoint: 'https://fcm.googleapis.com/fcm/send/completed-student-999999', subscription_json: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/completed-student-999999', keys: { p256dh: 'C'.repeat(87), auth: 'D'.repeat(22) } }) },
      // Student s4 (12A3, wrong class) -> MUST NOT receive!
      { user_id: 's4', account_id: 's4', role: 'student', donvi: 'THPT A', lop: '12A3', endpoint: 'https://fcm.googleapis.com/fcm/send/other-class-888888', subscription_json: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/other-class-888888', keys: { p256dh: 'E'.repeat(87), auth: 'F'.repeat(22) } }) }
    ],
    results: [
      { exam_id: 'exam-1', user_id: 's3', grading_status: 'FINAL' },
      { exam_id: 'exam-1', user_id: 's1', grading_status: 'ABANDONED' } // abandoned != completed
    ]
  });

  let webSentCount = 0;
  let fcmSentCount = 0;
  const env = {
    VAPID_PUBLIC_KEY: 'test_pub',
    VAPID_PRIVATE_KEY: 'test_priv',
    VAPID_SUBJECT: 'mailto:test@example.com',
    FIREBASE_SERVICE_ACCOUNT_JSON: '{"project_id":"demo"}'
  };

  const firstRun = await dispatchExamPushNotification({
    db,
    env,
    exam: db._tables.exams[0],
    mode: 'reminder',
    slotKey: '2026-05-18 19:00',
    sendWebBatchFn: async (subs) => {
      webSentCount += subs.length;
      return { sent: subs.length, failed: 0, expiredEndpoints: [], results: [] };
    },
    sendFcmBatchFn: async (tokens) => {
      fcmSentCount += tokens.length;
      return { sent: tokens.length, failed: 0, expiredEndpoints: [], results: [] };
    }
  });

  assert.equal(firstRun.skipped, false);
  assert.equal(firstRun.targetDevices, 2);
  assert.equal(firstRun.sent, 2);
  assert.equal(firstRun.skippedCompletedCount, 1);
  assert.equal(webSentCount, 1);
  assert.equal(fcmSentCount, 1);
  assert.equal(db._tables.notifications.length, 1);
  assert.equal(db._tables.notifications[0].target_type, 'lop_list');
  assert.equal(db._tables.notifications[0].target_value, '12A1, 12A2');

  // Second run for identical slotKey MUST be deduplicated (idempotent)
  const secondRun = await dispatchExamPushNotification({
    db,
    env,
    exam: db._tables.exams[0],
    mode: 'reminder',
    slotKey: '2026-05-18 19:00',
    sendWebBatchFn: async () => {
      throw new Error('Should never send duplicate web push');
    },
    sendFcmBatchFn: async () => {
      throw new Error('Should never send duplicate fcm push');
    }
  });
  assert.equal(secondRun.skipped, true);
  assert.equal(secondRun.duplicate, true);
  assert.equal(secondRun.sent, 0);
});

test('POST /api/exam-push-reminders enforces cron secret auth and teacher ownership RBAC', async () => {
  const jwtSecret = 'test-secret-key-for-exam-push-123456';
  const db = createMockPushDb({
    users: [
      { id: 'teacher-a', role: 'teacher', full_name: 'Thầy A', username: 'thaya', status: 'Đang hoạt động', is_active: 1, active: true }
    ],
    exams: [
      {
        id: 'exam-owner-1',
        name: 'Đề của Thầy A',
        creator_id: 'teacher-a',
        chedodethi: 'Đề công khai',
        push_notification_config: JSON.stringify({ enabled: true, sendOnCreate: true })
      }
    ]
  });

  // 1. Unauthenticated cron call -> 401
  const unauthCron = await onRequestPost({
    request: new Request('https://testpro.id.vn/api/exam-push-reminders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'cron' })
    }),
    env: { DB: db, PUSH_CRON_SECRET: 'super-secret-cron', JWT_SECRET: jwtSecret }
  } as any);
  assert.equal(unauthCron.status, 401);

  // 2. Valid cron secret -> 200
  const okCron = await onRequestPost({
    request: new Request('https://testpro.id.vn/api/exam-push-reminders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Push-Cron-Secret': 'super-secret-cron'
      },
      body: JSON.stringify({ mode: 'cron', nowIso: '2026-05-18T12:05:00.000Z' })
    }),
    env: { DB: db, PUSH_CRON_SECRET: 'super-secret-cron', JWT_SECRET: jwtSecret }
  } as any);
  assert.equal(okCron.status, 200);

  // 3. Another teacher trying to trigger manual_now on teacher-a's exam -> 403
  const teacherB = {
    id: 'teacher-b',
    user_id: 'teacher-b',
    role: 'teacher',
    target_audience: 'Giáo viên',
    full_name: 'Cô B',
    username: 'cob',
    password: 'hashed-password-b',
    is_active: 1,
    profile_active: 1,
    expiry_date: '',
    profile_expiry_date: ''
  };
  db._tables.users.push(teacherB);
  const otherTeacherToken = await signAuthSession(
    teacherB,
    { id: 'teacher-b', user_id: 'teacher-b', role: 'teacher', full_name: 'Cô B', username: 'cob' },
    jwtSecret,
    db.connectionUrl
  );
  const forbiddenRes = await onRequestPost({
    request: new Request('https://testpro.id.vn/api/exam-push-reminders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + otherTeacherToken
      },
      body: JSON.stringify({ mode: 'manual_now', examId: 'exam-owner-1' })
    }),
    env: { DB: db, JWT_SECRET: jwtSecret }
  } as any);
  assert.equal(forbiddenRes.status, 403);
});

test('mapStoredExamToDraft restores pushNotificationConfig and redactExamForPublic strips it for students', () => {
  const empty = createEmptyExamDraft();
  assert.equal(empty.pushNotificationConfig.enabled, false);
  assert.deepEqual(empty.pushNotificationConfig.dailyTimes, EXAM_PUSH_PRESET_TIMES);

  const stored = {
    id: 'exam-xyz',
    name: 'Đề kiểm tra',
    creator_id: 't1',
    push_notification_config: JSON.stringify({
      enabled: true,
      sendOnCreate: false,
      dailyTimes: ['06:30', '19:00'],
      customTitle: 'Tiêu đề riêng'
    })
  };
  const draft = mapStoredExamToDraft(stored);
  assert.equal(draft.pushNotificationConfig.enabled, true);
  assert.equal(draft.pushNotificationConfig.sendOnCreate, false);
  assert.deepEqual(draft.pushNotificationConfig.dailyTimes, ['06:30', '19:00']);
  assert.equal(draft.pushNotificationConfig.customTitle, 'Tiêu đề riêng');

  const publicView = redactExamForPublic(stored);
  assert.equal('push_notification_config' in publicView, false);
});

test('dispatchExamPushNotification chunks >40 Web Push & FCM targets into batches of 25 and uses live users profile fallback', async () => {
  const users: any[] = [{ id: 't1', full_name: 'Thầy An', donvi: 'THPT A', role: 'teacher' }];
  const subscriptions: any[] = [];

  for (let i = 0; i < 65; i++) {
    const uidWeb = `web-u-${i}`;
    users.push({ id: uidWeb, role: 'student', target_audience: 'Học sinh', donvi: 'THPT A', lop: '12A1' });
    // Intentionally leave sub.lop / sub.donvi empty on half to prove live users fallback works
    subscriptions.push({
      user_id: uidWeb,
      account_id: uidWeb,
      role: i % 2 === 0 ? 'student' : '',
      donvi: i % 2 === 0 ? 'THPT A' : '',
      lop: i % 2 === 0 ? '12A1' : '',
      endpoint: `https://fcm.googleapis.com/fcm/send/web-${i}-endpoint`,
      subscription_json: JSON.stringify({
        endpoint: `https://fcm.googleapis.com/fcm/send/web-${i}-endpoint`,
        keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) }
      })
    });

    const uidFcm = `fcm-u-${i}`;
    users.push({ id: uidFcm, role: 'student', target_audience: 'Học sinh', donvi: 'THPT A', lop: '12A1' });
    const tok = `fcm_token_${i}_` + 'z'.repeat(100);
    subscriptions.push({
      user_id: uidFcm,
      account_id: uidFcm,
      role: 'user',
      donvi: '',
      lop: '',
      endpoint: 'fcm://' + tok,
      subscription_json: JSON.stringify({ type: 'fcm', token: tok })
    });
  }

  const db = createMockPushDb({
    users,
    exams: [
      {
        id: 'exam-batch-1',
        name: 'Đề Ôn tập Lớn',
        creator_id: 't1',
        chedodethi: 'Đề cho đơn vị',
        target_donvi: 'THPT A',
        target_lop: '12A1',
        push_notification_config: JSON.stringify({ enabled: true, onlyUncompleted: true })
      }
    ],
    subscriptions
  });

  const webBatchSizes: number[] = [];
  const fcmBatchSizes: number[] = [];
  const res = await dispatchExamPushNotification({
    db,
    env: {
      VAPID_PUBLIC_KEY: 'pub',
      VAPID_PRIVATE_KEY: 'priv',
      FIREBASE_SERVICE_ACCOUNT_JSON: '{"project_id":"demo"}'
    },
    exam: db._tables.exams[0],
    mode: 'manual_now',
    slotKey: 'manual:test-batch-1',
    sendWebBatchFn: async (subs) => {
      webBatchSizes.push(subs.length);
      return { sent: subs.length, failed: 0, expiredEndpoints: [], results: [] };
    },
    sendFcmBatchFn: async (tokens) => {
      fcmBatchSizes.push(tokens.length);
      return { sent: tokens.length, failed: 0, expiredEndpoints: [], results: [] };
    }
  });

  assert.deepEqual(webBatchSizes, [25, 25, 15]);
  assert.deepEqual(fcmBatchSizes, [25, 25, 15]);
  assert.equal(res.targetDevices, 130);
  assert.equal(res.sent, 130);
  assert.equal(res.webSent, 65);
  assert.equal(res.androidFcmSent, 65);
});

test('POST /api/exam-push-reminders supports test_self mode and fails fast with 503 when push channels are unconfigured', async () => {
  const jwtSecret = 'test-secret-key-for-exam-push-503-self';
  const teacherA = {
    id: 'teacher-a',
    user_id: 'teacher-a',
    role: 'teacher',
    target_audience: 'Giáo viên',
    full_name: 'Thầy A',
    username: 'thaya',
    donvi: 'THPT A',
    password: 'hashed-password-a',
    is_active: 1,
    profile_active: 1,
    expiry_date: '',
    profile_expiry_date: ''
  };
  const db = createMockPushDb({
    users: [teacherA],
    exams: [
      {
        id: 'exam-self-1',
        name: 'Đề Kiểm tra Chuyên đề',
        creator_id: 'teacher-a',
        chedodethi: 'Đề công khai',
        push_notification_config: JSON.stringify({ enabled: true, sendOnCreate: true })
      }
    ],
    subscriptions: [
      {
        user_id: 'teacher-a',
        account_id: 'teacher-a',
        role: 'teacher',
        endpoint: 'https://fcm.googleapis.com/fcm/send/teacher-self-ep',
        subscription_json: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/teacher-self-ep',
          keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) }
        })
      }
    ]
  });

  const teacherToken = await signAuthSession(
    teacherA,
    { id: 'teacher-a', user_id: 'teacher-a', role: 'teacher', full_name: 'Thầy A', username: 'thaya' },
    jwtSecret,
    db.connectionUrl
  );

  // When neither VAPID nor FCM is configured, manual_now / on_create / test_self fail fast with 503
  for (const mode of ['manual_now', 'on_create', 'test_self'] as const) {
    const res503 = await onRequestPost({
      request: new Request('https://testpro.id.vn/api/exam-push-reminders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + teacherToken
        },
        body: JSON.stringify({ mode, examId: 'exam-self-1' })
      }),
      env: { DB: db, JWT_SECRET: jwtSecret }
    } as any);
    assert.equal(res503.status, 503, `Expected 503 for mode ${mode} when channels unconfigured`);
  }

  // Direct test_self dispatch targets sender's own subscriptions as target_type='self' even if enabled=false
  db._tables.exams[0].push_notification_config = JSON.stringify({ enabled: false });
  let selfWebDelivered = 0;
  const selfRes = await dispatchExamPushNotification({
    db,
    env: { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' },
    exam: db._tables.exams[0],
    mode: 'test_self',
    slotKey: 'test_self:teacher-a:1',
    sender: { id: 'teacher-a', name: 'Thầy A', role: 'teacher' },
    sendWebBatchFn: async (subs) => {
      selfWebDelivered += subs.length;
      return { sent: subs.length, failed: 0, expiredEndpoints: [], results: [] };
    },
    sendFcmBatchFn: async () => ({ sent: 0, failed: 0, expiredEndpoints: [], results: [] })
  });

  assert.equal(selfRes.skipped, false);
  assert.equal(selfRes.targetDevices, 1);
  assert.equal(selfRes.sent, 1);
  assert.equal(selfWebDelivered, 1);
  assert.equal(db._tables.notifications.length, 1);
  assert.equal(db._tables.notifications[0].target_type, 'self');
  assert.equal(db._tables.notifications[0].target_value, 'teacher-a');
});

test('GET and POST update_config on /api/exam-push-reminders enforce RBAC, validate strictly, and persist only push_notification_config', async () => {
  const jwtSecret = 'test-secret-key-for-exam-push-update-cfg';
  const teacherA = {
    id: 'teacher-a',
    user_id: 'teacher-a',
    role: 'teacher',
    target_audience: 'Giáo viên',
    full_name: 'Thầy A',
    username: 'thaya',
    donvi: 'THPT A',
    password: 'hashed-password-a',
    is_active: 1,
    profile_active: 1,
    expiry_date: '',
    profile_expiry_date: ''
  };
  const teacherB = {
    id: 'teacher-b',
    user_id: 'teacher-b',
    role: 'teacher',
    target_audience: 'Giáo viên',
    full_name: 'Cô B',
    username: 'cob',
    donvi: 'THPT A',
    password: 'hashed-password-b',
    is_active: 1,
    profile_active: 1,
    expiry_date: '',
    profile_expiry_date: ''
  };
  const db = createMockPushDb({
    users: [teacherA, teacherB],
    exams: [
      {
        id: 'exam-cfg-1',
        name: 'Đề Kiểm tra Học kỳ',
        creator_id: 'teacher-a',
        chedodethi: 'Đề cho đơn vị',
        target_donvi: 'THPT A',
        target_lop: '12A1',
        time_limit: 45,
        count_41: 20,
        push_notification_config: JSON.stringify({ enabled: false, dailyTimes: ['06:30'] }),
        updated_at: '2026-05-10T00:00:00.000Z#init'
      }
    ],
    results: [
      { exam_id: 'exam-cfg-1', user_id: 's1', grading_status: 'FINAL' }
    ]
  });

  const tokenA = await signAuthSession(
    teacherA,
    { id: 'teacher-a', user_id: 'teacher-a', role: 'teacher', full_name: 'Thầy A', username: 'thaya' },
    jwtSecret,
    db.connectionUrl
  );
  const tokenB = await signAuthSession(
    teacherB,
    { id: 'teacher-b', user_id: 'teacher-b', role: 'teacher', full_name: 'Cô B', username: 'cob' },
    jwtSecret,
    db.connectionUrl
  );

  // 1. Another teacher cannot read or update push config for teacher-a's exam
  const forbiddenGet = await onRequestGet({
    request: new Request('https://testpro.id.vn/api/exam-push-reminders?examId=exam-cfg-1', {
      headers: { Authorization: 'Bearer ' + tokenB }
    }),
    env: { DB: db, JWT_SECRET: jwtSecret }
  } as any);
  assert.equal(forbiddenGet.status, 403);

  const forbiddenUpdate = await onRequestPost({
    request: new Request('https://testpro.id.vn/api/exam-push-reminders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenB },
      body: JSON.stringify({ mode: 'update_config', examId: 'exam-cfg-1', pushNotificationConfig: { enabled: true } })
    }),
    env: { DB: db, JWT_SECRET: jwtSecret }
  } as any);
  assert.equal(forbiddenUpdate.status, 403);

  // 2. Invalid dailyTimes is rejected with 400
  const invalidUpdate = await onRequestPost({
    request: new Request('https://testpro.id.vn/api/exam-push-reminders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenA },
      body: JSON.stringify({
        mode: 'update_config',
        examId: 'exam-cfg-1',
        pushNotificationConfig: { enabled: true, dailyTimes: ['99:99'] }
      })
    }),
    env: { DB: db, JWT_SECRET: jwtSecret }
  } as any);
  assert.equal(invalidUpdate.status, 400);

  // 3. Valid update persists push_notification_config without mutating exam counts/metadata
  const validUpdate = await onRequestPost({
    request: new Request('https://testpro.id.vn/api/exam-push-reminders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenA },
      body: JSON.stringify({
        mode: 'update_config',
        examId: 'exam-cfg-1',
        pushNotificationConfig: {
          enabled: true,
          dailyTimes: ['06:30', '19:00'],
          customTitle: 'Nhắc nhẹ: {ten_de}'
        }
      })
    }),
    env: { DB: db, JWT_SECRET: jwtSecret }
  } as any);
  assert.equal(validUpdate.status, 200);
  const updateJson: any = await validUpdate.json();
  assert.equal(updateJson.data.pushNotificationConfig.enabled, true);
  assert.deepEqual(updateJson.data.pushNotificationConfig.dailyTimes, ['06:30', '19:00']);
  assert.equal(db._tables.exams[0].count_41, 20);

  // 4. Owner GET returns latest pushNotificationConfig and completedStudentsCount
  const ownerGet = await onRequestGet({
    request: new Request('https://testpro.id.vn/api/exam-push-reminders?examId=exam-cfg-1', {
      headers: { Authorization: 'Bearer ' + tokenA }
    }),
    env: { DB: db, JWT_SECRET: jwtSecret }
  } as any);
  assert.equal(ownerGet.status, 200);
  const getJson: any = await ownerGet.json();
  assert.equal(getJson.data.examName, 'Đề Kiểm tra Học kỳ');
  assert.equal(getJson.data.completedStudentsCount, 1);
  assert.equal(getJson.data.pushNotificationConfig.enabled, true);
  assert.equal(getJson.data.pushNotificationConfig.customTitle, 'Nhắc nhẹ: {ten_de}');
});



import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { onRequestPost as sendPushPost } from '../functions/api/send-push-notification';
import { onRequestGet as getNotifications } from '../functions/api/notifications';
import { ensurePushNotificationTables } from '../functions/_lib/pushSchema';
import { signAuthSession } from '../functions/api/exam/utils';

function convertPlaceholders(sql: string) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

function createPgliteD1Adapter(pg: PGlite, connectionUrl: string) {
  const execQuery = async (sql: string, params: any[]) => {
    const converted = convertPlaceholders(sql);
    const res = await pg.query(converted, params);
    return { results: res.rows as any[], success: true };
  };
  return {
    connectionUrl,
    prepare(sql: string) {
      return {
        bind(...params: any[]) {
          return {
            async all() { return execQuery(sql, params); },
            async first() { return (await execQuery(sql, params)).results[0] || null; },
            async run() { return execQuery(sql, params); }
          };
        },
        async all() { return execQuery(sql, []); },
        async first() { return (await execQuery(sql, [])).results[0] || null; },
        async run() { return execQuery(sql, []); }
      };
    }
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function generateTestVapidKeys() {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  return {
    publicKey: bytesToBase64Url(pubRaw),
    privateKey: String(privJwk.d)
  };
}

test('targetType="user": enforces Admin/Teacher RBAC, saves in-app notification, and delivers only to targeted student inbox', async () => {
  const pg = new PGlite();
  await pg.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      full_name TEXT,
      target_audience TEXT,
      donvi TEXT,
      lop TEXT,
      is_vip INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      expiry_date TEXT,
      created_at TEXT
    );
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      username TEXT,
      password TEXT,
      role TEXT,
      is_active INTEGER DEFAULT 1,
      expiry_date TEXT,
      created_at TEXT
    );
    CREATE TABLE teacher_classes (
      id TEXT PRIMARY KEY,
      teacher_id TEXT,
      teacher_name TEXT,
      class_name TEXT,
      donvi TEXT,
      role TEXT,
      subject TEXT,
      created_at TEXT
    );
    INSERT INTO users (id, full_name, target_audience, donvi, lop, is_active, created_at) VALUES
      ('adm-1', 'Admin', 'Quản trị viên', 'THPT A', '', 1, '2026-01-01T00:00:00Z'),
      ('gv-1', 'GV 12A1', 'Giáo viên', 'THPT A', '', 1, '2026-01-01T00:00:00Z'),
      ('hs-in', 'Nguyen An', 'Học sinh', 'THPT A', '12A1', 1, '2026-01-01T00:00:00Z'),
      ('hs-out', 'Tran Binh', 'Học sinh', 'THPT A', '12A2', 1, '2026-01-01T00:00:00Z');
    INSERT INTO accounts (id, user_id, username, password, role, is_active, created_at) VALUES
      ('acc-adm-1', 'adm-1', 'admin', 'pbkdf2:sha256:100000:aa:bb', 'admin', 1, '2026-01-01T00:00:00Z'),
      ('acc-gv-1', 'gv-1', 'gv1', 'pbkdf2:sha256:100000:cc:dd', 'teacher', 1, '2026-01-01T00:00:00Z'),
      ('acc-hs-in', 'hs-in', 'hsin', 'pbkdf2:sha256:100000:ee:ff', 'user', 1, '2026-01-01T00:00:00Z'),
      ('acc-hs-out', 'hs-out', 'hsout', 'pbkdf2:sha256:100000:11:22', 'user', 1, '2026-01-01T00:00:00Z');
    INSERT INTO teacher_classes (id, teacher_id, teacher_name, class_name, donvi, role, subject, created_at) VALUES
      ('tc-1', 'gv-1', 'GV 12A1', '12A1', 'THPT A', 'chu_nhiem', 'Toán', '2026-01-01T00:00:00Z');
  `);

  const db = createPgliteD1Adapter(pg, 'postgres://pglite-report-push-' + Date.now());
  await ensurePushNotificationTables(db);
  const vapid = await generateTestVapidKeys();
  const secret = 'test-report-student-push-secret-2026';

  const makeAccount = (id: string, userId: string, username: string, password: string, role: string, fullName: string, aud: string, donvi: string, lop: string) => ({
    id, user_id: userId, username, password, role, is_active: 1,
    expiry_date: null, full_name: fullName, target_audience: aud, donvi, lop,
    profile_vip: 0, profile_active: 1, profile_expiry_date: null
  });

  const adminToken = await signAuthSession(makeAccount('acc-adm-1', 'adm-1', 'admin', 'pbkdf2:sha256:100000:aa:bb', 'admin', 'Admin', 'Quản trị viên', 'THPT A', ''), { id: 'acc-adm-1', role: 'admin', target_audience: 'Quản trị viên' }, secret, db.connectionUrl);
  const teacherToken = await signAuthSession(makeAccount('acc-gv-1', 'gv-1', 'gv1', 'pbkdf2:sha256:100000:cc:dd', 'teacher', 'GV 12A1', 'Giáo viên', 'THPT A', ''), { id: 'acc-gv-1', role: 'teacher', target_audience: 'Giáo viên' }, secret, db.connectionUrl);
  const studentInToken = await signAuthSession(makeAccount('acc-hs-in', 'hs-in', 'hsin', 'pbkdf2:sha256:100000:ee:ff', 'user', 'Nguyen An', 'Học sinh', 'THPT A', '12A1'), { id: 'acc-hs-in', role: 'user', target_audience: 'Học sinh' }, secret, db.connectionUrl);
  const studentOutToken = await signAuthSession(makeAccount('acc-hs-out', 'hs-out', 'hsout', 'pbkdf2:sha256:100000:11:22', 'user', 'Tran Binh', 'Học sinh', 'THPT A', '12A2'), { id: 'acc-hs-out', role: 'user', target_audience: 'Học sinh' }, secret, db.connectionUrl);

  const env = {
    DB: db,
    JWT_SECRET: secret,
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: 'mailto:admin@testpro.id.vn'
  };

  // 1. Student cannot send to another user -> 403
  const studentSend = await sendPushPost({
    request: new Request('https://testpro.id.vn/api/send-push-notification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${studentInToken}` },
      body: JSON.stringify({ title: 'Test', body: 'Hello', targetType: 'user', targetValue: 'hs-out' })
    }),
    env
  } as any);
  assert.equal(studentSend.status, 403);

  // 2. Teacher cannot send to student outside assigned class -> 403
  const teacherOutSend = await sendPushPost({
    request: new Request('https://testpro.id.vn/api/send-push-notification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherToken}` },
      body: JSON.stringify({ title: 'Nhắc làm bài', body: 'Vào làm đề nhé', targetType: 'user', targetValue: 'hs-out' })
    }),
    env
  } as any);
  assert.equal(teacherOutSend.status, 403);

  // 3. Teacher cannot send directly to Admin -> 403
  const teacherAdminSend = await sendPushPost({
    request: new Request('https://testpro.id.vn/api/send-push-notification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherToken}` },
      body: JSON.stringify({ title: 'Ping', body: 'Hello admin', targetType: 'user', targetValue: 'adm-1' })
    }),
    env
  } as any);
  assert.equal(teacherAdminSend.status, 403);

  // 4. Teacher sends to student in assigned class 12A1 (student has 0 devices yet -> saves in-app inbox cleanly)
  const teacherInSend = await sendPushPost({
    request: new Request('https://testpro.id.vn/api/send-push-notification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teacherToken}` },
      body: JSON.stringify({
        title: 'Nhắc nhở làm bài: Đề Toán giữa kỳ',
        body: 'Chào Nguyen An, em nhớ hoàn thành đề nhé!',
        targetType: 'user',
        targetValue: 'hs-in',
        url: '/?open_notifications=1&exam_id=ex-1'
      })
    }),
    env
  } as any);
  assert.equal(teacherInSend.status, 200);
  const teacherInJson: any = await teacherInSend.json();
  assert.equal(teacherInJson.data.totalDevices, 0);
  assert.ok(teacherInJson.data.notificationId);

  // 5. Targeted student sees the notification in their inbox
  const hsInInboxRes = await getNotifications({
    request: new Request('https://testpro.id.vn/api/notifications', {
      headers: { Authorization: `Bearer ${studentInToken}` }
    }),
    env
  } as any);
  assert.equal(hsInInboxRes.status, 200);
  const hsInInbox: any = await hsInInboxRes.json();
  assert.equal(hsInInbox.data.items.length, 1);
  assert.equal(hsInInbox.data.items[0].targetType, 'user');
  assert.equal(hsInInbox.data.items[0].targetValue, 'hs-in');
  assert.equal(hsInInbox.data.items[0].title, 'Nhắc nhở làm bài: Đề Toán giữa kỳ');

  // 6. Another student does NOT see the private notification
  const hsOutInboxRes = await getNotifications({
    request: new Request('https://testpro.id.vn/api/notifications', {
      headers: { Authorization: `Bearer ${studentOutToken}` }
    }),
    env
  } as any);
  assert.equal(hsOutInboxRes.status, 200);
  const hsOutInbox: any = await hsOutInboxRes.json();
  assert.equal(hsOutInbox.data.items.length, 0);

  // 7. Admin can send to student outside teacher's class and filter targetType=user in admin_db
  const adminOutSend = await sendPushPost({
    request: new Request('https://testpro.id.vn/api/send-push-notification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        title: 'Thông báo từ Admin',
        body: 'Kiểm tra đề thi mới',
        targetType: 'user',
        targetValue: 'hs-out'
      })
    }),
    env
  } as any);
  assert.equal(adminOutSend.status, 200);

  const adminDbRes = await getNotifications({
    request: new Request('https://testpro.id.vn/api/notifications?scope=admin_db&targetType=user', {
      headers: { Authorization: `Bearer ${adminToken}` }
    }),
    env
  } as any);
  assert.equal(adminDbRes.status, 200);
  const adminDbJson: any = await adminDbRes.json();
  assert.equal(adminDbJson.data.total, 2);
});

test('Exam Report modal wires clickable student names to direct push notification form with exam-specific defaults', () => {
  const mainJs = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.ok(/window\.openStudentPushModalFromReport\(\$\{index\}\)/.test(mainJs), 'Missing openStudentPushModalFromReport binding');
  assert.ok(/overlay\.id\s*=\s*'report-student-push-modal'/.test(mainJs), 'Missing report-student-push-modal id');
  assert.ok(/Nhắc nhở làm bài: \$\{examName\}/.test(mainJs), 'Missing remind title template');
  assert.ok(/Thông báo bài thi: \$\{examName\}/.test(mainJs), 'Missing done title template');
  assert.ok(/targetType:\s*'user'/.test(mainJs), 'Missing targetType user');
  assert.ok(/targetValue:\s*info\.studentId/.test(mainJs), 'Missing targetValue info.studentId');
});

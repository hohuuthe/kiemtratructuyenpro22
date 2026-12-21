import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { attachPushStatusToUsers } from '../functions/api/users.ts';

function convertPlaceholders(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

function wrapPGliteAsD1(pg) {
  return {
    prepare(sql) {
      const converted = convertPlaceholders(sql);
      return {
        bind(...params) {
          return {
            async all() {
              const res = await pg.query(converted, params);
              return { results: res.rows };
            },
            async first() {
              const res = await pg.query(converted, params);
              return res.rows[0] || null;
            },
            async run() {
              await pg.query(converted, params);
              return { success: true };
            }
          };
        },
        async all() {
          const res = await pg.query(converted, []);
          return { results: res.rows };
        }
      };
    }
  };
}

test('attachPushStatusToUsers aggregates Web Push and Android FCM accurately without double-counting', async () => {
  const pg = new PGlite();
  await pg.exec(`
    CREATE TABLE push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      account_id TEXT,
      endpoint TEXT UNIQUE NOT NULL,
      subscription_json TEXT,
      updated_at TEXT
    );
  `);

  await pg.query(
    `INSERT INTO push_subscriptions (id, user_id, account_id, endpoint, subscription_json, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    ['s1', 'u1', 'a1', 'https://push.example/web-1', JSON.stringify({ endpoint: 'https://push.example/web-1' }), '2026-12-01T10:00:00.000Z']
  );
  await pg.query(
    `INSERT INTO push_subscriptions (id, user_id, account_id, endpoint, subscription_json, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    ['s2', 'u1', 'a1', 'fcm://android-token-abc', JSON.stringify({ type: 'fcm', fcmToken: 'android-token-abc' }), '2026-12-10T12:30:00.000Z']
  );
  await pg.query(
    `INSERT INTO push_subscriptions (id, user_id, account_id, endpoint, subscription_json, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    ['s3', 'other-id', 'a2', 'https://push.example/web-2', JSON.stringify({ endpoint: 'https://push.example/web-2' }), '2026-12-05T08:00:00.000Z']
  );

  const rows = [
    { id: 'u1', account_id: 'a1', full_name: 'Nguyen Van A' },
    { id: 'u2', account_id: 'a2', full_name: 'Tran Thi B' },
    { id: 'u3', account_id: 'a3', full_name: 'Le Van C' }
  ];

  await attachPushStatusToUsers(wrapPGliteAsD1(pg), rows);

  assert.equal(rows[0].push_enabled, true);
  assert.equal(rows[0].push_device_count, 2, 'Must deduplicate device matching both user_id and account_id');
  assert.equal(rows[0].push_web_count, 1);
  assert.equal(rows[0].push_fcm_count, 1);
  assert.equal(rows[0].push_last_updated_at, '2026-12-10T12:30:00.000Z');

  assert.equal(rows[1].push_enabled, true);
  assert.equal(rows[1].push_device_count, 1, 'Must match subscription linked via account_id');
  assert.equal(rows[1].push_web_count, 1);
  assert.equal(rows[1].push_fcm_count, 0);

  assert.equal(rows[2].push_enabled, false);
  assert.equal(rows[2].push_device_count, 0);
  assert.equal(rows[2].push_web_count, 0);
  assert.equal(rows[2].push_fcm_count, 0);
  assert.equal(rows[2].push_last_updated_at, null);

  // Never leak raw endpoint or subscription_json
  assert.equal('endpoint' in rows[0], false);
  assert.equal('subscription_json' in rows[0], false);
});

test('attachPushStatusToUsers falls back gracefully when push_subscriptions table does not exist', async () => {
  const pg = new PGlite();
  const rows = [{ id: 'u1', account_id: 'a1', full_name: 'Test User' }];

  await attachPushStatusToUsers(wrapPGliteAsD1(pg), rows);

  assert.equal(rows[0].push_enabled, false);
  assert.equal(rows[0].push_device_count, 0);
  assert.equal(rows[0].push_web_count, 0);
  assert.equal(rows[0].push_fcm_count, 0);
  assert.equal(rows[0].push_last_updated_at, null);
});

test('User Management markup includes push filter, push column, column picker, and matching data-user-col markers', () => {
  const html = readFileSync(new URL('../public/components/tab-users.html', import.meta.url), 'utf8');
  const mainJs = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const serverTs = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');

  assert.match(html, /id="users-push-filter"/);
  assert.match(html, /<option value="enabled">Đã bật thông báo<\/option>/);
  assert.match(html, /<option value="disabled">Chưa bật thông báo<\/option>/);
  assert.match(html, /id="btn-users-columns"/);
  assert.match(html, /id="users-column-picker-menu"/);
  assert.match(html, /<th data-user-col="push_notif"[^>]*>Thông báo đẩy<\/th>/);
  assert.match(html, /id="users-columns-count-badge"[^>]*>6\/13</);

  const expectedCols = [
    'select', 'stt', 'full_name', 'linked_account', 'phone', 'gender', 'dob',
    'target_audience', 'donvi', 'lop', 'occupation', 'payment_status', 'vip',
    'push_notif', 'status', 'expiry', 'actions'
  ];
  for (const col of expectedCols) {
    assert.match(html, new RegExp(`data-user-col="${col}"`), `Missing th data-user-col="${col}"`);
    assert.match(mainJs, new RegExp(`<td data-user-col="${col}"`), `Missing td data-user-col="${col}"`);
  }

  assert.match(mainJs, /renderUserPushBadge\(usr, true\)/, 'Mobile card must render push status badge');
  assert.match(mainJs, /users_visible_columns_v1/);
  assert.match(mainJs, /const hasActiveFilter = Boolean\(searchTerm \|\| audienceFilter \|\| unitFilter \|\| classFilter \|\| pushFilter\);/);
  assert.match(serverTs, /attachPushStatusToUsersServer/);
});

test('User Management column visibility defaults to basic columns and persists user changes in localStorage', () => {
  const mainJs = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const start = mainJs.indexOf('const USERS_TABLE_COLUMNS = [');
  const end = mainJs.indexOf("if (!window._usersColumnPickerOutsideBound)", start);
  assert.ok(start > 0 && end > start, 'Column visibility helpers must exist');
  const helperCode = mainJs.slice(start, end);

  const store = new Map();
  const localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); }
  };
  const window = {
    tenantStorageKey(k) { return `tenantA::${k}`; }
  };
  const document = { getElementById() { return null; } };

  const factory = new Function(
    'window', 'document', 'localStorage', 'isTeacherLoggedIn', 'isAdminLoggedIn', 'escapeHTML',
    helperCode + '\nreturn { getUsersVisibleColumns, toggleUsersColumn: window.toggleUsersColumn, resetUsersColumnsDefault: window.resetUsersColumnsDefault, showAllUsersColumns: window.showAllUsersColumns };'
  );
  const api = factory(window, document, localStorage, false, true, String);

  assert.deepEqual(
    api.getUsersVisibleColumns().sort(),
    ['donvi', 'linked_account', 'lop', 'push_notif', 'status', 'target_audience'].sort()
  );

  api.toggleUsersColumn('phone', true);
  assert.ok(api.getUsersVisibleColumns().includes('phone'));
  assert.equal(store.has('tenantA::users_visible_columns_v1'), true, 'Preference must be saved per tenant in localStorage');

  api.toggleUsersColumn('push_notif', false);
  assert.ok(!api.getUsersVisibleColumns().includes('push_notif'));

  // Re-initialize to simulate browser reload
  const reloadedApi = factory(window, document, localStorage, false, true, String);
  assert.ok(reloadedApi.getUsersVisibleColumns().includes('phone'));
  assert.ok(!reloadedApi.getUsersVisibleColumns().includes('push_notif'));

  reloadedApi.showAllUsersColumns();
  assert.equal(reloadedApi.getUsersVisibleColumns().length, 13);

  reloadedApi.resetUsersColumnsDefault();
  assert.equal(reloadedApi.getUsersVisibleColumns().length, 6);
  assert.ok(reloadedApi.getUsersVisibleColumns().includes('push_notif'));
  assert.ok(!reloadedApi.getUsersVisibleColumns().includes('phone'));
});

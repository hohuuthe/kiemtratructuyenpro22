import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { attachAccountFeatureStatuses, attachAccountFeatureStatusesD1 } from '../src/account-feature-status.ts';

function convertPlaceholders(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

function wrapPGliteAsD1(pg, recordedSql = []) {
  return {
    prepare(sql) {
      recordedSql.push(sql);
      const converted = convertPlaceholders(sql);
      return {
        bind(...params) {
          return {
            async all() {
              const res = await pg.query(converted, params);
              return { results: res.rows };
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

test('attachAccountFeatureStatusesD1 aggregates push status via account id/user_id and face status strictly via account id without leaking vectors', async () => {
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
    CREATE TABLE face_biometrics (
      account_id TEXT PRIMARY KEY,
      vectors_json TEXT NOT NULL,
      updated_at TEXT,
      last_used_at TEXT
    );
  `);

  await pg.query(
    `INSERT INTO push_subscriptions (id, user_id, account_id, endpoint, subscription_json, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    ['s1', 'user-1', 'acc-1', 'https://push.example/web-1', JSON.stringify({ endpoint: 'https://push.example/web-1' }), '2026-12-01T10:00:00.000Z']
  );
  await pg.query(
    `INSERT INTO push_subscriptions (id, user_id, account_id, endpoint, subscription_json, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    ['s2', 'user-1', 'acc-1', 'fcm://android-token-1', JSON.stringify({ type: 'fcm', fcmToken: 'android-token-1' }), '2026-12-12T08:00:00.000Z']
  );
  await pg.query(
    `INSERT INTO push_subscriptions (id, user_id, account_id, endpoint, subscription_json, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    ['s3', 'user-2', null, 'https://push.example/web-2', JSON.stringify({ endpoint: 'https://push.example/web-2' }), '2026-12-05T09:00:00.000Z']
  );
  await pg.query(
    `INSERT INTO face_biometrics (account_id, vectors_json, updated_at, last_used_at)
     VALUES ($1, $2, $3, $4)`,
    ['acc-1', '[[0.1,0.2,0.3]]', '2026-12-15T06:00:00.000Z', '2026-12-20T07:30:00.000Z']
  );
  // Deliberately insert a face row keyed by user-2 (not acc-2) to confirm strict account_id matching.
  await pg.query(
    `INSERT INTO face_biometrics (account_id, vectors_json, updated_at, last_used_at)
     VALUES ($1, $2, $3, $4)`,
    ['user-2', '[[0.9,0.8,0.7]]', '2026-12-10T06:00:00.000Z', null]
  );

  const rows = [
    { id: 'acc-1', user_id: 'user-1', username: 'alice' },
    { id: 'acc-2', user_id: 'user-2', username: 'bob' },
    { id: 'acc-3', user_id: 'user-3', username: 'carol' }
  ];

  const executedSql = [];
  await attachAccountFeatureStatusesD1(wrapPGliteAsD1(pg, executedSql), rows);

  // Push status
  assert.equal(rows[0].push_enabled, true);
  assert.equal(rows[0].push_device_count, 2, 'Must deduplicate subscriptions matching both id and user_id');
  assert.equal(rows[0].push_web_count, 1);
  assert.equal(rows[0].push_fcm_count, 1);
  assert.equal(rows[0].push_last_updated_at, '2026-12-12T08:00:00.000Z');

  assert.equal(rows[1].push_enabled, true);
  assert.equal(rows[1].push_device_count, 1, 'Must match subscription linked via user_id');
  assert.equal(rows[1].push_web_count, 1);
  assert.equal(rows[1].push_fcm_count, 0);

  assert.equal(rows[2].push_enabled, false);
  assert.equal(rows[2].push_device_count, 0);
  assert.equal(rows[2].push_last_updated_at, null);

  // Face status
  assert.equal(rows[0].face_enabled, true);
  assert.equal(rows[0].face_updated_at, '2026-12-15T06:00:00.000Z');
  assert.equal(rows[0].face_last_used_at, '2026-12-20T07:30:00.000Z');

  assert.equal(rows[1].face_enabled, false, 'Must match face_biometrics strictly by accounts.id');
  assert.equal(rows[1].face_updated_at, null);
  assert.equal(rows[1].face_last_used_at, null);

  assert.equal(rows[2].face_enabled, false);

  // Zero-PII / zero-vector guarantee
  for (const sql of executedSql) {
    assert.doesNotMatch(sql, /vectors_json/i, 'Must never select vectors_json');
  }
  for (const row of rows) {
    assert.equal('vectors_json' in row, false);
    assert.equal('endpoint' in row, false);
    assert.equal('subscription_json' in row, false);
  }
});

test('attachAccountFeatureStatusesD1 isolates table fallbacks when one optional table is missing', async () => {
  const pgFaceOnly = new PGlite();
  await pgFaceOnly.exec(`
    CREATE TABLE face_biometrics (
      account_id TEXT PRIMARY KEY,
      vectors_json TEXT NOT NULL,
      updated_at TEXT,
      last_used_at TEXT
    );
  `);
  await pgFaceOnly.query(
    `INSERT INTO face_biometrics (account_id, vectors_json, updated_at, last_used_at)
     VALUES ($1, $2, $3, $4)`,
    ['acc-1', '[[0.1]]', '2026-12-15T06:00:00.000Z', null]
  );

  const rowsA = [{ id: 'acc-1', user_id: 'user-1' }];
  await attachAccountFeatureStatusesD1(wrapPGliteAsD1(pgFaceOnly), rowsA);
  assert.equal(rowsA[0].push_enabled, false);
  assert.equal(rowsA[0].face_enabled, true, 'Missing push_subscriptions must not block face status');

  const pgPushOnly = new PGlite();
  await pgPushOnly.exec(`
    CREATE TABLE push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      account_id TEXT,
      endpoint TEXT UNIQUE NOT NULL,
      subscription_json TEXT,
      updated_at TEXT
    );
  `);
  await pgPushOnly.query(
    `INSERT INTO push_subscriptions (id, user_id, account_id, endpoint, subscription_json, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    ['s1', 'user-1', 'acc-1', 'https://push.example/web-1', '{}', '2026-12-15T06:00:00.000Z']
  );

  const rowsB = [{ id: 'acc-1', user_id: 'user-1' }];
  await attachAccountFeatureStatusesD1(wrapPGliteAsD1(pgPushOnly), rowsB);
  assert.equal(rowsB[0].push_enabled, true, 'Missing face_biometrics must not block push status');
  assert.equal(rowsB[0].face_enabled, false);
});

test('attachAccountFeatureStatuses chunks IN queries at 250 IDs and supports sqlPrefix', async () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({
    id: `acc-${i}`,
    user_id: `acc-${i}`
  }));

  const calls = [];
  await attachAccountFeatureStatuses(
    async (sql, params) => {
      calls.push({ sql, paramCount: params.length });
      return [];
    },
    rows,
    { sqlPrefix: '/* no-cache */ ' }
  );

  const pushCalls = calls.filter((c) => /FROM push_subscriptions/i.test(c.sql));
  const faceCalls = calls.filter((c) => /FROM face_biometrics/i.test(c.sql));

  assert.equal(pushCalls.length, 2, '300 IDs must be split into 2 push chunks (250 + 50)');
  assert.equal(pushCalls[0].paramCount, 500, 'First push chunk binds 250 user_id + 250 account_id params');
  assert.equal(pushCalls[1].paramCount, 100, 'Second push chunk binds 50 user_id + 50 account_id params');
  assert.equal(faceCalls.length, 2, '300 IDs must be split into 2 face chunks (250 + 50)');
  assert.equal(faceCalls[0].paramCount, 250);
  assert.equal(faceCalls[1].paramCount, 50);
  for (const call of calls) {
    assert.ok(call.sql.startsWith('/* no-cache */ '), 'sqlPrefix must be prepended cleanly');
  }
});

test('Dual-runtime account endpoints and Account Management UI include Thông báo and Khuôn mặt AI columns', () => {
  const accountsPageTs = readFileSync(new URL('../functions/api/accounts-page.ts', import.meta.url), 'utf8');
  const accountsTs = readFileSync(new URL('../functions/api/accounts.ts', import.meta.url), 'utf8');
  const coreIdentityTs = readFileSync(new URL('../functions/api/core-identity.ts', import.meta.url), 'utf8');
  const serverTs = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  const tabAccountsHtml = readFileSync(new URL('../public/components/tab-accounts.html', import.meta.url), 'utf8');
  const mainJs = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');

  assert.match(accountsPageTs, /attachAccountFeatureStatusesD1\(db,\s*rows\)/);
  assert.equal((accountsTs.match(/attachAccountFeatureStatusesD1\(db,\s*rows\)/g) || []).length, 2);
  assert.equal((coreIdentityTs.match(/attachAccountFeatureStatusesD1\(db,\s*accounts\)/g) || []).length, 3);
  assert.equal((serverTs.match(/attachAccountFeatureStatuses\(/g) || []).length >= 5, true, 'Express routes must attach statuses on accounts-page, core-identity, and accounts');

  const theadMatch = tabAccountsHtml.match(/<thead>[\s\S]*?<\/thead>/);
  assert.ok(theadMatch, 'Account Management thead must exist');
  const thCount = (theadMatch[0].match(/<th\b/g) || []).length;
  assert.equal(thCount, 10, 'Account Management table must have 10 columns');
  assert.match(theadMatch[0], /<th[^>]*>Thông báo<\/th>/);
  assert.match(theadMatch[0], /<th[^>]*>Khuôn mặt AI<\/th>/);

  const renderStart = mainJs.indexOf('async function renderAccounts()');
  const renderEnd = mainJs.indexOf('window.refreshAccountsData = async function()', renderStart);
  assert.ok(renderStart > 0 && renderEnd > renderStart);
  const renderBody = mainJs.slice(renderStart, renderEnd);

  assert.doesNotMatch(renderBody, /colspan="8"/, 'No stale colspan="8" inside renderAccounts');
  assert.equal((renderBody.match(/colspan="10"/g) || []).length, 3, 'All 3 status rows inside renderAccounts must use colspan="10"');
  assert.match(renderBody, /renderAccountPushBadge\(acc,\s*linkedUser,\s*false\)/);
  assert.match(renderBody, /renderAccountFaceBadge\(acc,\s*false\)/);
  assert.match(renderBody, /renderAccountPushBadge\(acc,\s*linkedUser,\s*true\)/);
  assert.match(renderBody, /renderAccountFaceBadge\(acc,\s*true\)/);
});

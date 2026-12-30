export type AccountFeatureQueryAll = (sql: string, params: any[]) => Promise<any[]>;

export interface AccountFeatureStatusOptions {
  chunkSize?: number;
  sqlPrefix?: string;
}

const DEFAULT_CHUNK_SIZE = 250;

function pickLatestTimestamp(current: string | null, currentMs: number, candidateRaw: any): { value: string | null; ms: number } {
  const raw = candidateRaw ? String(candidateRaw).trim() : '';
  if (!raw) return { value: current, ms: currentMs };
  const parsedMs = Date.parse(raw);
  if (!Number.isNaN(parsedMs)) {
    if (parsedMs > currentMs) {
      return { value: raw, ms: parsedMs };
    }
    return { value: current, ms: currentMs };
  }
  if (!current || raw > current) {
    return { value: raw, ms: currentMs };
  }
  return { value: current, ms: currentMs };
}

/**
 * Attach non-sensitive feature status metadata to account rows (`accounts` table shape:
 * `row.id` = account ID, `row.user_id` = linked user profile ID).
 *
 * - Push status queries `push_subscriptions` by BOTH `user_id` and `account_id`,
 *   deduplicates by `endpoint || id`, and NEVER returns endpoints or tokens.
 * - Face AI status queries `face_biometrics` metadata ONLY by `account_id = row.id`,
 *   and NEVER selects or returns `vectors_json`.
 * - Each table lookup is isolated in its own `try/catch` so unmigrated tenants
 *   gracefully fall back to `false` / `null` without failing account management.
 */
export async function attachAccountFeatureStatuses(
  queryAll: AccountFeatureQueryAll,
  rows: any[],
  options: AccountFeatureStatusOptions = {}
): Promise<void> {
  if (!Array.isArray(rows) || rows.length === 0) return;

  const chunkSize = Math.max(1, Math.min(Number(options.chunkSize) || DEFAULT_CHUNK_SIZE, 500));
  const sqlPrefix = typeof options.sqlPrefix === 'string' ? options.sqlPrefix : '';

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    row.push_enabled = false;
    row.push_device_count = 0;
    row.push_web_count = 0;
    row.push_fcm_count = 0;
    row.push_last_updated_at = null;
    row.face_enabled = false;
    row.face_updated_at = null;
    row.face_last_used_at = null;
  }

  const pushLookupIds = Array.from(new Set(
    rows.flatMap((row: any) => [String(row?.id || '').trim(), String(row?.user_id || '').trim()])
      .filter(Boolean)
  ));
  const faceAccountIds = Array.from(new Set(
    rows.map((row: any) => String(row?.id || '').trim())
      .filter(Boolean)
  ));

  if (pushLookupIds.length > 0) {
    const subsByUserId = new Map<string, any[]>();
    const subsByAccountId = new Map<string, any[]>();
    let pushQuerySucceeded = true;

    try {
      for (let i = 0; i < pushLookupIds.length; i += chunkSize) {
        const chunk = pushLookupIds.slice(i, i + chunkSize);
        const placeholders = chunk.map(() => '?').join(', ');
        const sql = `${sqlPrefix}SELECT id, user_id, account_id, endpoint,
                 CASE
                   WHEN LOWER(COALESCE(endpoint, '')) LIKE 'fcm://%'
                     OR LOWER(COALESCE(subscription_json, '')) LIKE '%"type":"fcm"%'
                     OR LOWER(COALESCE(subscription_json, '')) LIKE '%"type": "fcm"%'
                     OR LOWER(COALESCE(subscription_json, '')) LIKE '%"fcmtoken"%'
                   THEN 'fcm'
                   ELSE 'web'
                 END AS channel,
                 updated_at
          FROM push_subscriptions
          WHERE user_id IN (${placeholders}) OR account_id IN (${placeholders})`;
        const results = await queryAll(sql, [...chunk, ...chunk]);
        for (const sub of (Array.isArray(results) ? results : [])) {
          const uid = String(sub?.user_id || '').trim();
          const aid = String(sub?.account_id || '').trim();
          if (uid) {
            const list = subsByUserId.get(uid) || [];
            list.push(sub);
            subsByUserId.set(uid, list);
          }
          if (aid) {
            const list = subsByAccountId.get(aid) || [];
            list.push(sub);
            subsByAccountId.set(aid, list);
          }
        }
      }
    } catch {
      // Graceful fallback for tenants where push_subscriptions table is not migrated yet.
      pushQuerySucceeded = false;
    }

    if (pushQuerySucceeded) {
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const accountId = String(row?.id || '').trim();
        const userId = String(row?.user_id || '').trim();
        const seen = new Map<string, any>();

        for (const key of [accountId, userId]) {
          if (!key) continue;
          for (const sub of (subsByUserId.get(key) || [])) {
            const dedupeKey = String(sub?.endpoint || sub?.id || '');
            if (dedupeKey && !seen.has(dedupeKey)) seen.set(dedupeKey, sub);
          }
          for (const sub of (subsByAccountId.get(key) || [])) {
            const dedupeKey = String(sub?.endpoint || sub?.id || '');
            if (dedupeKey && !seen.has(dedupeKey)) seen.set(dedupeKey, sub);
          }
        }

        let webCount = 0;
        let fcmCount = 0;
        let latest = { value: null as string | null, ms: -1 };

        for (const sub of seen.values()) {
          if (sub?.channel === 'fcm') fcmCount += 1;
          else webCount += 1;
          latest = pickLatestTimestamp(latest.value, latest.ms, sub?.updated_at);
        }

        const totalDevices = webCount + fcmCount;
        row.push_enabled = totalDevices > 0;
        row.push_device_count = totalDevices;
        row.push_web_count = webCount;
        row.push_fcm_count = fcmCount;
        row.push_last_updated_at = latest.value;
      }
    }
  }

  if (faceAccountIds.length > 0) {
    const faceByAccountId = new Map<string, { updated_at: string | null; last_used_at: string | null }>();
    let faceQuerySucceeded = true;

    try {
      for (let i = 0; i < faceAccountIds.length; i += chunkSize) {
        const chunk = faceAccountIds.slice(i, i + chunkSize);
        const placeholders = chunk.map(() => '?').join(', ');
        // Zero-PII: only read enrollment existence and timestamps; NEVER select vectors_json.
        const sql = `${sqlPrefix}SELECT account_id, updated_at, last_used_at
          FROM face_biometrics
          WHERE account_id IN (${placeholders})`;
        const results = await queryAll(sql, chunk);
        for (const rec of (Array.isArray(results) ? results : [])) {
          const aid = String(rec?.account_id || '').trim();
          if (!aid) continue;
          faceByAccountId.set(aid, {
            updated_at: rec?.updated_at ? String(rec.updated_at).trim() || null : null,
            last_used_at: rec?.last_used_at ? String(rec.last_used_at).trim() || null : null
          });
        }
      }
    } catch {
      // Graceful fallback for tenants where face_biometrics table is not migrated yet.
      faceQuerySucceeded = false;
    }

    if (faceQuerySucceeded) {
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const accountId = String(row?.id || '').trim();
        const rec = accountId ? faceByAccountId.get(accountId) : undefined;
        if (!rec) continue;
        row.face_enabled = true;
        row.face_updated_at = rec.updated_at;
        row.face_last_used_at = rec.last_used_at;
      }
    }
  }
}

export async function attachAccountFeatureStatusesD1(db: any, rows: any[]): Promise<void> {
  if (!db || !Array.isArray(rows) || rows.length === 0) return;
  await attachAccountFeatureStatuses(async (sql, params) => {
    const stmt = db.prepare(sql);
    const res: any = params.length > 0 ? await stmt.bind(...params).all() : await stmt.all();
    return Array.isArray(res?.results) ? res.results : [];
  }, rows);
}

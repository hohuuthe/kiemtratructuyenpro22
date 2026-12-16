/**
 * Idempotent database schema initializer for Web Push subscriptions & Notification Center.
 * Safe for multi-tenant Neon PostgreSQL via the project's D1-compatible adapter.
 */

const initializedPushDbKeys = new Set<string>();

export async function ensurePushNotificationTables(db: any): Promise<void> {
  if (!db) throw new Error('Database not configured');
  const dbKey = String(db.connectionUrl || 'default');
  if (initializedPushDbKeys.has(dbKey)) return;

  const statements = [
    `CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      account_id TEXT,
      username TEXT DEFAULT '',
      full_name TEXT DEFAULT '',
      role TEXT DEFAULT 'student',
      donvi TEXT DEFAULT '',
      lop TEXT DEFAULT '',
      endpoint TEXT UNIQUE NOT NULL,
      subscription_json TEXT NOT NULL,
      user_agent TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS push_notifications (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      url TEXT DEFAULT '/?open_notifications=1',
      tag TEXT DEFAULT 'system-notif',
      sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      sender_role TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_value TEXT DEFAULT '',
      sent_count INTEGER DEFAULT 0,
      failed_count INTEGER DEFAULT 0,
      expired_count INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS push_notification_reads (
      notification_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      read_at TEXT NOT NULL,
      PRIMARY KEY (notification_id, user_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_push_subs_user_id ON push_subscriptions(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_push_subs_role ON push_subscriptions(role)`,
    `CREATE INDEX IF NOT EXISTS idx_push_subs_lop ON push_subscriptions(lop)`,
    `CREATE INDEX IF NOT EXISTS idx_push_subs_donvi ON push_subscriptions(donvi)`,
    `CREATE INDEX IF NOT EXISTS idx_push_notif_created_at ON push_notifications(created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_push_notif_reads_user ON push_notification_reads(user_id)`
  ];

  for (const sql of statements) {
    await db.prepare(sql).run();
  }

  initializedPushDbKeys.add(dbKey);
}

export function normalizeUserPushRole(user: any): 'admin' | 'teacher' | 'student' {
  const role = String(user?.role || '').trim().toLowerCase();
  const audience = String(user?.target_audience || '').trim().toLowerCase();
  if (role === 'admin' || audience === 'admin' || audience === 'quản trị viên') {
    return 'admin';
  }
  if (role === 'teacher' || role === 'giáo viên' || audience === 'teacher' || audience === 'giáo viên') {
    return 'teacher';
  }
  return 'student';
}

export function sanitizeNotificationUrl(rawUrl: unknown): string {
  const str = String(rawUrl || '').trim();
  if (!str) return '/?open_notifications=1';
  // Allow only relative same-origin paths starting with '/' and not '//'
  if (str.startsWith('/') && !str.startsWith('//') && !/^\/\\/.test(str)) {
    return str.slice(0, 512);
  }
  return '/?open_notifications=1';
}

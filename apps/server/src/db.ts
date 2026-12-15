import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StatementSync } from 'node:sqlite';

type Bindable = string | number | bigint | null | Uint8Array;

const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  twitch_user_id TEXT NOT NULL UNIQUE,
  login TEXT NOT NULL,
  display_name TEXT NOT NULL,
  profile_image_url TEXT,
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL
);

CREATE TABLE twitch_credentials (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  access_token_enc TEXT NOT NULL,
  refresh_token_enc TEXT,
  key_version INTEGER NOT NULL DEFAULT 1,
  scopes TEXT NOT NULL,
  expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  last_checked_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  id_hash TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent TEXT,
  ip_hash TEXT,
  revoked_at TEXT
);
CREATE INDEX idx_sessions_account ON sessions(account_id);

CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  browser_token_hash TEXT NOT NULL,
  return_to TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE automation_profiles (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (account_id, name),
  UNIQUE (id, account_id)
);

CREATE TABLE account_settings (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  active_profile_id TEXT,
  master_enabled INTEGER NOT NULL DEFAULT 0,
  paused_all INTEGER NOT NULL DEFAULT 0,
  dry_run INTEGER NOT NULL DEFAULT 0,
  auto_resume INTEGER NOT NULL DEFAULT 1,
  notify_browser INTEGER NOT NULL DEFAULT 0,
  notify_errors INTEGER NOT NULL DEFAULT 1,
  notify_live INTEGER NOT NULL DEFAULT 1,
  notify_auto_reply INTEGER NOT NULL DEFAULT 0,
  history_retention_days INTEGER NOT NULL DEFAULT 30,
  rate_limit_per_30s INTEGER NOT NULL DEFAULT 15,
  duplicate_guard_seconds INTEGER NOT NULL DEFAULT 31,
  event_max_age_seconds INTEGER NOT NULL DEFAULT 30,
  updated_at TEXT NOT NULL
);

CREATE TABLE auto_reply_settings (
  profile_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  greetings TEXT NOT NULL,
  reply_text TEXT NOT NULL DEFAULT 'hi',
  audience_mode TEXT NOT NULL DEFAULT 'all',
  sensitivity TEXT NOT NULL DEFAULT 'word',
  case_sensitive INTEGER NOT NULL DEFAULT 0,
  cooldown_seconds INTEGER NOT NULL DEFAULT 60,
  reply_to_parent INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (profile_id, account_id) REFERENCES automation_profiles(id, account_id) ON DELETE CASCADE
);

CREATE TABLE audience_entries (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  list_type TEXT NOT NULL CHECK (list_type IN ('white', 'black')),
  twitch_user_id TEXT,
  login TEXT NOT NULL,
  display_name TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (profile_id, list_type, login),
  FOREIGN KEY (profile_id, account_id) REFERENCES automation_profiles(id, account_id) ON DELETE CASCADE
);

CREATE TABLE greeting_settings (
  profile_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  default_message TEXT NOT NULL DEFAULT 'hi',
  default_delay_seconds INTEGER NOT NULL DEFAULT 5,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (profile_id, account_id) REFERENCES automation_profiles(id, account_id) ON DELETE CASCADE
);

CREATE TABLE greeting_targets (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  twitch_user_id TEXT,
  login TEXT NOT NULL,
  display_name TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  message TEXT,
  delay_seconds INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (profile_id, login),
  FOREIGN KEY (profile_id, account_id) REFERENCES automation_profiles(id, account_id) ON DELETE CASCADE
);
CREATE INDEX idx_greeting_targets_account ON greeting_targets(account_id, profile_id, sort_order);

CREATE TABLE twitch_channels (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  login TEXT NOT NULL,
  display_name TEXT NOT NULL,
  live_state TEXT NOT NULL DEFAULT 'unknown',
  current_stream_id TEXT,
  stream_started_at TEXT,
  last_reconciled_at TEXT,
  last_eventsub_delivery_at TEXT,
  connected_at TEXT NOT NULL
);
CREATE INDEX idx_twitch_channels_channel ON twitch_channels(channel_id);

CREATE TABLE stream_sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  is_live INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (account_id, channel_id, stream_id)
);

CREATE TABLE greeting_runs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  stream_session_id TEXT,
  reason TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('live', 'dry_run')),
  is_auto INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'cancelled')),
  note TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  FOREIGN KEY (profile_id, account_id) REFERENCES automation_profiles(id, account_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX idx_greeting_runs_auto_once ON greeting_runs(account_id, stream_session_id) WHERE is_auto = 1 AND stream_session_id IS NOT NULL;
CREATE INDEX idx_greeting_runs_account ON greeting_runs(account_id, created_at DESC);

CREATE TABLE greeting_run_items (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES greeting_runs(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  target_id TEXT,
  login TEXT NOT NULL,
  display_name TEXT,
  message TEXT NOT NULL,
  delay_seconds INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  channel_id TEXT NOT NULL,
  twitch_message_id TEXT,
  error_code TEXT,
  error_reason TEXT,
  outbox_id TEXT,
  planned_at TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX idx_greeting_run_items_run ON greeting_run_items(run_id, sort_order);
CREATE INDEX idx_greeting_run_items_account_login ON greeting_run_items(account_id, login, created_at DESC);

CREATE TABLE outbox_messages (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  profile_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('auto_reply', 'greeting')),
  mode TEXT NOT NULL CHECK (mode IN ('live', 'dry_run')),
  idempotency_key TEXT NOT NULL UNIQUE,
  channel_id TEXT NOT NULL,
  run_id TEXT,
  run_item_id TEXT,
  recipient_user_id TEXT,
  recipient_login TEXT,
  reply_parent_message_id TEXT,
  message TEXT NOT NULL,
  not_before TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER,
  drop_code TEXT,
  error TEXT,
  twitch_message_id TEXT,
  planned_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX idx_outbox_account_status ON outbox_messages(account_id, status, created_at);
CREATE INDEX idx_outbox_sent ON outbox_messages(account_id, status, sent_at);

CREATE TABLE auto_reply_cooldowns (
  account_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  chatter_user_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  last_message TEXT,
  last_replied_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (account_id, profile_id, channel_id, chatter_user_id, mode)
);

CREATE TABLE eventsub_subscriptions (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subscription_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  version TEXT NOT NULL,
  condition TEXT NOT NULL,
  status TEXT NOT NULL,
  revoked_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (account_id, type)
);

CREATE TABLE eventsub_inbox (
  message_id TEXT PRIMARY KEY,
  subscription_type TEXT NOT NULL,
  subscription_version TEXT,
  message_timestamp TEXT,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT
);
CREATE INDEX idx_eventsub_inbox_status ON eventsub_inbox(status, received_at);

CREATE TABLE activity_log (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  profile_id TEXT,
  stream_session_id TEXT,
  occurred_at TEXT NOT NULL,
  event_type TEXT NOT NULL,
  category TEXT NOT NULL,
  result TEXT NOT NULL,
  user_login TEXT,
  user_id TEXT,
  message TEXT,
  code TEXT,
  reason TEXT,
  outbox_id TEXT,
  run_id TEXT,
  details TEXT
);
CREATE INDEX idx_activity_account_time ON activity_log(account_id, occurred_at DESC);
CREATE INDEX idx_activity_account_type ON activity_log(account_id, event_type, occurred_at);
CREATE INDEX idx_activity_account_user ON activity_log(account_id, user_login, occurred_at);
CREATE INDEX idx_activity_outbox ON activity_log(outbox_id);
CREATE INDEX idx_activity_run ON activity_log(run_id);

CREATE TABLE kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE instance_lease (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  owner_id TEXT NOT NULL,
  hostname TEXT,
  pid INTEGER,
  heartbeat_at TEXT NOT NULL
);
`,
  },
];

const bindCache = new WeakMap<object, Map<string, StatementSync>>();

function bind(value: unknown): Bindable {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  return value as Bindable;
}

export class Db {
  readonly raw: DatabaseSync;
  private depth = 0;
  private statements = new Map<string, StatementSync>();

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
    bindCache.set(this, this.statements);
    this.migrate();
  }

  private stmt(sql: string): StatementSync {
    let s = this.statements.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.statements.set(sql, s);
    }
    return s;
  }

  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
    return this.stmt(sql).get(...params.map(bind)) as T | undefined;
  }

  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
    return this.stmt(sql).all(...params.map(bind)) as T[];
  }

  run(sql: string, ...params: unknown[]): { changes: number; lastInsertRowid: number } {
    const res = this.stmt(sql).run(...params.map(bind));
    return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) };
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  /** Runs fn inside a write transaction (nested calls join the outer transaction). */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) {
      this.depth++;
      try {
        return fn();
      } finally {
        this.depth--;
      }
    }
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        /* ignore rollback errors */
      }
      throw err;
    } finally {
      this.depth = 0;
    }
  }

  private migrate(): void {
    this.raw.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const applied = new Set(
      (this.raw.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map((r) => r.version),
    );
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      this.raw.exec('BEGIN IMMEDIATE');
      try {
        this.raw.exec(m.sql);
        this.raw.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(m.version, new Date().toISOString());
        this.raw.exec('COMMIT');
      } catch (err) {
        this.raw.exec('ROLLBACK');
        throw err;
      }
    }
  }

  close(): void {
    try {
      this.raw.close();
    } catch {
      /* ignore */
    }
  }
}

export function openDatabase(file: string): Db {
  return new Db(file);
}

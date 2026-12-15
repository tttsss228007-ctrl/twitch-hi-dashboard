import type {
  AccountSettings,
  ActivityRow,
  AudienceEntry,
  AutoReplyData,
  AutoReplySettings,
  ConnectionStatus,
  DashboardResponse,
  GreetingData,
  GreetingSettings,
  GreetingTarget,
  HistoryResponse,
  LastItemInfo,
  MeResponse,
  ProfileSummary,
  RunCounts,
  RunDetails,
  RunItem,
  RunMode,
  RunReason,
  RunStatus,
  RunSummary,
  SessionInfo,
  SettingsData,
  Sensitivity,
} from '@twitch-hi/shared';
import { DEFAULTS, normalizeLogin } from '@twitch-hi/shared';
import type { Db } from './db';
import { ACTIVITY_SELECT, mapActivityRow } from './events';
import { iso, isoDayStart, nowIso, parseJson, ts, uuid } from './util';

export interface AccountRow {
  id: string;
  twitch_user_id: string;
  login: string;
  display_name: string;
  profile_image_url: string | null;
  created_at: string;
  last_login_at: string;
}

export interface SettingsRow {
  account_id: string;
  active_profile_id: string | null;
  master_enabled: number;
  paused_all: number;
  dry_run: number;
  auto_resume: number;
  notify_browser: number;
  notify_errors: number;
  notify_live: number;
  notify_auto_reply: number;
  history_retention_days: number;
  rate_limit_per_30s: number;
  duplicate_guard_seconds: number;
  event_max_age_seconds: number;
  updated_at: string;
}

export interface ProfileRow {
  id: string;
  account_id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface AutoReplyRow {
  profile_id: string;
  account_id: string;
  enabled: number;
  greetings: string;
  reply_text: string;
  audience_mode: string;
  sensitivity: string;
  case_sensitive: number;
  cooldown_seconds: number;
  reply_to_parent: number;
  updated_at: string;
}

export interface GreetingSettingsRow {
  profile_id: string;
  account_id: string;
  enabled: number;
  default_message: string;
  default_delay_seconds: number;
  updated_at: string;
}

export interface TargetRow {
  id: string;
  account_id: string;
  profile_id: string;
  twitch_user_id: string | null;
  login: string;
  display_name: string | null;
  enabled: number;
  message: string | null;
  delay_seconds: number | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ChannelRow {
  account_id: string;
  channel_id: string;
  login: string;
  display_name: string;
  live_state: string;
  current_stream_id: string | null;
  stream_started_at: string | null;
  last_reconciled_at: string | null;
  last_eventsub_delivery_at: string | null;
  connected_at: string;
}

export interface StreamSessionRow {
  id: string;
  account_id: string;
  channel_id: string;
  stream_id: string;
  started_at: string | null;
  ended_at: string | null;
  is_live: number;
  created_at: string;
}

export interface RunRow {
  id: string;
  account_id: string;
  profile_id: string;
  channel_id: string;
  stream_session_id: string | null;
  reason: string;
  mode: string;
  is_auto: number;
  status: string;
  note: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface RunItemRow {
  id: string;
  run_id: string;
  account_id: string;
  target_id: string | null;
  login: string;
  display_name: string | null;
  message: string;
  delay_seconds: number;
  sort_order: number;
  status: string;
  channel_id: string;
  twitch_message_id: string | null;
  error_code: string | null;
  error_reason: string | null;
  outbox_id: string | null;
  planned_at: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface OutboxRow {
  id: string;
  account_id: string;
  profile_id: string | null;
  kind: string;
  mode: string;
  idempotency_key: string;
  channel_id: string;
  run_id: string | null;
  run_item_id: string | null;
  recipient_user_id: string | null;
  recipient_login: string | null;
  reply_parent_message_id: string | null;
  message: string;
  not_before: string;
  status: string;
  attempts: number;
  http_status: number | null;
  drop_code: string | null;
  error: string | null;
  twitch_message_id: string | null;
  planned_at: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
}

export interface SubRow {
  account_id: string;
  subscription_id: string;
  type: string;
  version: string;
  condition: string;
  status: string;
  revoked_reason: string | null;
  created_at: string;
  updated_at: string;
}

// ------------------------------------------------------------------ rows & defaults

export function getAccount(db: Db, accountId: string): AccountRow | undefined {
  return db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', accountId);
}

export function getChannel(db: Db, accountId: string): ChannelRow | undefined {
  return db.get<ChannelRow>('SELECT * FROM twitch_channels WHERE account_id = ?', accountId);
}

export function getSettingsRow(db: Db, accountId: string): SettingsRow {
  let row = db.get<SettingsRow>('SELECT * FROM account_settings WHERE account_id = ?', accountId);
  if (!row) {
    db.run('INSERT OR IGNORE INTO account_settings (account_id, updated_at) VALUES (?, ?)', accountId, nowIso());
    row = db.get<SettingsRow>('SELECT * FROM account_settings WHERE account_id = ?', accountId)!;
  }
  return row;
}

export function mapAccountSettings(row: SettingsRow): AccountSettings {
  return {
    masterEnabled: !!row.master_enabled,
    pausedAll: !!row.paused_all,
    dryRun: !!row.dry_run,
    autoResume: !!row.auto_resume,
    notifyBrowser: !!row.notify_browser,
    notifyErrors: !!row.notify_errors,
    notifyLive: !!row.notify_live,
    notifyAutoReply: !!row.notify_auto_reply,
    historyRetentionDays: row.history_retention_days,
    rateLimitPer30s: row.rate_limit_per_30s,
    duplicateGuardSeconds: row.duplicate_guard_seconds,
    eventMaxAgeSeconds: row.event_max_age_seconds,
  };
}

export function getProfile(db: Db, accountId: string, profileId: string | null | undefined): ProfileRow | undefined {
  if (!profileId) return undefined;
  return db.get<ProfileRow>('SELECT * FROM automation_profiles WHERE id = ? AND account_id = ?', profileId, accountId);
}

export function getActiveProfile(db: Db, accountId: string): ProfileRow | undefined {
  const settings = getSettingsRow(db, accountId);
  let profile = getProfile(db, accountId, settings.active_profile_id);
  if (!profile) {
    profile = db.get<ProfileRow>('SELECT * FROM automation_profiles WHERE account_id = ? ORDER BY created_at ASC LIMIT 1', accountId);
    if (profile) db.run('UPDATE account_settings SET active_profile_id = ?, updated_at = ? WHERE account_id = ?', profile.id, nowIso(), accountId);
  }
  return profile;
}

export function getAutoReplyRow(db: Db, accountId: string, profileId: string): AutoReplyRow {
  let row = db.get<AutoReplyRow>('SELECT * FROM auto_reply_settings WHERE profile_id = ? AND account_id = ?', profileId, accountId);
  if (!row) {
    db.run(
      `INSERT OR IGNORE INTO auto_reply_settings (profile_id, account_id, enabled, greetings, reply_text, audience_mode, sensitivity, case_sensitive, cooldown_seconds, reply_to_parent, updated_at)
       VALUES (?, ?, 0, ?, ?, 'all', 'word', 0, ?, 1, ?)`,
      profileId,
      accountId,
      JSON.stringify(DEFAULTS.greetings),
      DEFAULTS.replyText,
      DEFAULTS.cooldownSeconds,
      nowIso(),
    );
    row = db.get<AutoReplyRow>('SELECT * FROM auto_reply_settings WHERE profile_id = ? AND account_id = ?', profileId, accountId)!;
  }
  return row;
}

export function getGreetingSettingsRow(db: Db, accountId: string, profileId: string): GreetingSettingsRow {
  let row = db.get<GreetingSettingsRow>('SELECT * FROM greeting_settings WHERE profile_id = ? AND account_id = ?', profileId, accountId);
  if (!row) {
    db.run(
      `INSERT OR IGNORE INTO greeting_settings (profile_id, account_id, enabled, default_message, default_delay_seconds, updated_at)
       VALUES (?, ?, 0, ?, ?, ?)`,
      profileId,
      accountId,
      DEFAULTS.defaultMessage,
      DEFAULTS.defaultDelaySeconds,
      nowIso(),
    );
    row = db.get<GreetingSettingsRow>('SELECT * FROM greeting_settings WHERE profile_id = ? AND account_id = ?', profileId, accountId)!;
  }
  return row;
}

/** Creates settings row + default profile ("Основной") + rule rows for a brand new account. */
export function ensureAccountDefaults(db: Db, accountId: string): void {
  db.tx(() => {
    const existing = db.get<SettingsRow>('SELECT * FROM account_settings WHERE account_id = ?', accountId);
    if (!existing) {
      const profileId = uuid();
      const now = nowIso();
      db.run('INSERT INTO automation_profiles (id, account_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', profileId, accountId, 'Основной', now, now);
      db.run('INSERT INTO account_settings (account_id, active_profile_id, updated_at) VALUES (?, ?, ?)', accountId, profileId, now);
      getAutoReplyRow(db, accountId, profileId);
      getGreetingSettingsRow(db, accountId, profileId);
    }
  });
}

export function getTargets(db: Db, accountId: string, profileId: string): TargetRow[] {
  return db.all<TargetRow>('SELECT * FROM greeting_targets WHERE account_id = ? AND profile_id = ? ORDER BY sort_order ASC, created_at ASC, rowid ASC', accountId, profileId);
}

// ------------------------------------------------------------------ runs

const RUN_SELECT = `
SELECT r.*, p.name AS profile_name,
  (SELECT COUNT(*) FROM greeting_run_items i WHERE i.run_id = r.id) AS c_total,
  (SELECT COUNT(*) FROM greeting_run_items i WHERE i.run_id = r.id AND i.status = 'pending') AS c_pending,
  (SELECT COUNT(*) FROM greeting_run_items i WHERE i.run_id = r.id AND i.status = 'sending') AS c_sending,
  (SELECT COUNT(*) FROM greeting_run_items i WHERE i.run_id = r.id AND i.status = 'sent') AS c_sent,
  (SELECT COUNT(*) FROM greeting_run_items i WHERE i.run_id = r.id AND i.status = 'simulated') AS c_simulated,
  (SELECT COUNT(*) FROM greeting_run_items i WHERE i.run_id = r.id AND i.status = 'error') AS c_error,
  (SELECT COUNT(*) FROM greeting_run_items i WHERE i.run_id = r.id AND i.status = 'skipped') AS c_skipped
FROM greeting_runs r
LEFT JOIN automation_profiles p ON p.id = r.profile_id AND p.account_id = r.account_id
`;

export function mapRunSummary(row: any): RunSummary {
  return {
    id: row.id,
    profileId: row.profile_id,
    profileName: row.profile_name ?? null,
    channelId: row.channel_id,
    streamSessionId: row.stream_session_id,
    reason: row.reason as RunReason,
    mode: row.mode as RunMode,
    isAuto: !!row.is_auto,
    status: row.status as RunStatus,
    note: row.note,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    counts: {
      total: Number(row.c_total ?? 0),
      pending: Number(row.c_pending ?? 0),
      sending: Number(row.c_sending ?? 0),
      sent: Number(row.c_sent ?? 0),
      simulated: Number(row.c_simulated ?? 0),
      error: Number(row.c_error ?? 0),
      skipped: Number(row.c_skipped ?? 0),
    },
  };
}

export function getRunSummary(db: Db, accountId: string, runId: string): RunSummary | null {
  const row = db.get<any>(`${RUN_SELECT} WHERE r.id = ? AND r.account_id = ?`, runId, accountId);
  return row ? mapRunSummary(row) : null;
}

export function getRunDetails(db: Db, accountId: string, runId: string): RunDetails | null {
  const summary = getRunSummary(db, accountId, runId);
  if (!summary) return null;
  const items = db
    .all<RunItemRow>('SELECT * FROM greeting_run_items WHERE run_id = ? AND account_id = ? ORDER BY sort_order ASC, rowid ASC', runId, accountId)
    .map(mapRunItem);
  return { ...summary, items };
}

export function mapRunItem(r: RunItemRow): RunItem {
  return {
    id: r.id,
    runId: r.run_id,
    targetId: r.target_id,
    login: r.login,
    displayName: r.display_name,
    message: r.message,
    delaySeconds: r.delay_seconds,
    sortOrder: r.sort_order,
    status: r.status as RunItem['status'],
    twitchMessageId: r.twitch_message_id,
    errorCode: r.error_code,
    errorReason: r.error_reason,
    outboxId: r.outbox_id,
    plannedAt: r.planned_at,
    createdAt: r.created_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

export function listRuns(db: Db, accountId: string, limit = 15): RunSummary[] {
  return db.all<any>(`${RUN_SELECT} WHERE r.account_id = ? ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`, accountId, limit).map(mapRunSummary);
}

export function getActiveRun(db: Db, accountId: string): RunSummary | null {
  const row = db.get<any>(`${RUN_SELECT} WHERE r.account_id = ? AND r.status = 'running' ORDER BY r.created_at ASC LIMIT 1`, accountId);
  return row ? mapRunSummary(row) : null;
}

// ------------------------------------------------------------------ domain views

export function getAutoReplyData(db: Db, accountId: string): AutoReplyData {
  const profile = getActiveProfile(db, accountId);
  if (!profile) throw new Error('Профиль не найден');
  const row = getAutoReplyRow(db, accountId, profile.id);
  const entries = db.all<{ id: string; list_type: string; login: string; display_name: string | null; twitch_user_id: string | null }>(
    'SELECT id, list_type, login, display_name, twitch_user_id FROM audience_entries WHERE account_id = ? AND profile_id = ? ORDER BY login ASC',
    accountId,
    profile.id,
  );
  const mapEntry = (e: (typeof entries)[number]): AudienceEntry => ({
    id: e.id,
    listType: e.list_type as 'white' | 'black',
    login: e.login,
    displayName: e.display_name,
    twitchUserId: e.twitch_user_id,
  });
  const settings: AutoReplySettings = {
    profileId: profile.id,
    enabled: !!row.enabled,
    greetings: parseJson<string[]>(row.greetings, DEFAULTS.greetings.slice()),
    replyText: row.reply_text,
    audienceMode: row.audience_mode === 'selected' ? 'selected' : 'all',
    sensitivity: row.sensitivity as Sensitivity,
    caseSensitive: !!row.case_sensitive,
    cooldownSeconds: row.cooldown_seconds,
    replyToParent: !!row.reply_to_parent,
  };
  return {
    profile: { id: profile.id, name: profile.name },
    settings,
    whiteList: entries.filter((e) => e.list_type === 'white').map(mapEntry),
    blackList: entries.filter((e) => e.list_type === 'black').map(mapEntry),
  };
}

interface LastItemRow extends RunItemRow {
  run_mode: string;
  run_reason: string;
  run_created_at: string;
  rn: number;
}

export function getGreetingData(db: Db, accountId: string): GreetingData {
  const profile = getActiveProfile(db, accountId);
  if (!profile) throw new Error('Профиль не найден');
  const gs = getGreetingSettingsRow(db, accountId, profile.id);
  const settings: GreetingSettings = {
    profileId: profile.id,
    enabled: !!gs.enabled,
    defaultMessage: gs.default_message,
    defaultDelaySeconds: gs.default_delay_seconds,
  };
  const lastRows = db.all<LastItemRow>(
    `SELECT * FROM (
       SELECT i.*, r.mode AS run_mode, r.reason AS run_reason, r.created_at AS run_created_at,
              ROW_NUMBER() OVER (PARTITION BY i.login ORDER BY r.created_at DESC, i.rowid DESC) AS rn
       FROM greeting_run_items i
       JOIN greeting_runs r ON r.id = i.run_id AND r.account_id = i.account_id
       WHERE r.account_id = ? AND r.profile_id = ?
     ) WHERE rn = 1`,
    accountId,
    profile.id,
  );
  const lastByLogin = new Map<string, LastItemInfo>();
  for (const r of lastRows) {
    lastByLogin.set(r.login, {
      status: r.status as LastItemInfo['status'],
      errorCode: r.error_code,
      errorReason: r.error_reason,
      finishedAt: r.finished_at,
      runId: r.run_id,
      runMode: r.run_mode as RunMode,
      runReason: r.run_reason as RunReason,
      message: r.message,
    });
  }
  const targets: GreetingTarget[] = getTargets(db, accountId, profile.id).map((t) => ({
    id: t.id,
    login: t.login,
    displayName: t.display_name,
    enabled: !!t.enabled,
    message: t.message,
    delaySeconds: t.delay_seconds,
    sortOrder: t.sort_order,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    lastItem: lastByLogin.get(t.login) ?? null,
  }));
  return {
    profile: { id: profile.id, name: profile.name },
    settings,
    targets,
    runs: listRuns(db, accountId, 15),
  };
}

export function getRecentActions(db: Db, accountId: string, limit: number): ActivityRow[] {
  return db.all<any>(`SELECT ${ACTIVITY_SELECT} FROM activity_log WHERE account_id = ? ORDER BY occurred_at DESC, rowid DESC LIMIT ?`, accountId, limit).map(mapActivityRow);
}

export function getDashboard(db: Db, accountId: string, connection: ConnectionStatus): DashboardResponse {
  const settings = getSettingsRow(db, accountId);
  const profile = getActiveProfile(db, accountId);
  const channel = getChannel(db, accountId);
  const ars = profile ? getAutoReplyRow(db, accountId, profile.id) : null;
  const gs = profile ? getGreetingSettingsRow(db, accountId, profile.id) : null;
  const targetsEnabled = profile
    ? (db.get<{ c: number }>('SELECT COUNT(*) AS c FROM greeting_targets WHERE account_id = ? AND profile_id = ? AND enabled = 1', accountId, profile.id)?.c ?? 0)
    : 0;

  // current live session, otherwise the most recent session
  const session =
    db.get<StreamSessionRow>('SELECT * FROM stream_sessions WHERE account_id = ? AND is_live = 1 ORDER BY COALESCE(started_at, created_at) DESC LIMIT 1', accountId) ??
    db.get<StreamSessionRow>('SELECT * FROM stream_sessions WHERE account_id = ? ORDER BY COALESCE(started_at, created_at) DESC LIMIT 1', accountId);

  let sessionStats: DashboardResponse['stats']['session'] = null;
  if (session) {
    const start = session.started_at ?? session.created_at;
    const end = session.ended_at ?? iso(Date.now() + 60_000);
    const countOutbox = (where: string, ...params: unknown[]) =>
      db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM outbox_messages WHERE account_id = ? AND ${where}`, accountId, ...params)?.c ?? 0;
    sessionStats = {
      id: session.id,
      startedAt: session.started_at ?? session.created_at,
      isLive: !!session.is_live,
      sent: countOutbox("status = 'sent' AND mode = 'live' AND sent_at >= ? AND sent_at <= ?", start, end),
      autoReplies: countOutbox("kind = 'auto_reply' AND status = 'sent' AND mode = 'live' AND sent_at >= ? AND sent_at <= ?", start, end),
      greetingSent: countOutbox("kind = 'greeting' AND status = 'sent' AND mode = 'live' AND sent_at >= ? AND sent_at <= ?", start, end),
      simulated: countOutbox("status = 'simulated' AND created_at >= ? AND created_at <= ?", start, end),
    };
  }
  const todayStart = isoDayStart();
  const today = {
    sent: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM outbox_messages WHERE account_id = ? AND status = 'sent' AND mode = 'live' AND sent_at >= ?", accountId, todayStart)?.c ?? 0,
    autoReplies:
      db.get<{ c: number }>("SELECT COUNT(*) AS c FROM outbox_messages WHERE account_id = ? AND kind = 'auto_reply' AND status = 'sent' AND mode = 'live' AND sent_at >= ?", accountId, todayStart)?.c ?? 0,
    simulated:
      db.get<{ c: number }>("SELECT COUNT(*) AS c FROM outbox_messages WHERE account_id = ? AND status = 'simulated' AND created_at >= ?", accountId, todayStart)?.c ?? 0,
  };

  let autoGreeting: DashboardResponse['stream']['autoGreeting'] = null;
  if (session && session.is_live) {
    const run = db.get<RunRow>('SELECT * FROM greeting_runs WHERE account_id = ? AND stream_session_id = ? AND is_auto = 1', accountId, session.id);
    if (run) autoGreeting = { runId: run.id, status: run.status as RunStatus, note: run.note, mode: run.mode as RunMode };
  }

  const recentActions = getRecentActions(db, accountId, 6);
  const queuePending = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM outbox_messages WHERE account_id = ? AND status = 'pending' AND mode = 'live'", accountId)?.c ?? 0;
  const queueSending = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM outbox_messages WHERE account_id = ? AND status = 'sending' AND mode = 'live'", accountId)?.c ?? 0;

  const liveState = channel?.live_state === 'live' ? 'live' : channel ? 'offline' : 'unknown';

  return {
    now: nowIso(),
    automation: {
      masterEnabled: !!settings.master_enabled,
      pausedAll: !!settings.paused_all,
      dryRun: !!settings.dry_run,
      state: settings.paused_all ? 'paused' : !settings.master_enabled ? 'off' : settings.dry_run ? 'dry_run' : 'active',
      activeProfile: profile ? { id: profile.id, name: profile.name } : null,
      autoReplyEnabled: !!ars?.enabled,
      greetingEnabled: !!gs?.enabled,
      targetsEnabled,
    },
    connection,
    stream: {
      state: liveState,
      streamId: channel?.current_stream_id ?? (liveState === 'live' && session?.is_live ? session.stream_id : null),
      startedAt: channel?.stream_started_at ?? (session?.is_live ? session.started_at : null),
      lastReconciledAt: channel?.last_reconciled_at ?? null,
      autoGreeting,
    },
    stats: { session: sessionStats, today },
    queue: { pending: queuePending, sending: queueSending },
    activeRun: getActiveRun(db, accountId),
    lastAction: recentActions[0] ?? null,
    recentActions,
    notify: {
      browser: !!settings.notify_browser,
      errors: !!settings.notify_errors,
      live: !!settings.notify_live,
      autoReply: !!settings.notify_auto_reply,
    },
  };
}

export function getProfileSummaries(db: Db, accountId: string): ProfileSummary[] {
  const settings = getSettingsRow(db, accountId);
  const rows = db.all<ProfileRow & { targets_count: number }>(
    `SELECT p.*, (SELECT COUNT(*) FROM greeting_targets t WHERE t.profile_id = p.id AND t.account_id = p.account_id) AS targets_count
     FROM automation_profiles p WHERE p.account_id = ? ORDER BY p.created_at ASC`,
    accountId,
  );
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    active: p.id === settings.active_profile_id,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    targetsCount: p.targets_count,
  }));
}

export function getSettingsData(db: Db, accountId: string, connection: ConnectionStatus, currentSessionId: string | null): SettingsData {
  const account = getAccount(db, accountId)!;
  const settings = getSettingsRow(db, accountId);
  const sessions: SessionInfo[] = db
    .all<{ id: string; created_at: string; last_seen_at: string; expires_at: string; user_agent: string | null }>(
      `SELECT id, created_at, last_seen_at, expires_at, user_agent FROM sessions
       WHERE account_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC LIMIT 50`,
      accountId,
      nowIso(),
    )
    .map((s) => ({
      id: s.id,
      createdAt: s.created_at,
      lastSeenAt: s.last_seen_at,
      expiresAt: s.expires_at,
      userAgent: s.user_agent,
      current: s.id === currentSessionId,
    }));
  return {
    settings: mapAccountSettings(settings),
    profiles: getProfileSummaries(db, accountId),
    sessions,
    connection,
    account: {
      login: account.login,
      displayName: account.display_name,
      profileImageUrl: account.profile_image_url,
      twitchUserId: account.twitch_user_id,
      createdAt: account.created_at,
    },
  };
}

export function getMe(db: Db, accountId: string, sessionId: string, csrfToken: string, twitchConfigured: boolean): MeResponse {
  const account = getAccount(db, accountId)!;
  return {
    account: { id: account.id, login: account.login, displayName: account.display_name, profileImageUrl: account.profile_image_url },
    csrfToken: csrfToken,
    twitchConfigured,
  };
}

// ------------------------------------------------------------------ history

export interface HistoryFilters {
  from?: string;
  to?: string;
  user?: string;
  category?: string;
  result?: string;
}

function historyWhere(accountId: string, f: HistoryFilters): { sql: string; params: unknown[] } {
  const clauses = ['account_id = ?'];
  const params: unknown[] = [accountId];
  if (f.from) {
    const t = /^\d{4}-\d{2}-\d{2}$/.test(f.from) ? Date.parse(`${f.from}T00:00:00.000Z`) : Date.parse(f.from);
    if (Number.isFinite(t)) {
      clauses.push('occurred_at >= ?');
      params.push(iso(t));
    }
  }
  if (f.to) {
    const t = /^\d{4}-\d{2}-\d{2}$/.test(f.to) ? Date.parse(`${f.to}T23:59:59.999Z`) : Date.parse(f.to);
    if (Number.isFinite(t)) {
      clauses.push('occurred_at <= ?');
      params.push(iso(t));
    }
  }
  if (f.user) {
    clauses.push("user_login LIKE ? ESCAPE '\\'");
    const escaped = normalizeLogin(f.user).replace(/[%_\\]/g, (m) => `\\${m}`);
    params.push(`%${escaped}%`);
  }
  if (f.category) {
    clauses.push('category = ?');
    params.push(f.category);
  }
  if (f.result) {
    clauses.push('result = ?');
    params.push(f.result);
  }
  return { sql: clauses.join(' AND '), params };
}

export function getHistory(db: Db, accountId: string, f: HistoryFilters, page: number, pageSize: number): HistoryResponse {
  const where = historyWhere(accountId, f);
  const total = db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM activity_log WHERE ${where.sql}`, ...where.params)?.c ?? 0;
  const rows = db
    .all<any>(`SELECT ${ACTIVITY_SELECT} FROM activity_log WHERE ${where.sql} ORDER BY occurred_at DESC, rowid DESC LIMIT ? OFFSET ?`, ...where.params, pageSize, (page - 1) * pageSize)
    .map(mapActivityRow);
  return { rows, total, page, pageSize };
}

export function getHistoryForExport(db: Db, accountId: string, f: HistoryFilters, limit = 10000): ActivityRow[] {
  const where = historyWhere(accountId, f);
  return db.all<any>(`SELECT ${ACTIVITY_SELECT} FROM activity_log WHERE ${where.sql} ORDER BY occurred_at DESC, rowid DESC LIMIT ?`, ...where.params, limit).map(mapActivityRow);
}

export function getLastAutoReplyFor(accountId: string, db: Db) {
  return db.get<any>('SELECT occurred_at, result, message FROM activity_log WHERE account_id = ? ORDER BY occurred_at DESC LIMIT 1', accountId) ?? null;
}

export function runCounts(db: Db, runId: string): RunCounts {
  const row = db.get<any>(
    `SELECT COUNT(*) AS total,
       SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN status='sending' THEN 1 ELSE 0 END) AS sending,
       SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) AS sent,
       SUM(CASE WHEN status='simulated' THEN 1 ELSE 0 END) AS simulated,
       SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) AS error,
       SUM(CASE WHEN status='skipped' THEN 1 ELSE 0 END) AS skipped
     FROM greeting_run_items WHERE run_id = ?`,
    runId,
  );
  return {
    total: Number(row?.total ?? 0),
    pending: Number(row?.pending ?? 0),
    sending: Number(row?.sending ?? 0),
    sent: Number(row?.sent ?? 0),
    simulated: Number(row?.simulated ?? 0),
    error: Number(row?.error ?? 0),
    skipped: Number(row?.skipped ?? 0),
  };
}

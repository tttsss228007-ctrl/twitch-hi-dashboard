import {
  DEFAULTS,
  REASON_LABELS,
  RUN_NOTE_LABELS,
  TWITCH_LIMITS,
  TWITCH_LOGIN_RE,
  duplicateKey,
  explainTwitchError,
  matchGreeting,
  normalizeLogin,
  planSchedule,
  renderTemplate,
  type AccountSettings,
  type ConnectionStatus,
  type RunMode,
  type RunReason,
  type RunSummary,
  type Sensitivity,
  type TestRunInput,
} from '@twitch-hi/shared';
import type { AppConfig } from './config';
import { randomToken } from './crypto';
import type { Db } from './db';
import { ApiProblem } from './errors';
import { SseHub, addLog, type NotifyType } from './events';
import {
  getAccount,
  getActiveProfile,
  getAutoReplyRow,
  getChannel,
  getGreetingSettingsRow,
  getRunSummary,
  getSettingsRow,
  getTargets,
  mapAccountSettings,
  type AccountRow,
  type ChannelRow,
  type GreetingSettingsRow,
  type OutboxRow,
  type ProfileRow,
  type RunItemRow,
  type RunRow,
  type SettingsRow,
  type StreamSessionRow,
  type SubRow,
  type TargetRow,
} from './repo';
import {
  NeedsReauthError,
  SUBSCRIPTION_LABELS,
  TwitchApiError,
  TwitchClient,
  TwitchNetworkError,
  subscriptionSpecs,
  type HelixResult,
  type SubscriptionSpec,
} from './twitch';
import { errorMessage, iso, nowIso, parseJson, ts, uuid } from './util';

interface InboxRow {
  message_id: string;
  subscription_type: string;
  subscription_version: string | null;
  message_timestamp: string | null;
  payload: string;
  status: string;
  attempts: number;
  error: string | null;
  received_at: string;
  processed_at: string | null;
}

interface ApiHealth {
  healthy: boolean;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  nextProbeAt: number;
  failures: number;
}

interface TokenInfo {
  login: string;
  userId: string;
  scopes: string[];
  expiresIn: number;
}

function condKey(condition: Record<string, unknown>): string {
  return JSON.stringify(Object.keys(condition).sort().map((k) => [k, String(condition[k])]));
}

function isUniqueViolation(err: unknown): boolean {
  return /UNIQUE constraint failed/i.test(errorMessage(err));
}

/**
 * Core automation engine: EventSub inbox processing, auto replies, greeting runs,
 * outbound queue with Twitch rate/duplicate protection, Pause All / Dry Run and
 * connection reconciliation. One instance per server process.
 */
export class Automation {
  private ticking = false;
  private timer: NodeJS.Timeout | null = null;
  private reconcileTimer: NodeJS.Timeout | null = null;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private inFlight = new Set<string>();
  private apiHealth = new Map<string, ApiHealth>();
  private throttleLog = new Map<string, number>();

  constructor(
    private db: Db,
    private cfg: AppConfig,
    private twitch: TwitchClient,
    private hub: SseHub,
  ) {
    this.twitch.onNeedsReauth = (accountId, reason) => this.handleNeedsReauth(accountId, reason);
  }

  // ------------------------------------------------------------------ lifecycle

  start(): void {
    this.hub.start();
    this.timer = setInterval(() => void this.tick(), this.cfg.tickIntervalMs);
    this.timer.unref?.();
    this.reconcileTimer = setInterval(() => void this.reconcileAll(), this.cfg.reconcileIntervalMs);
    this.reconcileTimer.unref?.();
    this.cleanupTimer = setInterval(() => this.cleanup(), this.cfg.cleanupIntervalMs);
    this.cleanupTimer.unref?.();
    void this.onStartup();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.timer = this.reconcileTimer = this.cleanupTimer = null;
    this.hub.stop();
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      this.processInbox();
      this.processRuns();
      const accounts = this.db.all<{ account_id: string }>("SELECT DISTINCT account_id FROM outbox_messages WHERE status = 'pending'");
      for (const row of accounts) {
        try {
          await this.processOutbox(row.account_id);
        } catch (err) {
          console.error('[outbox]', row.account_id, errorMessage(err));
        }
      }
    } catch (err) {
      console.error('[tick]', errorMessage(err));
    } finally {
      this.ticking = false;
    }
  }

  /** Startup recovery: stuck sends, auto-resume policy, cleanup of active runs, Twitch reconciliation. */
  async onStartup(): Promise<void> {
    const accounts = this.db.all<AccountRow>('SELECT * FROM accounts');
    for (const account of accounts) {
      const accountId = account.id;
      const stuck = this.db.all<OutboxRow>("SELECT * FROM outbox_messages WHERE account_id = ? AND status = 'sending'", accountId);
      for (const ob of stuck) {
        this.finalizeOutbox(ob, {
          status: 'error',
          dropCode: 'unknown_result',
          error: 'Сервер был перезапущен во время отправки: результат неизвестен, повтор не выполнялся, чтобы не создать дубль.',
        });
      }
      const settings = getSettingsRow(this.db, accountId);
      if (!settings.auto_resume && settings.master_enabled) {
        this.db.run('UPDATE account_settings SET master_enabled = 0, updated_at = ? WHERE account_id = ?', nowIso(), accountId);
        addLog(this.db, this.hub, accountId, {
          eventType: 'automation_disabled',
          category: 'automation',
          result: 'warning',
          message: 'После перезапуска сервера автоматизация осталась выключенной: автовозобновление отключено в настройках.',
        });
      }
      const fresh = getSettingsRow(this.db, accountId);
      if (fresh.paused_all) this.stopActiveRuns(accountId, 'paused_all');
      else if (!fresh.master_enabled) this.stopActiveRuns(accountId, 'automation_disabled');
      this.hub.broadcast(accountId, ['dashboard', 'greeting', 'runs', 'history', 'settings']);
      if (this.twitch.configured) {
        try {
          await this.reconcileAccount(accountId);
        } catch (err) {
          console.error('[startup reconcile]', accountId, errorMessage(err));
        }
      }
    }
  }

  private cleanup(): void {
    try {
      const now = Date.now();
      const accounts = this.db.all<{ account_id: string; history_retention_days: number }>('SELECT account_id, history_retention_days FROM account_settings');
      for (const a of accounts) {
        this.db.run('DELETE FROM activity_log WHERE account_id = ? AND occurred_at < ?', a.account_id, iso(now - Math.max(1, a.history_retention_days) * 86_400_000));
      }
      this.db.run("DELETE FROM eventsub_inbox WHERE status <> 'pending' AND received_at < ?", iso(now - 7 * 86_400_000));
      this.db.run("DELETE FROM outbox_messages WHERE status IN ('sent','simulated','error','dropped','cancelled') AND created_at < ?", iso(now - 30 * 86_400_000));
      this.db.run('DELETE FROM oauth_states WHERE expires_at < ?', iso(now - 86_400_000));
      this.db.run('DELETE FROM sessions WHERE expires_at < ?', iso(now - 30 * 86_400_000));
    } catch (err) {
      console.error('[cleanup]', errorMessage(err));
    }
  }

  private logThrottled(accountId: string, key: string, windowMs: number, fn: () => void): void {
    const k = `${accountId}:${key}`;
    const last = this.throttleLog.get(k) ?? 0;
    if (Date.now() - last < windowMs) return;
    this.throttleLog.set(k, Date.now());
    fn();
  }

  // ------------------------------------------------------------------ notifications & api health

  maybeNotify(accountId: string, type: NotifyType, title: string, body: string): void {
    const s = getSettingsRow(this.db, accountId);
    if (!s.notify_browser) return;
    if (type === 'error' && !s.notify_errors) return;
    if (type === 'live' && !s.notify_live) return;
    if (type === 'auto_reply' && !s.notify_auto_reply) return;
    this.hub.send(accountId, 'notify', { type, title, body, at: nowIso() });
  }

  private getApiHealth(accountId: string): ApiHealth {
    let h = this.apiHealth.get(accountId);
    if (!h) {
      h = { healthy: true, lastOkAt: null, lastErrorAt: null, lastError: null, nextProbeAt: 0, failures: 0 };
      this.apiHealth.set(accountId, h);
    }
    return h;
  }

  private markApiOk(accountId: string): void {
    const h = this.getApiHealth(accountId);
    const wasUnhealthy = !h.healthy;
    const now = nowIso();
    h.healthy = true;
    h.failures = 0;
    h.lastOkAt = now;
    h.nextProbeAt = 0;
    if (wasUnhealthy) {
      addLog(this.db, this.hub, accountId, {
        eventType: 'api_recovered',
        category: 'connection',
        result: 'ok',
        message: 'Связь с Twitch API восстановлена — отправка возобновлена.',
      });
      this.hub.broadcast(accountId, ['connection', 'dashboard']);
    }
  }

  private markApiFailure(accountId: string, message: string): void {
    const h = this.getApiHealth(accountId);
    const wasHealthy = h.healthy;
    h.healthy = false;
    h.failures += 1;
    h.lastErrorAt = nowIso();
    h.lastError = message;
    h.nextProbeAt = Date.now() + Math.min(60_000, 8_000 * h.failures);
    if (wasHealthy) {
      addLog(this.db, this.hub, accountId, {
        eventType: 'api_degraded',
        category: 'connection',
        result: 'error',
        message: 'Twitch API недоступен — отправка сообщений приостановлена до восстановления связи.',
        reason: message,
      });
      this.maybeNotify(accountId, 'error', 'Twitch API недоступен', message);
      this.hub.broadcast(accountId, ['connection', 'dashboard']);
    }
  }

  /** Records a failed Twitch call; network / 5xx / 429 failures pause sending until a probe succeeds. */
  private handleCallFailure(accountId: string, err: unknown): void {
    if (err instanceof NeedsReauthError) return;
    if (err instanceof TwitchNetworkError) {
      this.markApiFailure(accountId, err.message);
      return;
    }
    if (err instanceof TwitchApiError && (err.status >= 500 || err.status === 429)) {
      this.markApiFailure(accountId, `Twitch API HTTP ${err.status}${err.code ? `: ${err.code}` : ''}`);
    }
  }

  handleNeedsReauth(accountId: string, reason: string): void {
    addLog(this.db, this.hub, accountId, {
      eventType: 'auth_error',
      category: 'auth',
      result: 'error',
      message: 'Требуется повторная авторизация Twitch: отправка и чтение чата остановлены.',
      reason,
    });
    this.maybeNotify(accountId, 'error', 'Нужна повторная авторизация Twitch', reason);
    this.hub.broadcast(accountId, ['connection', 'dashboard', 'settings']);
  }

  // ------------------------------------------------------------------ connection status

  getConnectionStatus(accountId: string): ConnectionStatus {
    const account = getAccount(this.db, accountId);
    const cred = this.twitch.getCredentials(accountId);
    const channel = getChannel(this.db, accountId);
    const tokenStatus: ConnectionStatus['token']['status'] = !cred
      ? 'missing'
      : cred.status === 'active'
        ? 'active'
        : cred.status === 'revoked'
          ? 'revoked'
          : 'needs_reauth';
    const storedSubs = this.db.all<SubRow>('SELECT * FROM eventsub_subscriptions WHERE account_id = ?', accountId);
    const specs: SubscriptionSpec[] = channel && account ? subscriptionSpecs(channel.channel_id, account.twitch_user_id) : [];
    const subscriptions: ConnectionStatus['subscriptions'] = specs.map((spec) => {
      const row = storedSubs.find((s) => s.type === spec.type);
      return {
        type: spec.type,
        status: row ? row.status : 'missing',
        subscriptionId: row?.subscription_id ?? '',
        revokedReason: row?.revoked_reason ?? null,
      };
    });
    const issues: string[] = [];
    if (!this.twitch.configured) issues.push('Twitch-приложение не настроено на сервере (TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET).');
    if (!cred) issues.push('Twitch-аккаунт не авторизован.');
    else if (tokenStatus === 'needs_reauth') issues.push('Токен Twitch отклонён — требуется повторная авторизация.');
    else if (tokenStatus !== 'active') issues.push('Доступ к Twitch отозван — войдите через Twitch заново.');
    if (!channel) issues.push('Канал для мониторинга не подключён.');
    if (channel && tokenStatus === 'active' && this.twitch.configured) {
      for (const spec of specs) {
        const s = subscriptions.find((x) => x.type === spec.type);
        if (!s || s.status === 'missing') issues.push(`Нет подписки EventSub: ${SUBSCRIPTION_LABELS[spec.type] ?? spec.type}.`);
        else if (s.status === 'revoked') issues.push(`Подписка EventSub отозвана Twitch: ${SUBSCRIPTION_LABELS[spec.type] ?? spec.type}.`);
        else if (s.status !== 'enabled') issues.push(`Подписка EventSub ещё не активна (${s.status}): ${SUBSCRIPTION_LABELS[spec.type] ?? spec.type}.`);
      }
      if (account && channel.login !== account.login) {
        issues.push(
          `Вы подключены как @${account.login}, а канал — ${channel.login}. Twitch разрешит отправку, только если @${account.login} является модератором или VIP этого канала.`,
        );
      }
    }
    const api = this.getApiHealth(accountId);
    if (!api.healthy) issues.push(`Twitch API временно недоступен${api.lastError ? `: ${api.lastError}` : ''}. Отправка приостановлена до восстановления связи.`);
    const chatSub = subscriptions.find((s) => s.type === 'channel.chat.message');
    const chatReady = this.twitch.configured && tokenStatus === 'active' && !!channel && chatSub?.status === 'enabled';
    const ready = chatReady && api.healthy;
    return {
      token: {
        status: tokenStatus === 'missing' ? 'missing' : tokenStatus,
        expiresAt: cred?.expires_at ?? null,
        scopes: cred ? parseJson<string[]>(cred.scopes, []) : [],
        lastCheckedAt: cred?.last_checked_at ?? null,
      },
      channel: {
        connected: !!channel,
        id: channel?.channel_id ?? null,
        login: channel?.login ?? null,
        displayName: channel?.display_name ?? null,
      },
      subscriptions: subscriptions.map(({ type, status, subscriptionId, revokedReason }) => ({ type, status, subscriptionId, revokedReason })),
      webhookLastDeliveryAt: channel?.last_eventsub_delivery_at ?? null,
      api: { healthy: api.healthy, lastOkAt: api.lastOkAt, lastErrorAt: api.lastErrorAt, lastError: api.lastError },
      ready,
      chatReady,
      issues,
    };
  }

  // ------------------------------------------------------------------ webhook secret & subscriptions

  getWebhookSecret(): string {
    if (this.cfg.eventsubSecret) return this.cfg.eventsubSecret;
    const row = this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'eventsub_webhook_secret'");
    if (row?.value) return row.value;
    this.db.run("INSERT OR IGNORE INTO kv (key, value, updated_at) VALUES ('eventsub_webhook_secret', ?, ?)", randomToken(32), nowIso());
    return this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'eventsub_webhook_secret'")!.value;
  }

  markSubscriptionEnabledByVerification(subscriptionId: string): void {
    const res = this.db.run(
      "UPDATE eventsub_subscriptions SET status = 'enabled', revoked_reason = NULL, updated_at = ? WHERE subscription_id = ? AND status <> 'enabled' AND status <> 'revoked'",
      nowIso(),
      subscriptionId,
    );
    if (res.changes > 0) {
      const row = this.db.get<SubRow>('SELECT * FROM eventsub_subscriptions WHERE subscription_id = ?', subscriptionId);
      if (row) this.hub.broadcast(row.account_id, ['connection', 'dashboard', 'settings']);
    }
  }

  async handleSubscriptionRevoked(subscriptionId: string, reason: string | null): Promise<void> {
    const row = this.db.get<SubRow>('SELECT * FROM eventsub_subscriptions WHERE subscription_id = ?', subscriptionId);
    if (!row) return;
    this.db.run("UPDATE eventsub_subscriptions SET status = 'revoked', revoked_reason = ?, updated_at = ? WHERE subscription_id = ?", reason, nowIso(), subscriptionId);
    const label = SUBSCRIPTION_LABELS[row.type] ?? row.type;
    addLog(this.db, this.hub, row.account_id, {
      eventType: 'subscription_revoked',
      category: 'connection',
      result: 'error',
      message: `Twitch отозвал подписку EventSub: ${label}.`,
      reason: reason ?? 'Причина не указана Twitch.',
      details: { type: row.type, subscriptionId },
    });
    this.maybeNotify(row.account_id, 'error', 'Подписка EventSub отозвана', `${label}: ${reason ?? 'причина не указана'}`);
    this.hub.broadcast(row.account_id, ['connection', 'dashboard', 'settings']);
  }

  /**
   * Brings EventSub subscriptions in line with Twitch: removes stale ones, reuses existing
   * remote subscriptions with exactly matching conditions, creates the missing ones.
   */
  async ensureSubscriptions(accountId: string): Promise<void> {
    const account = getAccount(this.db, accountId);
    const channel = getChannel(this.db, accountId);
    if (!account || !channel) return;
    const specs = subscriptionSpecs(channel.channel_id, account.twitch_user_id);
    const specByType = new Map(specs.map((s) => [s.type, s]));
    const remote = await this.twitch.listSubscriptions();
    const remoteById = new Map<string, any>(remote.map((r) => [String(r.id), r]));
    const usedRemote = new Set<string>();
    const errors: string[] = [];
    let changed = false;
    const stored = this.db.all<SubRow>('SELECT * FROM eventsub_subscriptions WHERE account_id = ?', accountId);
    const keptTypes = new Set<string>();

    for (const row of stored) {
      const spec = specByType.get(row.type);
      const condMatches = !!spec && condKey(spec.condition) === condKey(parseJson<Record<string, unknown>>(row.condition, {}));
      const remoteSub = remoteById.get(row.subscription_id);
      const remoteOk = remoteSub && (remoteSub.status === 'enabled' || String(remoteSub.status).startsWith('webhook_callback_verification'));
      if (spec && condMatches && remoteOk) {
        usedRemote.add(row.subscription_id);
        keptTypes.add(row.type);
        if (remoteSub.status !== row.status) {
          this.db.run('UPDATE eventsub_subscriptions SET status = ?, updated_at = ? WHERE subscription_id = ?', String(remoteSub.status), nowIso(), row.subscription_id);
          changed = true;
        }
        continue;
      }
      if (spec && condMatches && remoteSub) {
        try {
          await this.twitch.deleteSubscription(row.subscription_id);
        } catch {
          /* stale subscription may already be gone */
        }
      }
      this.db.run('DELETE FROM eventsub_subscriptions WHERE subscription_id = ?', row.subscription_id);
      changed = true;
    }

    for (const spec of specs) {
      if (keptTypes.has(spec.type)) continue;
      const key = condKey(spec.condition);
      const match = remote.find((r) => {
        const id = String(r.id);
        return (
          !usedRemote.has(id) &&
          r.type === spec.type &&
          condKey(r.condition ?? {}) === key &&
          (r.status === 'enabled' || String(r.status).startsWith('webhook_callback_verification')) &&
          !this.db.get('SELECT 1 AS x FROM eventsub_subscriptions WHERE subscription_id = ?', id)
        );
      });
      if (match) {
        const now = nowIso();
        this.db.run(
          `INSERT INTO eventsub_subscriptions (account_id, subscription_id, type, version, condition, status, revoked_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          accountId,
          String(match.id),
          spec.type,
          spec.version,
          JSON.stringify(spec.condition),
          String(match.status),
          now,
          now,
        );
        usedRemote.add(String(match.id));
        keptTypes.add(spec.type);
        changed = true;
        continue;
      }
      try {
        const created = await this.twitch.createSubscription(accountId, spec, this.getWebhookSecret());
        const now = nowIso();
        this.db.run(
          `INSERT OR REPLACE INTO eventsub_subscriptions (account_id, subscription_id, type, version, condition, status, revoked_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          accountId,
          created.subscriptionId,
          spec.type,
          spec.version,
          JSON.stringify(spec.condition),
          created.status,
          now,
          now,
        );
        keptTypes.add(spec.type);
        changed = true;
      } catch (err) {
        if (err instanceof NeedsReauthError || err instanceof TwitchNetworkError) throw err;
        if (err instanceof TwitchApiError && (err.status >= 500 || err.status === 429)) throw err;
        errors.push(`${SUBSCRIPTION_LABELS[spec.type] ?? spec.type}: ${errorMessage(err)}`);
      }
    }

    if (changed) {
      addLog(this.db, this.hub, accountId, {
        eventType: 'subscriptions_updated',
        category: 'connection',
        result: errors.length ? 'warning' : 'ok',
        message: errors.length ? 'Подписки EventSub синхронизированы не полностью.' : 'Подписки EventSub синхронизированы с Twitch.',
        reason: errors.length ? errors.join('; ') : null,
        details: { expected: specs.length, errors },
      });
      this.hub.broadcast(accountId, ['connection', 'dashboard', 'settings']);
    }
    if (errors.length) throw new TwitchApiError(errors.join('; '), 400, 'subscription_error');
  }

  // ------------------------------------------------------------------ channels

  async connectChannel(accountId: string, rawLogin: string): Promise<{ connection: ConnectionStatus; warnings: string[] }> {
    if (!this.twitch.configured) throw new ApiProblem(400, 'twitch_not_configured', 'Twitch-приложение не настроено на сервере.');
    const login = normalizeLogin(rawLogin);
    if (!TWITCH_LOGIN_RE.test(login)) throw new ApiProblem(400, 'bad_login', 'Некорректный Twitch-ник канала.');
    let users;
    try {
      users = await this.twitch.getUsersByLogin([login]);
    } catch (err) {
      this.handleCallFailure(accountId, err);
      if (err instanceof TwitchApiError && err.status === 401) throw new ApiProblem(502, 'twitch_auth', 'Не удалось авторизоваться в Twitch API (проверьте TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET).');
      throw new ApiProblem(502, 'twitch_unavailable', `Не удалось проверить канал на Twitch: ${errorMessage(err)}`);
    }
    const user = users[0];
    if (!user) throw new ApiProblem(404, 'channel_not_found', `Канал «${login}» не найден на Twitch.`);
    const existing = getChannel(this.db, accountId);
    if (existing && existing.channel_id !== user.id) {
      await this.removeChannelInternal(accountId, 'config_changed');
    }
    const now = nowIso();
    this.db.run(
      `INSERT INTO twitch_channels (account_id, channel_id, login, display_name, live_state, connected_at)
       VALUES (?, ?, ?, ?, 'unknown', ?)
       ON CONFLICT(account_id) DO UPDATE SET channel_id = excluded.channel_id, login = excluded.login, display_name = excluded.display_name, connected_at = excluded.connected_at`,
      accountId,
      user.id,
      user.login,
      user.displayName,
      now,
    );
    if (!existing || existing.channel_id !== user.id) {
      addLog(this.db, this.hub, accountId, {
        eventType: 'channel_connected',
        category: 'connection',
        result: 'ok',
        message: `Канал ${user.displayName} (@${user.login}) подключён для мониторинга.`,
        details: { channelId: user.id, login: user.login },
      });
    }
    this.hub.broadcast(accountId, ['connection', 'dashboard', 'settings']);
    const warnings: string[] = [];
    try {
      await this.ensureSubscriptions(accountId);
    } catch (err) {
      this.handleCallFailure(accountId, err);
      warnings.push(`Не удалось создать подписки EventSub: ${errorMessage(err)}`);
      this.logThrottled(accountId, 'connect-subs', 60_000, () => {
        addLog(this.db, this.hub, accountId, {
          eventType: 'subscriptions_updated',
          category: 'connection',
          result: 'error',
          message: 'Не удалось создать подписки EventSub для канала.',
          reason: errorMessage(err),
        });
      });
    }
    try {
      await this.reconcileLiveState(accountId, 'channel_connected');
    } catch (err) {
      this.handleCallFailure(accountId, err);
      warnings.push(`Не удалось получить состояние стрима: ${errorMessage(err)}`);
    }
    return { connection: this.getConnectionStatus(accountId), warnings };
  }

  private async removeChannelInternal(accountId: string, code: string): Promise<void> {
    const channel = getChannel(this.db, accountId);
    if (!channel) return;
    const subs = this.db.all<SubRow>('SELECT * FROM eventsub_subscriptions WHERE account_id = ?', accountId);
    for (const sub of subs) {
      try {
        await this.twitch.deleteSubscription(sub.subscription_id);
      } catch {
        /* remote subscription may already be gone */
      }
      this.db.run('DELETE FROM eventsub_subscriptions WHERE subscription_id = ?', sub.subscription_id);
    }
    const now = nowIso();
    const sessions = this.db.all<StreamSessionRow>('SELECT * FROM stream_sessions WHERE account_id = ? AND is_live = 1', accountId);
    this.db.run('UPDATE stream_sessions SET is_live = 0, ended_at = ? WHERE account_id = ? AND is_live = 1', now, accountId);
    this.db.run('DELETE FROM twitch_channels WHERE account_id = ?', accountId);
    for (const s of sessions) this.stopRunsForSession(s.id, code);
    this.stopActiveRuns(accountId, code);
  }

  async disconnectChannel(accountId: string): Promise<ConnectionStatus> {
    const channel = getChannel(this.db, accountId);
    if (!channel) return this.getConnectionStatus(accountId);
    await this.removeChannelInternal(accountId, 'config_changed');
    addLog(this.db, this.hub, accountId, {
      eventType: 'channel_disconnected',
      category: 'connection',
      result: 'info',
      message: `Канал ${channel.login} отключён. Незавершённые отправки отменены.`,
    });
    this.hub.broadcast(accountId, ['connection', 'dashboard', 'settings', 'greeting', 'runs', 'history']);
    return this.getConnectionStatus(accountId);
  }

  /** Removes Twitch-side resources before deleting the account. */
  async releaseTwitchResources(accountId: string | null, tokens: Array<string | null>): Promise<void> {
    if (!this.twitch.configured) return;
    if (accountId) {
      const subs = this.db.all<SubRow>('SELECT * FROM eventsub_subscriptions WHERE account_id = ?', accountId);
      for (const sub of subs) {
        try {
          await this.twitch.deleteSubscription(sub.subscription_id);
        } catch {
          /* best effort */
        }
      }
    }
    for (const token of tokens) {
      if (token) await this.twitch.revokeToken(token);
    }
  }

  // ------------------------------------------------------------------ reconcile & health check

  private async reconcileAll(): Promise<void> {
    if (!this.twitch.configured) return;
    const rows = this.db.all<{ account_id: string }>('SELECT account_id FROM twitch_channels');
    for (const row of rows) {
      try {
        await this.reconcileAccount(row.account_id);
      } catch (err) {
        console.error('[reconcile]', row.account_id, errorMessage(err));
      }
    }
  }

  async reconcileAccount(accountId: string): Promise<void> {
    if (!this.twitch.configured) return;
    const cred = this.twitch.getCredentials(accountId);
    if (!cred || cred.status !== 'active') return;
    if (!getChannel(this.db, accountId)) return;
    try {
      await this.ensureSubscriptions(accountId);
      await this.reconcileLiveState(accountId, 'helix_reconcile');
    } catch (err) {
      if (err instanceof NeedsReauthError) return;
      this.handleCallFailure(accountId, err);
      const msg = errorMessage(err);
      this.logThrottled(accountId, `reconcile:${msg.slice(0, 80)}`, 5 * 60_000, () => {
        addLog(this.db, this.hub, accountId, {
          eventType: 'connection_error',
          category: 'connection',
          result: 'error',
          message: 'Не удалось синхронизировать подключение с Twitch.',
          reason: msg,
        });
        this.maybeNotify(accountId, 'error', 'Проблема с подключением Twitch', msg);
      });
      this.hub.broadcast(accountId, ['connection', 'dashboard', 'settings']);
    }
  }

  async reconcileLiveState(accountId: string, reasonHint: RunReason = 'helix_reconcile'): Promise<void> {
    const channel = getChannel(this.db, accountId);
    if (!channel || !this.twitch.configured) return;
    let live;
    try {
      live = await this.twitch.getLiveStream(channel.channel_id);
      this.markApiOk(accountId);
    } catch (err) {
      this.handleCallFailure(accountId, err);
      throw err;
    }
    const now = nowIso();
    this.db.run('UPDATE twitch_channels SET last_reconciled_at = ? WHERE account_id = ?', now, accountId);
    // Channel may have been switched while the request was in flight.
    const fresh = getChannel(this.db, accountId);
    if (!fresh || fresh.channel_id !== channel.channel_id) return;
    if (live) this.markStreamLive(accountId, { streamId: live.id, startedAt: live.startedAt }, { source: 'helix', reason: reasonHint });
    else this.markStreamOffline(accountId, 'helix');
  }

  async checkConnection(accountId: string): Promise<{ connection: ConnectionStatus; checks: Array<{ name: string; ok: boolean; detail: string }> }> {
    if (!this.twitch.configured) throw new ApiProblem(400, 'twitch_not_configured', 'Twitch-приложение не настроено на сервере.');
    const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
    let tokenOk = false;
    let tokenDetail = '';
    try {
      const info: TokenInfo | null = await this.twitch.validateAccountToken(accountId);
      tokenOk = !!info;
      tokenDetail = info ? `Токен действителен для @${info.login}. Разрешения: ${info.scopes.join(', ') || '—'}` : 'Токен недействителен.';
      if (tokenOk) this.markApiOk(accountId);
    } catch (err) {
      tokenDetail = err instanceof NeedsReauthError ? 'Требуется повторная авторизация Twitch.' : errorMessage(err);
      this.handleCallFailure(accountId, err);
    }
    checks.push({ name: 'OAuth-токен', ok: tokenOk, detail: tokenDetail });

    let subsOk = false;
    let subsDetail = '';
    if (tokenOk) {
      try {
        await this.ensureSubscriptions(accountId);
        const c = this.getConnectionStatus(accountId);
        subsOk = c.subscriptions.length > 0 && c.subscriptions.every((s) => s.status === 'enabled');
        subsDetail = subsOk
          ? 'Все подписки EventSub активны.'
          : c.issues.filter((i) => /EventSub/i.test(i)).join(' ') || 'Подписки ещё проходят верификацию Twitch.';
      } catch (err) {
        subsDetail = errorMessage(err);
        this.handleCallFailure(accountId, err);
      }
    } else {
      subsDetail = 'Пропущено: токен недействителен.';
    }
    checks.push({ name: 'EventSub-подписки', ok: subsOk, detail: subsDetail });

    let streamOk = false;
    let streamDetail = '';
    if (tokenOk) {
      try {
        await this.reconcileLiveState(accountId, 'helix_reconcile');
        const c = getChannel(this.db, accountId);
        streamOk = true;
        streamDetail = c?.live_state === 'live' ? `Стрим идёт (stream id ${c.current_stream_id}).` : 'Стрим не идёт (Offline).';
      } catch (err) {
        streamDetail = errorMessage(err);
      }
    } else {
      streamDetail = 'Пропущено: токен недействителен.';
    }
    checks.push({ name: 'Состояние стрима', ok: streamOk, detail: streamDetail });

    const connection = this.getConnectionStatus(accountId);
    const allOk = checks.every((c) => c.ok) && connection.ready;
    addLog(this.db, this.hub, accountId, {
      eventType: 'connection_check',
      category: 'connection',
      result: allOk ? 'ok' : 'warning',
      message: allOk ? 'Проверка подключения: всё готово к работе.' : 'Проверка подключения выявила проблемы.',
      reason: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join(' ') || null,
      details: { checks, ready: connection.ready },
    });
    this.hub.broadcast(accountId, ['connection', 'dashboard', 'settings', 'greeting', 'runs']);
    return { connection, checks };
  }

  // ------------------------------------------------------------------ automation switches

  setMasterEnabled(accountId: string, enabled: boolean): AccountSettings {
    const s = getSettingsRow(this.db, accountId);
    if (!!s.master_enabled === enabled) return mapAccountSettings(s);
    this.db.run('UPDATE account_settings SET master_enabled = ?, updated_at = ? WHERE account_id = ?', enabled ? 1 : 0, nowIso(), accountId);
    addLog(this.db, this.hub, accountId, {
      eventType: enabled ? 'automation_enabled' : 'automation_disabled',
      category: 'automation',
      result: enabled ? 'ok' : 'warning',
      message: enabled ? 'Автоматизация включена.' : 'Автоматизация выключена — новые действия не выполняются.',
    });
    if (!enabled) this.stopActiveRuns(accountId, 'automation_disabled');
    this.hub.broadcast(accountId, ['dashboard', 'settings', 'greeting', 'autoReply', 'runs', 'connection']);
    return mapAccountSettings(getSettingsRow(this.db, accountId));
  }

  pauseAll(accountId: string): AccountSettings {
    const s = getSettingsRow(this.db, accountId);
    if (s.paused_all) return mapAccountSettings(s);
    this.db.run('UPDATE account_settings SET paused_all = 1, updated_at = ? WHERE account_id = ?', nowIso(), accountId);
    addLog(this.db, this.hub, accountId, {
      eventType: 'automation_paused',
      category: 'automation',
      result: 'warning',
      message: 'Pause All: автоматизация приостановлена, ожидающие отправки отменены и не будут возобновлены задним числом.',
    });
    this.stopActiveRuns(accountId, 'paused_all');
    this.hub.broadcast(accountId, ['dashboard', 'settings', 'greeting', 'autoReply', 'runs', 'connection']);
    return mapAccountSettings(getSettingsRow(this.db, accountId));
  }

  resumeAll(accountId: string): AccountSettings {
    const s = getSettingsRow(this.db, accountId);
    if (!s.paused_all) return mapAccountSettings(s);
    this.db.run('UPDATE account_settings SET paused_all = 0, updated_at = ? WHERE account_id = ?', nowIso(), accountId);
    addLog(this.db, this.hub, accountId, {
      eventType: 'automation_resumed',
      category: 'automation',
      result: 'ok',
      message: 'Pause All снят. Отменённые ранее действия не возобновляются; новые события обрабатываются по правилам.',
    });
    this.hub.broadcast(accountId, ['dashboard', 'settings', 'greeting', 'autoReply', 'runs', 'connection']);
    return mapAccountSettings(getSettingsRow(this.db, accountId));
  }

  setDryRun(accountId: string, enabled: boolean): AccountSettings {
    const s = getSettingsRow(this.db, accountId);
    if (!!s.dry_run === enabled) return mapAccountSettings(s);
    this.db.run('UPDATE account_settings SET dry_run = ?, updated_at = ? WHERE account_id = ?', enabled ? 1 : 0, nowIso(), accountId);
    addLog(this.db, this.hub, accountId, {
      eventType: enabled ? 'dry_run_enabled' : 'dry_run_disabled',
      category: 'automation',
      result: enabled ? 'warning' : 'info',
      message: enabled
        ? 'Включён режим Dry Run: новые действия только симулируются, сообщения в Twitch не отправляются.'
        : 'Режим Dry Run выключен: новые действия выполняются реально. Ранее симулированные задачи не становятся реальными.',
    });
    if (enabled) this.stopActiveRuns(accountId, 'dry_run_enabled');
    this.hub.broadcast(accountId, ['dashboard', 'settings', 'greeting', 'autoReply', 'runs', 'connection', 'history']);
    return mapAccountSettings(getSettingsRow(this.db, accountId));
  }

  // ------------------------------------------------------------------ greeting runs: creation

  private insertSkippedAutoRun(accountId: string, profile: ProfileRow, channel: ChannelRow, session: StreamSessionRow, reason: RunReason, skip: string): void {
    const runId = uuid();
    const now = nowIso();
    const label = RUN_NOTE_LABELS[skip] ?? skip;
    try {
      this.db.tx(() => {
        this.db.run(
          `INSERT INTO greeting_runs (id, account_id, profile_id, channel_id, stream_session_id, reason, mode, is_auto, status, note, created_at, started_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'cancelled', ?, ?, NULL, ?)`,
          runId,
          accountId,
          profile.id,
          channel.channel_id,
          session.id,
          reason,
          'live',
          skip,
          now,
          now,
        );
        addLog(this.db, this.hub, accountId, {
          eventType: 'greeting_run_cancelled',
          category: 'greeting',
          result: 'skipped',
          profileId: profile.id,
          streamSessionId: session.id,
          runId,
          message: `Автозапуск приветствия не выполнен: ${label}. Для рассылки в текущем стриме используйте ручной запуск.`,
          code: skip,
          details: { reason, auto: true, skippedBecause: skip },
        });
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }

  private evaluateAutoGreeting(accountId: string, session: StreamSessionRow, reason: RunReason): RunSummary | null {
    const existing = this.db.get<RunRow>('SELECT * FROM greeting_runs WHERE account_id = ? AND stream_session_id = ? AND is_auto = 1', accountId, session.id);
    if (existing) return null;
    const settings = getSettingsRow(this.db, accountId);
    const profile = getActiveProfile(this.db, accountId);
    const channel = getChannel(this.db, accountId);
    if (!profile || !channel) return null;
    const gs = getGreetingSettingsRow(this.db, accountId, profile.id);
    const targets = getTargets(this.db, accountId, profile.id).filter((t) => t.enabled);
    let skip: string | null = null;
    if (!settings.master_enabled) skip = 'automation_off';
    else if (settings.paused_all) skip = 'paused_all';
    else if (!gs.enabled) skip = 'greeting_disabled';
    else if (!targets.length) skip = 'no_targets';
    try {
      if (skip) {
        this.insertSkippedAutoRun(accountId, profile, channel, session, reason, skip);
        this.hub.broadcast(accountId, ['greeting', 'runs', 'dashboard']);
        return null;
      }
      const mode: RunMode = settings.dry_run ? 'dry_run' : 'live';
      return this.createRun({ accountId, profile, channel, sessionId: session.id, reason, mode, isAuto: true, targets, gs, settings });
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  private createRun(p: {
    accountId: string;
    profile: ProfileRow;
    channel: ChannelRow;
    sessionId: string | null;
    reason: RunReason;
    mode: RunMode;
    isAuto: boolean;
    targets: TargetRow[];
    gs: GreetingSettingsRow;
    settings: SettingsRow;
  }): RunSummary {
    const runId = uuid();
    const now = nowIso();
    const items = p.targets.map((t, idx) => ({
      id: uuid(),
      targetId: t.id,
      login: t.login,
      displayName: t.display_name,
      message: renderTemplate(t.message ?? p.gs.default_message, t.display_name || t.login),
      delaySeconds: t.delay_seconds ?? p.gs.default_delay_seconds,
      sortOrder: idx,
    }));
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO greeting_runs (id, account_id, profile_id, channel_id, stream_session_id, reason, mode, is_auto, status, note, created_at, started_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', NULL, ?, ?, NULL)`,
        runId,
        p.accountId,
        p.profile.id,
        p.channel.channel_id,
        p.sessionId,
        p.reason,
        p.mode,
        p.isAuto ? 1 : 0,
        now,
        p.mode === 'live' ? now : null,
      );
      for (const it of items) {
        this.db.run(
          `INSERT INTO greeting_run_items (id, run_id, account_id, target_id, login, display_name, message, delay_seconds, sort_order, status, channel_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          it.id,
          runId,
          p.accountId,
          it.targetId,
          it.login,
          it.displayName,
          it.message,
          it.delaySeconds,
          it.sortOrder,
          p.channel.channel_id,
          now,
        );
      }
      addLog(this.db, this.hub, p.accountId, {
        eventType: 'greeting_run_started',
        category: 'greeting',
        result: p.mode === 'dry_run' ? 'simulated' : 'started',
        profileId: p.profile.id,
        streamSessionId: p.sessionId,
        runId,
        message: `Запуск приветствия (${REASON_LABELS[p.reason] ?? p.reason}): ${items.length} получ.${p.mode === 'dry_run' ? ' · режим Dry Run (симуляция)' : ''}`,
        details: { reason: p.reason, mode: p.mode, auto: p.isAuto, recipients: items.length, channel: p.channel.login },
      });
    });
    if (p.mode === 'dry_run') this.simulateRun(runId);
    this.hub.broadcast(p.accountId, ['greeting', 'runs', 'dashboard']);
    return getRunSummary(this.db, p.accountId, runId)!;
  }

  /** Dry Run: computes the full schedule with Twitch limits, stores simulated items — no API calls. */
  private simulateRun(runId: string): void {
    const run = this.db.get<RunRow>('SELECT * FROM greeting_runs WHERE id = ?', runId);
    if (!run) return;
    const settings = getSettingsRow(this.db, run.account_id);
    const items = this.db.all<RunItemRow>('SELECT * FROM greeting_run_items WHERE run_id = ? ORDER BY sort_order ASC, rowid ASC', runId);
    if (!items.length) {
      this.db.run("UPDATE greeting_runs SET status = 'completed', completed_at = ?, note = COALESCE(note, 'dry_run') WHERE id = ?", nowIso(), runId);
      return;
    }
    const startAt = ts(run.created_at);
    const existing = this.db
      .all<{ message: string; sent_at: string }>(
        "SELECT message, sent_at FROM outbox_messages WHERE account_id = ? AND status = 'sent' AND mode = 'live' AND sent_at >= ? ORDER BY sent_at ASC",
        run.account_id,
        iso(startAt - 5 * 60_000),
      )
      .map((r) => ({ message: r.message, sentAt: ts(r.sent_at) }));
    const plan = planSchedule(
      items.map((it) => ({ key: it.id, message: it.message, delaySeconds: it.delay_seconds })),
      {
        startAt,
        duplicateGuardSeconds: Math.max(settings.duplicate_guard_seconds, TWITCH_LIMITS.duplicateMessageSeconds + 1),
        rateLimit: Math.min(settings.rate_limit_per_30s, TWITCH_LIMITS.chatMessagesPer30s),
        rateWindowSeconds: DEFAULTS.rateWindowSeconds,
        existing,
      },
    );
    const sendAt = new Map(plan.map((p) => [p.key, p.sendAt]));
    const now = nowIso();
    this.db.tx(() => {
      for (const it of items) {
        const at = iso(sendAt.get(it.id) ?? Date.now());
        const obId = uuid();
        this.db.run(
          `INSERT OR IGNORE INTO outbox_messages (id, account_id, profile_id, kind, mode, idempotency_key, channel_id, run_id, run_item_id, recipient_login, message, not_before, status, planned_at, created_at, updated_at)
           VALUES (?, ?, ?, 'greeting', 'dry_run', ?, ?, ?, ?, ?, ?, ?, 'simulated', ?, ?, ?)`,
          obId,
          run.account_id,
          run.profile_id,
          `greet:${it.id}`,
          run.channel_id,
          run.id,
          it.id,
          it.login,
          it.message,
          at,
          at,
          now,
          now,
        );
        this.db.run(
          "UPDATE greeting_run_items SET status = 'simulated', started_at = ?, finished_at = ?, planned_at = ?, outbox_id = ? WHERE id = ?",
          at,
          at,
          at,
          obId,
          it.id,
        );
        addLog(this.db, this.hub, run.account_id, {
          eventType: 'greeting_message',
          category: 'greeting',
          result: 'simulated',
          profileId: run.profile_id,
          streamSessionId: run.stream_session_id,
          userLogin: it.login,
          message: it.message,
          outboxId: obId,
          runId: run.id,
          details: { plannedAt: at, delaySeconds: it.delay_seconds, dryRun: true, simulation: true },
        });
      }
      const lastPlannedAt = plan.length ? iso(plan[plan.length - 1].sendAt) : now;
      const firstPlannedAt = plan.length ? iso(plan[0].sendAt) : now;
      this.db.run("UPDATE greeting_runs SET status = 'completed', completed_at = ?, note = 'dry_run' WHERE id = ?", now, runId);
      addLog(this.db, this.hub, run.account_id, {
        eventType: 'greeting_run_completed',
        category: 'greeting',
        result: 'simulated',
        profileId: run.profile_id,
        streamSessionId: run.stream_session_id,
        runId: run.id,
        message: `Симуляция приветствия завершена: ${items.length} сообщений, последнее запланировано на ${new Date(lastPlannedAt).toLocaleTimeString('ru-RU')}. Реальные сообщения не отправлялись.`,
        details: { dryRun: true, recipients: items.length, firstPlannedAt, lastPlannedAt },
      });
    });
    this.hub.broadcast(run.account_id, ['greeting', 'runs', 'dashboard']);
  }

  startManualRun(accountId: string, input: TestRunInput): RunSummary {
    const channel = getChannel(this.db, accountId);
    if (!channel) throw new ApiProblem(400, 'channel_required', 'Сначала подключите канал Twitch в настройках.');
    const settings = getSettingsRow(this.db, accountId);
    const profile = getActiveProfile(this.db, accountId);
    if (!profile) throw new ApiProblem(400, 'profile_required', 'Активный профиль не найден.');
    if (input.mode === 'live') {
      if (!settings.master_enabled) {
        throw new ApiProblem(409, 'automation_off', 'Автоматизация выключена. Включите её на главной панели, чтобы запустить реальную отправку.');
      }
      if (settings.paused_all) {
        throw new ApiProblem(409, 'paused_all', 'Активен режим Pause All. Снимите паузу, чтобы запустить реальную отправку.');
      }
      const running = this.db.get<RunRow>("SELECT * FROM greeting_runs WHERE account_id = ? AND status = 'running' AND mode = 'live' LIMIT 1", accountId);
      if (running) throw new ApiProblem(409, 'run_in_progress', 'Уже выполняется другой запуск приветствия. Дождитесь завершения или отмените его.');
      const conn = this.getConnectionStatus(accountId);
      if (!conn.ready) {
        throw new ApiProblem(409, 'not_connected', `Отправка недоступна: ${conn.issues[0] ?? 'нет соединения с Twitch'}`);
      }
    }
    const gs = getGreetingSettingsRow(this.db, accountId, profile.id);
    let targets = getTargets(this.db, accountId, profile.id).filter((t) => t.enabled);
    if (input.scope === 'selected') {
      const set = new Set(input.targetIds ?? []);
      targets = targets.filter((t) => set.has(t.id));
    } else if (input.scope === 'first_n') {
      targets = targets.slice(0, Math.max(1, input.limit ?? 1));
    }
    if (!targets.length) {
      throw new ApiProblem(400, 'no_targets', input.scope === 'all' ? 'Нет активных получателей: добавьте пользователей и включите их.' : 'Среди выбранных получателей нет активных.');
    }
    const sessionId =
      channel.live_state === 'live' && channel.current_stream_id
        ? (this.db.get<StreamSessionRow>('SELECT * FROM stream_sessions WHERE account_id = ? AND channel_id = ? AND stream_id = ? AND is_live = 1', accountId, channel.channel_id, channel.current_stream_id)?.id ?? null)
        : null;
    return this.createRun({
      accountId,
      profile,
      channel,
      sessionId,
      reason: 'manual_test',
      mode: input.mode,
      isAuto: false,
      targets,
      gs,
      settings,
    });
  }

  cancelRun(accountId: string, runId: string): RunSummary {
    if (runId === 'active') {
      const active = this.db.get<RunRow>("SELECT * FROM greeting_runs WHERE account_id = ? AND status = 'running' ORDER BY created_at ASC LIMIT 1", accountId);
      if (!active) throw new ApiProblem(404, 'not_found', 'Активный запуск не найден.');
      runId = active.id;
    }
    const run = this.db.get<RunRow>('SELECT * FROM greeting_runs WHERE id = ? AND account_id = ?', runId, accountId);
    if (!run) throw new ApiProblem(404, 'not_found', 'Запуск не найден.');
    if (run.status !== 'running') throw new ApiProblem(409, 'already_finished', 'Запуск уже завершён.');
    this.stopRun(runId, 'cancelled_by_user');
    this.hub.broadcast(accountId, ['greeting', 'runs', 'dashboard']);
    return getRunSummary(this.db, accountId, runId)!;
  }

  // ------------------------------------------------------------------ stopping runs & outbox rows

  private stopActiveRuns(accountId: string, code: string): void {
    const runs = this.db.all<RunRow>("SELECT * FROM greeting_runs WHERE account_id = ? AND status = 'running'", accountId);
    for (const run of runs) this.stopRun(run.id, code);
    const loose = this.db.all<OutboxRow>("SELECT * FROM outbox_messages WHERE account_id = ? AND status IN ('pending','sending') AND mode = 'live' AND run_item_id IS NULL", accountId);
    if (loose.length) this.cancelOutboxRows(loose, code);
  }

  private stopRun(runId: string, code: string): void {
    const run = this.db.get<RunRow>('SELECT * FROM greeting_runs WHERE id = ?', runId);
    if (!run || run.status !== 'running') return;
    this.db.run('UPDATE greeting_runs SET note = COALESCE(note, ?) WHERE id = ?', code, runId);
    this.skipPendingRunItems(runId, code);
    this.settleRun(runId);
  }

  private stopRunsForSession(sessionId: string, code: string): void {
    const runs = this.db.all<RunRow>("SELECT * FROM greeting_runs WHERE stream_session_id = ? AND status = 'running'", sessionId);
    for (const run of runs) this.stopRun(run.id, code);
  }

  private skipPendingRunItems(runId: string, code: string): void {
    const items = this.db.all<RunItemRow>("SELECT * FROM greeting_run_items WHERE run_id = ? AND status IN ('pending','sending')", runId);
    const rowsToCancel: OutboxRow[] = [];
    const now = nowIso();
    for (const it of items) {
      if (it.status === 'pending') {
        this.db.run(
          "UPDATE greeting_run_items SET status = 'skipped', error_code = ?, error_reason = ?, finished_at = ? WHERE id = ? AND status = 'pending'",
          code,
          explainTwitchError(code),
          now,
          it.id,
        );
        continue;
      }
      const ob = it.outbox_id ? this.db.get<OutboxRow>('SELECT * FROM outbox_messages WHERE id = ?', it.outbox_id) : null;
      if (!ob) {
        this.db.run(
          "UPDATE greeting_run_items SET status = 'error', error_code = 'outbox_missing', error_reason = ?, finished_at = ? WHERE id = ? AND status = 'sending'",
          explainTwitchError('outbox_missing'),
          now,
          it.id,
        );
        continue;
      }
      if (ob.status === 'pending' || (ob.status === 'sending' && !this.inFlight.has(ob.id))) {
        rowsToCancel.push(ob);
        continue;
      }
      if (ob.status === 'sending') continue; // in-flight HTTP request: let it finish and record the real outcome
      this.applyOutboxToItem(ob);
    }
    if (rowsToCancel.length) this.cancelOutboxRows(rowsToCancel, code);
  }

  private cancelOutboxRows(rows: OutboxRow[], code: string): void {
    const now = nowIso();
    const reason = explainTwitchError(code);
    const runIds = new Set<string>();
    const accounts = new Set<string>();
    this.db.tx(() => {
      for (const ob of rows) {
        if (this.inFlight.has(ob.id)) continue;
        const res = this.db.run(
          "UPDATE outbox_messages SET status = 'cancelled', drop_code = ?, error = ?, updated_at = ? WHERE id = ? AND status IN ('pending','sending')",
          code,
          reason,
          now,
          ob.id,
        );
        if (res.changes === 0) continue;
        this.db.run("UPDATE activity_log SET result = 'cancelled', code = ?, reason = ? WHERE outbox_id = ? AND result IN ('queued','simulated')", code, reason, ob.id);
        if (ob.run_item_id) {
          this.db.run(
            "UPDATE greeting_run_items SET status = 'skipped', error_code = ?, error_reason = ?, finished_at = ? WHERE id = ? AND status IN ('pending','sending')",
            code,
            reason,
            now,
            ob.run_item_id,
          );
        }
        if (ob.run_id) runIds.add(ob.run_id);
        accounts.add(ob.account_id);
      }
    });
    for (const runId of runIds) this.settleRun(runId);
    for (const a of accounts) this.hub.broadcast(a, ['dashboard', 'history', 'runs', 'greeting', 'autoReply']);
  }

  private settleRun(runId: string): void {
    const run = this.db.get<RunRow>('SELECT * FROM greeting_runs WHERE id = ?', runId);
    if (!run || run.status !== 'running') return;
    const remaining = this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM greeting_run_items WHERE run_id = ? AND status IN ('pending','sending')", runId)?.c ?? 0;
    if (remaining > 0) return;
    const status = run.note ? 'cancelled' : 'completed';
    const now = nowIso();
    const changed = this.db.run("UPDATE greeting_runs SET status = ?, completed_at = ? WHERE id = ? AND status = 'running'", status, now, runId);
    if (changed.changes === 0) return;
    const counts = this.db.get<any>(
      `SELECT COUNT(*) AS total,
         COALESCE(SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END),0) AS sent,
         COALESCE(SUM(CASE WHEN status='error' THEN 1 ELSE 0 END),0) AS error,
         COALESCE(SUM(CASE WHEN status='skipped' THEN 1 ELSE 0 END),0) AS skipped,
         COALESCE(SUM(CASE WHEN status='simulated' THEN 1 ELSE 0 END),0) AS simulated
       FROM greeting_run_items WHERE run_id = ?`,
      runId,
    );
    const c = { total: Number(counts?.total ?? 0), sent: Number(counts?.sent ?? 0), error: Number(counts?.error ?? 0), skipped: Number(counts?.skipped ?? 0), simulated: Number(counts?.simulated ?? 0) };
    addLog(this.db, this.hub, run.account_id, {
      eventType: status === 'completed' ? 'greeting_run_completed' : 'greeting_run_cancelled',
      category: 'greeting',
      result: status === 'completed' ? 'completed' : 'cancelled',
      profileId: run.profile_id,
      streamSessionId: run.stream_session_id,
      runId: run.id,
      message:
        status === 'completed'
          ? `Приветствие завершено: отправлено ${c.sent}, ошибок ${c.error}, пропущено ${c.skipped}.`
          : `Запуск приветствия отменён (${RUN_NOTE_LABELS[run.note ?? ''] ?? run.note}). Отправлено ${c.sent}, пропущено ${c.skipped}.`,
      code: run.note,
      details: c,
    });
    this.hub.broadcast(run.account_id, ['greeting', 'runs', 'dashboard']);
  }

  private applyOutboxToItem(ob: OutboxRow): void {
    if (!ob.run_item_id) return;
    const now = nowIso();
    if (ob.status === 'sent') {
      this.db.run(
        "UPDATE greeting_run_items SET status = 'sent', twitch_message_id = COALESCE(?, twitch_message_id), finished_at = COALESCE(finished_at, ?), error_code = NULL, error_reason = NULL WHERE id = ? AND status IN ('pending','sending')",
        ob.twitch_message_id,
        ob.sent_at ?? now,
        ob.run_item_id,
      );
    } else if (ob.status === 'error' || ob.status === 'dropped') {
      this.db.run(
        "UPDATE greeting_run_items SET status = 'error', error_code = ?, error_reason = ?, finished_at = COALESCE(finished_at, ?) WHERE id = ? AND status IN ('pending','sending')",
        ob.drop_code,
        ob.error,
        ob.updated_at ?? now,
        ob.run_item_id,
      );
    } else if (ob.status === 'cancelled') {
      this.db.run(
        "UPDATE greeting_run_items SET status = 'skipped', error_code = ?, error_reason = ?, finished_at = COALESCE(finished_at, ?) WHERE id = ? AND status IN ('pending','sending')",
        ob.drop_code ?? 'cancelled',
        ob.error,
        ob.updated_at ?? now,
        ob.run_item_id,
      );
    }
  }

  // ------------------------------------------------------------------ greeting run scheduler

  private processRuns(): void {
    const runs = this.db.all<RunRow>("SELECT * FROM greeting_runs WHERE status = 'running' ORDER BY created_at ASC");
    for (const run of runs) {
      const settings = getSettingsRow(this.db, run.account_id);
      if (settings.paused_all) {
        this.stopRun(run.id, 'paused_all');
        continue;
      }
      if (!settings.master_enabled) {
        this.stopRun(run.id, 'automation_disabled');
        continue;
      }
      // Safety net: reconcile sending items with their outbox status.
      const items = this.db.all<RunItemRow>('SELECT * FROM greeting_run_items WHERE run_id = ? ORDER BY sort_order ASC, rowid ASC', run.id);
      let changed = false;
      for (const it of items) {
        if (it.status !== 'sending') continue;
        const ob = it.outbox_id ? this.db.get<OutboxRow>('SELECT * FROM outbox_messages WHERE id = ?', it.outbox_id) : null;
        if (!ob) {
          this.db.run(
            "UPDATE greeting_run_items SET status = 'error', error_code = 'outbox_missing', error_reason = ?, finished_at = ? WHERE id = ? AND status = 'sending'",
            explainTwitchError('outbox_missing'),
            nowIso(),
            it.id,
          );
          changed = true;
          continue;
        }
        if (ob.status === 'pending' || ob.status === 'sending') continue;
        this.applyOutboxToItem(ob);
        changed = true;
      }
      const fresh = changed ? this.db.all<RunItemRow>('SELECT * FROM greeting_run_items WHERE run_id = ? ORDER BY sort_order ASC, rowid ASC', run.id) : items;
      const sending = fresh.filter((i) => i.status === 'sending');
      const pending = fresh.filter((i) => i.status === 'pending');
      if (!pending.length) {
        this.settleRun(run.id);
        continue;
      }
      if (sending.length) continue; // one item at a time per run
      const next = pending[0];
      const lastFinished = fresh.reduce((max, i) => Math.max(max, ts(i.finished_at)), 0) || ts(run.created_at);
      const dueAt = lastFinished + Math.max(0, next.delay_seconds) * 1000;
      if (Date.now() < dueAt) continue;
      this.enqueueGreetingItem(run, next);
    }
  }

  private enqueueGreetingItem(run: RunRow, item: RunItemRow): void {
    const key = `greet:${item.id}`;
    const now = nowIso();
    this.db.tx(() => {
      let ob = this.db.get<OutboxRow>('SELECT * FROM outbox_messages WHERE idempotency_key = ?', key);
      if (!ob) {
        const id = uuid();
        this.db.run(
          `INSERT INTO outbox_messages (id, account_id, profile_id, kind, mode, idempotency_key, channel_id, run_id, run_item_id, recipient_login, message, not_before, status, created_at, updated_at)
           VALUES (?, ?, ?, 'greeting', 'live', ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          id,
          run.account_id,
          run.profile_id,
          key,
          run.channel_id,
          run.id,
          item.id,
          item.login,
          item.message,
          now,
          now,
          now,
        );
        ob = this.db.get<OutboxRow>('SELECT * FROM outbox_messages WHERE id = ?', id)!;
        addLog(this.db, this.hub, run.account_id, {
          eventType: 'greeting_message',
          category: 'greeting',
          result: 'queued',
          profileId: run.profile_id,
          streamSessionId: run.stream_session_id,
          userLogin: item.login,
          message: item.message,
          outboxId: id,
          runId: run.id,
          details: { delaySeconds: item.delay_seconds, order: item.sort_order + 1, of: undefined },
        });
      }
      this.db.run(
        "UPDATE greeting_run_items SET status = 'sending', outbox_id = ?, started_at = COALESCE(started_at, ?) WHERE id = ? AND status IN ('pending','sending')",
        ob.id,
        now,
        item.id,
      );
    });
    this.hub.broadcast(run.account_id, ['greeting', 'runs', 'dashboard', 'history']);
  }

  // ------------------------------------------------------------------ outbound queue

  private computeRetryAfter(headers: Headers): number {
    const now = Date.now();
    let ms = 5000;
    const retryAfter = headers.get('retry-after');
    if (retryAfter && Number.isFinite(Number(retryAfter))) ms = Number(retryAfter) * 1000;
    const reset = headers.get('ratelimit-reset');
    if (reset && Number.isFinite(Number(reset))) ms = Math.max(ms, Number(reset) * 1000 - now);
    return Math.min(900, Math.max(1, Math.ceil(ms / 1000)));
  }

  private errorCodeFromResponse(status: number, body: any): string {
    const msg = String(body?.message ?? '').toLowerCase();
    if (status === 403) {
      if (msg.includes('moderator') || msg.includes('permission')) return 'not_moderator';
      return 'forbidden_send';
    }
    if (status === 404) return 'msg_room_not_found';
    if (status === 400) return 'bad_request';
    return `http_${status}`;
  }

  private async processOutbox(accountId: string): Promise<void> {
    const health = this.getApiHealth(accountId);
    if (!health.healthy) {
      if (Date.now() < health.nextProbeAt) return;
      const account = getAccount(this.db, accountId);
      if (!account) return;
      try {
        const res = await this.twitch.userRequest(accountId, 'GET', '/helix/users', { id: account.twitch_user_id });
        if (res.status >= 200 && res.status < 300) this.markApiOk(accountId);
        else if (res.status >= 500 || res.status === 429) this.markApiFailure(accountId, `Twitch API HTTP ${res.status}`);
        else this.markApiFailure(accountId, 'Проверка доступности Twitch API не удалась');
      } catch (err) {
        if (err instanceof NeedsReauthError) return;
        if (err instanceof TwitchNetworkError) this.markApiFailure(accountId, err.message);
        else this.markApiFailure(accountId, errorMessage(err));
        return;
      }
      if (!this.getApiHealth(accountId).healthy) return;
    }
    const settings = getSettingsRow(this.db, accountId);
    if (!settings.master_enabled || settings.paused_all) return;
    const account = getAccount(this.db, accountId);
    const channel = getChannel(this.db, accountId);
    if (!account || !channel) return;
    const conn = this.getConnectionStatus(accountId);
    if (!conn.ready || conn.token.status !== 'active') return;

    for (let guard = 0; guard < 10; guard++) {
      const pending = this.db.all<OutboxRow>(
        "SELECT * FROM outbox_messages WHERE account_id = ? AND status = 'pending' ORDER BY created_at ASC, rowid ASC",
        accountId,
      );
      if (!pending.length) break;
      const nowMs = Date.now();
      let candidate: OutboxRow | null = null;
      for (const ob of pending) {
        if (ob.mode === 'dry_run') {
          this.finalizeOutbox(ob, { status: 'simulated', plannedAt: ob.planned_at ?? nowIso() });
          continue;
        }
        if (ts(ob.not_before) > nowMs) continue;
        candidate = ob;
        break;
      }
      if (!candidate) break;

      // Twitch chat rate limit (conservative, never above the hard limit of 20/30s).
      const limit = Math.min(settings.rate_limit_per_30s, TWITCH_LIMITS.chatMessagesPer30s);
      const sentInWindow =
        this.db.get<{ c: number }>(
          "SELECT COUNT(*) AS c FROM outbox_messages WHERE account_id = ? AND status = 'sent' AND mode = 'live' AND sent_at > ?",
          accountId,
          iso(nowMs - DEFAULTS.rateWindowSeconds * 1000),
        )?.c ?? 0;
      if (sentInWindow >= limit) break;

      // Duplicate-text guard: Twitch rejects identical messages within 30 seconds.
      const guardMs = Math.max(settings.duplicate_guard_seconds, TWITCH_LIMITS.duplicateMessageSeconds + 1) * 1000;
      const dupKey = duplicateKey(candidate.message);
      const recent = this.db.all<{ message: string; sent_at: string }>(
        "SELECT message, sent_at FROM outbox_messages WHERE account_id = ? AND status = 'sent' AND mode = 'live' AND sent_at > ? ORDER BY sent_at DESC LIMIT 100",
        accountId,
        iso(nowMs - guardMs),
      );
      if (recent.some((r) => duplicateKey(r.message) === dupKey)) break;

      await this.dispatchOutbox(candidate, account, channel);
      if (!this.getApiHealth(accountId).healthy) break;
    }
  }

  private async dispatchOutbox(ob: OutboxRow, account: AccountRow, channel: ChannelRow): Promise<void> {
    this.inFlight.add(ob.id);
    const startedAt = nowIso();
    this.db.run("UPDATE outbox_messages SET status = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'", startedAt, ob.id);
    this.hub.broadcast(account.id, ['dashboard', 'runs', 'greeting']);
    try {
      let res: HelixResult;
      try {
        res = await this.twitch.sendChatMessage(account.id, {
          broadcasterId: channel.channel_id,
          senderId: account.twitch_user_id,
          message: ob.message,
          replyParentMessageId: ob.reply_parent_message_id,
        });
      } catch (err) {
        if (err instanceof NeedsReauthError) {
          this.finalizeOutbox(ob, { status: 'error', dropCode: 'needs_reauth', error: err.message, httpStatus: 401 });
          return;
        }
        if (err instanceof TwitchNetworkError) {
          this.markApiFailure(account.id, err.message);
          this.finalizeOutbox(ob, { status: 'error', dropCode: 'unknown_result', error: `${err.message}. Результат отправки неизвестен, повтор не выполнялся.` });
          return;
        }
        this.finalizeOutbox(ob, { status: 'error', dropCode: 'unknown_result', error: `${errorMessage(err)}. Результат отправки неизвестен.` });
        return;
      }

      if (res.status === 200) {
        this.markApiOk(account.id);
        const info = res.data?.[0];
        if (info?.is_sent) {
          this.finalizeOutbox(ob, { status: 'sent', twitchMessageId: info.message_id ?? null, httpStatus: 200, sentAt: nowIso() });
        } else {
          const code = info?.drop_reason?.code ?? 'msg_rejected';
          const message = info?.drop_reason?.message ?? 'Twitch не отправил сообщение.';
          this.finalizeOutbox(ob, { status: 'dropped', dropCode: code, error: message, httpStatus: 200 });
        }
        return;
      }
      if (res.status === 401) {
        this.finalizeOutbox(ob, { status: 'error', dropCode: 'unauthorized', error: 'Twitch отклонил токен (HTTP 401).', httpStatus: 401 });
        this.twitch.markNeedsReauth(account.id, 'Twitch отклонил токен при отправке сообщения.');
        return;
      }
      if (res.status === 429) {
        const attempts = ob.attempts; // value before this attempt
        if (attempts >= 5) {
          this.finalizeOutbox(ob, { status: 'error', dropCode: 'rate_limited', error: 'Twitch API возвращает 429 слишком много раз подряд.', httpStatus: 429 });
          return;
        }
        const waitSeconds = this.computeRetryAfter(res.headers);
        this.db.run(
          "UPDATE outbox_messages SET status = 'pending', not_before = ?, http_status = 429, drop_code = 'rate_limited', error = ?, updated_at = ? WHERE id = ? AND status = 'sending'",
          iso(Date.now() + waitSeconds * 1000),
          `Twitch API вернул 429. Повтор через ${waitSeconds} с.`,
          nowIso(),
          ob.id,
        );
        this.hub.broadcast(account.id, ['dashboard', 'runs', 'greeting']);
        return;
      }
      if (res.status >= 500) {
        const msg = `Twitch API вернул HTTP ${res.status}`;
        this.markApiFailure(account.id, msg);
        this.finalizeOutbox(ob, {
          status: 'error',
          dropCode: 'unknown_result',
          httpStatus: res.status,
          error: `${msg}. Результат отправки неизвестен, повтор не выполнялся, чтобы не создать дубль.`,
        });
        return;
      }
      // 400 / 403 / 404 and other client errors: the message was not sent.
      this.markApiOk(account.id);
      this.finalizeOutbox(ob, {
        status: 'error',
        dropCode: this.errorCodeFromResponse(res.status, res.body),
        httpStatus: res.status,
        error: res.body?.message ?? `Twitch API вернул HTTP ${res.status}`,
      });
    } finally {
      this.inFlight.delete(ob.id);
    }
  }

  /** Applies the terminal state of an outbox row to the queue, run item, history and clients. */
  private finalizeOutbox(
    ob: OutboxRow,
    patch: { status: 'sent' | 'simulated' | 'error' | 'dropped'; twitchMessageId?: string | null; httpStatus?: number | null; dropCode?: string | null; error?: string | null; sentAt?: string | null; plannedAt?: string | null },
  ): void {
    const now = nowIso();
    const histResult = patch.status === 'sent' ? 'sent' : patch.status === 'simulated' ? 'simulated' : patch.status === 'dropped' ? 'dropped' : 'error';
    this.db.tx(() => {
      this.db.run(
        `UPDATE outbox_messages
         SET status = ?, twitch_message_id = COALESCE(?, twitch_message_id), http_status = COALESCE(?, http_status), drop_code = ?, error = ?,
             sent_at = COALESCE(?, sent_at), planned_at = COALESCE(planned_at, ?), updated_at = ?
         WHERE id = ?`,
        patch.status,
        patch.twitchMessageId ?? null,
        patch.httpStatus ?? null,
        patch.dropCode ?? null,
        patch.error ?? null,
        patch.sentAt ?? null,
        patch.plannedAt ?? null,
        now,
        ob.id,
      );
      this.db.run(
        "UPDATE activity_log SET result = ?, code = ?, reason = ?, occurred_at = CASE WHEN ? = 1 THEN ? ELSE occurred_at END WHERE outbox_id = ? AND result IN ('queued','simulated')",
        histResult,
        patch.dropCode ?? null,
        patch.error ?? null,
        patch.status === 'sent' || patch.status === 'simulated' ? 1 : 0,
        patch.sentAt ?? patch.plannedAt ?? now,
        ob.id,
      );
      if (ob.run_item_id) {
        if (patch.status === 'sent') {
          this.db.run(
            "UPDATE greeting_run_items SET status = 'sent', twitch_message_id = ?, finished_at = ?, error_code = NULL, error_reason = NULL WHERE id = ? AND status NOT IN ('sent','simulated','skipped','error')",
            patch.twitchMessageId ?? null,
            patch.sentAt ?? now,
            ob.run_item_id,
          );
        } else if (patch.status === 'error' || patch.status === 'dropped') {
          this.db.run(
            "UPDATE greeting_run_items SET status = 'error', error_code = ?, error_reason = ?, finished_at = ? WHERE id = ? AND status NOT IN ('sent','simulated','skipped','error')",
            patch.dropCode ?? null,
            patch.error ?? null,
            now,
            ob.run_item_id,
          );
        } else if (patch.status === 'simulated') {
          this.db.run("UPDATE greeting_run_items SET status = 'simulated', planned_at = ?, finished_at = ? WHERE id = ?", patch.plannedAt ?? now, patch.plannedAt ?? now, ob.run_item_id);
        }
      }
    });
    if (ob.run_id) this.settleRun(ob.run_id);
    if (patch.status === 'sent') {
      if (ob.kind === 'auto_reply') {
        this.maybeNotify(ob.account_id, 'auto_reply', 'Автоответ отправлен', `${ob.recipient_login ? `@${ob.recipient_login}: ` : ''}${ob.message}`);
      }
    } else if (patch.status === 'error' || patch.status === 'dropped') {
      const codeLabel = patch.dropCode ? ` (${patch.dropCode})` : '';
      this.maybeNotify(ob.account_id, 'error', 'Сообщение не отправлено', `${ob.message}${ob.recipient_login ? ` → @${ob.recipient_login}` : ''}${codeLabel}: ${patch.error ?? explainTwitchError(patch.dropCode ?? null, null)}`);
    }
    this.hub.broadcast(ob.account_id, ['dashboard', 'history', 'runs', 'greeting', 'autoReply']);
  }

  // ------------------------------------------------------------------ EventSub inbox

  private processInbox(): void {
    const rows = this.db.all<InboxRow>("SELECT * FROM eventsub_inbox WHERE status = 'pending' ORDER BY received_at ASC, rowid ASC LIMIT 50");
    for (const row of rows) {
      this.db.run("UPDATE eventsub_inbox SET status = 'processed', processed_at = ?, attempts = attempts + 1 WHERE message_id = ?", nowIso(), row.message_id);
      try {
        this.handleInboxRow(row);
      } catch (err) {
        this.db.run("UPDATE eventsub_inbox SET status = 'failed', error = ?, processed_at = ? WHERE message_id = ?", errorMessage(err), nowIso(), row.message_id);
        console.error('[inbox] failed', row.message_id, errorMessage(err));
      }
    }
  }

  private handleInboxRow(row: InboxRow): void {
    const payload = parseJson<any>(row.payload, null);
    const subscriptionId = payload?.subscription?.id;
    const event = payload?.event;
    if (!subscriptionId || !event) return;
    const sub = this.db.get<SubRow>('SELECT * FROM eventsub_subscriptions WHERE subscription_id = ?', String(subscriptionId));
    if (!sub) return; // unknown or removed subscription
    if (payload.subscription.type && payload.subscription.type !== sub.type) return;
    if (sub.type === 'channel.chat.message') this.handleChatMessage(sub, event, row);
    else if (sub.type === 'stream.online') {
      const channel = getChannel(this.db, sub.account_id);
      if (!channel || String(event.broadcaster_user_id ?? '') !== channel.channel_id) return;
      this.db.run('UPDATE twitch_channels SET last_eventsub_delivery_at = ? WHERE account_id = ?', nowIso(), sub.account_id);
      this.markStreamLive(sub.account_id, { streamId: String(event.id ?? ''), startedAt: typeof event.started_at === 'string' ? event.started_at : null }, { source: 'eventsub', reason: 'stream_online' });
    } else if (sub.type === 'stream.offline') {
      const channel = getChannel(this.db, sub.account_id);
      if (!channel || String(event.broadcaster_user_id ?? '') !== channel.channel_id) return;
      this.markStreamOffline(sub.account_id, 'eventsub');
    }
  }

  // ------------------------------------------------------------------ Scenario A: auto replies

  private handleChatMessage(sub: SubRow, event: any, row: InboxRow): void {
    const accountId = sub.account_id;
    const channel = getChannel(this.db, accountId);
    if (!channel || String(event.broadcaster_user_id ?? '') !== channel.channel_id) return;
    const settings = getSettingsRow(this.db, accountId);
    if (!settings.master_enabled || settings.paused_all) return;
    const account = getAccount(this.db, accountId);
    if (!account) return;
    const chatterId = String(event.chatter_user_id ?? '');
    const chatterLogin = String(event.chatter_user_login ?? '').toLowerCase();
    if (!chatterId || chatterId === account.twitch_user_id) return;
    if (event.message_type === 'user_intro') return;
    const eventMs = ts(row.message_timestamp) || Date.now();
    if (Date.now() - eventMs > settings.event_max_age_seconds * 1000) return; // stale chat message: never reply late
    const profile = getActiveProfile(this.db, accountId);
    if (!profile) return;
    const ars = getAutoReplyRow(this.db, accountId, profile.id);
    if (!ars.enabled) return;
    const text = String(event.message?.text ?? '');
    const match = matchGreeting(text, {
      greetings: parseJson<string[]>(ars.greetings, []),
      sensitivity: ars.sensitivity as Sensitivity,
      caseSensitive: !!ars.case_sensitive,
    });
    if (!match.matched) return;

    const entries = this.db.all<{ list_type: string; login: string; twitch_user_id: string | null }>(
      'SELECT list_type, login, twitch_user_id FROM audience_entries WHERE account_id = ? AND profile_id = ?',
      accountId,
      profile.id,
    );
    const listed = (type: 'white' | 'black') =>
      entries.some((e) => e.list_type === type && (e.login === chatterLogin || (!!e.twitch_user_id && e.twitch_user_id === chatterId)));
    if (listed('black')) return; // black list always wins
    if (ars.audience_mode === 'selected' && !listed('white')) return;

    const messageId = String(event.message_id ?? '');
    if (!messageId) return;
    const mode: RunMode = settings.dry_run ? 'dry_run' : 'live';
    const nowMs = Date.now();
    const now = iso(nowMs);
    const idemKey = `auto:${accountId}:${messageId}`;
    const outboxId = uuid();
    const liveSessionId =
      this.db.get<{ id: string }>('SELECT id FROM stream_sessions WHERE account_id = ? AND channel_id = ? AND is_live = 1 LIMIT 1', accountId, channel.channel_id)?.id ?? null;
    let created = false;
    this.db.tx(() => {
      // Idempotency: the same Twitch chat message can never produce two replies.
      if (this.db.get('SELECT 1 AS x FROM outbox_messages WHERE idempotency_key = ?', idemKey)) return;
      const cd = this.db.get<{ expires_at: string }>(
        'SELECT expires_at FROM auto_reply_cooldowns WHERE account_id = ? AND profile_id = ? AND channel_id = ? AND chatter_user_id = ? AND mode = ?',
        accountId,
        profile.id,
        channel.channel_id,
        chatterId,
        mode,
      );
      if (cd && ts(cd.expires_at) > nowMs) return;
      // Reserve the cooldown immediately so a burst from one user yields a single reply.
      this.db.run(
        `INSERT INTO auto_reply_cooldowns (account_id, profile_id, channel_id, chatter_user_id, mode, last_message, last_replied_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id, profile_id, channel_id, chatter_user_id, mode)
         DO UPDATE SET last_message = excluded.last_message, last_replied_at = excluded.last_replied_at, expires_at = excluded.expires_at`,
        accountId,
        profile.id,
        channel.channel_id,
        chatterId,
        mode,
        text.slice(0, 200),
        now,
        iso(nowMs + ars.cooldown_seconds * 1000),
      );
      this.db.run(
        `INSERT INTO outbox_messages (id, account_id, profile_id, kind, mode, idempotency_key, channel_id, recipient_user_id, recipient_login, reply_parent_message_id, message, not_before, status, planned_at, created_at, updated_at)
         VALUES (?, ?, ?, 'auto_reply', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        outboxId,
        accountId,
        profile.id,
        mode,
        idemKey,
        channel.channel_id,
        chatterId,
        chatterLogin,
        ars.reply_to_parent ? messageId : null,
        ars.reply_text,
        now,
        mode === 'dry_run' ? 'simulated' : 'pending',
        mode === 'dry_run' ? now : null,
        now,
        now,
      );
      addLog(this.db, this.hub, accountId, {
        eventType: 'auto_reply',
        category: 'auto_reply',
        result: mode === 'dry_run' ? 'simulated' : 'queued',
        profileId: profile.id,
        streamSessionId: liveSessionId,
        userLogin: chatterLogin,
        userId: chatterId,
        message: ars.reply_text,
        outboxId,
        details: { triggerText: text, triggerTerm: match.term ?? null, chatMessageId: messageId, mode, dryRun: mode === 'dry_run', cooldownSeconds: ars.cooldown_seconds },
      });
      created = true;
    });
    if (created) this.hub.broadcast(accountId, ['dashboard', 'greeting', 'runs', 'history', 'autoReply']);
  }

  // ------------------------------------------------------------------ Scenario B: stream state

  private markStreamLive(accountId: string, info: { streamId: string; startedAt: string | null }, opts: { source: 'eventsub' | 'helix'; reason: RunReason }): void {
    if (!info.streamId) return;
    const channel = getChannel(this.db, accountId);
    if (!channel) return;
    const now = nowIso();
    const startedAt = info.startedAt && Number.isFinite(Date.parse(info.startedAt)) ? new Date(info.startedAt).toISOString() : now;
    const isNewStream = channel.live_state !== 'live' || channel.current_stream_id !== info.streamId;
    const existingSession = this.db.get<StreamSessionRow>('SELECT * FROM stream_sessions WHERE account_id = ? AND channel_id = ? AND stream_id = ?', accountId, channel.channel_id, info.streamId);
    const others = this.db.all<StreamSessionRow>(
      'SELECT * FROM stream_sessions WHERE account_id = ? AND channel_id = ? AND is_live = 1 AND stream_id <> ?',
      accountId,
      channel.channel_id,
      info.streamId,
    );
    let sessionId = existingSession?.id ?? '';
    this.db.tx(() => {
      if (others.length) {
        this.db.run('UPDATE stream_sessions SET is_live = 0, ended_at = ? WHERE account_id = ? AND channel_id = ? AND is_live = 1 AND stream_id <> ?', now, accountId, channel.channel_id, info.streamId);
      }
      if (existingSession) {
        this.db.run('UPDATE stream_sessions SET is_live = 1, ended_at = NULL, started_at = COALESCE(started_at, ?) WHERE id = ?', startedAt, existingSession.id);
      } else {
        sessionId = uuid();
        this.db.run(
          'INSERT INTO stream_sessions (id, account_id, channel_id, stream_id, started_at, ended_at, is_live, created_at) VALUES (?, ?, ?, ?, ?, NULL, 1, ?)',
          sessionId,
          accountId,
          channel.channel_id,
          info.streamId,
          startedAt,
          now,
        );
      }
      this.db.run(
        `UPDATE twitch_channels
         SET live_state = 'live', current_stream_id = ?, stream_started_at = ?,
             last_eventsub_delivery_at = CASE WHEN ? = 1 THEN ? ELSE last_eventsub_delivery_at END,
             last_reconciled_at = CASE WHEN ? = 1 THEN ? ELSE last_reconciled_at END
         WHERE account_id = ?`,
        info.streamId,
        startedAt,
        opts.source === 'eventsub' ? 1 : 0,
        now,
        opts.source === 'helix' ? 1 : 0,
        now,
        accountId,
      );
    });
    for (const o of others) {
      this.stopRunsForSession(o.id, 'stream_offline');
      addLog(this.db, this.hub, accountId, {
        eventType: 'stream_offline',
        category: 'stream',
        result: 'info',
        message: `Предыдущая стрим-сессия (stream id ${o.stream_id}) закрыта: начался новый стрим.`,
        details: { streamId: o.stream_id, source: opts.source },
      });
    }
    if (isNewStream) {
      addLog(this.db, this.hub, accountId, {
        eventType: 'stream_online',
        category: 'stream',
        result: 'info',
        message: `Стрим начался${opts.source === 'helix' ? ' (обнаружено сверкой Helix)' : ''}: stream id ${info.streamId}.`,
        details: { streamId: info.streamId, startedAt, source: opts.source },
      });
      this.maybeNotify(accountId, 'live', 'Стрим начался', `Канал ${channel.display_name} (@${channel.login}) в эфире.`);
    }
    const session = this.db.get<StreamSessionRow>('SELECT * FROM stream_sessions WHERE id = ?', sessionId);
    if (session) this.evaluateAutoGreeting(accountId, session, opts.reason);
    this.hub.broadcast(accountId, ['dashboard', 'greeting', 'runs', 'connection']);
  }

  private markStreamOffline(accountId: string, source: 'eventsub' | 'helix'): void {
    const channel = getChannel(this.db, accountId);
    if (!channel) return;
    const sessions = this.db.all<StreamSessionRow>('SELECT * FROM stream_sessions WHERE account_id = ? AND channel_id = ? AND is_live = 1', accountId, channel.channel_id);
    const wasLive = channel.live_state === 'live' || sessions.length > 0;
    const now = nowIso();
    this.db.tx(() => {
      this.db.run(
        `UPDATE twitch_channels
         SET live_state = 'offline', current_stream_id = NULL, stream_started_at = NULL,
             last_eventsub_delivery_at = CASE WHEN ? = 1 THEN ? ELSE last_eventsub_delivery_at END,
             last_reconciled_at = CASE WHEN ? = 1 THEN ? ELSE last_reconciled_at END
         WHERE account_id = ?`,
        source === 'eventsub' ? 1 : 0,
        now,
        source === 'helix' ? 1 : 0,
        now,
        accountId,
      );
      this.db.run('UPDATE stream_sessions SET is_live = 0, ended_at = ? WHERE account_id = ? AND channel_id = ? AND is_live = 1', now, accountId, channel.channel_id);
    });
    for (const s of sessions) this.stopRunsForSession(s.id, 'stream_offline');
    if (wasLive) {
      addLog(this.db, this.hub, accountId, {
        eventType: 'stream_offline',
        category: 'stream',
        result: 'info',
        message: `Стрим завершился${source === 'helix' ? ' (обнаружено сверкой Helix)' : ''}. Незавершённые приветствия пропущены.`,
        details: { streamIds: sessions.map((s) => s.stream_id), source },
      });
      this.hub.broadcast(accountId, ['dashboard', 'greeting', 'runs', 'connection']);
    } else {
      this.hub.broadcast(accountId, ['dashboard', 'connection']);
    }
  }
}

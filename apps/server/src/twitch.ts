import type { AppConfig } from './config';
import type { Db } from './db';
import { decryptToken, encryptToken } from './crypto';
import { iso, nowIso, parseJson } from './util';

export class TwitchNetworkError extends Error {}

export class NeedsReauthError extends Error {
  constructor(message = 'Требуется повторная авторизация Twitch') {
    super(message);
    this.name = 'NeedsReauthError';
  }
}

export class TwitchApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string | null = null,
    public body: unknown = null,
  ) {
    super(message);
    this.name = 'TwitchApiError';
  }
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string[] | string;
  token_type?: string;
}

export interface HelixResult<T = any> {
  status: number;
  headers: Headers;
  body: any;
  data: T | null;
}

export interface SubscriptionSpec {
  type: string;
  version: string;
  condition: Record<string, string>;
}

export interface ResolvedUser {
  id: string;
  login: string;
  displayName: string;
  profileImageUrl: string | null;
}

export interface CredentialRow {
  account_id: string;
  access_token_enc: string;
  refresh_token_enc: string | null;
  key_version: number;
  scopes: string;
  expires_at: string | null;
  status: string;
  last_checked_at: string | null;
  updated_at: string;
}

function subKey(type: string, condition: Record<string, string>): string {
  return `${type}|${JSON.stringify(Object.keys(condition).sort().map((k) => [k, condition[k]]))}`;
}

export function subscriptionSpecs(channelId: string, userId: string): SubscriptionSpec[] {
  return [
    { type: 'channel.chat.message', version: '1', condition: { broadcaster_user_id: channelId, user_id: userId } },
    { type: 'stream.online', version: '1', condition: { broadcaster_user_id: channelId } },
    { type: 'stream.offline', version: '1', condition: { broadcaster_user_id: channelId } },
  ];
}

export const SUBSCRIPTION_LABELS: Record<string, string> = {
  'channel.chat.message': 'Чтение чата (channel.chat.message)',
  'stream.online': 'Начало стрима (stream.online)',
  'stream.offline': 'Конец стрима (stream.offline)',
};

export class TwitchClient {
  /** Called when a refresh token is rejected or a user token stays invalid after refresh. */
  onNeedsReauth: ((accountId: string, reason: string) => void) | null = null;

  private appToken: { token: string; expiresAt: number } | null = null;
  private appTokenPromise: Promise<string> | null = null;
  private refreshing = new Map<string, Promise<void>>();

  constructor(
    private db: Db,
    private cfg: AppConfig,
  ) {}

  get configured(): boolean {
    return this.cfg.twitch.configured;
  }

  /** Makes an HTTP call and normalises network failures into TwitchNetworkError. */
  private async request(url: string, init: RequestInit = {}): Promise<{ status: number; headers: Headers; body: any }> {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new TwitchNetworkError(`Twitch API недоступен: ${msg}`);
    }
    const text = await res.text().catch(() => '');
    let body: any = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    return { status: res.status, headers: res.headers, body };
  }

  private form(data: Record<string, string>): URLSearchParams {
    return new URLSearchParams(data);
  }

  private buildUrl(base: string, path: string, query?: Record<string, string | string[] | undefined>): string {
    const url = new URL(path, `${base}/`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) for (const item of v) url.searchParams.append(k, item);
        else url.searchParams.set(k, v);
      }
    }
    return url.toString();
  }

  // ---------------------------------------------------------------- tokens

  async getAppToken(force = false): Promise<string> {
    if (!this.configured) throw new TwitchApiError('Twitch-приложение не настроено', 503, 'not_configured');
    if (!force && this.appToken && this.appToken.expiresAt > Date.now() + 60_000) return this.appToken.token;
    if (this.appTokenPromise && !force) return this.appTokenPromise;
    const p = (async () => {
      const res = await this.request(`${this.cfg.twitch.idBase}/oauth2/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: this.form({
          client_id: this.cfg.twitch.clientId,
          client_secret: this.cfg.twitch.clientSecret,
          grant_type: 'client_credentials',
        }),
      });
      if (res.status !== 200 || !res.body?.access_token) {
        throw new TwitchApiError('Не удалось получить app access token Twitch', res.status, res.body?.message ?? null, res.body);
      }
      this.appToken = { token: res.body.access_token, expiresAt: Date.now() + (Number(res.body.expires_in) || 3600) * 1000 };
      return this.appToken.token;
    })();
    this.appTokenPromise = p;
    try {
      return await p;
    } finally {
      if (this.appTokenPromise === p) this.appTokenPromise = null;
    }
  }

  getCredentials(accountId: string): CredentialRow | undefined {
    return this.db.get<CredentialRow>('SELECT * FROM twitch_credentials WHERE account_id = ?', accountId);
  }

  getScopes(accountId: string): string[] {
    const row = this.getCredentials(accountId);
    return row ? parseJson<string[]>(row.scopes, []) : [];
  }

  /** Stores tokens received from the authorization-code exchange. */
  saveUserTokens(accountId: string, tok: TokenResponse, fallbackScopes: string[] = []): void {
    const now = nowIso();
    const aad = `account:${accountId}`;
    const accessEnc = encryptToken(tok.access_token, this.cfg.encryptionKey, aad);
    const refreshEnc = tok.refresh_token ? encryptToken(tok.refresh_token, this.cfg.encryptionKey, aad) : null;
    const scopes =
      typeof tok.scope === 'string' ? tok.scope.split(/\s+/).filter(Boolean) : Array.isArray(tok.scope) ? tok.scope : fallbackScopes;
    const expiresAt = tok.expires_in ? iso(Date.now() + Number(tok.expires_in) * 1000) : null;
    const existing = this.getCredentials(accountId);
    if (existing) {
      this.db.run(
        `UPDATE twitch_credentials SET access_token_enc = ?, refresh_token_enc = COALESCE(?, refresh_token_enc), scopes = ?, expires_at = ?, status = 'active', updated_at = ? WHERE account_id = ?`,
        accessEnc,
        refreshEnc,
        JSON.stringify(scopes.length ? scopes : parseJson<string[]>(existing.scopes, [])),
        expiresAt,
        now,
        accountId,
      );
    } else {
      this.db.run(
        `INSERT INTO twitch_credentials (account_id, access_token_enc, refresh_token_enc, key_version, scopes, expires_at, status, last_checked_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, 'active', NULL, ?)`,
        accountId,
        accessEnc,
        refreshEnc,
        JSON.stringify(scopes),
        expiresAt,
        now,
      );
    }
  }

  markNeedsReauth(accountId: string, reason: string): void {
    this.db.run(`UPDATE twitch_credentials SET status = 'needs_reauth', updated_at = ? WHERE account_id = ? AND status <> 'revoked'`, nowIso(), accountId);
    this.onNeedsReauth?.(accountId, reason);
  }

  private async refreshUserToken(accountId: string): Promise<void> {
    const cred = this.getCredentials(accountId);
    if (!cred || cred.status !== 'active') throw new NeedsReauthError();
    if (!cred.refresh_token_enc) {
      this.markNeedsReauth(accountId, 'Нет refresh token — войдите через Twitch заново.');
      throw new NeedsReauthError();
    }
    let refreshToken: string;
    try {
      refreshToken = decryptToken(cred.refresh_token_enc, this.cfg.encryptionKey, `account:${accountId}`);
    } catch {
      this.markNeedsReauth(accountId, 'Не удалось расшифровать refresh token. Войдите через Twitch заново.');
      throw new NeedsReauthError();
    }
    const res = await this.request(`${this.cfg.twitch.idBase}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: this.form({
        client_id: this.cfg.twitch.clientId,
        client_secret: this.cfg.twitch.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });
    if (res.status === 200 && res.body?.access_token) {
      this.saveUserTokens(accountId, res.body as TokenResponse);
      return;
    }
    if (res.status === 400 || res.status === 401) {
      const reason = res.body?.message ? `Twitch отклонил refresh token: ${res.body.message}` : 'Twitch отклонил refresh token.';
      this.markNeedsReauth(accountId, reason);
      throw new NeedsReauthError(reason);
    }
    throw new TwitchApiError('Не удалось обновить токен Twitch', res.status, res.body?.message ?? null, res.body);
  }

  private async getAccessToken(accountId: string, force = false): Promise<string> {
    const cred = this.getCredentials(accountId);
    if (!cred || cred.status !== 'active') throw new NeedsReauthError();
    const aad = `account:${accountId}`;
    if (!force && cred.expires_at && Date.parse(cred.expires_at) > Date.now() + 60_000) {
      try {
        return decryptToken(cred.access_token_enc, this.cfg.encryptionKey, aad);
      } catch {
        // fall through to refresh
      }
    }
    let pending = this.refreshing.get(accountId);
    if (!pending) {
      pending = this.refreshUserToken(accountId).finally(() => this.refreshing.delete(accountId));
      this.refreshing.set(accountId, pending);
    }
    await pending;
    const fresh = this.getCredentials(accountId);
    if (!fresh || fresh.status !== 'active') throw new NeedsReauthError();
    return decryptToken(fresh.access_token_enc, this.cfg.encryptionKey, aad);
  }

  /** Raw access token for revocation on logout / account deletion. */
  async revealAccessToken(accountId: string): Promise<string | null> {
    const cred = this.getCredentials(accountId);
    if (!cred) return null;
    try {
      return decryptToken(cred.access_token_enc, this.cfg.encryptionKey, `account:${accountId}`);
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- helix

  private async rawHelix(token: string, method: string, path: string, query?: Record<string, string | string[] | undefined>, body?: unknown): Promise<HelixResult> {
    const headers: Record<string, string> = {
      'Client-Id': this.cfg.twitch.clientId,
      Authorization: `Bearer ${token}`,
    };
    let payload: string | undefined;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await this.request(this.buildUrl(this.cfg.twitch.apiBase, path, query), { method, headers, body: payload });
    return { status: res.status, headers: res.headers, body: res.body, data: res.body && Array.isArray(res.body.data) ? res.body.data : null };
  }

  async appRequest(method: string, path: string, query?: Record<string, string | string[] | undefined>, body?: unknown): Promise<HelixResult> {
    const token = await this.getAppToken();
    let res = await this.rawHelix(token, method, path, query, body);
    if (res.status === 401) {
      const fresh = await this.getAppToken(true);
      res = await this.rawHelix(fresh, method, path, query, body);
    }
    return res;
  }

  async userRequest(
    accountId: string,
    method: string,
    path: string,
    query?: Record<string, string | string[] | undefined>,
    body?: unknown,
    opts: { retryOn401?: boolean; noRefresh?: boolean } = {},
  ): Promise<HelixResult> {
    let token: string;
    if (opts.noRefresh) {
      const cred = this.getCredentials(accountId);
      if (!cred || cred.status !== 'active') throw new NeedsReauthError();
      token = decryptToken(cred.access_token_enc, this.cfg.encryptionKey, `account:${accountId}`);
    } else {
      token = await this.getAccessToken(accountId);
    }
    let res = await this.rawHelix(token, method, path, query, body);
    if (res.status === 401 && opts.retryOn401 !== false && !opts.noRefresh) {
      const fresh = await this.getAccessToken(accountId, true);
      res = await this.rawHelix(fresh, method, path, query, body);
      if (res.status === 401) {
        this.markNeedsReauth(accountId, 'Токен Twitch отклонён после обновления. Войдите через Twitch заново.');
        throw new NeedsReauthError();
      }
    }
    return res;
  }

  async validateUserToken(accessToken: string): Promise<{ login: string; userId: string; scopes: string[]; expiresIn: number } | null> {
    const res = await this.request(`${this.cfg.twitch.idBase}/oauth2/validate`, { headers: { Authorization: `OAuth ${accessToken}` } });
    if (res.status === 200 && res.body?.user_id) {
      return { login: res.body.login, userId: res.body.user_id, scopes: res.body.scopes ?? [], expiresIn: Number(res.body.expires_in) || 0 };
    }
    return null;
  }

  async validateAccountToken(accountId: string): Promise<{ login: string; userId: string; scopes: string[]; expiresIn: number } | null> {
    let token = await this.getAccessToken(accountId);
    let info = await this.validateUserToken(token);
    if (!info) {
      token = await this.getAccessToken(accountId, true);
      info = await this.validateUserToken(token);
      if (!info) this.markNeedsReauth(accountId, 'Twitch отклонил токен при проверке. Войдите через Twitch заново.');
    }
    if (info) {
      this.db.run('UPDATE twitch_credentials SET last_checked_at = ?, updated_at = ? WHERE account_id = ?', nowIso(), nowIso(), accountId);
    }
    return info;
  }

  async getUsersByLogin(logins: string[]): Promise<ResolvedUser[]> {
    const out: ResolvedUser[] = [];
    const unique = Array.from(new Set(logins.map((l) => l.toLowerCase()).filter(Boolean)));
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const res = await this.appRequest('GET', '/helix/users', { login: chunk });
      if (res.status !== 200 || !res.data) {
        throw new TwitchApiError('Не удалось получить пользователей Twitch', res.status, res.body?.message ?? null, res.body);
      }
      for (const u of res.data) out.push(this.mapUser(u));
    }
    return out;
  }

  async getUsersById(ids: string[]): Promise<ResolvedUser[]> {
    const out: ResolvedUser[] = [];
    const unique = Array.from(new Set(ids.filter(Boolean)));
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const res = await this.appRequest('GET', '/helix/users', { id: chunk });
      if (res.status !== 200 || !res.data) continue;
      for (const u of res.data) out.push(this.mapUser(u));
    }
    return out;
  }

  private mapUser(u: any): ResolvedUser {
    return { id: String(u.id), login: String(u.login).toLowerCase(), displayName: String(u.display_name ?? u.login), profileImageUrl: u.profile_image_url ?? null };
  }

  /** Best-effort user lookup: returns null when Twitch is not configured or unavailable. */
  async tryResolveUsers(logins: string[]): Promise<ResolvedUser[] | null> {
    if (!this.configured || logins.length === 0) return null;
    try {
      return await this.getUsersByLogin(logins);
    } catch {
      return null;
    }
  }

  /** Returns the live stream for a channel, or null when offline. */
  async getLiveStream(channelId: string): Promise<{ id: string; startedAt: string | null; title: string | null; gameName: string | null; viewerCount: number | null } | null> {
    const res = await this.appRequest('GET', '/helix/streams', { user_id: channelId, first: '1' });
    if (res.status !== 200) throw new TwitchApiError('Не удалось получить состояние стрима', res.status, res.body?.message ?? null, res.body);
    const s = res.data?.[0];
    if (!s || s.type !== 'live') return null;
    return { id: String(s.id), startedAt: s.started_at ?? null, title: s.title ?? null, gameName: s.game_name ?? null, viewerCount: s.viewer_count ?? null };
  }

  // ---------------------------------------------------------------- EventSub

  async listSubscriptions(): Promise<any[]> {
    const all: any[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 30; page++) {
      const res = await this.appRequest('GET', '/helix/eventsub/subscriptions', { first: '100', after: cursor });
      if (res.status !== 200 || !res.data) {
        throw new TwitchApiError('Не удалось получить список подписок EventSub', res.status, res.body?.message ?? null, res.body);
      }
      all.push(...res.data);
      cursor = res.body?.pagination?.cursor;
      if (!cursor) break;
    }
    return all;
  }

  async createSubscription(accountId: string, spec: SubscriptionSpec, secret: string): Promise<{ subscriptionId: string; status: string }> {
    const payload = {
      type: spec.type,
      version: spec.version,
      condition: spec.condition,
      transport: { method: 'webhook', callback: this.cfg.twitch.eventsubCallbackUrl, secret },
    };
    let res = await this.appRequest('POST', '/helix/eventsub/subscriptions', undefined, payload);
    if (res.status === 401 || res.status === 403) {
      // Fall back to the user token: webhook subscriptions may require user context.
      res = await this.userRequest(accountId, 'POST', '/helix/eventsub/subscriptions', undefined, payload);
    }
    if (res.status === 202 && res.data?.[0]) {
      return { subscriptionId: String(res.data[0].id), status: String(res.data[0].status ?? 'webhook_callback_verification_pending') };
    }
    if (res.status === 409) {
      const existing = await this.findMatchingSubscription(spec);
      if (existing) return { subscriptionId: existing.id, status: existing.status };
    }
    const code = typeof res.body?.message === 'string' ? res.body.message : null;
    throw new TwitchApiError(`Twitch отклонил создание подписки ${spec.type} (HTTP ${res.status})${code ? `: ${code}` : ''}`, res.status, code, res.body);
  }

  async findMatchingSubscription(spec: SubscriptionSpec): Promise<{ id: string; status: string } | null> {
    const key = subKey(spec.type, spec.condition);
    const subs = await this.listSubscriptions();
    const found = subs.find((s) => s.type === spec.type && subKey(s.type, s.condition ?? {}) === key && s.status !== 'revoked');
    return found ? { id: String(found.id), status: String(found.status) } : null;
  }

  async deleteSubscription(subscriptionId: string): Promise<void> {
    const res = await this.appRequest('DELETE', '/helix/eventsub/subscriptions', { id: subscriptionId });
    if (res.status !== 204 && res.status !== 404) {
      throw new TwitchApiError(`Не удалось удалить подписку EventSub (HTTP ${res.status})`, res.status, res.body?.message ?? null, res.body);
    }
  }

  // ---------------------------------------------------------------- chat & oauth

  async sendChatMessage(
    accountId: string,
    msg: { broadcasterId: string; senderId: string; message: string; replyParentMessageId?: string | null },
  ): Promise<HelixResult> {
    const body: Record<string, string> = {
      broadcaster_id: msg.broadcasterId,
      sender_id: msg.senderId,
      message: msg.message,
    };
    if (msg.replyParentMessageId) body.reply_parent_message_id = msg.replyParentMessageId;
    return this.userRequest(accountId, 'POST', '/helix/chat/messages', undefined, body);
  }

  async exchangeCode(code: string): Promise<TokenResponse> {
    const res = await this.request(`${this.cfg.twitch.idBase}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: this.form({
        client_id: this.cfg.twitch.clientId,
        client_secret: this.cfg.twitch.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: this.cfg.twitch.redirectUri,
      }),
    });
    if (res.status !== 200 || !res.body?.access_token) {
      throw new TwitchApiError('Twitch отклонил код авторизации', res.status, res.body?.message ?? null, res.body);
    }
    return res.body as TokenResponse;
  }

  async revokeToken(token: string): Promise<void> {
    if (!token || !this.configured) return;
    try {
      await this.request(`${this.cfg.twitch.idBase}/oauth2/revoke`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: this.form({ client_id: this.cfg.twitch.clientId, token }),
      });
    } catch {
      /* best effort */
    }
  }
}

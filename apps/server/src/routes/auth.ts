import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { SCOPE_DESCRIPTIONS, TWITCH_SCOPES, returnToSchema, type AuthConfigResponse, type MeResponse } from '@twitch-hi/shared';
import { OAUTH_COOKIE, SESSION_COOKIE, type AuthContext } from '../auth';
import type { AppContext } from '../context';
import { randomToken, safeEqual, sha256Hex } from '../crypto';
import { addLog } from '../events';
import { ensureAccountDefaults, getAccount, getMe, type AccountRow } from '../repo';
import { nowIso, uuid } from '../util';

interface OAuthStateRow {
  state_hash: string;
  browser_token_hash: string;
  return_to: string | null;
  expires_at: string;
  used_at: string | null;
}

function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string' || !value) return '/';
  const parsed = returnToSchema.safeParse(value);
  return parsed.success ? parsed.data : '/';
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { cfg, db, twitch, auth, limiter, automation, hub } = ctx;

  app.get('/api/auth/config', async (): Promise<AuthConfigResponse> => {
    return {
      twitchConfigured: cfg.twitch.configured,
      callbackUrl: cfg.twitch.redirectUri,
      eventsubCallbackUrl: cfg.twitch.eventsubCallbackUrl,
      appUrl: cfg.appUrl,
      httpsOk: cfg.publicUrlIsHttps,
      issues: cfg.issues,
      scopes: SCOPE_DESCRIPTIONS,
    };
  });

  app.get('/api/auth/twitch/start', async (req, reply) => {
    const ip = req.ip || 'unknown';
    if (!limiter.check(`auth-start:${ip}`, 30, 10 * 60_000)) {
      return reply.redirect('/login?error=rate_limited');
    }
    if (!cfg.twitch.configured) return reply.redirect('/login?error=not_configured');
    const returnTo = safeReturnTo((req.query as Record<string, unknown>)?.returnTo);
    const state = randomToken(32);
    const browserToken = randomToken(32);
    const now = Date.now();
    db.run(
      'INSERT INTO oauth_states (state_hash, browser_token_hash, return_to, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, NULL)',
      sha256Hex(state),
      sha256Hex(browserToken),
      returnTo,
      new Date(now).toISOString(),
      new Date(now + 10 * 60_000).toISOString(),
    );
    auth.setOAuthCookie(reply, browserToken);
    const url = new URL(`${cfg.twitch.idBase}/oauth2/authorize`);
    url.searchParams.set('client_id', cfg.twitch.clientId);
    url.searchParams.set('redirect_uri', cfg.twitch.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', TWITCH_SCOPES.join(' '));
    url.searchParams.set('state', state);
    return reply.redirect(url.toString());
  });

  app.get('/api/auth/twitch/callback', async (req, reply) => {
    const query = req.query as Record<string, string | undefined>;
    const fail = (code: string) => reply.redirect(`/login?error=${encodeURIComponent(code)}`);
    if (query.error) return fail(query.error === 'access_denied' ? 'access_denied' : 'oauth_error');
    if (!cfg.twitch.configured) return fail('not_configured');
    const state = query.state;
    const code = query.code;
    const browserToken = req.cookies?.[OAUTH_COOKIE];
    if (!state || !code || !browserToken) return fail('state');
    const row = db.get<OAuthStateRow>('SELECT * FROM oauth_states WHERE state_hash = ?', sha256Hex(state));
    if (!row || row.used_at || Date.parse(row.expires_at) < Date.now()) {
      auth.clearOAuthCookie(reply);
      return fail('state');
    }
    if (!safeEqual(row.browser_token_hash, sha256Hex(browserToken))) return fail('state');
    // Single-use: only the request that flips used_at may continue.
    const used = db.run('UPDATE oauth_states SET used_at = ? WHERE state_hash = ? AND used_at IS NULL', nowIso(), row.state_hash);
    if (used.changes !== 1) return fail('state');
    auth.clearOAuthCookie(reply);

    try {
      const tokens = await twitch.exchangeCode(code);
      const info = await twitch.validateUserToken(tokens.access_token);
      if (!info) return fail('token_invalid');
      const users = await twitch.getUsersById([info.userId]);
      const user = users[0];
      if (!user) return fail('user_not_found');

      const now = nowIso();
      let account = db.get<AccountRow>('SELECT * FROM accounts WHERE twitch_user_id = ?', info.userId);
      let isNew = false;
      if (account) {
        db.run(
          'UPDATE accounts SET login = ?, display_name = ?, profile_image_url = ?, last_login_at = ? WHERE id = ?',
          user.login,
          user.displayName,
          user.profileImageUrl,
          now,
          account.id,
        );
      } else {
        const id = uuid();
        db.run(
          'INSERT INTO accounts (id, twitch_user_id, login, display_name, profile_image_url, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          id,
          info.userId,
          user.login,
          user.displayName,
          user.profileImageUrl,
          now,
          now,
        );
        isNew = true;
      }
      account = db.get<AccountRow>('SELECT * FROM accounts WHERE twitch_user_id = ?', info.userId)!;
      const hadReauth = twitch.getCredentials(account.id)?.status === 'needs_reauth';
      twitch.saveUserTokens(account.id, tokens, info.scopes);
      ensureAccountDefaults(db, account.id);
      // Rotate sessions on every login (prevents session fixation).
      auth.revokeAllSessions(account.id);
      const session = auth.createSession(account.id, req);
      auth.setSessionCookie(reply, session.token);
      addLog(db, hub, account.id, {
        eventType: 'auth_login',
        category: 'auth',
        result: 'ok',
        message: isNew ? `Аккаунт создан, вход через Twitch выполнен: @${user.login}.` : hadReauth ? `Доступ к Twitch восстановлен: @${user.login}.` : `Вход через Twitch выполнен: @${user.login}.`,
      });
      hub.broadcast(account.id, ['dashboard', 'connection', 'settings', 'greeting', 'autoReply', 'runs', 'history']);
      if (!isNew) {
        // Refresh subscriptions / stream state in the background; errors are logged by reconcileAccount.
        setTimeout(() => void automation.reconcileAccount(account.id), 50);
      }
      return reply.redirect(safeReturnTo(row.return_to));
    } catch (err) {
      req.log.error({ err: err instanceof Error ? err.message : 'oauth callback failed' }, 'oauth callback failed');
      return fail('callback_failed');
    }
  });

  app.post('/api/auth/logout', { preHandler: [requireAuth] }, async (req, reply) => {
    const a = req.auth!;
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) auth.revokeSessionByToken(token);
    else auth.revokeSession(a.sessionId);
    auth.clearSessionCookie(reply);
    addLog(db, hub, a.accountId, { eventType: 'auth_logout', category: 'auth', result: 'info', message: 'Выход из панели. Автоматизация продолжает работать на сервере.' });
    return { ok: true };
  });

  app.get('/api/me', { preHandler: [requireAuth] }, async (req): Promise<MeResponse> => {
    const a = req.auth!;
    return getMe(db, a.accountId, a.sessionId, a.csrfToken, cfg.twitch.configured);
  });
}

export function requireAuth(req: FastifyRequest, _reply: FastifyReply, done: (err?: Error) => void): void {
  if (!req.auth) {
    done(Object.assign(new Error('Требуется вход через Twitch'), { statusCode: 401, code: 'unauthorized' }));
    return;
  }
  done();
}

export function authOf(req: FastifyRequest): AuthContext {
  if (!req.auth) throw Object.assign(new Error('Требуется вход через Twitch'), { statusCode: 401, code: 'unauthorized' });
  return req.auth;
}

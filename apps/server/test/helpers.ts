import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { loadConfig, type AppConfig } from '../src/config';
import { buildApp, type BuiltApp } from '../src/app';
import { hmacSha256Hex } from '../src/crypto';

export const TEST_WEBHOOK_SECRET = 'test-webhook-secret-123';

export interface FakeUser {
  id: string;
  login: string;
  display_name: string;
  profile_image_url: string | null;
}

export interface ScriptedChatResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Simulates a dropped TCP connection before any response is written. */
  networkError?: boolean;
}

export interface SentChatMessage {
  broadcaster_id: string;
  sender_id: string;
  message: string;
  reply_parent_message_id: string | null;
}

const SCOPES = ['user:read:chat', 'user:write:chat', 'user:bot'];

const DEFAULT_USERS: FakeUser[] = [
  { id: '1001', login: 'alice', display_name: 'Alice', profile_image_url: null },
  { id: '1002', login: 'bob', display_name: 'Bob', profile_image_url: null },
  { id: '1003', login: 'charlie', display_name: 'Charlie', profile_image_url: null },
  { id: '1004', login: 'dave', display_name: 'Dave', profile_image_url: null },
  { id: '1005', login: 'erin', display_name: 'Erin', profile_image_url: null },
  { id: '1006', login: 'frank', display_name: 'Frank', profile_image_url: null },
];

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Minimal in-process fake of the Twitch endpoints used by the server:
 * id.twitch.tv (OAuth token/validate/revoke), api.twitch.tv (Helix users, streams,
 * EventSub subscriptions, chat messages). Nothing here talks to the real Twitch.
 */
export class FakeTwitch {
  url = '';
  readonly users: FakeUser[] = DEFAULT_USERS.map((u) => ({ ...u }));
  readonly tokens = new Map<string, string>();
  readonly invalidTokens = new Set<string>();
  readonly subscriptions: any[] = [];
  readonly liveStreams = new Map<string, { id: string; started_at: string }>();
  readonly sentMessages: SentChatMessage[] = [];
  readonly chatResponses: ScriptedChatResponse[] = [];
  readonly revokedTokens: string[] = [];
  chatAttempts = 0;
  failSubscriptionCreate = false;
  private tokenSeq = 0;
  private subSeq = 0;
  private msgSeq = 0;
  private server: http.Server | null = null;

  static async start(): Promise<FakeTwitch> {
    const fake = new FakeTwitch();
    fake.server = http.createServer((req, res) => {
      void fake.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      fake.server!.once('error', reject);
      fake.server!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = fake.server.address();
    if (!addr || typeof addr === 'string') throw new Error('FakeTwitch: no listen address');
    fake.url = `http://127.0.0.1:${addr.port}`;
    return fake;
  }

  async close(): Promise<void> {
    const s = this.server;
    if (!s) return;
    this.server = null;
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
      s.closeAllConnections();
    });
  }

  findUser(loginOrId: string): FakeUser | undefined {
    const key = loginOrId.toLowerCase();
    return this.users.find((u) => u.login.toLowerCase() === key || u.id === loginOrId);
  }

  userId(login: string): string {
    const u = this.findUser(login);
    assert.ok(u, `FakeTwitch: unknown user ${login}`);
    return u.id;
  }

  codeFor(login: string): string {
    return `code:${login.toLowerCase()}`;
  }

  issueToken(userId: string): string {
    this.tokenSeq++;
    const token = `user-token:${userId}:${this.tokenSeq}`;
    this.tokens.set(token, userId);
    return token;
  }

  invalidateTokensFor(userId: string): void {
    for (const [token, uid] of this.tokens) {
      if (uid === userId) this.invalidTokens.add(token);
    }
  }

  enableSubscription(subscriptionId: string): void {
    const sub = this.subscriptions.find((s) => s.id === subscriptionId);
    if (sub) sub.status = 'enabled';
  }

  removeSubscription(subscriptionId: string): void {
    const idx = this.subscriptions.findIndex((s) => s.id === subscriptionId);
    if (idx >= 0) this.subscriptions.splice(idx, 1);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.url || 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();
    const raw = await readBody(req);
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    const text = (status: number, body: string) => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(status, { 'content-type': 'text/plain' });
      res.end(body);
    };

    try {
      // ------------------------------------------------------------ OAuth
      if (method === 'POST' && url.pathname === '/oauth2/token') {
        const form = new URLSearchParams(raw.toString('utf8'));
        const grant = form.get('grant_type');
        if (grant === 'client_credentials') {
          json(200, { access_token: 'app-token', expires_in: 3600, token_type: 'bearer' });
          return;
        }
        if (grant === 'authorization_code') {
          const code = form.get('code') ?? '';
          const user = this.users.find((u) => `code:${u.login}` === code);
          if (!user) {
            json(400, { message: 'Invalid authorization code' });
            return;
          }
          json(200, {
            access_token: this.issueToken(user.id),
            refresh_token: `refresh:${user.id}`,
            expires_in: 3600,
            scope: SCOPES,
            token_type: 'bearer',
          });
          return;
        }
        if (grant === 'refresh_token') {
          const rt = form.get('refresh_token') ?? '';
          const userId = rt.startsWith('refresh:') ? rt.slice('refresh:'.length) : '';
          if (!userId || !this.users.some((u) => u.id === userId)) {
            json(400, { message: 'Invalid refresh token' });
            return;
          }
          json(200, {
            access_token: this.issueToken(userId),
            refresh_token: `refresh:${userId}`,
            expires_in: 3600,
            scope: SCOPES,
            token_type: 'bearer',
          });
          return;
        }
        json(400, { message: 'Unsupported grant_type' });
        return;
      }

      if (method === 'POST' && url.pathname === '/oauth2/revoke') {
        const form = new URLSearchParams(raw.toString('utf8'));
        const token = form.get('token') ?? '';
        if (token) {
          this.revokedTokens.push(token);
          this.invalidTokens.add(token);
        }
        text(200, '');
        return;
      }

      if (method === 'GET' && url.pathname === '/oauth2/validate') {
        const auth = String(req.headers.authorization ?? '');
        const token = auth.replace(/^(OAuth|Bearer)\s+/i, '');
        const userId = this.tokens.get(token);
        if (!userId || this.invalidTokens.has(token)) {
          text(401, '');
          return;
        }
        const user = this.users.find((u) => u.id === userId);
        if (!user) {
          text(401, '');
          return;
        }
        json(200, { user_id: user.id, login: user.login, scopes: SCOPES, expires_in: 3600, client_id: 'test-client-id' });
        return;
      }

      if (method === 'GET' && url.pathname === '/oauth2/authorize') {
        // Tests never navigate here; they read the redirect and call the callback directly.
        text(200, 'fake authorize');
        return;
      }

      // ------------------------------------------------------------ Helix users
      if (method === 'GET' && url.pathname === '/helix/users') {
        const logins = url.searchParams.getAll('login').map((l) => l.toLowerCase());
        const ids = url.searchParams.getAll('id');
        let list = this.users;
        if (logins.length) list = list.filter((u) => logins.includes(u.login.toLowerCase()));
        if (ids.length) list = list.filter((u) => ids.includes(u.id));
        json(200, {
          data: list.map((u) => ({ id: u.id, login: u.login, display_name: u.display_name, profile_image_url: u.profile_image_url })),
        });
        return;
      }

      // ------------------------------------------------------------ Helix streams
      if (method === 'GET' && url.pathname === '/helix/streams') {
        const userId = url.searchParams.get('user_id') ?? '';
        const live = this.liveStreams.get(userId);
        json(200, {
          data: live
            ? [{ id: live.id, user_id: userId, type: 'live', started_at: live.started_at, title: 'Test stream', game_name: 'Testing', viewer_count: 1 }]
            : [],
        });
        return;
      }

      // ------------------------------------------------------------ EventSub subscriptions
      if (url.pathname === '/helix/eventsub/subscriptions') {
        if (method === 'GET') {
          json(200, { data: this.subscriptions, total: this.subscriptions.length, pagination: {} });
          return;
        }
        if (method === 'POST') {
          if (this.failSubscriptionCreate) {
            json(503, { message: 'EventSub temporarily unavailable' });
            return;
          }
          const payload = raw.length ? JSON.parse(raw.toString('utf8')) : {};
          this.subSeq++;
          const sub = {
            id: `sub-${this.subSeq}`,
            status: 'webhook_callback_verification_pending',
            type: payload.type,
            version: payload.version ?? '1',
            condition: payload.condition ?? {},
            created_at: new Date().toISOString(),
            transport: payload.transport,
          };
          this.subscriptions.push(sub);
          json(202, { data: [sub], total: this.subscriptions.length, pagination: {} });
          return;
        }
        if (method === 'DELETE') {
          const id = url.searchParams.get('id') ?? '';
          this.removeSubscription(id);
          res.writeHead(204);
          res.end();
          return;
        }
      }

      // ------------------------------------------------------------ Helix chat
      if (method === 'POST' && url.pathname === '/helix/chat/messages') {
        const auth = String(req.headers.authorization ?? '');
        const tok = auth.replace(/^Bearer\s+/i, '');
        if (!this.tokens.has(tok) || this.invalidTokens.has(tok)) {
          json(401, { error: 'Unauthorized', status: 401, message: 'Invalid OAuth token' });
          return;
        }
        this.chatAttempts++;
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        const scripted = this.chatResponses.shift();
        if (scripted?.networkError) {
          req.socket.destroy();
          return;
        }
        const status = scripted?.status ?? 200;
        const record: SentChatMessage = {
          broadcaster_id: String(body.broadcaster_id ?? ''),
          sender_id: String(body.sender_id ?? ''),
          message: String(body.message ?? ''),
          reply_parent_message_id: body.reply_parent_message_id ?? null,
        };
        const scriptedBody = scripted?.body as any;
        const droppedByTwitch = scripted && scriptedBody?.data?.[0]?.is_sent === false;
        if (status === 200 && !droppedByTwitch) this.sentMessages.push(record);
        if (scripted) {
          json(status, scripted.body ?? {}, scripted.headers ?? {});
          return;
        }
        this.msgSeq++;
        json(200, { data: [{ message_id: `tw-msg-${this.msgSeq}`, is_sent: true, drop_reason: null }] });
        return;
      }

      json(404, { message: `FakeTwitch: no route for ${method} ${url.pathname}` });
    } catch (err) {
      json(500, { message: `FakeTwitch internal error: ${err instanceof Error ? err.message : String(err)}` });
    }
  }
}

// ------------------------------------------------------------------ test application

export interface TestSession {
  id: string;
  accountId: string;
  login: string;
  twitchUserId: string;
  cookieValue: string;
  csrf: string;
}

export function testEnvVars(dir: string, fake: FakeTwitch): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    DATA_DIR: dir,
    DB_FILE: path.join(dir, 'test.db'),
    TWITCH_CLIENT_ID: 'test-client-id',
    TWITCH_CLIENT_SECRET: 'test-client-secret',
    APP_URL: 'http://localhost:3000',
    TWITCH_API_BASE: fake.url,
    TWITCH_AUTH_BASE: fake.url,
    TWITCH_ID_BASE: fake.url,
    EVENTSUB_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    INSTANCE_LEASE: 'false',
    WEB_DIST: path.join(dir, 'no-web-dist'),
  };
}

export interface OpenedEnv {
  dir: string;
  fake: FakeTwitch;
  config: AppConfig;
  built: BuiltApp;
  app: FastifyInstance;
  ctx: BuiltApp['ctx'];
  close: () => Promise<void>;
}

export async function openTestEnv(args: { dir: string; fake: FakeTwitch; closeFakeOnClose?: boolean }): Promise<OpenedEnv> {
  const config = loadConfig(testEnvVars(args.dir, args.fake));
  const built = await buildApp({ config });
  let closed = false;
  return {
    dir: args.dir,
    fake: args.fake,
    config,
    built,
    app: built.app,
    ctx: built.ctx,
    close: async () => {
      if (closed) return;
      closed = true;
      await built.close();
      built.ctx.db.close();
      if (args.closeFakeOnClose !== false) await args.fake.close();
    },
  };
}

export async function createTestEnv(opts: { dir?: string; fake?: FakeTwitch } = {}): Promise<OpenedEnv> {
  const dir = opts.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'thd-test-'));
  const fake = opts.fake ?? (await FakeTwitch.start());
  const env = await openTestEnv({ dir, fake, closeFakeOnClose: !opts.fake });
  const close = env.close;
  env.close = async () => {
    await close();
    if (!opts.dir) fs.rmSync(dir, { recursive: true, force: true });
  };
  return env;
}

export async function callApi(
  app: FastifyInstance,
  session: TestSession | null,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  body?: unknown,
): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = {};
  if (session && method !== 'GET') headers['x-csrf-token'] = session.csrf;
  return app.inject({
    method,
    url,
    headers,
    cookies: session ? { thd_session: session.cookieValue } : undefined,
    payload: body === undefined ? undefined : (body as any),
  });
}

export async function loginAs(env: { app: FastifyInstance; fake: FakeTwitch }, login: string): Promise<TestSession> {
  const start = await env.app.inject({ method: 'GET', url: '/api/auth/twitch/start' });
  assert.equal(start.statusCode, 302, `start failed: ${start.body}`);
  const location = new URL(String(start.headers.location));
  const state = location.searchParams.get('state');
  assert.ok(state, 'missing state in authorize redirect');
  const oauthCookie = start.cookies.find((c) => c.name === 'thd_oauth');
  assert.ok(oauthCookie, 'missing thd_oauth cookie');

  const callback = await env.app.inject({
    method: 'GET',
    url: `/api/auth/twitch/callback?code=${encodeURIComponent(env.fake.codeFor(login))}&state=${encodeURIComponent(state)}`,
    cookies: { thd_oauth: oauthCookie.value },
  });
  assert.equal(callback.statusCode, 302, `callback failed: ${callback.body}`);
  assert.equal(callback.headers.location, '/', `callback redirected to ${callback.headers.location}`);
  const sessionCookie = callback.cookies.find((c) => c.name === 'thd_session' && c.value);
  assert.ok(sessionCookie, 'missing thd_session cookie');

  const me = await env.app.inject({ method: 'GET', url: '/api/me', cookies: { thd_session: sessionCookie.value } });
  assert.equal(me.statusCode, 200, me.body);
  const body = me.json();
  return {
    id: sessionCookie.value,
    accountId: body.account.id,
    login: body.account.login,
    twitchUserId: env.fake.userId(login),
    cookieValue: sessionCookie.value,
    csrf: body.csrfToken,
  };
}

// ------------------------------------------------------------------ webhooks

export function signEventSub(secret: string, messageId: string, timestamp: string, rawBody: string): string {
  return `sha256=${hmacSha256Hex(secret, messageId + timestamp + rawBody)}`;
}

export interface WebhookOptions {
  secret?: string;
  type: 'notification' | 'webhook_callback_verification' | 'revocation';
  payload: unknown;
  messageId?: string;
  timestamp?: string;
  signature?: string;
}

export async function sendEventSub(app: FastifyInstance, opts: WebhookOptions): Promise<LightMyRequestResponse> {
  const raw = JSON.stringify(opts.payload);
  const messageId = opts.messageId ?? `wh-${randomUUID()}`;
  const timestamp = opts.timestamp ?? new Date().toISOString();
  const secret = opts.secret ?? TEST_WEBHOOK_SECRET;
  const signature = opts.signature ?? signEventSub(secret, messageId, timestamp, raw);
  return app.inject({
    method: 'POST',
    url: '/api/webhooks/twitch/eventsub',
    headers: {
      'content-type': 'application/json',
      'twitch-eventsub-message-id': messageId,
      'twitch-eventsub-message-timestamp': timestamp,
      'twitch-eventsub-message-signature': signature,
      'twitch-eventsub-message-type': opts.type,
      'twitch-eventsub-message-retry': '0',
    },
    payload: raw,
  });
}

// ------------------------------------------------------------------ domain helpers

export async function getSettings(env: OpenedEnv, session: TestSession): Promise<any> {
  const res = await callApi(env.app, session, 'GET', '/api/settings');
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

export async function connectChannel(env: OpenedEnv, session: TestSession, channelLogin = session.login, verify = true): Promise<any> {
  const res = await callApi(env.app, session, 'POST', '/api/twitch/connect', { login: channelLogin });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  assert.deepEqual(body.warnings, [], `unexpected connect warnings: ${JSON.stringify(body.warnings)}`);
  if (verify) await verifySubscriptions(env, session);
  return getSettings(env, session);
}

/** Sends EventSub verification challenges for every stored subscription of the account. */
export async function verifySubscriptions(env: OpenedEnv, session: TestSession): Promise<any[]> {
  const settings = await getSettings(env, session);
  const subs: any[] = settings.connection.subscriptions;
  for (const sub of subs) {
    if (sub.status === 'enabled') continue;
    const challenge = `challenge-${sub.subscriptionId}-${randomUUID()}`;
    const r = await sendEventSub(env.app, {
      type: 'webhook_callback_verification',
      messageId: `verify-${sub.subscriptionId}`,
      payload: {
        challenge,
        subscription: { id: sub.subscriptionId, type: sub.type, version: '1', status: 'webhook_callback_verification_pending', condition: {} },
      },
    });
    assert.equal(r.statusCode, 200, `verification failed: ${r.statusCode} ${r.body}`);
    assert.equal(r.body, challenge, 'verification challenge must be echoed verbatim');
    env.fake.enableSubscription(sub.subscriptionId);
  }
  return (await getSettings(env, session)).connection.subscriptions;
}

export interface AutoReplySetup {
  enabled?: boolean;
  greetings?: string[];
  replyText?: string;
  audienceMode?: 'all' | 'selected';
  sensitivity?: 'whole_message' | 'word' | 'substring';
  caseSensitive?: boolean;
  cooldownSeconds?: number;
  replyToParent?: boolean;
  whiteList?: string[];
  blackList?: string[];
  master?: boolean;
}

export async function enableAutoReply(env: OpenedEnv, session: TestSession, opts: AutoReplySetup = {}): Promise<void> {
  if (opts.master !== false) {
    const m = await callApi(env.app, session, 'POST', '/api/automation/master', { enabled: true });
    assert.equal(m.statusCode, 200, m.body);
  }
  const res = await callApi(env.app, session, 'PUT', '/api/auto-reply', {
    enabled: opts.enabled ?? true,
    greetings: opts.greetings ?? ['hi', 'hello', 'hey', 'привет', 'хай'],
    replyText: opts.replyText ?? 'hi',
    audienceMode: opts.audienceMode ?? 'all',
    sensitivity: opts.sensitivity ?? 'word',
    caseSensitive: opts.caseSensitive ?? false,
    cooldownSeconds: opts.cooldownSeconds ?? 60,
    replyToParent: opts.replyToParent ?? true,
    whiteList: opts.whiteList ?? [],
    blackList: opts.blackList ?? [],
  });
  assert.equal(res.statusCode, 200, res.body);
}

export function storedSubscription(env: OpenedEnv, accountId: string, type: string): { subscription_id: string; status: string } {
  const row = env.ctx.db.get<{ subscription_id: string; status: string }>(
    'SELECT subscription_id, status FROM eventsub_subscriptions WHERE account_id = ? AND type = ?',
    accountId,
    type,
  );
  assert.ok(row, `no stored subscription ${type} for account ${accountId}`);
  return row;
}

export function chatMessagePayload(args: {
  subscriptionId: string;
  channelId: string;
  chatterId: string;
  chatterLogin: string;
  text: string;
  messageId: string;
  messageType?: string;
  channelLogin?: string;
}) {
  return {
    subscription: { id: args.subscriptionId, type: 'channel.chat.message', version: '1', status: 'enabled', condition: { broadcaster_user_id: args.channelId } },
    event: {
      broadcaster_user_id: args.channelId,
      broadcaster_user_login: args.channelLogin ?? 'channel',
      broadcaster_user_name: args.channelLogin ?? 'Channel',
      chatter_user_id: args.chatterId,
      chatter_user_login: args.chatterLogin,
      chatter_user_name: args.chatterLogin,
      message_id: args.messageId,
      message: { text: args.text, fragments: [{ type: 'text', text: args.text }] },
      message_type: args.messageType ?? 'text',
      color: '#9147ff',
    },
  };
}

export async function sendChatEvent(
  env: OpenedEnv,
  args: {
    accountId: string;
    channelId: string;
    chatter: { id: string; login: string };
    text: string;
    messageId?: string;
    messageType?: string;
    webhookMessageId?: string;
    timestamp?: string;
  },
): Promise<LightMyRequestResponse> {
  const sub = storedSubscription(env, args.accountId, 'channel.chat.message');
  const messageId = args.messageId ?? `chat-${randomUUID()}`;
  const res = await sendEventSub(env.app, {
    type: 'notification',
    messageId: args.webhookMessageId ?? `wh-chat-${randomUUID()}`,
    timestamp: args.timestamp,
    payload: chatMessagePayload({
      subscriptionId: sub.subscription_id,
      channelId: args.channelId,
      chatterId: args.chatter.id,
      chatterLogin: args.chatter.login,
      text: args.text,
      messageId,
      messageType: args.messageType,
    }),
  });
  assert.equal(res.statusCode, 204, `chat webhook failed: ${res.statusCode} ${res.body}`);
  return res;
}

export async function sendStreamEvent(
  env: OpenedEnv,
  args: {
    accountId: string;
    channelId: string;
    kind: 'online' | 'offline';
    streamId?: string;
    startedAt?: string;
    webhookMessageId?: string;
  },
): Promise<LightMyRequestResponse> {
  const type = args.kind === 'online' ? 'stream.online' : 'stream.offline';
  const sub = storedSubscription(env, args.accountId, type);
  const payload = {
    subscription: { id: sub.subscription_id, type, version: '1', status: 'enabled', condition: { broadcaster_user_id: args.channelId } },
    event: {
      broadcaster_user_id: args.channelId,
      broadcaster_user_login: 'channel',
      broadcaster_user_name: 'Channel',
      ...(args.kind === 'online' ? { id: args.streamId ?? 'stream-1', type: 'live', started_at: args.startedAt ?? new Date().toISOString() } : {}),
    },
  };
  const res = await sendEventSub(env.app, {
    type: 'notification',
    messageId: args.webhookMessageId ?? `wh-${type}-${randomUUID()}`,
    payload,
  });
  assert.equal(res.statusCode, 204, `stream webhook failed: ${res.statusCode} ${res.body}`);
  return res;
}

export async function tick(env: OpenedEnv, times = 1, pauseMs = 2): Promise<void> {
  for (let i = 0; i < times; i++) {
    await env.ctx.automation.tick();
    if (i < times - 1) await new Promise((r) => setTimeout(r, pauseMs));
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function createGreetingTarget(
  env: OpenedEnv,
  session: TestSession,
  args: { login: string; message?: string; delaySeconds?: number; enabled?: boolean },
): Promise<any> {
  const res = await callApi(env.app, session, 'POST', '/api/greeting/targets', {
    login: args.login,
    enabled: args.enabled ?? true,
    message: args.message,
    delaySeconds: args.delaySeconds,
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().target;
}

export async function setGreetingSettings(
  env: OpenedEnv,
  session: TestSession,
  args: { enabled?: boolean; defaultMessage?: string; defaultDelaySeconds?: number },
): Promise<any> {
  const res = await callApi(env.app, session, 'PUT', '/api/greeting/settings', {
    enabled: args.enabled ?? true,
    defaultMessage: args.defaultMessage ?? 'Привет, {name}!',
    defaultDelaySeconds: args.defaultDelaySeconds ?? 0,
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

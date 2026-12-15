import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '../../..');

export interface AppConfig {
  env: string;
  isProd: boolean;
  port: number;
  host: string;
  appUrl: string;
  dataDir: string;
  dbFile: string;
  webDist: string;
  publicUrlIsHttps: boolean;
  twitch: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    eventsubCallbackUrl: string;
    apiBase: string;
    authBase: string;
    idBase: string;
    configured: boolean;
  };
  encryptionKey: Buffer;
  cookieSecure: boolean;
  sessionTtlDays: number;
  tickIntervalMs: number;
  instanceLease: boolean;
  eventsubSecret: string;
  reconcileIntervalMs: number;
  cleanupIntervalMs: number;
  issues: string[];
}

function stripSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function loadEncryptionKey(env: NodeJS.ProcessEnv, dataDir: string, isProd: boolean): { key: Buffer; generated: boolean } {
  const raw = (env.TOKEN_ENCRYPTION_KEY ?? '').trim();
  if (raw) {
    const buf = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
    if (buf.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY должен быть 32 байта: 64 hex-символа или base64.');
    return { key: buf, generated: false };
  }
  if (isProd) throw new Error('TOKEN_ENCRYPTION_KEY обязателен в production (openssl rand -hex 32).');
  const file = path.join(dataDir, 'dev-encryption.key');
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(file)) {
    const buf = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
    if (buf.length === 32) return { key: buf, generated: false };
  }
  const buf = crypto.randomBytes(32);
  fs.writeFileSync(file, buf.toString('hex'), { mode: 0o600 });
  return { key: buf, generated: true };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<AppConfig> = {}): AppConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';
  const dataDir = path.resolve(env.DATA_DIR || path.join(REPO_ROOT, 'data'));
  const appUrl = stripSlash((env.APP_URL || 'http://localhost:3000').trim());
  const { key: encryptionKey } = loadEncryptionKey(env, dataDir, isProd);
  const clientId = (env.TWITCH_CLIENT_ID ?? '').trim();
  const clientSecret = (env.TWITCH_CLIENT_SECRET ?? '').trim();
  const redirectUri = (env.TWITCH_REDIRECT_URI || `${appUrl}/api/auth/twitch/callback`).trim();
  const eventsubCallbackUrl = (env.TWITCH_EVENTSUB_CALLBACK || `${appUrl}/api/webhooks/twitch/eventsub`).trim();
  const publicUrlIsHttps = appUrl.startsWith('https://');
  const twitchConfigured = Boolean(clientId && clientSecret);
  const sessionTtlDays = Number(env.SESSION_TTL_DAYS ?? 14) || 14;

  const cfg: AppConfig = {
    env: nodeEnv,
    isProd,
    port: Number(env.PORT ?? 3000) || 3000,
    host: env.HOST || '0.0.0.0',
    appUrl,
    dataDir,
    dbFile: env.DB_FILE ? path.resolve(env.DB_FILE) : path.join(dataDir, 'app.db'),
    webDist: env.WEB_DIST ? path.resolve(env.WEB_DIST) : path.resolve(here, '../../web/dist'),
    publicUrlIsHttps,
    twitch: {
      clientId,
      clientSecret,
      redirectUri,
      eventsubCallbackUrl,
      apiBase: stripSlash(env.TWITCH_API_BASE || 'https://api.twitch.tv'),
      authBase: stripSlash(env.TWITCH_AUTH_BASE || 'https://id.twitch.tv'),
      idBase: stripSlash(env.TWITCH_ID_BASE || 'https://id.twitch.tv'),
      configured: twitchConfigured,
    },
    encryptionKey,
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : publicUrlIsHttps,
    sessionTtlDays,
    tickIntervalMs: Number(env.TICK_INTERVAL_MS ?? 750) || 750,
    instanceLease: env.INSTANCE_LEASE ? env.INSTANCE_LEASE !== 'false' : true,
    eventsubSecret: (env.EVENTSUB_WEBHOOK_SECRET ?? '').trim(),
    reconcileIntervalMs: Number(env.RECONCILE_INTERVAL_MS ?? 60_000) || 60_000,
    cleanupIntervalMs: Number(env.CLEANUP_INTERVAL_MS ?? 3_600_000) || 3_600_000,
    issues: [],
  };

  if (!twitchConfigured) cfg.issues.push('TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET не заданы — вход через Twitch недоступен.');
  if (isProd && !publicUrlIsHttps) cfg.issues.push('APP_URL должен быть публичным HTTPS-адресом: Twitch EventSub требует HTTPS на порту 443.');
  if (isProd && !redirectUri.startsWith('https://')) cfg.issues.push('TWITCH_REDIRECT_URI должен использовать HTTPS.');
  if (isProd && !eventsubCallbackUrl.startsWith('https://')) cfg.issues.push('Адрес webhook EventSub должен использовать HTTPS.');
  if (cfg.eventsubSecret && (cfg.eventsubSecret.length < 10 || cfg.eventsubSecret.length > 100)) {
    throw new Error('EVENTSUB_WEBHOOK_SECRET должен быть длиной от 10 до 100 ASCII-символов.');
  }

  return Object.assign(cfg, overrides);
}

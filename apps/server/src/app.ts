import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import { AuthService, RateLimiter } from './auth';
import { Automation } from './automation';
import type { AppConfig } from './config';
import type { AppContext } from './context';
import { safeEqual } from './crypto';
import { Db } from './db';
import { ApiProblem } from './errors';
import { SseHub } from './events';
import { registerAccountRoutes } from './routes/account';
import { registerAuthRoutes } from './routes/auth';
import { registerWebhookRoutes } from './routes/webhooks';
import { registerWorkspaceRoutes } from './routes/workspace';
import { NeedsReauthError, TwitchApiError, TwitchClient, TwitchNetworkError } from './twitch';
import { errorMessage } from './util';

export interface BuiltApp {
  app: FastifyInstance;
  ctx: AppContext;
  close: () => Promise<void>;
}

export async function buildApp(opts: { config: AppConfig; db?: Db }): Promise<BuiltApp> {
  const cfg = opts.config;
  const db = opts.db ?? new Db(cfg.dbFile);
  const hub = new SseHub();
  const twitch = new TwitchClient(db, cfg);
  const automation = new Automation(db, cfg, twitch, hub);
  const auth = new AuthService(db, cfg);
  const limiter = new RateLimiter();
  const ctx: AppContext = { cfg, db, twitch, hub, automation, auth, limiter };

  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024, trustProxy: true });
  await app.register(fastifyCookie);
  app.decorateRequest('auth', null);

  // Keep the raw body for EventSub HMAC verification.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    const buf = body as Buffer;
    req.rawBody = buf;
    if (!buf.length) {
      done(null, undefined);
      return;
    }
    try {
      done(null, JSON.parse(buf.toString('utf8')));
    } catch {
      done(Object.assign(new Error('Некорректный JSON в теле запроса.'), { statusCode: 400, code: 'bad_json' }), undefined);
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (cfg.isProd && !req.url.startsWith('/api/')) {
      reply.header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://static-cdn.jtvnw.net; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
    }
    return payload;
  });

  const appOrigin = new URL(cfg.appUrl).origin;
  const devOrigins = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);

  app.addHook('preHandler', async (req) => {
    req.auth = auth.resolve(req);
    const pathOnly = req.url.split('?')[0];
    if (!pathOnly.startsWith('/api/')) return;
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
    if (pathOnly.startsWith('/api/webhooks/')) return;
    const origin = req.headers.origin;
    if (origin && origin !== appOrigin && !(!cfg.isProd && devOrigins.has(origin))) {
      throw new ApiProblem(403, 'bad_origin', 'Запрос с недопустимого источника.');
    }
    if (req.auth) {
      const token = req.headers['x-csrf-token'];
      if (typeof token !== 'string' || !safeEqual(token, req.auth.csrfToken)) {
        throw new ApiProblem(403, 'csrf', 'Неверный CSRF-токен. Обновите страницу и повторите действие.');
      }
      if (!limiter.check(`mut:${req.auth.accountId}`, 240, 60_000)) {
        throw new ApiProblem(429, 'rate_limited', 'Слишком много запросов. Подождите немного.');
      }
    }
  });

  app.get('/api/health', async () => ({ ok: true, time: new Date().toISOString() }));

  registerAuthRoutes(app, ctx);
  registerWebhookRoutes(app, ctx);
  registerWorkspaceRoutes(app, ctx);
  registerAccountRoutes(app, ctx);

  // ---------------------------------------------------------------- static SPA

  const indexFile = path.join(cfg.webDist, 'index.html');
  const hasWeb = fs.existsSync(indexFile);
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: cfg.webDist,
      prefix: '/',
      index: ['index.html'],
      cacheControl: true,
      maxAge: '1h',
      setHeaders: (reply, filePath: string) => {
        if (filePath.endsWith('index.html')) reply.header('Cache-Control', 'no-cache');
        if (filePath.includes(`${path.sep}assets${path.sep}`)) reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      },
    });
  }

  app.setNotFoundHandler((req, reply) => {
    const pathOnly = req.url.split('?')[0];
    if (req.method === 'GET' && !pathOnly.startsWith('/api/')) {
      if (hasWeb) return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
      return reply.code(503).type('text/plain; charset=utf-8').send('Frontend не собран. Выполните `npm run build` в корне проекта или запустите Vite dev-сервер (npm run dev).');
    }
    return reply.code(404).send({ error: 'not_found', message: 'Маршрут не найден.' });
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ApiProblem) {
      return reply.status(err.statusCode).send({ error: err.code, message: err.message, ...err.extra });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: 'validation',
        message: 'Проверьте правильность заполнения полей.',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    if (err instanceof NeedsReauthError) return reply.status(409).send({ error: 'needs_reauth', message: err.message });
    if (err instanceof TwitchNetworkError) return reply.status(502).send({ error: 'twitch_unavailable', message: err.message });
    if (err instanceof TwitchApiError) return reply.status(502).send({ error: 'twitch_error', message: err.message });
    const status = typeof err?.statusCode === 'number' ? err.statusCode : 500;
    if (err?.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || status === 413) {
      return reply.status(413).send({ error: 'too_large', message: 'Слишком большой запрос.' });
    }
    if (status >= 500) console.error('[api]', req.method, req.url.split('?')[0], errorMessage(err));
    const code = typeof err?.code === 'string' ? err.code : status === 401 ? 'unauthorized' : 'request_error';
    return reply.status(status).send({
      error: code,
      message: status >= 500 ? 'Внутренняя ошибка сервера.' : String(err?.message ?? 'Ошибка запроса'),
    });
  });

  return {
    app,
    ctx,
    close: async () => {
      automation.stop();
      await app.close();
    },
  };
}

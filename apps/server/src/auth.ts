import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from './config';
import { randomToken, sha256Hex } from './crypto';
import type { Db } from './db';
import { nowIso, uuid } from './util';

export const SESSION_COOKIE = 'thd_session';
export const OAUTH_COOKIE = 'thd_oauth';

export interface AuthContext {
  accountId: string;
  sessionId: string;
  sessionHash: string;
  csrfToken: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
    rawBody?: Buffer;
  }
}

interface SessionRow {
  id: string;
  id_hash: string;
  account_id: string;
  csrf_token: string;
  expires_at: string;
  revoked_at: string | null;
}

export class AuthService {
  private lastTouch = new Map<string, number>();

  constructor(
    private db: Db,
    private cfg: AppConfig,
  ) {}

  createSession(accountId: string, req: FastifyRequest): { token: string; sessionId: string; csrfToken: string } {
    const token = randomToken(32);
    const hash = sha256Hex(token);
    const id = uuid();
    const csrf = randomToken(24);
    const now = Date.now();
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 300) || null;
    const ipHash = req.ip ? sha256Hex(`ip:${this.cfg.encryptionKey.subarray(0, 8).toString('hex')}:${req.ip}`) : null;
    this.db.run(
      `INSERT INTO sessions (id, id_hash, account_id, csrf_token, created_at, expires_at, last_seen_at, user_agent, ip_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      hash,
      accountId,
      csrf,
      new Date(now).toISOString(),
      new Date(now + this.cfg.sessionTtlDays * 86_400_000).toISOString(),
      new Date(now).toISOString(),
      ua,
      ipHash,
    );
    this.lastTouch.set(id, now);
    return { token, sessionId: id, csrfToken: csrf };
  }

  setSessionCookie(reply: FastifyReply, token: string): void {
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.cfg.cookieSecure,
      path: '/',
      maxAge: this.cfg.sessionTtlDays * 86_400,
    });
  }

  clearSessionCookie(reply: FastifyReply): void {
    reply.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: this.cfg.cookieSecure });
  }

  setOAuthCookie(reply: FastifyReply, token: string): void {
    reply.setCookie(OAUTH_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.cfg.cookieSecure,
      path: '/api/auth',
      maxAge: 600,
    });
  }

  clearOAuthCookie(reply: FastifyReply): void {
    reply.clearCookie(OAUTH_COOKIE, { path: '/api/auth', httpOnly: true, sameSite: 'lax', secure: this.cfg.cookieSecure });
  }

  resolve(req: FastifyRequest): AuthContext | null {
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) return null;
    const hash = sha256Hex(token);
    const row = this.db.get<SessionRow>('SELECT id, id_hash, account_id, csrf_token, expires_at, revoked_at FROM sessions WHERE id_hash = ?', hash);
    if (!row || row.revoked_at) return null;
    const now = Date.now();
    if (Date.parse(row.expires_at) <= now) return null;
    const last = this.lastTouch.get(row.id) ?? 0;
    if (now - last > 60_000) {
      this.lastTouch.set(row.id, now);
      this.db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', new Date(now).toISOString(), row.id);
    }
    return { accountId: row.account_id, sessionId: row.id, sessionHash: row.id_hash, csrfToken: row.csrf_token };
  }

  revokeSession(sessionId: string): void {
    this.db.run('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), sessionId);
    this.lastTouch.delete(sessionId);
  }

  revokeSessionByToken(token: string): void {
    this.db.run('UPDATE sessions SET revoked_at = ? WHERE id_hash = ? AND revoked_at IS NULL', nowIso(), sha256Hex(token));
  }

  revokeOtherSessions(accountId: string, keepSessionId: string): number {
    const now = nowIso();
    return this.db.run('UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND id <> ? AND revoked_at IS NULL', now, accountId, keepSessionId).changes;
  }

  revokeAllSessions(accountId: string): void {
    this.db.run('UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL', nowIso(), accountId);
  }
}

/** Small in-memory sliding-window limiter for sensitive endpoints. */
export class RateLimiter {
  private hits = new Map<string, number[]>();

  check(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    const arr = (this.hits.get(key) ?? []).filter((t) => t > now - windowMs);
    if (arr.length >= limit) {
      this.hits.set(key, arr);
      return false;
    }
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) {
        if (!v.length || v[v.length - 1] <= now - windowMs) this.hits.delete(k);
      }
    }
    return true;
  }
}

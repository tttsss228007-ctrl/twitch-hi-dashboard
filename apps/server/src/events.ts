import type { ServerResponse } from 'node:http';
import type { ActivityRow } from '@twitch-hi/shared';
import type { Db } from './db';
import { nowIso, parseJson, uuid } from './util';

export type Topic = 'dashboard' | 'autoReply' | 'greeting' | 'history' | 'settings' | 'connection' | 'runs';
export type NotifyType = 'error' | 'live' | 'auto_reply';

/** Server-Sent Events hub. Events are delivered strictly per account. */
export class SseHub {
  private subs = new Map<string, Set<ServerResponse>>();
  private heartbeat: NodeJS.Timeout | null = null;

  start(): void {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      for (const set of this.subs.values()) {
        for (const res of set) {
          try {
            res.write(': ping\n\n');
          } catch {
            /* closed sockets are cleaned up by the close handler */
          }
        }
      }
    }, 20_000);
    this.heartbeat.unref?.();
  }

  stop(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    for (const set of this.subs.values()) {
      for (const res of set) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
    }
    this.subs.clear();
  }

  subscribe(accountId: string, res: ServerResponse): void {
    let set = this.subs.get(accountId);
    if (!set) {
      set = new Set();
      this.subs.set(accountId, set);
    }
    set.add(res);
    const cleanup = () => {
      const current = this.subs.get(accountId);
      if (!current) return;
      current.delete(res);
      if (current.size === 0) this.subs.delete(accountId);
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  send(accountId: string, event: string, data: unknown): void {
    const set = this.subs.get(accountId);
    if (!set || set.size === 0) return;
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of set) {
      try {
        res.write(chunk);
      } catch {
        /* cleanup happens on close */
      }
    }
  }

  broadcast(accountId: string, topics: Topic[]): void {
    if (!topics.length) return;
    this.send(accountId, 'update', { topics: Array.from(new Set(topics)), at: nowIso() });
  }
}

export interface LogInput {
  eventType: string;
  category: string;
  result: string;
  profileId?: string | null;
  streamSessionId?: string | null;
  userLogin?: string | null;
  userId?: string | null;
  message?: string | null;
  code?: string | null;
  reason?: string | null;
  outboxId?: string | null;
  runId?: string | null;
  details?: Record<string, unknown> | null;
  occurredAt?: string;
}

interface LogRow {
  id: string;
  account_id: string;
  profile_id: string | null;
  stream_session_id: string | null;
  occurred_at: string;
  event_type: string;
  category: string;
  result: string;
  user_login: string | null;
  user_id: string | null;
  message: string | null;
  code: string | null;
  reason: string | null;
  outbox_id: string | null;
  run_id: string | null;
  details: string | null;
}

export function mapActivityRow(row: LogRow): ActivityRow {
  return {
    id: row.id,
    occurredAt: row.occurred_at,
    eventType: row.event_type,
    category: row.category,
    result: row.result,
    userLogin: row.user_login,
    userId: row.user_id,
    message: row.message,
    code: row.code,
    reason: row.reason,
    outboxId: row.outbox_id,
    runId: row.run_id,
    details: parseJson<Record<string, unknown> | null>(row.details, null),
  };
}

export const ACTIVITY_SELECT =
  'id, account_id, profile_id, stream_session_id, occurred_at, event_type, category, result, user_login, user_id, message, code, reason, outbox_id, run_id, details';

export function addLog(db: Db, hub: SseHub, accountId: string, input: LogInput): ActivityRow {
  const id = uuid();
  const occurredAt = input.occurredAt ?? nowIso();
  db.run(
    `INSERT INTO activity_log (id, account_id, profile_id, stream_session_id, occurred_at, event_type, category, result, user_login, user_id, message, code, reason, outbox_id, run_id, details)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    accountId,
    input.profileId ?? null,
    input.streamSessionId ?? null,
    occurredAt,
    input.eventType,
    input.category,
    input.result,
    input.userLogin ?? null,
    input.userId ?? null,
    input.message ?? null,
    input.code ?? null,
    input.reason ?? null,
    input.outboxId ?? null,
    input.runId ?? null,
    input.details ? JSON.stringify(input.details) : null,
  );
  hub.broadcast(accountId, ['history', 'dashboard']);
  return {
    id,
    occurredAt,
    eventType: input.eventType,
    category: input.category,
    result: input.result,
    userLogin: input.userLogin ?? null,
    userId: input.userId ?? null,
    message: input.message ?? null,
    code: input.code ?? null,
    reason: input.reason ?? null,
    outboxId: input.outboxId ?? null,
    runId: input.runId ?? null,
    details: input.details ?? null,
  };
}

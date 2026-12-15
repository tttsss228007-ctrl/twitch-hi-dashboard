import type { FastifyRequest } from 'fastify';
import type { ZodType } from 'zod';
import type { GreetingTarget, LastItemInfo } from '@twitch-hi/shared';
import { ApiProblem } from '../errors';
import type { Db } from '../db';
import type { AutoReplyRow, GreetingSettingsRow, ProfileRow, TargetRow } from '../repo';
import type { ResolvedUser } from '../twitch';
import { nowIso, uuid } from '../util';

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  return schema.parse(data);
}

export function param(req: FastifyRequest, name: string): string {
  const value = (req.params as Record<string, unknown>)?.[name];
  return typeof value === 'string' ? value : '';
}

export function targetToDto(t: TargetRow, lastItem: LastItemInfo | null = null): GreetingTarget {
  return {
    id: t.id,
    login: t.login,
    displayName: t.display_name,
    enabled: !!t.enabled,
    message: t.message,
    delaySeconds: t.delay_seconds,
    sortOrder: t.sort_order,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    lastItem,
  };
}

/** Best-effort Twitch user resolution for logins; returns an empty map when Twitch is unavailable. */
export async function resolveLogins(ctx: { twitch: { tryResolveUsers(logins: string[]): Promise<ResolvedUser[] | null> } }, logins: string[]): Promise<Map<string, ResolvedUser>> {
  const result = new Map<string, ResolvedUser>();
  const unique = Array.from(new Set(logins.map((l) => l.toLowerCase())));
  if (!unique.length) return result;
  const users = await ctx.twitch.tryResolveUsers(unique);
  for (const u of users ?? []) result.set(u.login.toLowerCase(), u);
  return result;
}

export function replaceAudienceList(
  db: Db,
  accountId: string,
  profileId: string,
  listType: 'white' | 'black',
  logins: string[],
  resolved: Map<string, ResolvedUser>,
): void {
  db.run('DELETE FROM audience_entries WHERE account_id = ? AND profile_id = ? AND list_type = ?', accountId, profileId, listType);
  const now = nowIso();
  for (const login of logins) {
    const u = resolved.get(login);
    db.run(
      `INSERT INTO audience_entries (id, account_id, profile_id, list_type, twitch_user_id, login, display_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(profile_id, list_type, login) DO UPDATE SET twitch_user_id = excluded.twitch_user_id, display_name = excluded.display_name`,
      uuid(),
      accountId,
      profileId,
      listType,
      u?.id ?? null,
      login,
      u?.displayName ?? null,
      now,
    );
  }
}

/** Creates a new profile for the account, optionally copying rules, lists and targets. */
export function createProfileRow(db: Db, accountId: string, name: string, copyFromProfileId?: string | null): ProfileRow {
  const now = nowIso();
  const id = uuid();
  db.tx(() => {
    const taken = db.get<{ id: string }>('SELECT id FROM automation_profiles WHERE account_id = ? AND lower(name) = lower(?)', accountId, name);
    if (taken) throw new ApiProblem(409, 'name_taken', `Профиль с названием «${name}» уже существует.`);
    const count = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM automation_profiles WHERE account_id = ?', accountId)?.c ?? 0;
    if (count >= 20) throw new ApiProblem(409, 'limit_reached', 'Достигнут лимит: не более 20 профилей.');
    db.run('INSERT INTO automation_profiles (id, account_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', id, accountId, name, now, now);
    const source = copyFromProfileId
      ? db.get<ProfileRow>('SELECT * FROM automation_profiles WHERE id = ? AND account_id = ?', copyFromProfileId, accountId)
      : undefined;
    if (source) {
      const ars = db.get<AutoReplyRow>('SELECT * FROM auto_reply_settings WHERE profile_id = ? AND account_id = ?', source.id, accountId);
      if (ars) {
        db.run(
          `INSERT INTO auto_reply_settings (profile_id, account_id, enabled, greetings, reply_text, audience_mode, sensitivity, case_sensitive, cooldown_seconds, reply_to_parent, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          accountId,
          ars.enabled,
          ars.greetings,
          ars.reply_text,
          ars.audience_mode,
          ars.sensitivity,
          ars.case_sensitive,
          ars.cooldown_seconds,
          ars.reply_to_parent,
          now,
        );
      }
      const gs = db.get<GreetingSettingsRow>('SELECT * FROM greeting_settings WHERE profile_id = ? AND account_id = ?', source.id, accountId);
      if (gs) {
        db.run(
          'INSERT INTO greeting_settings (profile_id, account_id, enabled, default_message, default_delay_seconds, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          id,
          accountId,
          gs.enabled,
          gs.default_message,
          gs.default_delay_seconds,
          now,
        );
      }
      const entries = db.all<{ list_type: string; twitch_user_id: string | null; login: string; display_name: string | null }>(
        'SELECT list_type, twitch_user_id, login, display_name FROM audience_entries WHERE account_id = ? AND profile_id = ?',
        accountId,
        source.id,
      );
      for (const e of entries) {
        db.run(
          'INSERT INTO audience_entries (id, account_id, profile_id, list_type, twitch_user_id, login, display_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          uuid(),
          accountId,
          id,
          e.list_type,
          e.twitch_user_id,
          e.login,
          e.display_name,
          now,
        );
      }
      const targets = db.all<TargetRow>('SELECT * FROM greeting_targets WHERE account_id = ? AND profile_id = ? ORDER BY sort_order ASC, created_at ASC', accountId, source.id);
      for (const t of targets) {
        db.run(
          `INSERT INTO greeting_targets (id, account_id, profile_id, twitch_user_id, login, display_name, enabled, message, delay_seconds, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          uuid(),
          accountId,
          id,
          t.twitch_user_id,
          t.login,
          t.display_name,
          t.enabled,
          t.message,
          t.delay_seconds,
          t.sort_order,
          now,
          now,
        );
      }
    } else {
      db.run(
        `INSERT INTO auto_reply_settings (profile_id, account_id, enabled, greetings, reply_text, audience_mode, sensitivity, case_sensitive, cooldown_seconds, reply_to_parent, updated_at)
         VALUES (?, ?, 0, ?, ?, 'all', 'word', 0, ?, 1, ?)`,
        id,
        accountId,
        JSON.stringify(['hi', 'hello', 'hey', 'привет', 'хай']),
        'hi',
        60,
        now,
      );
      db.run(
        'INSERT INTO greeting_settings (profile_id, account_id, enabled, default_message, default_delay_seconds, updated_at) VALUES (?, ?, 0, ?, ?, ?)',
        id,
        accountId,
        'hi',
        5,
        now,
      );
    }
  });
  return db.get<ProfileRow>('SELECT * FROM automation_profiles WHERE id = ?', id)!;
}

export function mapProfile(row: ProfileRow, activeProfileId: string | null, targetsCount?: number) {
  return {
    id: row.id,
    name: row.name,
    active: row.id === activeProfileId,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    targetsCount,
  };
}

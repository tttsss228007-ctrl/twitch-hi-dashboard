import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DEFAULTS,
  autoReplyUpdateSchema,
  bulkAddSchema,
  dryRunSchema,
  greetingSettingsSchema,
  importSchema,
  targetBulkPatchSchema,
  targetCreateSchema,
  targetIdsSchema,
  targetUpdateSchema,
  testRunSchema,
  type AutoReplyData,
  type DashboardResponse,
  type GreetingData,
  type GreetingTarget,
  type RunDetails,
} from '@twitch-hi/shared';
import { addLog } from '../events';
import { getAutoReplyData, getActiveProfile, getDashboard, getGreetingData, getGreetingSettingsRow, getRunDetails, getSettingsRow, getTargets, mapAccountSettings, type TargetRow } from '../repo';
import { nowIso, toCsv, uuid } from '../util';
import type { AppContext } from '../context';
import { ApiProblem } from '../errors';
import { authOf, requireAuth } from './auth';
import { parse, param, replaceAudienceList, resolveLogins, targetToDto } from './helpers';

export function registerWorkspaceRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, hub, automation } = ctx;
  const guarded = { preHandler: [requireAuth] };

  // ---------------------------------------------------------------- dashboard

  app.get('/api/dashboard', guarded, async (req): Promise<DashboardResponse> => {
    const a = authOf(req);
    return getDashboard(db, a.accountId, automation.getConnectionStatus(a.accountId));
  });

  // ---------------------------------------------------------------- automation switches

  app.post('/api/automation/master', guarded, async (req) => {
    const a = authOf(req);
    const body = parse(z.object({ enabled: z.boolean() }), req.body);
    const settings = automation.setMasterEnabled(a.accountId, body.enabled);
    return { settings };
  });

  app.post('/api/automation/pause', guarded, async (req) => {
    const a = authOf(req);
    return { settings: automation.pauseAll(a.accountId) };
  });

  app.post('/api/automation/resume', guarded, async (req) => {
    const a = authOf(req);
    return { settings: automation.resumeAll(a.accountId) };
  });

  app.post('/api/automation/dry-run', guarded, async (req) => {
    const a = authOf(req);
    const body = parse(dryRunSchema, req.body);
    return { settings: automation.setDryRun(a.accountId, body.enabled) };
  });

  // ---------------------------------------------------------------- auto replies

  app.get('/api/auto-reply', guarded, async (req): Promise<AutoReplyData> => {
    const a = authOf(req);
    return getAutoReplyData(db, a.accountId);
  });

  app.put('/api/auto-reply', guarded, async (req): Promise<AutoReplyData> => {
    const a = authOf(req);
    const data = parse(autoReplyUpdateSchema, req.body);
    const profile = getActiveProfile(db, a.accountId);
    if (!profile) throw new ApiProblem(400, 'profile_required', 'Активный профиль не найден.');
    const resolved = await resolveLogins(ctx, [...data.whiteList, ...data.blackList]);
    db.tx(() => {
      db.run(
        `UPDATE auto_reply_settings
         SET enabled = ?, greetings = ?, reply_text = ?, audience_mode = ?, sensitivity = ?, case_sensitive = ?, cooldown_seconds = ?, reply_to_parent = ?, updated_at = ?
         WHERE profile_id = ? AND account_id = ?`,
        data.enabled ? 1 : 0,
        JSON.stringify(data.greetings),
        data.replyText,
        data.audienceMode,
        data.sensitivity,
        data.caseSensitive ? 1 : 0,
        data.cooldownSeconds,
        data.replyToParent ? 1 : 0,
        nowIso(),
        profile.id,
        a.accountId,
      );
      replaceAudienceList(db, a.accountId, profile.id, 'white', data.whiteList, resolved);
      replaceAudienceList(db, a.accountId, profile.id, 'black', data.blackList, resolved);
      addLog(db, hub, a.accountId, {
        eventType: 'settings_updated',
        category: 'settings',
        result: 'info',
        profileId: profile.id,
        message: `Настройки автоответов сохранены: ${data.enabled ? 'включены' : 'выключены'}, режим — ${data.audienceMode === 'all' ? 'все пользователи' : 'только выбранные'}, чувствительность — ${data.sensitivity}.`,
        details: {
          enabled: data.enabled,
          greetings: data.greetings,
          replyText: data.replyText,
          audienceMode: data.audienceMode,
          sensitivity: data.sensitivity,
          cooldownSeconds: data.cooldownSeconds,
          whiteListSize: data.whiteList.length,
          blackListSize: data.blackList.length,
        },
      });
    });
    hub.broadcast(a.accountId, ['autoReply', 'dashboard', 'settings', 'history']);
    return getAutoReplyData(db, a.accountId);
  });

  // ---------------------------------------------------------------- greeting settings

  app.get('/api/greeting', guarded, async (req): Promise<GreetingData> => {
    const a = authOf(req);
    return getGreetingData(db, a.accountId);
  });

  app.put('/api/greeting/settings', guarded, async (req): Promise<GreetingData> => {
    const a = authOf(req);
    const data = parse(greetingSettingsSchema, req.body);
    const profile = getActiveProfile(db, a.accountId);
    if (!profile) throw new ApiProblem(400, 'profile_required', 'Активный профиль не найден.');
    getGreetingSettingsRow(db, a.accountId, profile.id);
    db.run(
      'UPDATE greeting_settings SET enabled = ?, default_message = ?, default_delay_seconds = ?, updated_at = ? WHERE profile_id = ? AND account_id = ?',
      data.enabled ? 1 : 0,
      data.defaultMessage,
      data.defaultDelaySeconds,
      nowIso(),
      profile.id,
      a.accountId,
    );
    addLog(db, hub, a.accountId, {
      eventType: 'settings_updated',
      category: 'settings',
      result: 'info',
      profileId: profile.id,
      message: `Настройки приветствия при старте сохранены: ${data.enabled ? 'включено' : 'выключено'}, сообщение по умолчанию «${data.defaultMessage}», задержка ${data.defaultDelaySeconds} с.`,
      details: { enabled: data.enabled, defaultMessage: data.defaultMessage, defaultDelaySeconds: data.defaultDelaySeconds },
    });
    hub.broadcast(a.accountId, ['greeting', 'dashboard', 'history']);
    return getGreetingData(db, a.accountId);
  });

  // ---------------------------------------------------------------- greeting targets

  function profileOrThrow(accountId: string) {
    const profile = getActiveProfile(db, accountId);
    if (!profile) throw new ApiProblem(400, 'profile_required', 'Активный профиль не найден.');
    return profile;
  }

  function targetCount(accountId: string, profileId: string): number {
    return db.get<{ c: number }>('SELECT COUNT(*) AS c FROM greeting_targets WHERE account_id = ? AND profile_id = ?', accountId, profileId)?.c ?? 0;
  }

  app.post('/api/greeting/targets', guarded, async (req) => {
    const a = authOf(req);
    const data = parse(targetCreateSchema, req.body);
    const profile = profileOrThrow(a.accountId);
    if (targetCount(a.accountId, profile.id) >= DEFAULTS.maxTargets) {
      throw new ApiProblem(409, 'limit_reached', `Достигнут лимит получателей: ${DEFAULTS.maxTargets}.`);
    }
    if (db.get('SELECT 1 AS x FROM greeting_targets WHERE profile_id = ? AND login = ?', profile.id, data.login)) {
      throw new ApiProblem(409, 'target_exists', `Пользователь @${data.login} уже есть в списке.`);
    }
    const resolved = await resolveLogins(ctx, [data.login]);
    const user = resolved.get(data.login);
    const id = uuid();
    const now = nowIso();
    db.run(
      `INSERT INTO greeting_targets (id, account_id, profile_id, twitch_user_id, login, display_name, enabled, message, delay_seconds, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      a.accountId,
      profile.id,
      user?.id ?? null,
      data.login,
      data.displayName || user?.displayName || null,
      data.enabled ? 1 : 0,
      data.message,
      data.delaySeconds ?? null,
      data.sortOrder,
      now,
      now,
    );
    const row = db.get<TargetRow>('SELECT * FROM greeting_targets WHERE id = ?', id)!;
    hub.broadcast(a.accountId, ['greeting', 'runs', 'dashboard']);
    const target: GreetingTarget = targetToDto(row);
    return { target };
  });

  app.post('/api/greeting/targets/bulk', guarded, async (req) => {
    const a = authOf(req);
    const data = parse(bulkAddSchema, req.body);
    const profile = profileOrThrow(a.accountId);
    const existing = getTargets(db, a.accountId, profile.id);
    const existingLogins = new Set(existing.map((t) => t.login));
    let total = existing.length;
    const skipped: Array<{ login: string; reason: string }> = [];
    const toAdd: string[] = [];
    for (const login of data.logins) {
      if (existingLogins.has(login)) {
        skipped.push({ login, reason: 'Уже в списке' });
        continue;
      }
      if (total >= DEFAULTS.maxTargets) {
        skipped.push({ login, reason: 'Достигнут лимит получателей' });
        continue;
      }
      existingLogins.add(login);
      toAdd.push(login);
      total++;
    }
    const resolved = await resolveLogins(ctx, toAdd);
    let order = existing.reduce((max, t) => Math.max(max, t.sort_order), -1) + 1;
    const now = nowIso();
    db.tx(() => {
      for (const login of toAdd) {
        const user = resolved.get(login);
        db.run(
          `INSERT INTO greeting_targets (id, account_id, profile_id, twitch_user_id, login, display_name, enabled, message, delay_seconds, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          uuid(),
          a.accountId,
          profile.id,
          user?.id ?? null,
          login,
          user?.displayName ?? null,
          data.defaults?.enabled === false ? 0 : 1,
          data.defaults?.message || null,
          data.defaults?.delaySeconds ?? null,
          order++,
          now,
          now,
        );
      }
      if (toAdd.length) {
        addLog(db, hub, a.accountId, {
          eventType: 'settings_updated',
          category: 'settings',
          result: 'info',
          profileId: profile.id,
          message: `Массовое добавление получателей: добавлено ${toAdd.length}, пропущено ${skipped.length}.`,
          details: { added: toAdd.length, skipped: skipped.length },
        });
      }
    });
    hub.broadcast(a.accountId, ['greeting', 'runs', 'dashboard']);
    return { added: toAdd.length, updated: 0, skipped, targets: getGreetingData(db, a.accountId).targets };
  });

  app.patch('/api/greeting/targets/bulk', guarded, async (req) => {
    const a = authOf(req);
    const data = parse(targetBulkPatchSchema, req.body);
    const profile = profileOrThrow(a.accountId);
    let updated = 0;
    db.tx(() => {
      for (const id of data.ids) {
        const res = db.run('UPDATE greeting_targets SET enabled = ?, updated_at = ? WHERE id = ? AND account_id = ? AND profile_id = ?', data.enabled ? 1 : 0, nowIso(), id, a.accountId, profile.id);
        updated += res.changes;
      }
    });
    hub.broadcast(a.accountId, ['greeting', 'runs', 'dashboard']);
    return { updated };
  });

  app.post('/api/greeting/targets/bulk-delete', guarded, async (req) => {
    const a = authOf(req);
    const data = parse(targetIdsSchema, req.body);
    const profile = profileOrThrow(a.accountId);
    let deleted = 0;
    db.tx(() => {
      for (const id of data.ids) {
        deleted += db.run('DELETE FROM greeting_targets WHERE id = ? AND account_id = ? AND profile_id = ?', id, a.accountId, profile.id).changes;
      }
      if (deleted) {
        addLog(db, hub, a.accountId, {
          eventType: 'settings_updated',
          category: 'settings',
          result: 'info',
          profileId: profile.id,
          message: `Удалено получателей приветствия: ${deleted}.`,
        });
      }
    });
    hub.broadcast(a.accountId, ['greeting', 'runs', 'dashboard']);
    return { deleted };
  });

  app.patch('/api/greeting/targets/:id', guarded, async (req) => {
    const a = authOf(req);
    const id = param(req, 'id');
    const profile = profileOrThrow(a.accountId);
    const row = db.get<TargetRow>('SELECT * FROM greeting_targets WHERE id = ? AND account_id = ? AND profile_id = ?', id, a.accountId, profile.id);
    if (!row) throw new ApiProblem(404, 'not_found', 'Пользователь не найден.');
    const data = parse(targetUpdateSchema, req.body);
    const sets: string[] = [];
    const params: unknown[] = [];
    if (data.login !== undefined && data.login !== row.login) {
      if (db.get('SELECT 1 AS x FROM greeting_targets WHERE profile_id = ? AND login = ? AND id <> ?', profile.id, data.login, id)) {
        throw new ApiProblem(409, 'target_exists', `Пользователь @${data.login} уже есть в списке.`);
      }
      const resolved = await resolveLogins(ctx, [data.login]);
      const user = resolved.get(data.login);
      sets.push('login = ?', 'twitch_user_id = ?');
      params.push(data.login, user?.id ?? null);
      if (data.displayName === undefined) {
        sets.push('display_name = ?');
        params.push(user?.displayName ?? null);
      }
    }
    if (data.displayName !== undefined) {
      sets.push('display_name = ?');
      params.push(data.displayName || null);
    }
    if (data.enabled !== undefined) {
      sets.push('enabled = ?');
      params.push(data.enabled ? 1 : 0);
    }
    if (data.message !== undefined) {
      sets.push('message = ?');
      params.push(data.message ?? null);
    }
    if (data.delaySeconds !== undefined) {
      sets.push('delay_seconds = ?');
      params.push(data.delaySeconds ?? null);
    }
    if (data.sortOrder !== undefined) {
      sets.push('sort_order = ?');
      params.push(data.sortOrder);
    }
    sets.push('updated_at = ?');
    params.push(nowIso());
    db.run(`UPDATE greeting_targets SET ${sets.join(', ')} WHERE id = ? AND account_id = ?`, ...params, id, a.accountId);
    const updated = db.get<TargetRow>('SELECT * FROM greeting_targets WHERE id = ?', id)!;
    hub.broadcast(a.accountId, ['greeting', 'runs', 'dashboard']);
    return { target: targetToDto(updated) };
  });

  app.delete('/api/greeting/targets/:id', guarded, async (req) => {
    const a = authOf(req);
    const id = param(req, 'id');
    const profile = profileOrThrow(a.accountId);
    const res = db.run('DELETE FROM greeting_targets WHERE id = ? AND account_id = ? AND profile_id = ?', id, a.accountId, profile.id);
    if (res.changes === 0) throw new ApiProblem(404, 'not_found', 'Пользователь не найден.');
    hub.broadcast(a.accountId, ['greeting', 'runs', 'dashboard']);
    return { ok: true };
  });

  // ---------------------------------------------------------------- import / export

  app.post('/api/greeting/targets/import', guarded, async (req) => {
    const a = authOf(req);
    const data = parse(importSchema, req.body);
    const profile = profileOrThrow(a.accountId);
    const resolved = await resolveLogins(ctx, data.entries.map((e) => e.login));
    const current = getTargets(db, a.accountId, profile.id);
    const existingByLogin = new Map(current.map((t) => [t.login, t]));
    let added = 0;
    let updated = 0;
    let skipped = 0;
    const skippedList: Array<{ login: string; reason: string }> = [];
    const now = nowIso();
    db.tx(() => {
      if (data.mode === 'replace') db.run('DELETE FROM greeting_targets WHERE account_id = ? AND profile_id = ?', a.accountId, profile.id);
      let order = data.mode === 'replace' ? 0 : current.reduce((max, t) => Math.max(max, t.sort_order), -1) + 1;
      let total = data.mode === 'replace' ? 0 : current.length;
      const processed = new Set<string>();
      for (const e of data.entries) {
        if (processed.has(e.login)) {
          skipped++;
          skippedList.push({ login: e.login, reason: 'Дубликат в файле' });
          continue;
        }
        processed.add(e.login);
        const cur = data.mode === 'replace' ? undefined : existingByLogin.get(e.login);
        const user = resolved.get(e.login);
        if (cur) {
          db.run(
            `UPDATE greeting_targets
             SET display_name = COALESCE(?, display_name), enabled = COALESCE(?, enabled),
                 message = CASE WHEN ? = 1 THEN ? ELSE message END,
                 delay_seconds = CASE WHEN ? = 1 THEN ? ELSE delay_seconds END,
                 sort_order = COALESCE(?, sort_order), twitch_user_id = COALESCE(?, twitch_user_id), updated_at = ?
             WHERE id = ? AND account_id = ?`,
            e.displayName || null,
            e.enabled === undefined ? null : e.enabled ? 1 : 0,
            e.message !== undefined ? 1 : 0,
            e.message || null,
            e.delaySeconds !== undefined ? 1 : 0,
            e.delaySeconds ?? null,
            e.sortOrder ?? null,
            user?.id ?? null,
            now,
            cur.id,
            a.accountId,
          );
          updated++;
        } else {
          if (total >= DEFAULTS.maxTargets) {
            skipped++;
            skippedList.push({ login: e.login, reason: 'Достигнут лимит получателей' });
            continue;
          }
          db.run(
            `INSERT INTO greeting_targets (id, account_id, profile_id, twitch_user_id, login, display_name, enabled, message, delay_seconds, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            uuid(),
            a.accountId,
            profile.id,
            user?.id ?? null,
            e.login,
            e.displayName || user?.displayName || null,
            e.enabled === false ? 0 : 1,
            e.message || null,
            e.delaySeconds ?? null,
            e.sortOrder ?? order++,
            now,
            now,
          );
          total++;
          added++;
        }
      }
      addLog(db, hub, a.accountId, {
        eventType: 'settings_updated',
        category: 'settings',
        result: 'info',
        profileId: profile.id,
        message: `Импорт получателей (${data.mode === 'replace' ? 'замена списка' : 'объединение'}): добавлено ${added}, обновлено ${updated}, пропущено ${skipped}.`,
        details: { mode: data.mode, added, updated, skipped },
      });
    });
    hub.broadcast(a.accountId, ['greeting', 'runs', 'dashboard', 'history']);
    return { added, updated, skipped, skippedList };
  });

  app.get('/api/greeting/targets/export', guarded, async (req, reply) => {
    const a = authOf(req);
    const profile = profileOrThrow(a.accountId);
    const format = (req.query as Record<string, string | undefined>)?.format === 'json' ? 'json' : 'csv';
    const rows = getGreetingData(db, a.accountId).targets;
    const stamp = new Date().toISOString().slice(0, 10);
    addLog(db, hub, a.accountId, {
      eventType: 'data_exported',
      category: 'settings',
      result: 'info',
      profileId: profile.id,
      message: `Экспорт списка получателей приветствия (${rows.length} записей, ${format.toUpperCase()}).`,
    });
    if (format === 'json') {
      return reply
        .header('Content-Disposition', `attachment; filename="greeting-targets-${stamp}.json"`)
        .type('application/json; charset=utf-8')
        .send(
          JSON.stringify(
            rows.map((t) => ({
              login: t.login,
              displayName: t.displayName,
              message: t.message,
              delaySeconds: t.delaySeconds,
              enabled: t.enabled,
              sortOrder: t.sortOrder,
            })),
            null,
            2,
          ),
        );
    }
    const csv = toCsv(
      ['login', 'display_name', 'message', 'delay_seconds', 'enabled', 'sort_order'],
      rows.map((t) => [t.login, t.displayName ?? '', t.message ?? '', t.delaySeconds ?? '', t.enabled ? 'true' : 'false', t.sortOrder]),
    );
    return reply.header('Content-Disposition', `attachment; filename="greeting-targets-${stamp}.csv"`).type('text/csv; charset=utf-8').send(csv);
  });

  // ---------------------------------------------------------------- greeting runs

  app.post('/api/greeting/test-run', guarded, async (req) => {
    const a = authOf(req);
    const data = parse(testRunSchema, req.body);
    const run = automation.startManualRun(a.accountId, data);
    return { run };
  });

  app.get('/api/greeting/runs/:id', guarded, async (req): Promise<RunDetails> => {
    const a = authOf(req);
    const details = getRunDetails(db, a.accountId, param(req, 'id'));
    if (!details) throw new ApiProblem(404, 'not_found', 'Запуск не найден.');
    return details;
  });

  app.post('/api/greeting/runs/:id/cancel', guarded, async (req) => {
    const a = authOf(req);
    const run = automation.cancelRun(a.accountId, param(req, 'id'));
    return { run };
  });
}

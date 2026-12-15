import type { FastifyInstance } from 'fastify';
import {
  channelConnectSchema,
  deleteAccountSchema,
  historyExportQuerySchema,
  historyQuerySchema,
  profileCreateSchema,
  profileDuplicateSchema,
  profileRenameSchema,
  settingsUpdateSchema,
  type HistoryResponse,
  type SettingsData,
} from '@twitch-hi/shared';
import type { AppContext } from '../context';
import { ApiProblem } from '../errors';
import { addLog } from '../events';
import {
  getAccount,
  getHistory,
  getHistoryForExport,
  getProfile,
  getProfileSummaries,
  getSettingsData,
  getSettingsRow,
  mapAccountSettings,
} from '../repo';
import { nowIso, toCsv } from '../util';
import { authOf, requireAuth } from './auth';
import { createProfileRow, mapProfile, param, parse } from './helpers';

export function registerAccountRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, twitch, hub, automation, auth, limiter } = ctx;
  const guarded = { preHandler: [requireAuth] };

  // ---------------------------------------------------------------- history

  app.get('/api/history', guarded, async (req): Promise<HistoryResponse> => {
    const a = authOf(req);
    const q = parse(historyQuerySchema, req.query);
    return getHistory(db, a.accountId, q, q.page, q.pageSize);
  });

  app.get('/api/history/export', guarded, async (req, reply) => {
    const a = authOf(req);
    const q = parse(historyExportQuerySchema, req.query);
    const rows = getHistoryForExport(db, a.accountId, q, 10_000);
    const stamp = new Date().toISOString().slice(0, 10);
    addLog(db, hub, a.accountId, {
      eventType: 'data_exported',
      category: 'settings',
      result: 'info',
      message: `Экспорт журнала действий: ${rows.length} записей (${q.format.toUpperCase()}).`,
      details: { format: q.format, rows: rows.length, filters: { from: q.from ?? null, to: q.to ?? null, user: q.user ?? null, category: q.category ?? null, result: q.result ?? null } },
    });
    if (q.format === 'json') {
      const data = rows.map((r) => ({
        time: r.occurredAt,
        user: r.userLogin,
        eventType: r.eventType,
        category: r.category,
        result: r.result,
        message: r.message,
        code: r.code,
        reason: r.reason,
        details: r.details,
      }));
      return reply
        .header('Content-Disposition', `attachment; filename="activity-log-${stamp}.json"`)
        .type('application/json; charset=utf-8')
        .send(JSON.stringify(data, null, 2));
    }
    const csv = toCsv(
      ['time', 'user', 'event_type', 'category', 'message', 'result', 'code', 'reason', 'details'],
      rows.map((r) => [
        r.occurredAt,
        r.userLogin ?? '',
        r.eventType,
        r.category,
        r.message ?? '',
        r.result,
        r.code ?? '',
        r.reason ?? '',
        r.details ? JSON.stringify(r.details) : '',
      ]),
    );
    return reply.header('Content-Disposition', `attachment; filename="activity-log-${stamp}.csv"`).type('text/csv; charset=utf-8').send(csv);
  });

  // ---------------------------------------------------------------- settings

  app.get('/api/settings', guarded, async (req): Promise<SettingsData> => {
    const a = authOf(req);
    return getSettingsData(db, a.accountId, automation.getConnectionStatus(a.accountId), a.sessionId);
  });

  app.patch('/api/settings', guarded, async (req): Promise<SettingsData> => {
    const a = authOf(req);
    const data = parse(settingsUpdateSchema, req.body);
    const columns: Record<string, string> = {
      autoResume: 'auto_resume',
      notifyBrowser: 'notify_browser',
      notifyErrors: 'notify_errors',
      notifyLive: 'notify_live',
      notifyAutoReply: 'notify_auto_reply',
      historyRetentionDays: 'history_retention_days',
      rateLimitPer30s: 'rate_limit_per_30s',
      duplicateGuardSeconds: 'duplicate_guard_seconds',
      eventMaxAgeSeconds: 'event_max_age_seconds',
    };
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [key, col] of Object.entries(columns)) {
      const value = (data as Record<string, unknown>)[key];
      if (value === undefined) continue;
      sets.push(`${col} = ?`);
      params.push(typeof value === 'boolean' ? (value ? 1 : 0) : value);
    }
    sets.push('updated_at = ?');
    params.push(nowIso());
    db.run(`UPDATE account_settings SET ${sets.join(', ')} WHERE account_id = ?`, ...params, a.accountId);
    addLog(db, hub, a.accountId, {
      eventType: 'settings_updated',
      category: 'settings',
      result: 'info',
      message: 'Настройки аккаунта сохранены.',
      details: data as Record<string, unknown>,
    });
    hub.broadcast(a.accountId, ['settings', 'dashboard', 'connection', 'greeting', 'autoReply', 'history']);
    return getSettingsData(db, a.accountId, automation.getConnectionStatus(a.accountId), a.sessionId);
  });

  app.delete('/api/settings/sessions/:id', guarded, async (req, reply) => {
    const a = authOf(req);
    const id = param(req, 'id');
    const row = db.get<{ id: string }>('SELECT id FROM sessions WHERE id = ? AND account_id = ?', id, a.accountId);
    if (!row) throw new ApiProblem(404, 'not_found', 'Сессия не найдена.');
    auth.revokeSession(id);
    const current = id === a.sessionId;
    if (current) auth.clearSessionCookie(reply);
    hub.broadcast(a.accountId, ['settings']);
    return { ok: true, current };
  });

  app.post('/api/settings/sessions/revoke-others', guarded, async (req) => {
    const a = authOf(req);
    const revoked = auth.revokeOtherSessions(a.accountId, a.sessionId);
    hub.broadcast(a.accountId, ['settings']);
    return { revoked };
  });

  // ---------------------------------------------------------------- twitch connection

  app.post('/api/twitch/connect', guarded, async (req) => {
    const a = authOf(req);
    const body = parse(channelConnectSchema, req.body);
    return automation.connectChannel(a.accountId, body.login);
  });

  app.post('/api/twitch/disconnect', guarded, async (req) => {
    const a = authOf(req);
    return { connection: await automation.disconnectChannel(a.accountId) };
  });

  app.post('/api/twitch/check', guarded, async (req) => {
    const a = authOf(req);
    if (!limiter.check(`check:${a.accountId}`, 10, 60_000)) throw new ApiProblem(429, 'rate_limited', 'Слишком часто. Повторите проверку через минуту.');
    return automation.checkConnection(a.accountId);
  });

  app.post('/api/twitch/reconcile', guarded, async (req) => {
    const a = authOf(req);
    if (!twitch.configured) throw new ApiProblem(400, 'twitch_not_configured', 'Twitch-приложение не настроено на сервере.');
    await automation.ensureSubscriptions(a.accountId);
    await automation.reconcileLiveState(a.accountId, 'helix_reconcile');
    hub.broadcast(a.accountId, ['connection', 'dashboard', 'settings']);
    return { connection: automation.getConnectionStatus(a.accountId) };
  });

  /** Fully disconnects Twitch: removes EventSub subscriptions, revokes the token, deletes credentials. */
  app.post('/api/account/disconnect-twitch', guarded, async (req): Promise<SettingsData> => {
    const a = authOf(req);
    await automation.disconnectChannel(a.accountId);
    const token = await twitch.revealAccessToken(a.accountId);
    await automation.releaseTwitchResources(null, [token]);
    db.run('DELETE FROM twitch_credentials WHERE account_id = ?', a.accountId);
    db.run('UPDATE account_settings SET master_enabled = 0, paused_all = 0, updated_at = ? WHERE account_id = ?', nowIso(), a.accountId);
    addLog(db, hub, a.accountId, {
      eventType: 'channel_disconnected',
      category: 'auth',
      result: 'warning',
      message: 'Twitch отключён: подписки EventSub удалены, токены отозваны, автоматизация выключена. Данные и журнал сохранены.',
    });
    hub.broadcast(a.accountId, ['connection', 'dashboard', 'settings', 'greeting', 'autoReply', 'runs', 'history']);
    return getSettingsData(db, a.accountId, automation.getConnectionStatus(a.accountId), a.sessionId);
  });

  app.delete('/api/account', guarded, async (req, reply) => {
    const a = authOf(req);
    const body = parse(deleteAccountSchema, req.body);
    const account = getAccount(db, a.accountId);
    if (!account) throw new ApiProblem(401, 'unauthorized', 'Аккаунт не найден.');
    if (body.confirm.toLowerCase() !== account.login.toLowerCase()) {
      throw new ApiProblem(400, 'confirm_mismatch', 'Для удаления введите свой Twitch-логин без @.');
    }
    const token = await twitch.revealAccessToken(a.accountId);
    await automation.releaseTwitchResources(a.accountId, [token]);
    db.run('DELETE FROM accounts WHERE id = ?', a.accountId); // cascades all tenant data
    auth.clearSessionCookie(reply);
    return { ok: true };
  });

  // ---------------------------------------------------------------- profiles

  app.post('/api/profiles', guarded, async (req) => {
    const a = authOf(req);
    const data = parse(profileCreateSchema, req.body);
    if (data.copyFromProfileId && !getProfile(db, a.accountId, data.copyFromProfileId)) throw new ApiProblem(404, 'not_found', 'Профиль-источник не найден.');
    const row = createProfileRow(db, a.accountId, data.name, data.copyFromProfileId ?? null);
    const settings = getSettingsRow(db, a.accountId);
    addLog(db, hub, a.accountId, {
      eventType: 'profile_created',
      category: 'settings',
      result: 'info',
      profileId: row.id,
      message: `Создан профиль «${row.name}»${data.copyFromProfileId ? ' (копия настроек)' : ''}.`,
    });
    hub.broadcast(a.accountId, ['settings', 'autoReply', 'greeting', 'dashboard']);
    return { profile: mapProfile(row, settings.active_profile_id, 0), profiles: getProfileSummaries(db, a.accountId) };
  });

  app.patch('/api/profiles/:id', guarded, async (req) => {
    const a = authOf(req);
    const id = param(req, 'id');
    const row = getProfile(db, a.accountId, id);
    if (!row) throw new ApiProblem(404, 'not_found', 'Профиль не найден.');
    const data = parse(profileRenameSchema, req.body);
    const taken = db.get<{ id: string }>('SELECT id FROM automation_profiles WHERE account_id = ? AND lower(name) = lower(?) AND id <> ?', a.accountId, data.name, id);
    if (taken) throw new ApiProblem(409, 'name_taken', `Профиль с названием «${data.name}» уже существует.`);
    db.run('UPDATE automation_profiles SET name = ?, updated_at = ? WHERE id = ? AND account_id = ?', data.name, nowIso(), id, a.accountId);
    const updated = getProfile(db, a.accountId, id)!;
    addLog(db, hub, a.accountId, { eventType: 'profile_created', category: 'settings', result: 'info', profileId: id, message: `Профиль переименован: «${row.name}» → «${updated.name}».` });
    hub.broadcast(a.accountId, ['settings', 'greeting', 'autoReply', 'runs', 'dashboard']);
    return { profile: mapProfile(updated, getSettingsRow(db, a.accountId).active_profile_id) };
  });

  app.post('/api/profiles/:id/activate', guarded, async (req) => {
    const a = authOf(req);
    const id = param(req, 'id');
    const row = getProfile(db, a.accountId, id);
    if (!row) throw new ApiProblem(404, 'not_found', 'Профиль не найден.');
    db.run('UPDATE account_settings SET active_profile_id = ?, updated_at = ? WHERE account_id = ?', id, nowIso(), a.accountId);
    addLog(db, hub, a.accountId, {
      eventType: 'profile_activated',
      category: 'settings',
      result: 'info',
      profileId: id,
      message: `Активный профиль: «${row.name}». Рассылка для уже идущего стрима задним числом не запускается.`,
    });
    hub.broadcast(a.accountId, ['settings', 'greeting', 'autoReply', 'runs', 'dashboard', 'history']);
    return { profiles: getProfileSummaries(db, a.accountId) };
  });

  app.post('/api/profiles/:id/duplicate', guarded, async (req) => {
    const a = authOf(req);
    const id = param(req, 'id');
    const source = getProfile(db, a.accountId, id);
    if (!source) throw new ApiProblem(404, 'not_found', 'Профиль не найден.');
    const data = parse(profileDuplicateSchema, req.body);
    const row = createProfileRow(db, a.accountId, data.name, id);
    addLog(db, hub, a.accountId, {
      eventType: 'profile_created',
      category: 'settings',
      result: 'info',
      profileId: row.id,
      message: `Создана копия профиля «${source.name}»: «${row.name}».`,
    });
    hub.broadcast(a.accountId, ['settings', 'autoReply', 'greeting', 'dashboard']);
    return { profile: mapProfile(row, getSettingsRow(db, a.accountId).active_profile_id, source ? (db.get<{ c: number }>('SELECT COUNT(*) AS c FROM greeting_targets WHERE profile_id = ?', row.id)?.c ?? 0) : 0), profiles: getProfileSummaries(db, a.accountId) };
  });

  app.delete('/api/profiles/:id', guarded, async (req) => {
    const a = authOf(req);
    const id = param(req, 'id');
    const row = getProfile(db, a.accountId, id);
    if (!row) throw new ApiProblem(404, 'not_found', 'Профиль не найден.');
    const settings = getSettingsRow(db, a.accountId);
    if (settings.active_profile_id === id) throw new ApiProblem(409, 'profile_active', 'Нельзя удалить активный профиль. Сначала переключитесь на другой.');
    const count = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM automation_profiles WHERE account_id = ?', a.accountId)?.c ?? 0;
    if (count <= 1) throw new ApiProblem(409, 'last_profile', 'Нельзя удалить единственный профиль.');
    const running = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM greeting_runs WHERE account_id = ? AND profile_id = ? AND status = 'running'", a.accountId, id)?.c ?? 0;
    if (running > 0) throw new ApiProblem(409, 'profile_in_use', 'В профиле есть активный запуск приветствия. Отмените его или дождитесь завершения.');
    db.run('DELETE FROM automation_profiles WHERE id = ? AND account_id = ?', id, a.accountId);
    addLog(db, hub, a.accountId, { eventType: 'profile_deleted', category: 'settings', result: 'info', message: `Профиль «${row.name}» удалён.` });
    hub.broadcast(a.accountId, ['settings', 'autoReply', 'greeting', 'runs', 'dashboard']);
    return { ok: true, profiles: getProfileSummaries(db, a.accountId) };
  });

  // ---------------------------------------------------------------- SSE

  app.get('/api/events', guarded, async (req, reply) => {
    const a = authOf(req);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\nevent: ready\ndata: {}\n\n');
    hub.subscribe(a.accountId, res);
  });

  // Kept for symmetry with settings responses.
  void mapAccountSettings;
}

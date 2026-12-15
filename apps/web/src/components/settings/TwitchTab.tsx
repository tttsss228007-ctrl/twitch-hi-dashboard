import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Link2,
  LogIn,
  PlugZap,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unplug,
  XCircle,
} from 'lucide-react';
import {
  SCOPE_DESCRIPTIONS,
  TWITCH_SCOPES,
  explainTwitchError,
  normalizeLogin,
  subscriptionLabel,
  type ConnectionStatus,
  type SettingsData,
} from '@twitch-hi/shared';
import { api, errorMessage } from '@/lib/api';
import { qk } from '@/lib/queries';
import { cn, fmtDateTime, fmtRelative } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Alert } from '@/components/ui/misc';
import { StatusPill, connectionSummary } from '@/components/status';

function CheckRow({ ok, name, detail }: { ok: boolean; name: string; detail: string }) {
  return (
    <div className="flex items-start gap-2.5 py-1.5 text-[13px]">
      {ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-300" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-red-300" />}
      <div className="min-w-0">
        <div className="font-medium text-foreground/90">{name}</div>
        <div className="break-words text-xs leading-relaxed text-muted-foreground">{detail}</div>
      </div>
    </div>
  );
}

export function TwitchTab({
  data,
  onData,
}: {
  data: SettingsData;
  onData: (fn: (prev: SettingsData) => SettingsData) => void;
}) {
  const queryClient = useQueryClient();
  const conn = data.connection;
  const summary = connectionSummary(conn);
  const [login, setLogin] = useState('');
  const [confirmDisconnectChannel, setConfirmDisconnectChannel] = useState(false);
  const [confirmDisconnectAll, setConfirmDisconnectAll] = useState(false);
  const [checks, setChecks] = useState<Array<{ name: string; ok: boolean; detail: string }> | null>(null);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: qk.settings });
    void queryClient.invalidateQueries({ queryKey: qk.dashboard });
  };

  const applyConnection = (connection: ConnectionStatus) => {
    onData((prev) => ({ ...prev, connection }));
  };

  const connect = useMutation({
    mutationFn: (value: string) => api<{ connection: ConnectionStatus; warnings: string[] }>('/api/twitch/connect', { method: 'POST', body: { login: value } }),
    onSuccess: (res) => {
      applyConnection(res.connection);
      setLogin('');
      if (res.warnings?.length) {
        toast.warning('Канал подключён, но есть замечания', { description: res.warnings.join(' · '), duration: 8000 });
      } else {
        toast.success('Канал подключён, подписки EventSub созданы');
      }
      refresh();
    },
    onError: (err) => {
      toast.error('Не удалось подключить канал', { description: errorMessage(err), duration: 9000 });
    },
  });

  const disconnectChannel = useMutation({
    mutationFn: () => api<{ connection: ConnectionStatus }>('/api/twitch/disconnect', { method: 'POST' }),
    onSuccess: (res) => {
      applyConnection(res.connection);
      setConfirmDisconnectChannel(false);
      setChecks(null);
      toast.success('Канал отключён, подписки EventSub удалены');
      refresh();
    },
    onError: (err) => toast.error('Не удалось отключить канал', { description: errorMessage(err) }),
  });

  const check = useMutation({
    mutationFn: () => api<{ connection: ConnectionStatus; checks: Array<{ name: string; ok: boolean; detail: string }> }>('/api/twitch/check', { method: 'POST' }),
    onSuccess: (res) => {
      applyConnection(res.connection);
      setChecks(res.checks);
      const failed = res.checks.filter((c) => !c.ok);
      if (failed.length) toast.warning('Проверка подключения: найдены проблемы', { description: failed.map((f) => `${f.name}: ${f.detail}`).join(' · '), duration: 9000 });
      else toast.success('Проверка подключения пройдена');
      refresh();
    },
    onError: (err) => toast.error('Не удалось проверить подключение', { description: errorMessage(err) }),
  });

  const reconcile = useMutation({
    mutationFn: () => api<{ connection: ConnectionStatus }>('/api/twitch/reconcile', { method: 'POST' }),
    onSuccess: (res) => {
      applyConnection(res.connection);
      toast.success('Состояние синхронизировано с Twitch', {
        description: 'Подписки EventSub перепроверены, текущий стрим сверен через Helix.',
      });
      refresh();
      void queryClient.invalidateQueries({ queryKey: qk.greeting });
      void queryClient.invalidateQueries({ queryKey: ['history'] });
    },
    onError: (err) => toast.error('Не удалось синхронизировать состояние', { description: errorMessage(err), duration: 9000 }),
  });

  const disconnectAll = useMutation({
    mutationFn: () => api<SettingsData>('/api/account/disconnect-twitch', { method: 'POST' }),
    onSuccess: (res) => {
      queryClient.setQueryData(qk.settings, res);
      setConfirmDisconnectAll(false);
      setChecks(null);
      toast.success('Twitch полностью отключён', { description: 'Подписки удалены, токены отозваны, автоматизация выключена.' });
      refresh();
    },
    onError: (err) => toast.error('Не удалось отключить Twitch', { description: errorMessage(err) }),
  });

  const normalized = normalizeLogin(login);
  const canSubmit = normalized.length > 0 && !connect.isPending;
  const token = conn.token;
  const tokenTone = token.status === 'active' ? 'success' : token.status === 'needs_reauth' ? 'warning' : token.status === 'revoked' ? 'error' : 'muted';
  const tokenLabel = token.status === 'active' ? 'Активен' : token.status === 'needs_reauth' ? 'Нужна переавторизация' : token.status === 'revoked' ? 'Отозван' : 'Нет токена';

  return (
    <div className="space-y-4">
      <Alert tone={conn.ready ? (conn.issues.length ? 'warning' : 'success') : 'warning'} title={conn.ready ? 'Подключение готово к отправке сообщений' : 'Отправка сообщений недоступна'}>
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill tone={summary.tone}>{summary.label}</StatusPill>
          {conn.ready && !conn.issues.length ? <span>Все проверки пройдены: токен активен, канал подключён, подписки EventSub работают.</span> : null}
        </div>
        {conn.issues.length ? (
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {conn.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        ) : null}
      </Alert>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="size-4 text-violet-300" /> OAuth-токен
              </CardTitle>
              <CardDescription>Доступ выдан через Twitch OAuth. Токен хранится на сервере в зашифрованном виде.</CardDescription>
            </div>
            <Badge tone={tokenTone}>{tokenLabel}</Badge>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-2 text-[13px]">
              <div className="rounded-xl border border-border/70 bg-black/15 px-3 py-2">
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Аккаунт панели</div>
                <div className="truncate font-medium">@{data.account.login}</div>
              </div>
              <div className="rounded-xl border border-border/70 bg-black/15 px-3 py-2">
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Twitch user id</div>
                <div className="mono truncate text-xs">{data.account.twitchUserId || '—'}</div>
              </div>
              <div className="rounded-xl border border-border/70 bg-black/15 px-3 py-2">
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Истекает</div>
                <div className="truncate">{token.expiresAt ? fmtDateTime(token.expiresAt) : '—'}</div>
                {token.expiresAt ? <div className="text-[11px] text-muted-foreground">{fmtRelative(token.expiresAt)}</div> : null}
              </div>
              <div className="rounded-xl border border-border/70 bg-black/15 px-3 py-2">
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Проверялся</div>
                <div className="truncate">{token.lastCheckedAt ? fmtRelative(token.lastCheckedAt) : 'ещё нет'}</div>
                {token.lastCheckedAt ? <div className="text-[11px] text-muted-foreground">{fmtDateTime(token.lastCheckedAt)}</div> : null}
              </div>
            </div>

            <div>
              <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Разрешения (scopes)</div>
              <div className="space-y-2">
                {SCOPE_DESCRIPTIONS.map((s) => {
                  const granted = token.scopes.includes(s.scope);
                  return (
                    <div key={s.scope} className="flex items-start gap-2.5 text-[13px]">
                      {granted ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-300" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-300" />}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="mono text-xs text-violet-200">{s.scope}</span>
                          {granted ? <Badge tone="success">выдан</Badge> : <Badge tone="warning">не выдан</Badge>}
                        </div>
                        <div className="text-xs leading-relaxed text-muted-foreground">{s.purpose}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {(token.status === 'needs_reauth' || token.status === 'revoked' || token.status === 'missing' || !TWITCH_SCOPES.every((s) => token.scopes.includes(s))) && (
              <Alert tone="warning" title={token.status === 'active' ? 'Не хватает разрешений' : token.status === 'needs_reauth' ? 'Требуется повторная авторизация' : token.status === 'revoked' ? 'Доступ отозван' : 'Twitch не подключён'}>
                {token.status === 'revoked'
                  ? 'Доступ отозван в настройках Twitch. Войдите заново, чтобы выдать новый токен.'
                  : token.status === 'missing'
                    ? 'Войдите через Twitch, чтобы панель получила доступ к чтению чата и отправке сообщений.'
                    : 'Нажмите кнопку ниже: Twitch запросит три разрешения и вернёт вас в панель.'}
              </Alert>
            )}

            <div className="flex flex-wrap gap-2">
              <Button asChild variant={token.status === 'active' ? 'outline' : 'default'}>
                <a href="/api/auth/twitch/start?returnTo=%2Fsettings">
                  {token.status === 'active' ? <RefreshCw className="size-4" /> : <LogIn className="size-4" />}
                  {token.status === 'active' ? 'Переавторизоваться через Twitch' : 'Войти через Twitch'}
                </a>
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2">
                <PlugZap className="size-4 text-violet-300" /> Канал
              </CardTitle>
              <CardDescription>Один канал на аккаунт. Бот читает чат и пишет в чат именно этого канала.</CardDescription>
            </div>
            <Badge tone={conn.channel.connected ? 'success' : 'muted'}>{conn.channel.connected ? 'подключён' : 'не подключён'}</Badge>
          </CardHeader>
          <CardContent className="space-y-4">
            {conn.channel.connected ? (
              <>
                <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] px-4 py-3">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{conn.channel.displayName ?? conn.channel.login}</div>
                    <div className="truncate text-xs text-muted-foreground">@{conn.channel.login} · id {conn.channel.id}</div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => check.mutate()} loading={check.isPending}>
                    <RefreshCw className="size-3.5" /> Проверить подключение
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => reconcile.mutate()} loading={reconcile.isPending}>
                    <Link2 className="size-3.5" /> Синхронизировать с Twitch
                  </Button>
                  <Button variant="ghost" size="sm" className="text-red-300 hover:text-red-200" onClick={() => setConfirmDisconnectChannel(true)} disabled={disconnectChannel.isPending}>
                    <Unplug className="size-3.5" /> Отключить канал
                  </Button>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  «Синхронизировать» пересоздаст недостающие подписки EventSub и сверит через Helix, идёт ли стрим сейчас. Если стрим уже идёт, а
                  автоприветствие для него ещё не запускалось и условия выполнены, оно может быть запущено (один раз на стрим-сессию).
                </p>
              </>
            ) : (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (canSubmit) connect.mutate(normalized);
                }}
              >
                <Field
                  label="Twitch-ник канала"
                  hint="Можно вставить ссылку twitch.tv/… или @ник. Канал должен существовать. Аккаунт панели должен иметь право писать в его чат (владелец, модератор или VIP)."
                >
                  <Input value={login} onChange={(e) => setLogin(e.target.value)} placeholder="например, streamer_name или https://twitch.tv/streamer_name" maxLength={300} autoFocus aria-label="Twitch-ник канала" />
                </Field>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="submit" loading={connect.isPending} disabled={!canSubmit}>
                    <PlugZap className="size-4" /> Подключить канал
                  </Button>
                  {normalized ? <span className="text-xs text-muted-foreground">Будет подключён: <span className="mono text-foreground/85">@{normalized}</span></span> : null}
                </div>
                {!token || token.status !== 'active' ? (
                  <p className="text-xs text-amber-200/85">Сначала войдите через Twitch с активным токеном — без него канал подключить нельзя.</p>
                ) : null}
              </form>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.1fr_0.9fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Link2 className="size-4 text-violet-300" /> Подписки EventSub
            </CardTitle>
            <CardDescription>Webhook-подписки, по которым Twitch доставляет события в панель.</CardDescription>
          </CardHeader>
          <CardContent>
            {conn.subscriptions.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
                Подписок пока нет — они создаются автоматически при подключении канала.
              </p>
            ) : (
              <div className="space-y-2">
                {conn.subscriptions.map((s) => {
                  const tone = s.status === 'enabled' ? 'success' : s.status === 'revoked' ? 'error' : s.status === 'missing' ? 'muted' : 'warning';
                  const label = s.status === 'enabled' ? 'Активна' : s.status === 'revoked' ? 'Отозвана' : s.status === 'missing' ? 'Отсутствует' : s.status === 'webhook_callback_verification_pending' ? 'Ожидает подтверждения' : s.status;
                  return (
                    <div key={`${s.type}-${s.subscriptionId}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-black/15 px-4 py-2.5">
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{subscriptionLabel(s.type)}</div>
                        <div className="mono truncate text-[11px] text-muted-foreground">{s.subscriptionId || '—'}</div>
                        {s.revokedReason ? <div className="mt-0.5 text-xs text-red-300">Причина отзыва: {explainTwitchError(s.revokedReason, s.revokedReason)}</div> : null}
                      </div>
                      <Badge tone={tone}>{label}</Badge>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="size-3.5" /> Последнее событие EventSub: {conn.webhookLastDeliveryAt ? fmtDateTime(conn.webhookLastDeliveryAt) : 'ещё не поступало'}
              </span>
            </div>
          </CardContent>
          <CardFooter className="justify-between gap-2 text-xs text-muted-foreground">
            <span>Подтверждение webhook (challenge) обрабатывается сервером автоматически.</span>
            <Button variant="secondary" size="sm" onClick={() => reconcile.mutate()} loading={reconcile.isPending}>
              <RefreshCw className="size-3.5" /> Перепроверить подписки
            </Button>
          </CardFooter>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <RefreshCw className="size-4 text-violet-300" /> Диагностика
            </CardTitle>
            <CardDescription>Состояние обращений к Twitch API и результаты последней проверки.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1.5 text-[13px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Twitch API</span>
                <span className={conn.api.healthy ? 'inline-flex items-center gap-1.5 text-emerald-300' : 'inline-flex items-center gap-1.5 text-red-300'}>
                  {conn.api.healthy ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
                  {conn.api.healthy ? 'доступен' : 'недоступен'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">Последний успешный ответ</span>
                <span>{conn.api.lastOkAt ? fmtRelative(conn.api.lastOkAt) : '—'}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">Последняя ошибка</span>
                <span>{conn.api.lastErrorAt ? fmtRelative(conn.api.lastErrorAt) : '—'}</span>
              </div>
              {conn.api.lastError ? (
                <div className="rounded-lg border border-red-400/25 bg-red-500/[0.07] px-3 py-2 text-xs leading-relaxed text-red-100">{conn.api.lastError}</div>
              ) : null}
            </div>

            <div className="rounded-xl border border-border/70 bg-black/15 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Проверки подключения</span>
                <Button variant="outline" size="sm" onClick={() => check.mutate()} loading={check.isPending}>
                  <RefreshCw className="size-3.5" /> Запустить
                </Button>
              </div>
              {checks ? (
                <div className={cn('divide-y divide-border/60')}>
                  {checks.map((c) => (
                    <CheckRow key={c.name} {...c} />
                  ))}
                </div>
              ) : (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Проверка проверяет токен, доступ к каналу, подписки EventSub и (при необходимости) права на отправку. Результаты появятся здесь.
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="border-red-400/20">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-red-200">
            <ShieldAlert className="size-4" /> Полное отключение Twitch
          </CardTitle>
          <CardDescription>
            Удаляет подписки EventSub, отзывает токен в Twitch и стирает сохранённые учётные данные Twitch. Профили, получатели и история
            сохраняются, автоматизация выключается. Для возобновления работы потребуется снова войти через Twitch.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button variant="destructive" size="sm" onClick={() => setConfirmDisconnectAll(true)} loading={disconnectAll.isPending}>
            <Unplug className="size-4" /> Отключить Twitch полностью
          </Button>
        </CardFooter>
      </Card>

      <ConfirmDialog
        open={confirmDisconnectChannel}
        onOpenChange={setConfirmDisconnectChannel}
        title="Отключить канал?"
        description="Подписки EventSub будут удалены, активный запуск приветствия отменится. Токен и настройки сохранятся — канал можно будет подключить снова."
        confirmLabel="Отключить канал"
        variant="destructive"
        loading={disconnectChannel.isPending}
        onConfirm={() => disconnectChannel.mutate()}
      />
      <ConfirmDialog
        open={confirmDisconnectAll}
        onOpenChange={setConfirmDisconnectAll}
        title="Отключить Twitch полностью?"
        description="Подписки EventSub будут удалены, токен отозван, сохранённые учётные данные Twitch удалены, автоматизация выключена. История и настройки сохранятся."
        confirmLabel="Отключить Twitch"
        variant="destructive"
        loading={disconnectAll.isPending}
        onConfirm={() => disconnectAll.mutate()}
      />
    </div>
  );
}

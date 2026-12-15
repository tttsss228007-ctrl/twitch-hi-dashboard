import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Activity,
  ArrowRight,
  BellRing,
  CircleSlash,
  FlaskConical,
  History as HistoryIcon,
  ListChecks,
  MessageSquareText,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Send,
  Settings as SettingsIcon,
  Sparkles,
  Timer,
  Wifi,
  WifiOff,
  XCircle,
  Zap,
  ZapOff,
} from 'lucide-react';
import {
  REASON_LABELS,
  RUN_NOTE_LABELS,
  subscriptionLabel,
  type ActivityRow,
  type ConnectionStatus,
  type DashboardResponse,
} from '@twitch-hi/shared';
import { api, errorMessage } from '@/lib/api';
import { applySettingsToCaches, qk, useDashboard } from '@/lib/queries';
import { cn, fmtDateTime, fmtDateTimeShort, fmtRelative, fmtTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Alert, EmptyState, PageLoader, SectionTitle, Skeleton, Tooltip } from '@/components/ui/misc';
import { ConfirmDialog } from '@/components/ui/dialog';
import { ResultBadge, RunStatusBadge, StatusPill, connectionSummary } from '@/components/status';
import { EVENT_TYPE_LABELS } from '@twitch-hi/shared';

function StatCard({
  icon,
  label,
  value,
  hint,
  accent,
  footer,
}: {
  icon: React.ElementType;
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  accent?: 'violet' | 'emerald' | 'sky' | 'amber' | 'red';
  footer?: React.ReactNode;
}) {
  const Icon = icon;
  const accentCls = {
    violet: 'bg-violet-500/15 text-violet-300',
    emerald: 'bg-emerald-500/15 text-emerald-300',
    sky: 'bg-sky-500/15 text-sky-300',
    amber: 'bg-amber-500/15 text-amber-300',
    red: 'bg-red-500/15 text-red-300',
  }[accent ?? 'violet'];
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
          <div className="mt-1.5 truncate text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
          {hint ? <div className="mt-1 text-xs leading-relaxed text-muted-foreground">{hint}</div> : null}
        </div>
        <div className={cn('flex size-9 shrink-0 items-center justify-center rounded-xl [&_svg]:size-[18px]', accentCls)}>
          <Icon />
        </div>
      </div>
      {footer ? <div className="mt-3 border-t border-border/60 pt-3">{footer}</div> : null}
    </Card>
  );
}

function SubStatusRow({ type, status, revokedReason }: ConnectionStatus['subscriptions'][number]) {
  const tone = status === 'enabled' ? 'text-emerald-300' : status === 'revoked' ? 'text-red-300' : 'text-amber-300';
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <span className="min-w-0 truncate text-foreground/85">{subscriptionLabel(type)}</span>
      <Tooltip content={revokedReason ?? (status === 'enabled' ? 'Подписка активна и доставляет события' : status === 'missing' ? 'Подписка ещё не создана' : 'Ожидает подтверждения Twitch (webhook verification)')}>
        <span className={cn('inline-flex shrink-0 items-center gap-1.5 text-xs', tone)}>
          <span className={cn('size-1.5 rounded-full', status === 'enabled' ? 'bg-emerald-400' : status === 'revoked' ? 'bg-red-400' : 'bg-amber-400')} />
          {status === 'enabled' ? 'Активна' : status === 'revoked' ? 'Отозвана' : status === 'missing' ? 'Нет' : 'Ожидает'}
        </span>
      </Tooltip>
    </div>
  );
}

function RecentActionRow({ row }: { row: ActivityRow }) {
  return (
    <div className="flex items-start gap-3 py-2.5">
      <div className="mt-0.5 w-[70px] shrink-0 text-xs tabular-nums text-muted-foreground">{fmtTime(row.occurredAt)}</div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className="font-medium">{EVENT_TYPE_LABELS[row.eventType] ?? row.eventType}</span>
          <ResultBadge result={row.result} />
          {row.userLogin ? <span className="text-xs text-muted-foreground">@{row.userLogin}</span> : null}
        </div>
        {row.message ? <div className="mt-0.5 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground">{row.message}</div> : null}
      </div>
    </div>
  );
}

function SetupChecklist({ d }: { d: DashboardResponse }) {
  const steps = [
    { done: d.connection.token.status === 'active', label: 'Войти через Twitch', to: '/settings' },
    { done: d.connection.channel.connected, label: `Подключить канал${d.connection.channel.login ? ` (сейчас @${d.connection.channel.login})` : ''}`, to: '/settings' },
    { done: d.connection.ready, label: 'Дождаться активных подписок EventSub', to: '/settings' },
    { done: d.automation.autoReplyEnabled, label: 'Включить автоответы', to: '/auto-replies' },
    { done: d.automation.greetingEnabled && d.automation.targetsEnabled > 0, label: 'Настроить приветствие и получателей', to: '/greeting' },
    { done: d.automation.masterEnabled, label: 'Включить автоматизацию', to: '/' },
  ];
  return (
    <div className="space-y-1.5">
      {steps.map((s) => (
        <Link
          key={s.label}
          to={s.to}
          className={cn('flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm transition-colors hover:bg-white/[0.04]', s.done ? 'text-muted-foreground' : 'text-foreground')}
        >
          {s.done ? <Zap className="size-4 shrink-0 text-emerald-400" /> : <CircleSlash className="size-4 shrink-0 text-amber-400" />}
          <span className={cn('flex-1', s.done && 'line-through decoration-muted-foreground/50')}>{s.label}</span>
          {!s.done ? <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" /> : null}
        </Link>
      ))}
    </div>
  );
}

export function OverviewPage() {
  const dashboard = useDashboard();
  const queryClient = useQueryClient();
  const [confirmStopRun, setConfirmStopRun] = useState(false);

  const check = useMutation({
    mutationFn: () =>
      api<{ connection: ConnectionStatus; checks: Array<{ name: string; ok: boolean; detail: string }> }>('/api/twitch/check', { method: 'POST' }),
    onSuccess: (res) => {
      const failed = res.checks.filter((c) => !c.ok);
      if (failed.length) toast.warning('Проверка подключения: есть проблемы', { description: failed.map((f) => `${f.name}: ${f.detail}`).join(' · ') });
      else toast.success('Проверка подключения пройдена', { description: res.connection.ready ? 'Можно отправлять сообщения.' : (res.connection.issues[0] ?? '') });
      void queryClient.invalidateQueries({ queryKey: qk.dashboard });
      void queryClient.invalidateQueries({ queryKey: qk.settings });
    },
    onError: (err) => toast.error('Не удалось проверить подключение', { description: errorMessage(err) }),
  });

  const toggle = useMutation({
    mutationFn: (v: { kind: 'master' | 'dry'; enabled: boolean }) =>
      v.kind === 'master'
        ? api<{ settings: Parameters<typeof applySettingsToCaches>[1] }>('/api/automation/master', { method: 'POST', body: { enabled: v.enabled } })
        : api<{ settings: Parameters<typeof applySettingsToCaches>[1] }>('/api/automation/dry-run', { method: 'POST', body: { enabled: v.enabled } }),
    onSuccess: (res, v) => {
      applySettingsToCaches(queryClient, res.settings);
      if (v.kind === 'master') toast.success(v.enabled ? 'Автоматизация включена' : 'Автоматизация выключена — новые действия не выполняются');
      else toast.success(v.enabled ? 'Dry Run включён: действия только симулируются' : 'Dry Run выключен: новые действия выполняются реально');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const pauseToggle = useMutation({
    mutationFn: (resume: boolean) =>
      api<{ settings: Parameters<typeof applySettingsToCaches>[1] }>(resume ? '/api/automation/resume' : '/api/automation/pause', { method: 'POST' }),
    onSuccess: (res, resume) => {
      applySettingsToCaches(queryClient, res.settings);
      toast.success(resume ? 'Pause All снят. Отменённые действия не возобновляются.' : 'Pause All включён: ожидающие отправки отменены.');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const cancelRun = useMutation({
    mutationFn: (runId: string) => api(`/api/greeting/runs/${runId}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Запуск приветствия отменён');
      setConfirmStopRun(false);
      void queryClient.invalidateQueries({ queryKey: qk.greeting });
      void queryClient.invalidateQueries({ queryKey: qk.dashboard });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (dashboard.isLoading && !dashboard.data) return <PageLoader label="Загрузка панели…" />;
  if (dashboard.isError && !dashboard.data) {
    return (
      <Alert tone="error" title="Не удалось загрузить панель">
        {errorMessage(dashboard.error)}{' '}
        <button className="underline" onClick={() => void dashboard.refetch()}>
          Повторить
        </button>
      </Alert>
    );
  }
  const d = dashboard.data;
  if (!d) return null;

  const conn = d.connection;
  const summary = connectionSummary(conn);
  const setupComplete = conn.ready && d.automation.masterEnabled && (d.automation.autoReplyEnabled || d.automation.greetingEnabled);
  const a = d.automation;

  return (
    <div className="space-y-6">
      <SectionTitle
        title="Обзор"
        description="Что происходит сейчас: состояние автоматизации, стрима, очередь отправки и последние действия."
        action={
          <>
            <Button variant="secondary" size="sm" loading={check.isPending} onClick={() => check.mutate()}>
              <RefreshCw className="size-3.5" /> Проверить подключение
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to="/settings">
                <SettingsIcon className="size-3.5" /> Настройки
              </Link>
            </Button>
          </>
        }
      />

      {!conn.ready || conn.issues.length > 0 ? (
        <Alert
          tone={conn.issues.length && conn.token.status !== 'active' ? 'error' : 'warning'}
          title={conn.ready ? 'Автоматизация работает, но есть замечания' : 'Отправка сообщений сейчас недоступна'}
          action={
            conn.token.status === 'needs_reauth' || conn.token.status === 'revoked' ? (
              <Button asChild size="sm" variant="default">
                <a href="/api/auth/twitch/start?returnTo=%2F">Переавторизоваться</a>
              </Button>
            ) : (
              <Button asChild size="sm" variant="outline">
                <Link to="/settings">К настройкам</Link>
              </Button>
            )
          }
        >
          <ul className="list-disc space-y-0.5 pl-4">
            {conn.issues.slice(0, 5).map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {/* Automation control card */}
      <Card className="overflow-hidden">
        <div className="grid gap-0 lg:grid-cols-[1.35fr_1fr]">
          <div className="space-y-4 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill tone={summary.tone}>{summary.label}</StatusPill>
                {a.pausedAll ? <Badge tone="warning">Pause All</Badge> : a.dryRun ? <Badge tone="violet">Dry Run</Badge> : a.masterEnabled ? <Badge tone="success">Активна</Badge> : <Badge tone="muted">Выключена</Badge>}
              </div>
              <span className="text-xs text-muted-foreground">обновлено {fmtTime(d.now)}</span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-border/70 bg-black/20 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium">Автоматизация</div>
                    <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                      {a.masterEnabled ? 'Новые события обрабатываются по правилам.' : 'Новые автоответы и приветствия не запускаются.'}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant={a.masterEnabled ? 'outline' : 'default'}
                    loading={toggle.isPending && toggle.variables?.kind === 'master'}
                    onClick={() => toggle.mutate({ kind: 'master', enabled: !a.masterEnabled })}
                  >
                    {a.masterEnabled ? <ZapOff className="size-3.5" /> : <Zap className="size-3.5" />}
                    {a.masterEnabled ? 'Выключить' : 'Включить'}
                  </Button>
                </div>
              </div>
              <div className="rounded-xl border border-border/70 bg-black/20 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-medium">
                      <FlaskConical className="size-4 text-violet-300" /> Dry Run
                    </div>
                    <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                      {a.dryRun ? 'Действия только симулируются, в Twitch ничего не отправляется.' : 'Выключен: сообщения отправляются реально.'}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant={a.dryRun ? 'default' : 'secondary'}
                    loading={toggle.isPending && toggle.variables?.kind === 'dry'}
                    onClick={() => toggle.mutate({ kind: 'dry', enabled: !a.dryRun })}
                  >
                    {a.dryRun ? 'Выключить' : 'Включить'}
                  </Button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {a.pausedAll ? (
                <Button variant="success" loading={pauseToggle.isPending && pauseToggle.variables === true} onClick={() => pauseToggle.mutate(true)}>
                  <Play className="size-4" /> Снять Pause All
                </Button>
              ) : (
                <Button variant="warning" loading={pauseToggle.isPending && pauseToggle.variables === false} onClick={() => pauseToggle.mutate(false)}>
                  <Pause className="size-4" /> Pause All
                </Button>
              )}
              <Button asChild variant="ghost">
                <Link to="/auto-replies">
                  <MessageSquareText className="size-4" /> Автоответы: {a.autoReplyEnabled ? 'вкл' : 'выкл'}
                </Link>
              </Button>
              <Button asChild variant="ghost">
                <Link to="/greeting">
                  <Sparkles className="size-4" /> Приветствие: {a.greetingEnabled ? 'вкл' : 'выкл'} · {a.targetsEnabled} получ.
                </Link>
              </Button>
            </div>
            {a.pausedAll ? (
              <p className="text-xs leading-relaxed text-amber-200/80">
                Pause All: автоответы и приветствия не запускаются, ожидающие отправки отменены. После снятия паузы отменённые сообщения не
                возобновляются, а автоприветствие для уже идущего стрима задним числом не запускается.
              </p>
            ) : null}
          </div>

          <div className="border-t border-border/60 bg-black/15 p-5 sm:p-6 lg:border-l lg:border-t-0">
            <div className="mb-3 flex items-center gap-2 text-sm font-medium">
              <ListChecks className="size-4 text-violet-300" /> Подключение к Twitch
            </div>
            <div className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">OAuth-токен</span>
                <span className="inline-flex items-center gap-1.5">
                  {conn.token.status === 'active' ? (
                    <Badge tone="success">Активен</Badge>
                  ) : conn.token.status === 'needs_reauth' ? (
                    <Badge tone="warning">Нужна переавторизация</Badge>
                  ) : conn.token.status === 'revoked' ? (
                    <Badge tone="error">Отозван</Badge>
                  ) : (
                    <Badge tone="muted">Нет</Badge>
                  )}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Канал</span>
                <span className="min-w-0 truncate font-medium">{conn.channel.connected ? `@${conn.channel.login}` : 'не подключён'}</span>
              </div>
              <div className="border-t border-border/60 pt-2">
                {conn.subscriptions.length ? (
                  conn.subscriptions.map((s) => <SubStatusRow key={s.type} {...s} />)
                ) : (
                  <div className="py-1.5 text-xs text-muted-foreground">Подписки появятся после подключения канала.</div>
                )}
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs">
                <span className="text-muted-foreground">Последнее событие EventSub</span>
                <span>{conn.webhookLastDeliveryAt ? fmtRelative(conn.webhookLastDeliveryAt) : 'ещё не было'}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">Twitch API</span>
                <span className={conn.api.healthy ? 'text-emerald-300' : 'text-red-300'}>
                  {conn.api.healthy ? 'доступен' : `недоступен${conn.api.lastError ? `: ${conn.api.lastError}` : ''}`}
                </span>
              </div>
            </div>
          </div>
        </div>
      </Card>

      {!setupComplete && !a.pausedAll ? (
        <Card>
          <CardHeader>
            <CardTitle>Что осталось настроить</CardTitle>
            <CardDescription>Пройдите шаги, чтобы автоматизация заработала в полную силу. Уже выполненные шаги отмечены.</CardDescription>
          </CardHeader>
          <CardContent>
            <SetupChecklist d={d} />
          </CardContent>
        </Card>
      ) : null}

      {/* Stat cards */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          icon={Radio}
          label="Стрим"
          accent={d.stream.state === 'live' ? 'red' : 'sky'}
          value={
            <span className="inline-flex items-center gap-2">
              {d.stream.state === 'live' ? 'В эфире' : d.stream.state === 'offline' ? 'Не в эфире' : 'Неизвестно'}
              {d.stream.state === 'live' ? <span className="size-2 animate-pulse rounded-full bg-red-400" /> : null}
            </span>
          }
          hint={
            d.stream.state === 'live'
              ? `Начался ${d.stream.startedAt ? fmtDateTimeShort(d.stream.startedAt) : '—'} · stream id ${d.stream.streamId ?? '—'}`
              : `Сверка с Helix: ${d.stream.lastReconciledAt ? fmtRelative(d.stream.lastReconciledAt) : 'ещё не выполнялась'}`
          }
          footer={
            d.stream.autoGreeting ? (
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                Автоприветствие:
                <RunStatusBadge status={d.stream.autoGreeting.status} note={d.stream.autoGreeting.note} mode={d.stream.autoGreeting.mode} />
              </div>
            ) : d.stream.state === 'live' ? (
              <div className="text-xs text-muted-foreground">Автоприветствие для этого стрима ещё не запускалось.</div>
            ) : (
              <div className="text-xs text-muted-foreground">Приветствие запустится автоматически при начале стрима.</div>
            )
          }
        />
        <StatCard
          icon={Send}
          label="Отправлено сегодня"
          accent="emerald"
          value={d.stats.today.sent}
          hint={`Автоответов: ${d.stats.today.autoReplies} · симуляций Dry Run: ${d.stats.today.simulated}`}
          footer={
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>Очередь на отправку</span>
              <span className="tabular-nums text-foreground/90">
                {d.queue.pending} ожид. · {d.queue.sending} отправл.
              </span>
            </div>
          }
        />
        <StatCard
          icon={Sparkles}
          label="Текущая стрим-сессия"
          accent="violet"
          value={d.stats.session ? d.stats.session.sent : '—'}
          hint={
            d.stats.session
              ? `${d.stats.session.isLive ? 'идёт' : 'завершена'} · старт ${d.stats.session.startedAt ? fmtDateTimeShort(d.stats.session.startedAt) : '—'}`
              : 'Стрим-сессий пока не было'
          }
          footer={
            d.stats.session ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>Автоответы: <span className="tabular-nums text-foreground/90">{d.stats.session.autoReplies}</span></span>
                <span>Приветствия: <span className="tabular-nums text-foreground/90">{d.stats.session.greetingSent}</span></span>
                <span>Симуляции: <span className="tabular-nums text-foreground/90">{d.stats.session.simulated}</span></span>
              </div>
            ) : (
              <div className="text-xs text-muted-foreground">Статистика появится после первого стрима.</div>
            )
          }
        />
        <StatCard
          icon={d.connection.ready ? Wifi : WifiOff}
          label="Готовность к отправке"
          accent={d.connection.ready ? 'emerald' : 'amber'}
          value={d.connection.ready ? 'Готово' : 'Не готово'}
          hint={
            d.connection.ready
              ? d.connection.chatReady
                ? 'Чат читается, отправка доступна.'
                : 'Отправка доступна.'
              : (d.connection.issues[0] ?? 'Подключите канал и дождитесь подписок EventSub.')
          }
          footer={
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>Активный профиль</span>
              <span className="truncate font-medium text-foreground/90">{a.activeProfile?.name ?? '—'}</span>
            </div>
          }
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.15fr_0.85fr]">
        {/* Active run */}
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2">
                <Activity className="size-4 text-violet-300" /> Активный запуск приветствия
              </CardTitle>
              <CardDescription>Одновременно выполняется не более одного реального запуска; сообщения уходят по одному с задержками.</CardDescription>
            </div>
            {d.activeRun ? (
              <Button asChild variant="ghost" size="sm">
                <Link to="/greeting">
                  Подробнее <ArrowRight className="size-3.5" />
                </Link>
              </Button>
            ) : null}
          </CardHeader>
          <CardContent>
            {d.activeRun ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <RunStatusBadge status={d.activeRun.status} note={d.activeRun.note} mode={d.activeRun.mode} />
                  <Badge tone={d.activeRun.isAuto ? 'info' : 'neutral'}>{d.activeRun.isAuto ? 'Автозапуск' : 'Ручной запуск'}</Badge>
                  <Badge tone="neutral">{REASON_LABELS[d.activeRun.reason] ?? d.activeRun.reason}</Badge>
                </div>
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      Обработано {d.activeRun.counts.total - d.activeRun.counts.pending - d.activeRun.counts.sending - d.activeRun.counts.skipped > 0 ? d.activeRun.counts.total - d.activeRun.counts.pending - d.activeRun.counts.sending : 0} из {d.activeRun.counts.total}
                    </span>
                    <span className="tabular-nums">
                      отправлено {d.activeRun.counts.sent} · ошибок {d.activeRun.counts.error} · осталось {d.activeRun.counts.pending + d.activeRun.counts.sending}
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-white/[0.06]">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-violet-500 to-fuchsia-400 transition-all"
                      style={{
                        width: `${d.activeRun.counts.total ? Math.round(((d.activeRun.counts.total - d.activeRun.counts.pending - d.activeRun.counts.sending) / d.activeRun.counts.total) * 100) : 0}%`,
                      }}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" onClick={() => setConfirmStopRun(true)} disabled={cancelRun.isPending}>
                    <XCircle className="size-3.5" /> Отменить запуск
                  </Button>
                  <span className="text-xs text-muted-foreground">Начат {fmtDateTime(d.activeRun.createdAt)}</span>
                </div>
                <ConfirmDialog
                  open={confirmStopRun}
                  onOpenChange={setConfirmStopRun}
                  title="Отменить запуск приветствия?"
                  description="Ожидающие получения будут пропущены, а ещё не отправленные сообщения — отменены. Уже отправленные сообщения останутся в чате."
                  confirmLabel="Отменить запуск"
                  cancelLabel="Продолжить рассылку"
                  variant="destructive"
                  loading={cancelRun.isPending}
                  onConfirm={() => {
                    if (d.activeRun) cancelRun.mutate(d.activeRun.id);
                  }}
                />
              </div>
            ) : (
              <EmptyState
                icon={<Sparkles className="size-5" />}
                title="Сейчас нет активного запуска"
                description={
                  d.stream.autoGreeting
                    ? `Для текущего стрима автозапуск: ${d.stream.autoGreeting.note ? (RUN_NOTE_LABELS[d.stream.autoGreeting.note] ?? d.stream.autoGreeting.note) : d.stream.autoGreeting.status === 'completed' ? 'завершён' : d.stream.autoGreeting.status === 'running' ? 'выполняется' : 'отменён'}.`
                    : 'Приветствие запустится автоматически, когда начнётся стрим, или вручную на странице «Приветствие при старте».'
                }
                action={
                  <Button asChild variant="secondary" size="sm">
                    <Link to="/greeting">Открыть приветствие</Link>
                  </Button>
                }
              />
            )}
          </CardContent>
        </Card>

        {/* Recent actions */}
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2">
                <HistoryIcon className="size-4 text-violet-300" /> Последние действия
              </CardTitle>
              <CardDescription>Свежие события журнала: автоответы, приветствия, стримы и подключение.</CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm">
              <Link to="/history">
                Вся история <ArrowRight className="size-3.5" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {d.recentActions.length ? (
              <div className="divide-y divide-border/50">
                {d.recentActions.map((row) => (
                  <RecentActionRow key={row.id} row={row} />
                ))}
              </div>
            ) : (
              <EmptyState icon={<HistoryIcon className="size-5" />} title="Действий пока нет" description="Как только придёт первое событие чата или начнётся стрим, записи появятся здесь." />
            )}
          </CardContent>
        </Card>
      </div>

      {/* Queue / notifications / quick links */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Timer className="size-4 text-violet-300" /> Как это работает
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-border/70 bg-black/15 p-4">
              <div className="mb-1 flex items-center gap-2 text-sm font-medium">
                <MessageSquareText className="size-4 text-violet-300" /> Автоответы
              </div>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                Приходит <span className="mono">channel.chat.message</span> → проверка приветствия и списков → cooldown → отправка «hi» с
                ответом на сообщение. Повторные события Twitch и одинаковые сообщения не создают дублей.
              </p>
            </div>
            <div className="rounded-xl border border-border/70 bg-black/15 p-4">
              <div className="mb-1 flex items-center gap-2 text-sm font-medium">
                <Sparkles className="size-4 text-violet-300" /> Приветствие при старте
              </div>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                Приходит <span className="mono">stream.online</span> → создаётся одна стрим-сессия → автозапуск ровно один раз: получатели
                приветствуются по очереди с задержкой и шаблоном <span className="mono">{'{name}'}</span>.
              </p>
            </div>
            <div className="rounded-xl border border-border/70 bg-black/15 p-4">
              <div className="mb-1 flex items-center gap-2 text-sm font-medium">
                <BellRing className="size-4 text-violet-300" /> Уведомления
              </div>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                События приходят в панель мгновенно (SSE). Браузерные уведомления и звук — по желанию, в разделе «Настройки» → «Уведомления».
                Сейчас браузерные уведомления: <span className="text-foreground/90">{d.notify.browser ? 'включены в настройках' : 'выключены в настройках'}</span>.
              </p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Последнее действие</CardTitle>
            <CardDescription>Самая свежая запись журнала.</CardDescription>
          </CardHeader>
          <CardContent>
            {d.lastAction ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="violet">{EVENT_TYPE_LABELS[d.lastAction.eventType] ?? d.lastAction.eventType}</Badge>
                  <ResultBadge result={d.lastAction.result} />
                </div>
                <p className="text-sm leading-relaxed text-foreground/90">{d.lastAction.message ?? 'Без описания'}</p>
                {d.lastAction.reason ? <p className="text-xs leading-relaxed text-muted-foreground">Причина: {d.lastAction.reason}</p> : null}
                <p className="text-xs text-muted-foreground">{fmtDateTime(d.lastAction.occurredAt)}</p>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Записей пока нет.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Clock, Eye, FlaskConical, ListOrdered, Play, Send, Users } from 'lucide-react';
import {
  DEFAULTS,
  TWITCH_LIMITS,
  planSchedule,
  renderTemplate,
  type AccountSettings,
  type ConnectionStatus,
  type GreetingData,
  type GreetingTarget,
  type RunSummary,
  type TestRunInput,
} from '@twitch-hi/shared';
import { api, errorMessage } from '@/lib/api';
import { cn, fmtEta, fmtTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/input';
import { Alert, EmptyState } from '@/components/ui/misc';

type Scope = 'all' | 'first_n' | 'selected';

export function TestRunDialog({
  open,
  onOpenChange,
  greeting,
  settings,
  connection,
  automation,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  greeting: GreetingData;
  settings: AccountSettings | undefined;
  connection: ConnectionStatus | undefined;
  automation: { masterEnabled: boolean; pausedAll: boolean; dryRun: boolean };
  onCreated: (run: RunSummary) => void;
}) {
  const enabledTargets = useMemo(() => greeting.targets.filter((t) => t.enabled), [greeting.targets]);
  const [mode, setMode] = useState<'dry_run' | 'live'>('dry_run');
  const [scope, setScope] = useState<Scope>('all');
  const [limit, setLimit] = useState(10);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    setMode('dry_run');
    setScope('all');
    setLimit(Math.min(10, Math.max(1, enabledTargets.length)));
    setSelected(new Set());
  }, [open, enabledTargets.length]);

  const liveBlockedReason = !automation.masterEnabled
    ? 'Автоматизация выключена — включите её на панели или в шапке.'
    : automation.pausedAll
      ? 'Активен Pause All — снимите паузу, чтобы запустить реальную отправку.'
      : !connection?.ready
        ? `Нет готового подключения к Twitch: ${connection?.issues[0] ?? 'подключите канал и дождитесь подписок EventSub'}.`
        : null;

  const chosen: GreetingTarget[] = useMemo(() => {
    if (scope === 'all') return enabledTargets;
    if (scope === 'first_n') return enabledTargets.slice(0, Math.max(1, Math.min(limit || 1, enabledTargets.length)));
    return enabledTargets.filter((t) => selected.has(t.id));
  }, [scope, enabledTargets, limit, selected]);

  const plan = useMemo(() => {
    const startAt = Date.now();
    const items = chosen.map((t) => ({
      key: t.id,
      login: t.login,
      displayName: t.displayName,
      message: renderTemplate(t.message ?? greeting.settings.defaultMessage, t.displayName || t.login),
      delaySeconds: t.delaySeconds ?? greeting.settings.defaultDelaySeconds,
    }));
    const planned = planSchedule(
      items.map((i) => ({ key: i.key, message: i.message, delaySeconds: i.delaySeconds })),
      {
        startAt,
        duplicateGuardSeconds: Math.max(settings?.duplicateGuardSeconds ?? DEFAULTS.duplicateGuardSeconds, TWITCH_LIMITS.duplicateMessageSeconds + 1),
        rateLimit: Math.min(settings?.rateLimitPer30s ?? DEFAULTS.rateLimitPer30s, TWITCH_LIMITS.chatMessagesPer30s),
        rateWindowSeconds: DEFAULTS.rateWindowSeconds,
      },
    );
    const byKey = new Map(planned.map((p) => [p.key, p.sendAt]));
    return {
      startAt,
      rows: items.map((i, idx) => ({ ...i, index: idx + 1, sendAt: byKey.get(i.key) ?? startAt })),
      totalSeconds: planned.length ? Math.ceil((planned[planned.length - 1].sendAt - startAt) / 1000) : 0,
    };
  }, [chosen, greeting.settings.defaultMessage, greeting.settings.defaultDelaySeconds, settings?.duplicateGuardSeconds, settings?.rateLimitPer30s]);

  const start = useMutation({
    mutationFn: (input: TestRunInput) => api<{ run: RunSummary }>('/api/greeting/test-run', { method: 'POST', body: input }),
    onSuccess: (res) => {
      toast.success(mode === 'dry_run' ? 'Тестовый запуск выполнен в режиме Dry Run (симуляция)' : 'Запуск приветствия создан', {
        description: `Получателей: ${res.run.counts.total}.`,
      });
      onCreated(res.run);
      onOpenChange(false);
    },
    onError: (err) => toast.error('Не удалось запустить', { description: errorMessage(err) }),
  });

  const submit = () => {
    const input: TestRunInput = { mode, scope };
    if (scope === 'first_n') input.limit = Math.max(1, Math.min(limit || 1, enabledTargets.length || 1));
    if (scope === 'selected') {
      if (!selected.size) {
        toast.error('Выберите хотя бы одного получателя');
        return;
      }
      input.targetIds = Array.from(selected);
    }
    start.mutate(input);
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        title="Тестовый запуск приветствия"
        description="Ручной запуск по активным получателям. Он не расходует автозапуск для текущего стрима и не мешает автоматическому приветствию при следующем стриме."
      >
        {!enabledTargets.length ? (
          <EmptyState
            icon={<Users className="size-5" />}
            title="Нет активных получателей"
            description="Добавьте пользователей в список и включите их — тогда можно будет выполнить тестовый запуск."
          />
        ) : (
          <div className="space-y-5">
            <div>
              <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Режим</div>
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Режим запуска">
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'dry_run'}
                  onClick={() => setMode('dry_run')}
                  className={cn(
                    'rounded-xl border p-3.5 text-left transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring/70',
                    mode === 'dry_run' ? 'border-violet-400/50 bg-violet-500/[0.12]' : 'border-border/70 bg-black/15 hover:border-violet-400/25',
                  )}
                >
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <FlaskConical className="size-4 text-violet-300" /> Dry Run (симуляция)
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Рассчитать расписание и записать симулированные сообщения в историю. В Twitch ничего не отправляется.</p>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'live'}
                  disabled={!!liveBlockedReason}
                  onClick={() => setMode('live')}
                  className={cn(
                    'rounded-xl border p-3.5 text-left transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:cursor-not-allowed disabled:opacity-55',
                    mode === 'live' ? 'border-emerald-400/50 bg-emerald-500/[0.1]' : 'border-border/70 bg-black/15 hover:border-emerald-400/25',
                  )}
                >
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Send className="size-4 text-emerald-300" /> Реальная отправка
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Отправить сообщения в чат подключённого канала сейчас. Реальные сообщения увидят зрители.</p>
                </button>
              </div>
              {mode === 'live' && liveBlockedReason ? <Alert tone="warning" className="mt-2">{liveBlockedReason}</Alert> : null}
              {mode === 'live' && !liveBlockedReason ? (
                <Alert tone="warning" className="mt-2" title="Это реальная отправка">
                  Сообщения будут отправлены в чат канала от имени аккаунта панели. Учитываются лимиты Twitch и пауза {Math.max(settings?.duplicateGuardSeconds ?? 31, 31)} с между одинаковыми текстами. Запуск можно отменить.
                </Alert>
              ) : null}
            </div>

            <div>
              <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Получатели · активных: {enabledTargets.length}</div>
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Кого приветствовать">
                {(
                  [
                    { value: 'all', label: 'Все активные', hint: `${enabledTargets.length} получ.` },
                    { value: 'first_n', label: 'Первые N', hint: 'по порядку списка' },
                    { value: 'selected', label: 'Выбранные', hint: 'отметить вручную' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={scope === opt.value}
                    onClick={() => setScope(opt.value)}
                    className={cn(
                      'rounded-xl border px-3.5 py-2.5 text-left transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring/70',
                      scope === opt.value ? 'border-violet-400/50 bg-violet-500/[0.12]' : 'border-border/70 bg-black/15 hover:border-violet-400/25',
                    )}
                  >
                    <div className="text-sm font-medium">{opt.label}</div>
                    <div className="text-xs text-muted-foreground">{opt.hint}</div>
                  </button>
                ))}
              </div>
              {scope === 'first_n' ? (
                <div className="mt-3 flex items-center gap-2 text-sm">
                  <span className="text-muted-foreground">Сколько первых:</span>
                  <input
                    type="number"
                    min={1}
                    max={enabledTargets.length}
                    value={limit}
                    onChange={(e) => setLimit(Math.max(1, Math.min(enabledTargets.length, Number(e.target.value) || 1)))}
                    className="h-8 w-24 rounded-lg border border-input bg-black/25 px-2.5 text-sm outline-none focus-visible:border-violet-400/60"
                    aria-label="Количество первых получателей"
                  />
                  <span className="text-xs text-muted-foreground">из {enabledTargets.length}</span>
                </div>
              ) : null}
              {scope === 'selected' ? (
                <div className="mt-3 max-h-48 space-y-1 overflow-y-auto rounded-xl border border-border/70 bg-black/15 p-2">
                  {enabledTargets.map((t) => (
                    <label key={t.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-white/[0.04]">
                      <Checkbox checked={selected.has(t.id)} onCheckedChange={() => toggle(t.id)} aria-label={`Выбрать ${t.login}`} />
                      <span className="min-w-0 flex-1 truncate">{t.displayName || t.login}</span>
                      <span className="truncate text-xs text-muted-foreground">@{t.login}</span>
                    </label>
                  ))}
                </div>
              ) : null}
            </div>

            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  <ListOrdered className="size-3.5" /> Предпросмотр расписания
                </div>
                {chosen.length ? (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <Badge tone="neutral">
                      <Users className="size-3" /> {chosen.length} получ.
                    </Badge>
                    <Badge tone="neutral">
                      <Clock className="size-3" /> ≈ {fmtEta(plan.totalSeconds * 1000)}
                    </Badge>
                    <Badge tone={mode === 'dry_run' ? 'violet' : 'success'}>{mode === 'dry_run' ? 'симуляция' : 'реальная отправка'}</Badge>
                  </div>
                ) : null}
              </div>
              {chosen.length ? (
                <>
                  <div className="max-h-56 overflow-y-auto rounded-xl border border-border/70">
                    <table className="w-full text-left text-[13px]">
                      <thead className="sticky top-0 bg-[#171423] text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-medium">#</th>
                          <th className="px-3 py-2 font-medium">Кому</th>
                          <th className="px-3 py-2 font-medium">Сообщение</th>
                          <th className="px-3 py-2 text-right font-medium">Время</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {plan.rows.map((r) => (
                          <tr key={r.key}>
                            <td className="px-3 py-1.5 tabular-nums text-muted-foreground">{r.index}</td>
                            <td className="max-w-[140px] truncate px-3 py-1.5">@{r.login}</td>
                            <td className="max-w-[260px] truncate px-3 py-1.5 font-mono text-xs text-foreground/85" title={r.message}>{r.message}</td>
                            <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-muted-foreground">+{fmtEta(r.sendAt - plan.startAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
                    Оценка: задержка считается от предыдущей отправки, одинаковые тексты разводятся минимум на {Math.max(settings?.duplicateGuardSeconds ?? 31, TWITCH_LIMITS.duplicateMessageSeconds + 1)} с, не более{' '}
                    {Math.min(settings?.rateLimitPer30s ?? DEFAULTS.rateLimitPer30s, TWITCH_LIMITS.chatMessagesPer30s)} сообщений за {DEFAULTS.rateWindowSeconds} с. Реальное время может быть больше — зависит от ответов Twitch.
                  </p>
                </>
              ) : (
                <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">Выберите получателей, чтобы увидеть расписание.</p>
              )}
            </div>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={start.isPending}>
            Отмена
          </Button>
          <Button type="button" onClick={submit} loading={start.isPending} disabled={!chosen.length || (mode === 'live' && !!liveBlockedReason)}>
            {mode === 'dry_run' ? <Eye className="size-4" /> : <Play className="size-4" />}
            {mode === 'dry_run' ? 'Запустить симуляцию' : `Отправить ${chosen.length} сообщ.`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

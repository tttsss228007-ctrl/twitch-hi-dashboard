import { useState } from 'react';
import { AlertTriangle, Clock, Hash, Info, MessageSquareText, XCircle } from 'lucide-react';
import {
  ITEM_STATUS_LABELS,
  REASON_LABELS,
  RUN_NOTE_LABELS,
  explainTwitchError,
  type RunDetails,
} from '@twitch-hi/shared';
import { cn, fmtDateTime, fmtDateTimeShort, fmtRelative, fmtTime, itemStatusTone } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, PageLoader, Spinner } from '@/components/ui/misc';
import { ItemStatusBadge, RunStatusBadge } from '@/components/status';

function CountPill({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-xl border border-border/70 bg-black/20 px-3 py-2">
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={cn('text-lg font-semibold tabular-nums', tone)}>{value}</div>
    </div>
  );
}

export function RunDetailsDialog({
  runId,
  onOpenChange,
  details,
  loading,
  error,
  onCancel,
  canceling,
}: {
  runId: string | null;
  onOpenChange: (open: boolean) => void;
  details: RunDetails | undefined;
  loading: boolean;
  error: unknown;
  onCancel: (runId: string) => void;
  canceling: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const open = !!runId;
  const run = details && details.id === runId ? details : undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="xl"
        title={run ? `Запуск приветствия · ${fmtDateTimeShort(run.createdAt)}` : 'Запуск приветствия'}
        description={run ? `${REASON_LABELS[run.reason] ?? run.reason} · профиль «${run.profileName ?? '—'}» · ${run.isAuto ? 'автозапуск' : 'ручной запуск'}` : undefined}
      >
        {loading && !run ? (
          <PageLoader label="Загрузка деталей запуска…" />
        ) : error && !run ? (
          <Alert tone="error" title="Не удалось загрузить запуск">
            {error instanceof Error ? error.message : 'Ошибка запроса.'}
          </Alert>
        ) : !run ? (
          <p className="text-sm text-muted-foreground">Запуск не найден.</p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <RunStatusBadge status={run.status} note={run.note} mode={run.mode} />
              <Badge tone={run.isAuto ? 'info' : 'neutral'}>{run.isAuto ? 'Автозапуск' : 'Ручной запуск'}</Badge>
              {run.status === 'running' ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-sky-300">
                  <Spinner className="size-3.5" /> обновляется автоматически
                </span>
              ) : null}
              <span className="ml-auto text-xs text-muted-foreground">
                {run.startedAt ? `старт ${fmtDateTime(run.startedAt)}` : `создан ${fmtDateTime(run.createdAt)}`}
                {run.completedAt ? ` · завершён ${fmtDateTime(run.completedAt)}` : ''}
              </span>
            </div>

            {run.note && run.note !== 'dry_run' ? (
              <Alert tone="warning" title="Запуск был остановлен">
                {RUN_NOTE_LABELS[run.note] ?? run.note}. Ожидающие сообщения пропущены и не будут отправлены задним числом.
              </Alert>
            ) : null}
            {run.mode === 'dry_run' ? (
              <Alert tone="info" title="Это симуляция (Dry Run)">
                Сообщения не отправлялись в Twitch. Время в колонке «План» показывает, когда сообщение было бы отправлено при реальном запуске.
              </Alert>
            ) : null}

            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              <CountPill label="Всего" value={run.counts.total} tone="text-foreground" />
              <CountPill label={run.mode === 'dry_run' ? 'Симулир.' : 'Отправлено'} value={run.mode === 'dry_run' ? run.counts.simulated : run.counts.sent} tone="text-emerald-300" />
              <CountPill label="В очереди" value={run.counts.pending} tone="text-sky-300" />
              <CountPill label="Отправляется" value={run.counts.sending} tone="text-violet-300" />
              <CountPill label="Ошибки" value={run.counts.error} tone={run.counts.error ? 'text-red-300' : 'text-foreground' } />
              <CountPill label="Пропущено" value={run.counts.skipped} tone="text-muted-foreground" />
            </div>

            {run.status === 'running' ? (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/70 bg-black/20 px-4 py-3">
                <Info className="size-4 shrink-0 text-sky-300" />
                <span className="flex-1 text-[13px] text-muted-foreground">
                  Сообщения отправляются по одному: следующее — после завершения предыдущего и истечения его задержки. Отмена пропустит оставшихся получателей.
                </span>
                <Button variant="outline" size="sm" onClick={() => setConfirm(true)} disabled={canceling}>
                  <XCircle className="size-3.5" /> Отменить запуск
                </Button>
              </div>
            ) : null}

            <div className="overflow-x-auto rounded-xl border border-border/70">
              <table className="w-full min-w-[760px] text-left text-[13px]">
                <thead className="bg-black/25 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">#</th>
                    <th className="px-3 py-2 font-medium">Получатель</th>
                    <th className="px-3 py-2 font-medium">Сообщение</th>
                    <th className="px-3 py-2 text-right font-medium">Задержка</th>
                    <th className="px-3 py-2 font-medium">Статус</th>
                    <th className="px-3 py-2 font-medium">{run.mode === 'dry_run' ? 'План' : 'Время'}</th>
                    <th className="px-3 py-2 font-medium">Детали</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {run.items.map((it, idx) => {
                    const when = run.mode === 'dry_run' ? (it.plannedAt ?? it.finishedAt ?? it.startedAt) : (it.finishedAt ?? it.startedAt);
                    const isSending = it.status === 'sending';
                    return (
                      <tr key={it.id} className={cn(isSending && 'bg-sky-500/[0.05]')}>
                        <td className="px-3 py-2 tabular-nums text-muted-foreground">{idx + 1}</td>
                        <td className="px-3 py-2">
                          <div className="font-medium">{it.displayName || it.login}</div>
                          <div className="text-xs text-muted-foreground">@{it.login}</div>
                        </td>
                        <td className="max-w-[260px] px-3 py-2">
                          <div className="truncate font-mono text-xs text-foreground/90" title={it.message}>{it.message}</div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-muted-foreground">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="size-3" /> {it.delaySeconds} с
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <span className="inline-flex items-center gap-1.5">
                            {isSending ? <Spinner className="size-3.5" /> : null}
                            <ItemStatusBadge status={it.status} />
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                          {when ? (
                            <span title={fmtDateTime(when)}>
                              {run.status === 'running' ? fmtTime(when) : fmtDateTimeShort(when)}
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="max-w-[260px] px-3 py-2">
                          {it.status === 'error' ? (
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-1.5 text-xs text-red-300">
                                <AlertTriangle className="size-3.5 shrink-0" />
                                <span className="mono">{it.errorCode ?? 'error'}</span>
                              </div>
                              <div className="text-xs leading-relaxed text-muted-foreground" title={it.errorReason ?? undefined}>
                                {explainTwitchError(it.errorCode, it.errorReason)}
                              </div>
                            </div>
                          ) : it.status === 'skipped' ? (
                            <div className="text-xs leading-relaxed text-muted-foreground">
                              {it.errorCode ? explainTwitchError(it.errorCode, it.errorReason) : (RUN_NOTE_LABELS[run.note ?? ''] ?? 'Пропущено')}
                            </div>
                          ) : it.twitchMessageId ? (
                            <div className="flex items-center gap-1 text-xs text-muted-foreground">
                              <Hash className="size-3" />
                              <span className="mono truncate" title={it.twitchMessageId}>{it.twitchMessageId}</span>
                            </div>
                          ) : it.status === 'simulated' ? (
                            <div className="text-xs text-muted-foreground">не отправлялось (Dry Run)</div>
                          ) : it.status === 'sent' ? (
                            <div className="text-xs text-muted-foreground">доставлено в чат</div>
                          ) : (
                            <span className="text-xs text-muted-foreground/60">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {!run.items.length ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-8 text-center text-sm text-muted-foreground">
                        <MessageSquareText className="mx-auto mb-2 size-5 opacity-60" />
                        В этом запуске не было получателей.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">
              Статусы: {Object.entries(ITEM_STATUS_LABELS).map(([, label]) => label).join(' · ')}.
            </p>

            <ConfirmDialog
              open={confirm}
              onOpenChange={setConfirm}
              title="Отменить запуск?"
              description="Ожидающие и ещё не отправленные сообщения будут пропущены. Уже отправленные сообщения останутся в чате."
              confirmLabel="Отменить запуск"
              cancelLabel="Продолжить"
              variant="destructive"
              loading={canceling}
              onConfirm={() => {
                onCancel(run.id);
                setConfirm(false);
              }}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

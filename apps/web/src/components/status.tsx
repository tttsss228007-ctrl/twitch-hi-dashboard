import type { ReactNode } from 'react';
import {
  EVENT_TYPE_LABELS,
  ITEM_STATUS_LABELS,
  OUTBOX_STATUS_LABELS,
  RUN_NOTE_LABELS,
  RUN_STATUS_LABELS,
  type ActivityRow,
  type ConnectionStatus,
} from '@twitch-hi/shared';
import { Badge } from './ui/badge';
import { cn, itemStatusTone, resultTone, type Tone } from '@/lib/utils';

export function ResultBadge({ result }: { result: string }) {
  return <Badge tone={resultTone(result)}>{resultLabel(result)}</Badge>;
}

export function resultLabel(result: string): string {
  const labels: Record<string, string> = {
    sent: 'Отправлено',
    ok: 'Успешно',
    completed: 'Завершено',
    simulated: 'Симуляция',
    queued: 'В очереди',
    started: 'Запущено',
    error: 'Ошибка',
    dropped: 'Отклонено',
    warning: 'Предупреждение',
    paused: 'Пауза',
    info: 'Событие',
    skipped: 'Пропущено',
    cancelled: 'Отменено',
  };
  return labels[result] ?? result;
}

export function ItemStatusBadge({ status }: { status: string }) {
  return <Badge tone={itemStatusTone(status)}>{ITEM_STATUS_LABELS[status] ?? status}</Badge>;
}

export function RunStatusBadge({ status, note, mode }: { status: string; note?: string | null; mode?: string }) {
  const tone: Tone = status === 'running' ? 'info' : status === 'completed' ? 'success' : 'muted';
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge tone={tone}>{status === 'running' && <span className="size-1.5 animate-pulse rounded-full bg-sky-300" />}{RUN_STATUS_LABELS[status] ?? status}</Badge>
      {mode === 'dry_run' ? <Badge tone="violet">Dry Run</Badge> : null}
      {note ? <Badge tone={note === 'dry_run' ? 'violet' : 'muted'}>{RUN_NOTE_LABELS[note] ?? note}</Badge> : null}
    </span>
  );
}

export function OutboxBadge({ status }: { status: string }) {
  const tone: Tone = status === 'sent' ? 'success' : status === 'error' || status === 'dropped' ? 'error' : status === 'simulated' ? 'violet' : status === 'pending' || status === 'sending' ? 'info' : 'muted';
  return <Badge tone={tone}>{OUTBOX_STATUS_LABELS[status] ?? status}</Badge>;
}

export function EventTypeLabel({ row }: { row: Pick<ActivityRow, 'eventType' | 'category'> }) {
  return <>{EVENT_TYPE_LABELS[row.eventType] ?? row.eventType}</>;
}

export function AutomationStateBadge({ state }: { state: DashboardState }) {
  if (state === 'paused') return <Badge tone="warning">Pause All</Badge>;
  if (state === 'off') return <Badge tone="muted">Выключена</Badge>;
  if (state === 'dry_run') return <Badge tone="violet">Dry Run</Badge>;
  return <Badge tone="success">Активна</Badge>;
}

export type DashboardState = 'off' | 'paused' | 'dry_run' | 'active';

export function Dot({ tone, pulse }: { tone: 'green' | 'amber' | 'red' | 'violet' | 'gray'; pulse?: boolean }) {
  const color = { green: 'bg-emerald-400', amber: 'bg-amber-400', red: 'bg-red-400', violet: 'bg-violet-400', gray: 'bg-zinc-500' }[tone];
  return (
    <span className="relative flex size-2">
      {pulse ? <span className={cn('absolute inline-flex size-full animate-ping rounded-full opacity-60', color)} /> : null}
      <span className={cn('relative inline-flex size-2 rounded-full', color)} />
    </span>
  );
}

export function connectionSummary(conn: ConnectionStatus): { tone: 'green' | 'amber' | 'red' | 'gray'; label: string } {
  if (conn.ready && conn.issues.length === 0) return { tone: 'green', label: 'Готово к работе' };
  if (conn.ready) return { tone: 'amber', label: 'Работает с замечаниями' };
  if (conn.token.status === 'missing') return { tone: 'gray', label: 'Нет авторизации' };
  return { tone: 'red', label: 'Не готово' };
}

export function StatusPill({ tone, children, className }: { tone: 'green' | 'amber' | 'red' | 'violet' | 'gray'; children: ReactNode; className?: string }) {
  const styles = {
    green: 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200',
    amber: 'border-amber-400/25 bg-amber-500/10 text-amber-200',
    red: 'border-red-400/25 bg-red-500/10 text-red-200',
    violet: 'border-violet-400/30 bg-violet-500/12 text-violet-200',
    gray: 'border-white/10 bg-white/5 text-muted-foreground',
  }[tone];
  return (
    <span className={cn('inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-medium', styles, className)}>
      <Dot tone={tone} pulse={tone === 'green'} />
      {children}
    </span>
  );
}

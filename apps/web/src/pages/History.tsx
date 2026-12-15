import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Download,
  FileJson,
  FileSpreadsheet,
  History as HistoryIcon,
  Info,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import {
  CATEGORY_LABELS,
  EVENT_TYPE_LABELS,
  RESULT_LABELS,
  explainTwitchError,
  type ActivityRow,
} from '@twitch-hi/shared';
import { errorMessage } from '@/lib/api';
import { downloadFromApi } from '@/lib/download';
import { useHistory } from '@/lib/queries';
import { cn, fmtDateTime, fmtDateTimeShort, resultTone } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Field, Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, EmptyState, PageLoader, SectionTitle, Spinner } from '@/components/ui/misc';
import { ResultBadge } from '@/components/status';

const PAGE_SIZE_OPTIONS = [25, 50, 100];
const ALL = '__all__';

function utcDay(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

const PRESETS: Array<{ label: string; get: () => { from: string; to: string } }> = [
  { label: 'Сегодня', get: () => ({ from: utcDay(0), to: utcDay(0) }) },
  { label: 'Последние 7 дней', get: () => ({ from: utcDay(-6), to: utcDay(0) }) },
  { label: 'Последние 30 дней', get: () => ({ from: utcDay(-29), to: utcDay(0) }) },
  { label: 'Всё время', get: () => ({ from: '', to: '' }) },
];

const RESULT_FILTERS = ['sent', 'simulated', 'queued', 'started', 'completed', 'ok', 'info', 'warning', 'skipped', 'cancelled', 'dropped', 'error', 'paused'];

export function HistoryPage() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [userInput, setUserInput] = useState('');
  const [user, setUser] = useState('');
  const [category, setCategory] = useState(ALL);
  const [result, setResult] = useState(ALL);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selected, setSelected] = useState<ActivityRow | null>(null);
  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null);

  // Debounce the user filter input.
  useEffect(() => {
    const t = window.setTimeout(() => {
      setUser(userInput.trim());
      setPage(1);
    }, 350);
    return () => window.clearTimeout(t);
  }, [userInput]);

  const params = useMemo(
    () => ({
      from: from || undefined,
      to: to || undefined,
      user: user || undefined,
      category: category === ALL ? undefined : category,
      result: result === ALL ? undefined : result,
      page,
      pageSize,
    }),
    [from, to, user, category, result, page, pageSize],
  );

  const query = useHistory(params);
  const data = query.data;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const hasFilters = !!(from || to || user || category !== ALL || result !== ALL);

  // If deletions/retention shrink the list below the current page, step back.
  useEffect(() => {
    if (data && data.rows.length === 0 && data.total > 0 && page > totalPages) setPage(totalPages);
  }, [data, page, totalPages]);

  const resetFilters = () => {
    setFrom('');
    setTo('');
    setUserInput('');
    setUser('');
    setCategory(ALL);
    setResult(ALL);
    setPage(1);
  };

  const applyPreset = (p: { from: string; to: string }) => {
    setFrom(p.from);
    setTo(p.to);
    setPage(1);
  };

  const exportUrl = (format: 'csv' | 'json') => {
    const sp = new URLSearchParams();
    if (from) sp.set('from', from);
    if (to) sp.set('to', to);
    if (user) sp.set('user', user);
    if (category !== ALL) sp.set('category', category);
    if (result !== ALL) sp.set('result', result);
    sp.set('format', format);
    return `/api/history/export?${sp.toString()}`;
  };

  const doExport = async (format: 'csv' | 'json') => {
    setExporting(format);
    try {
      const name = await downloadFromApi(exportUrl(format), `activity-log.${format}`);
      toast.success(`Файл ${name} скачан`, {
        description: hasFilters ? 'Экспортированы записи с учётом выбранных фильтров (до 10 000 строк).' : 'Экспортированы все записи (до 10 000 строк).',
      });
    } catch (err) {
      toast.error('Не удалось экспортировать историю', { description: errorMessage(err) });
    } finally {
      setExporting(null);
    }
  };

  const startRow = data && data.rows.length ? (data.page - 1) * data.pageSize + 1 : 0;
  const endRow = data ? Math.min(data.page * data.pageSize, data.total) : 0;

  return (
    <div className="space-y-6">
      <SectionTitle
        title="История"
        description="Журнал всех действий: входящие события чата, автоответы, запуски приветствия, подключение, ошибки и изменения настроек."
        action={
          <>
            <Button variant="ghost" size="sm" onClick={resetFilters} disabled={!hasFilters}>
              <RotateCcw className="size-3.5" /> Сбросить фильтры
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" size="sm" loading={exporting !== null}>
                  {exporting ? null : <Download className="size-4" />} Экспорт
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>
                  {hasFilters ? 'Экспорт с учётом фильтров' : 'Экспорт всей истории'}
                </DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => void doExport('csv')}>
                  <FileSpreadsheet /> Скачать CSV
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void doExport('json')}>
                  <FileJson /> Скачать JSON
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />

      <Card>
        <CardHeader className="gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <CalendarDays className="size-4 text-violet-300" />
            <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Период:</span>
            {PRESETS.map((p) => {
              const v = p.get();
              const active = from === v.from && to === v.to;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyPreset(v)}
                  className={cn(
                    'rounded-full border px-2.5 py-1 text-xs transition-colors',
                    active
                      ? 'border-violet-400/50 bg-violet-500/15 text-violet-100'
                      : 'border-border bg-white/[0.03] text-muted-foreground hover:border-violet-400/30 hover:text-foreground',
                  )}
                >
                  {p.label}
                </button>
              );
            })}
            <span className="text-xs text-muted-foreground/70">· границы дат — по UTC</span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-[150px_150px_minmax(160px,1fr)_minmax(150px,0.8fr)_minmax(150px,0.8fr)_120px]">
            <Field label="С даты">
              <Input
                type="date"
                value={from}
                max={to || undefined}
                onChange={(e) => {
                  setFrom(e.target.value);
                  setPage(1);
                }}
                aria-label="Начальная дата"
              />
            </Field>
            <Field label="По дату">
              <Input
                type="date"
                value={to}
                min={from || undefined}
                onChange={(e) => {
                  setTo(e.target.value);
                  setPage(1);
                }}
                aria-label="Конечная дата"
              />
            </Field>
            <Field label="Пользователь">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={userInput}
                  onChange={(e) => setUserInput(e.target.value)}
                  placeholder="Ник (часть логина)"
                  className="pl-9 pr-8"
                  aria-label="Фильтр по пользователю"
                  maxLength={50}
                />
                {userInput ? (
                  <button
                    type="button"
                    onClick={() => setUserInput('')}
                    className="absolute right-2 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                    aria-label="Очистить пользователя"
                  >
                    <X className="size-3.5" />
                  </button>
                ) : null}
              </div>
            </Field>
            <Field label="Категория">
              <Select
                value={category}
                onValueChange={(v) => {
                  setCategory(v);
                  setPage(1);
                }}
              >
                <SelectTrigger aria-label="Категория">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Все категории</SelectItem>
                  {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
                    <SelectItem key={key} value={key}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Результат">
              <Select
                value={result}
                onValueChange={(v) => {
                  setResult(v);
                  setPage(1);
                }}
              >
                <SelectTrigger aria-label="Результат">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Любой результат</SelectItem>
                  {RESULT_FILTERS.map((key) => (
                    <SelectItem key={key} value={key}>
                      {RESULT_LABELS[key] ?? key}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="На странице">
              <Select
                value={String(pageSize)}
                onValueChange={(v) => {
                  setPageSize(Number(v));
                  setPage(1);
                }}
              >
                <SelectTrigger aria-label="Записей на странице">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAGE_SIZE_OPTIONS.map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
        </CardHeader>

        <CardContent>
          {query.isLoading && !data ? (
            <PageLoader label="Загрузка истории…" />
          ) : query.isError && !data ? (
            <Alert tone="error" title="Не удалось загрузить историю">
              {errorMessage(query.error)}{' '}
              <button className="underline" onClick={() => void query.refetch()}>
                Повторить
              </button>
            </Alert>
          ) : !data || data.rows.length === 0 ? (
            <EmptyState
              icon={<HistoryIcon className="size-5" />}
              title={hasFilters ? 'По выбранным фильтрам записей нет' : 'Журнал пока пуст'}
              description={
                hasFilters
                  ? 'Попробуйте расширить период или сбросить фильтры.'
                  : 'Записи появятся, когда придут события чата и стрима, выполнятся автоответы или изменится подключение.'
              }
              action={
                hasFilters ? (
                  <Button variant="secondary" size="sm" onClick={resetFilters}>
                    <RotateCcw className="size-3.5" /> Сбросить фильтры
                  </Button>
                ) : null
              }
            />
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  Найдено записей: <span className="tabular-nums text-foreground/90">{data.total}</span>
                  {hasFilters ? ' (с учётом фильтров)' : ''}
                  {query.isFetching ? (
                    <span className="ml-2 inline-flex items-center gap-1.5 align-middle text-violet-300">
                      <Spinner className="size-3" /> обновление…
                    </span>
                  ) : null}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Info className="size-3.5" /> Нажмите на строку, чтобы открыть подробности
                </span>
              </div>

              <div className={cn('overflow-x-auto rounded-xl border border-border/70 transition-opacity', query.isFetching && 'opacity-80')}>
                <table className="w-full min-w-[900px] text-left text-[13px]">
                  <thead className="bg-black/25 text-xs text-muted-foreground">
                    <tr>
                      <th className="whitespace-nowrap px-3 py-2.5 font-medium">Время</th>
                      <th className="px-3 py-2.5 font-medium">Событие</th>
                      <th className="px-3 py-2.5 font-medium">Категория</th>
                      <th className="px-3 py-2.5 font-medium">Результат</th>
                      <th className="px-3 py-2.5 font-medium">Пользователь</th>
                      <th className="px-3 py-2.5 font-medium">Сообщение</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {data.rows.map((row) => (
                      <tr
                        key={row.id}
                        className="cursor-pointer transition-colors hover:bg-white/[0.025]"
                        onClick={() => setSelected(row)}
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelected(row);
                          }
                        }}
                      >
                        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">
                          <div>{fmtDateTimeShort(row.occurredAt)}</div>
                          <div className="text-[11px] text-muted-foreground">{fmtDateTime(row.occurredAt).split(', ')[1] ?? ''}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="font-medium text-foreground/90">{EVENT_TYPE_LABELS[row.eventType] ?? row.eventType}</span>
                          <div className="text-[11px] text-muted-foreground">
                            <span className="mono">{row.eventType}</span>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{CATEGORY_LABELS[row.category] ?? row.category}</td>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          <ResultBadge result={row.result} />
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">
                          {row.userLogin ? <span className="text-foreground/85">@{row.userLogin}</span> : '—'}
                        </td>
                        <td className="max-w-[340px] px-3 py-2.5">
                          <div className="line-clamp-2 text-muted-foreground" title={row.message ?? undefined}>
                            {row.message ?? '—'}
                          </div>
                          {row.code ? (
                            <div className="mt-0.5 truncate text-[11px] text-red-300/90" title={explainTwitchError(row.code, row.reason)}>
                              {row.code}: {explainTwitchError(row.code, row.reason)}
                            </div>
                          ) : row.reason ? (
                            <div className="mt-0.5 truncate text-[11px] text-muted-foreground/80" title={row.reason}>
                              {row.reason}
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mt-3 flex flex-col gap-2 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
                <span>
                  Показано {startRow}–{endRow} из {data.total}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button variant="outline" size="icon-sm" onClick={() => setPage(1)} disabled={page <= 1} aria-label="Первая страница" title="В начало">
                    <ChevronLeft className="size-4" />
                    <ChevronLeft className="-ml-2 size-4" />
                  </Button>
                  <Button variant="outline" size="icon-sm" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1} aria-label="Предыдущая страница">
                    <ChevronLeft className="size-4" />
                  </Button>
                  <span className="min-w-[92px] text-center tabular-nums text-foreground/85">
                    {data.page} / {totalPages}
                  </span>
                  <Button variant="outline" size="icon-sm" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page >= totalPages} aria-label="Следующая страница">
                    <ChevronRight className="size-4" />
                  </Button>
                  <Button variant="outline" size="icon-sm" onClick={() => setPage(totalPages)} disabled={page >= totalPages} aria-label="Последняя страница" title="В конец">
                    <ChevronRight className="size-4" />
                    <ChevronRight className="-ml-2 size-4" />
                  </Button>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <p className="text-xs leading-relaxed text-muted-foreground">
        История хранится ограниченное время согласно настройке «Срок хранения истории» (по умолчанию 30 дней) и очищается автоматически. Экспорт
        содержит до 10 000 последних записей, подходящих под фильтры.
      </p>

      <ActivityDetailsDialog row={selected} onOpenChange={(open) => (!open ? setSelected(null) : undefined)} />
    </div>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[150px_minmax(0,1fr)] gap-3 py-2 text-[13px]">
      <div className="text-muted-foreground">{label}</div>
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

function ActivityDetailsDialog({ row, onOpenChange }: { row: ActivityRow | null; onOpenChange: (open: boolean) => void }) {
  const tone = row ? resultTone(row.result) : 'gray';
  return (
    <Dialog open={!!row} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        title={row ? (EVENT_TYPE_LABELS[row.eventType] ?? row.eventType) : 'Запись журнала'}
        description={row ? fmtDateTime(row.occurredAt) : undefined}
      >
        {row ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <ResultBadge result={row.result} />
              <Badge tone={tone === 'gray' ? 'neutral' : tone}>{RESULT_LABELS[row.result] ?? row.result}</Badge>
              <Badge tone="neutral">{CATEGORY_LABELS[row.category] ?? row.category}</Badge>
              {row.userLogin ? <Badge tone="violet">@{row.userLogin}</Badge> : null}
            </div>

            {row.message ? (
              <div className="rounded-xl border border-border/70 bg-black/20 p-4 text-sm leading-relaxed">{row.message}</div>
            ) : null}

            {row.code ? (
              <Alert tone={row.result === 'error' || row.result === 'dropped' ? 'error' : 'warning'} title={`Код: ${row.code}`}>
                {explainTwitchError(row.code, row.reason)}
              </Alert>
            ) : null}

            <div className="divide-y divide-border/60 rounded-xl border border-border/70 px-4">
              <DetailRow label="Время (локальное)">
                <span className="tabular-nums">{fmtDateTime(row.occurredAt)}</span>
              </DetailRow>
              <DetailRow label="Время (UTC)">
                <span className="mono text-xs">{row.occurredAt}</span>
              </DetailRow>
              <DetailRow label="Тип события">
                <span className="mono text-xs">{row.eventType}</span>
              </DetailRow>
              <DetailRow label="Пользователь">
                {row.userLogin ? (
                  <span>
                    @{row.userLogin}
                    {row.userId ? <span className="ml-2 text-xs text-muted-foreground">id {row.userId}</span> : null}
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </DetailRow>
              {row.reason ? (
                <DetailRow label="Причина / пояснение">
                  <span className="whitespace-pre-wrap">{row.reason}</span>
                </DetailRow>
              ) : null}
              {row.runId ? (
                <DetailRow label="Запуск приветствия">
                  <Link to="/greeting" className="text-violet-300 underline-offset-2 hover:underline">
                    Открыть запуск <span className="mono text-xs">{row.runId.slice(0, 8)}…</span>
                  </Link>
                </DetailRow>
              ) : null}
              {row.outboxId ? (
                <DetailRow label="Задание отправки">
                  <span className="mono text-xs">{row.outboxId}</span>
                </DetailRow>
              ) : null}
              <DetailRow label="ID записи">
                <span className="mono text-xs">{row.id}</span>
              </DetailRow>
            </div>

            {row.details && Object.keys(row.details).length ? (
              <div>
                <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">Дополнительные данные</div>
                <pre className="mono max-h-64 overflow-auto rounded-xl border border-border/70 bg-black/30 p-3 text-[12px] leading-relaxed text-foreground/85">
                  {JSON.stringify(row.details, null, 2)}
                </pre>
              </div>
            ) : null}

            <DialogFooter>
              <Button size="sm" onClick={() => onOpenChange(false)}>
                Закрыть
              </Button>
            </DialogFooter>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

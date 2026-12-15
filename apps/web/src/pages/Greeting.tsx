import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Download,
  FileJson,
  FileSpreadsheet,
  History as HistoryIcon,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  DEFAULTS,
  REASON_LABELS,
  explainTwitchError,
  renderTemplate,
  type AccountSettings,
  type GreetingData,
  type GreetingTarget,
} from '@twitch-hi/shared';
import { api, errorMessage } from '@/lib/api';
import { downloadFromApi } from '@/lib/download';
import { qk, useDashboard, useGreeting, useRunDetails, useSettings } from '@/lib/queries';
import { cn, fmtDateTime, fmtDateTimeShort, fmtRelative, pluralRu } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Checkbox, Field, Input, Switch, Textarea } from '@/components/ui/input';
import { Alert, EmptyState, PageLoader, SectionTitle, Spinner, Tooltip } from '@/components/ui/misc';
import { ItemStatusBadge, RunStatusBadge } from '@/components/status';
import { BulkAddDialog, TargetDialog } from '@/components/greeting/TargetDialogs';
import { ImportDialog } from '@/components/greeting/ImportDialog';
import { TestRunDialog } from '@/components/greeting/TestRunDialog';
import { RunDetailsDialog } from '@/components/greeting/RunDetailsDialog';

const PAGE_SIZE = 25;

function LastResultCell({ target }: { target: GreetingTarget }) {
  const li = target.lastItem;
  if (!li) return <span className="text-xs text-muted-foreground/60">ещё не приветствовался</span>;
  return (
    <div className="space-y-0.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <ItemStatusBadge status={li.status} />
        {li.runMode === 'dry_run' ? <Badge tone="violet">Dry Run</Badge> : null}
      </div>
      {li.status === 'error' ? (
        <Tooltip content={explainTwitchError(li.errorCode, li.errorReason)}>
          <div className="max-w-[190px] cursor-help truncate text-xs text-red-300">{explainTwitchError(li.errorCode, li.errorReason)}</div>
        </Tooltip>
      ) : li.status === 'skipped' ? (
        <div className="text-xs text-muted-foreground">пропущено</div>
      ) : null}
      {li.finishedAt ? (
        <div className="text-[11px] text-muted-foreground" title={fmtDateTime(li.finishedAt)}>
          {fmtRelative(li.finishedAt)} · {REASON_LABELS[li.runReason] ?? li.runReason}
        </div>
      ) : null}
    </div>
  );
}

export function GreetingPage() {
  const greetingQ = useGreeting();
  const settingsQ = useSettings();
  const dashboardQ = useDashboard();
  const queryClient = useQueryClient();

  // ------------------------------------------------------------ settings draft
  const [enabled, setEnabled] = useState(false);
  const [defaultMessage, setDefaultMessage] = useState('hi');
  const [defaultDelay, setDefaultDelay] = useState('5');
  const [settingsErrors, setSettingsErrors] = useState<Record<string, string>>({});
  const [draftProfile, setDraftProfile] = useState<string | null>(null);

  const data = greetingQ.data;
  useEffect(() => {
    if (data && draftProfile !== data.profile.id) {
      setDraftProfile(data.profile.id);
      setEnabled(data.settings.enabled);
      setDefaultMessage(data.settings.defaultMessage);
      setDefaultDelay(String(data.settings.defaultDelaySeconds));
      setSettingsErrors({});
    }
  }, [data, draftProfile]);

  const settingsDirty =
    !!data && (enabled !== data.settings.enabled || defaultMessage.trim() !== data.settings.defaultMessage || Number(defaultDelay) !== data.settings.defaultDelaySeconds);

  const saveSettings = useMutation({
    mutationFn: (body: { enabled: boolean; defaultMessage: string; defaultDelaySeconds: number }) =>
      api<GreetingData>('/api/greeting/settings', { method: 'PUT', body }),
    onSuccess: (res) => {
      queryClient.setQueryData(qk.greeting, res);
      setEnabled(res.settings.enabled);
      setDefaultMessage(res.settings.defaultMessage);
      setDefaultDelay(String(res.settings.defaultDelaySeconds));
      setSettingsErrors({});
      toast.success('Настройки приветствия сохранены');
      void queryClient.invalidateQueries({ queryKey: qk.dashboard });
    },
    onError: (err) => toast.error('Не удалось сохранить настройки', { description: errorMessage(err) }),
  });

  const submitSettings = () => {
    const errs: Record<string, string> = {};
    const msg = defaultMessage.trim();
    if (!msg) errs.defaultMessage = 'Укажите сообщение по умолчанию.';
    if (msg.length > 500) errs.defaultMessage = 'Не более 500 символов.';
    const delay = Number(defaultDelay);
    if (defaultDelay.trim() === '' || !Number.isInteger(delay) || delay < 0 || delay > 3600) errs.defaultDelay = 'Целое число от 0 до 3600 секунд.';
    setSettingsErrors(errs);
    if (Object.keys(errs).length) return;
    saveSettings.mutate({ enabled, defaultMessage: msg, defaultDelaySeconds: delay });
  };

  const resetSettings = () => {
    if (!data) return;
    setEnabled(data.settings.enabled);
    setDefaultMessage(data.settings.defaultMessage);
    setDefaultDelay(String(data.settings.defaultDelaySeconds));
    setSettingsErrors({});
  };

  // ------------------------------------------------------------ targets UI state
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [targetDialog, setTargetDialog] = useState<{ open: boolean; target: GreetingTarget | null }>({ open: false, target: null });
  const [bulkOpen, setBulkOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<GreetingTarget | null>(null);
  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null);
  const [cancelRunId, setCancelRunId] = useState<string | null>(null);

  const targets = useMemo(() => data?.targets ?? [], [data?.targets]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase().replace(/^@/, '');
    if (!q) return targets;
    return targets.filter((t) => t.login.includes(q) || (t.displayName ?? '').toLowerCase().includes(q));
  }, [targets, search]);

  useEffect(() => {
    setPage(1);
  }, [search]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const enabledCount = targets.filter((t) => t.enabled).length;

  useEffect(() => {
    // Drop selections that no longer exist (e.g. after delete or import replace).
    setSelected((prev) => {
      if (!prev.size) return prev;
      const existing = new Set(targets.map((t) => t.id));
      const next = new Set(Array.from(prev).filter((id) => existing.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [targets]);

  const pageAllSelected = pageRows.length > 0 && pageRows.every((t) => selected.has(t.id));
  const toggleSelectAllPage = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (pageAllSelected) for (const t of pageRows) next.delete(t.id);
      else for (const t of pageRows) next.add(t.id);
      return next;
    });
  };
  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const refreshGreeting = () => {
    void queryClient.invalidateQueries({ queryKey: qk.greeting });
    void queryClient.invalidateQueries({ queryKey: qk.dashboard });
  };

  // ------------------------------------------------------------ target mutations
  const toggleTarget = useMutation({
    mutationFn: (v: { id: string; enabled: boolean }) => api(`/api/greeting/targets/${v.id}`, { method: 'PATCH', body: { enabled: v.enabled } }),
    onSuccess: () => refreshGreeting(),
    onError: (err) => {
      toast.error('Не удалось изменить получателя', { description: errorMessage(err) });
      refreshGreeting();
    },
  });

  const bulkEnable = useMutation({
    mutationFn: (v: { ids: string[]; enabled: boolean }) => api<{ updated: number }>('/api/greeting/targets/bulk', { method: 'PATCH', body: v }),
    onSuccess: (res, v) => {
      toast.success(v.enabled ? `Включено получателей: ${res.updated}` : `Выключено получателей: ${res.updated}`);
      setSelected(new Set());
      refreshGreeting();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const removeTarget = useMutation({
    mutationFn: (id: string) => api(`/api/greeting/targets/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Получатель удалён');
      setDeleteTarget(null);
      refreshGreeting();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const bulkRemove = useMutation({
    mutationFn: (ids: string[]) => api<{ deleted: number }>('/api/greeting/targets/bulk-delete', { method: 'POST', body: { ids } }),
    onSuccess: (res) => {
      toast.success(`Удалено получателей: ${res.deleted}`);
      setSelected(new Set());
      setBulkDeleteOpen(false);
      refreshGreeting();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const cancelRun = useMutation({
    mutationFn: (id: string) => api(`/api/greeting/runs/${id}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Запуск отменён');
      setCancelRunId(null);
      refreshGreeting();
      void queryClient.invalidateQueries({ queryKey: ['run'] });
    },
    onError: (err) => {
      toast.error(errorMessage(err));
      setCancelRunId(null);
    },
  });

  const exportTargets = async (format: 'csv' | 'json') => {
    setExporting(format);
    try {
      const name = await downloadFromApi(`/api/greeting/targets/export?format=${format}`, `greeting-targets.${format}`);
      toast.success(`Файл ${name} скачан`);
    } catch (err) {
      toast.error('Не удалось экспортировать', { description: errorMessage(err) });
    } finally {
      setExporting(null);
    }
  };

  const runDetails = useRunDetails(runId, !!runId);

  if (greetingQ.isLoading && !data) return <PageLoader label="Загрузка приветствия…" />;
  if (greetingQ.isError && !data) {
    return (
      <Alert tone="error" title="Не удалось загрузить настройки приветствия">
        {errorMessage(greetingQ.error)}{' '}
        <button className="underline" onClick={() => void greetingQ.refetch()}>
          Повторить
        </button>
      </Alert>
    );
  }
  if (!data) return null;

  const accountSettings: AccountSettings | undefined = settingsQ.data?.settings;
  const automation = dashboardQ.data?.automation;
  const connection = dashboardQ.data?.connection ?? settingsQ.data?.connection;
  const greetingOn = data.settings.enabled;
  const empty = targets.length === 0;

  return (
    <div className="space-y-6">
      <SectionTitle
        title="Приветствие при старте"
        description={`Автоматическая рассылка приветствий, когда начинается стрим. Активный профиль: «${data.profile.name}».`}
        action={
          <>
            <Button variant="secondary" size="sm" onClick={() => setTestOpen(true)} disabled={!enabledCount}>
              <Play className="size-3.5" /> Тестовый запуск
            </Button>
            <Button size="sm" onClick={() => setTargetDialog({ open: true, target: null })}>
              <UserPlus className="size-4" /> Добавить получателя
            </Button>
          </>
        }
      />

      {connection && !connection.ready ? (
        <Alert tone="warning" title="Реальная отправка пока недоступна">
          {connection.issues[0] ?? 'Подключите канал и дождитесь активных подписок EventSub.'}
          {dashboardQ.data?.automation.dryRun ? ' Сейчас включён Dry Run — запуски будут симулироваться.' : ''}{' '}
          <Link to="/settings" className="underline">
            Настройки подключения
          </Link>
        </Alert>
      ) : null}

      {/* Settings + how it works */}
      <div className="grid gap-4 xl:grid-cols-[1.15fr_0.85fr]">
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2">
                <Sparkles className="size-4 text-violet-300" /> Автоприветствие при старте стрима
              </CardTitle>
              <CardDescription>
                {enabled
                  ? 'Включено: при начале нового стрима получатели приветствуются автоматически — ровно один запуск на стрим.'
                  : 'Выключено: автоматические запуски не создаются. При начале стрима в истории появится запись о пропуске.'}
              </CardDescription>
            </div>
            <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Включить приветствие при старте" />
          </CardHeader>
          <CardContent className="space-y-4">
            <Field
              label="Сообщение по умолчанию"
              error={settingsErrors.defaultMessage}
              hint={`${defaultMessage.trim().length}/500 символов. Используется для получателей без своего сообщения. Шаблон {name} подставляет отображаемое имя.`}
            >
              <Textarea value={defaultMessage} onChange={(e) => setDefaultMessage(e.target.value)} rows={2} maxLength={500} placeholder="hi, {name}!" aria-invalid={!!settingsErrors.defaultMessage} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-[200px_1fr] sm:items-start">
              <Field label="Задержка по умолчанию, сек" error={settingsErrors.defaultDelay} hint="Отсчёт от предыдущего сообщения (для первого — от старта запуска).">
                <Input type="number" min={0} max={3600} value={defaultDelay} onChange={(e) => setDefaultDelay(e.target.value)} aria-invalid={!!settingsErrors.defaultDelay} />
              </Field>
              <div className="rounded-xl border border-border/70 bg-black/20 px-4 py-3 text-[13px] leading-relaxed text-muted-foreground sm:mt-6">
                Предпросмотр: <span className="mono text-foreground/90">{renderTemplate(defaultMessage.trim() || 'hi', 'Зритель')}</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={submitSettings} loading={saveSettings.isPending} disabled={!settingsDirty}>
                <Save className="size-4" /> Сохранить настройки
              </Button>
              <Button size="sm" variant="ghost" onClick={resetSettings} disabled={!settingsDirty || saveSettings.isPending}>
                <RotateCcw className="size-3.5" /> Сбросить
              </Button>
              {settingsDirty ? <Badge tone="warning">Есть несохранённые изменения</Badge> : null}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Как работает автозапуск</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 text-[13px] leading-relaxed text-muted-foreground">
            <p>
              <span className="text-foreground/90">1.</span> Twitch присылает <span className="mono">stream.online</span> (или сверка Helix замечает, что стрим уже идёт). Создаётся стрим-сессия.
            </p>
            <p>
              <span className="text-foreground/90">2.</span> Для этой сессии выполняется <span className="text-foreground/90">ровно один</span> автоматический запуск. Повторные события и перезапуск сервера не создают второй запуск.
            </p>
            <p>
              <span className="text-foreground/90">3.</span> Если автоматизация выключена, включён Pause All, приветствие выключено или нет активных получателей — автозапуск не выполняется, а в истории фиксируется причина. Включение настроек посреди стрима не запускает рассылку задним числом.
            </p>
            <p>
              <span className="text-foreground/90">4.</span> Сообщения уходят по одному: следующее — после завершения предыдущего плюс задержка. Соблюдаются лимит {DEFAULTS.rateLimitPer30s} сообщений / 30 с (настраивается) и пауза {DEFAULTS.duplicateGuardSeconds} с между одинаковыми текстами.
            </p>
            <p>
              <span className="text-foreground/90">5.</span> Если стрим завершился, нажата Pause All, выключена автоматизация, включён Dry Run или канал переподключён — незавершённые сообщения пропускаются и не отправляются позже.
            </p>
            {automation?.dryRun ? (
              <Alert tone="info" title="Сейчас включён Dry Run">
                Автозапуск и ручные запуски будут симулироваться: расписание рассчитывается и сохраняется в историю, но в Twitch ничего не отправляется.
              </Alert>
            ) : null}
          </CardContent>
        </Card>
      </div>

      {/* Targets */}
      <Card>
        <CardHeader className="gap-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
            <div className="space-y-1">
              <CardTitle className="flex flex-wrap items-center gap-2">
                <Users className="size-4 text-violet-300" /> Получатели
                <Badge tone="neutral">{targets.length} всего</Badge>
                <Badge tone={enabledCount ? 'success' : 'muted'}>{enabledCount} активных</Badge>
              </CardTitle>
              <CardDescription>Порядок в таблице определяет очерёдность приветствия. Задержка считается от предыдущего сообщения.</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="default" size="sm" onClick={() => setTargetDialog({ open: true, target: null })}>
                <Plus className="size-4" /> Добавить
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setBulkOpen(true)}>
                <Users className="size-4" /> Массово
              </Button>
              <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
                <Upload className="size-4" /> Импорт
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" loading={exporting !== null}>
                    <Download className="size-4" /> Экспорт
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>Скачать список получателей</DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => void exportTargets('csv')}>
                    <FileSpreadsheet /> CSV (Excel)
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void exportTargets('json')}>
                    <FileJson /> JSON
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Поиск по нику или имени…" className="pl-9" aria-label="Поиск получателей" />
            </div>
            {selected.size > 0 ? (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-violet-400/25 bg-violet-500/[0.08] px-3 py-1.5">
                <span className="text-xs text-violet-100">Выбрано: {selected.size}</span>
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => bulkEnable.mutate({ ids: Array.from(selected), enabled: true })} disabled={bulkEnable.isPending}>
                  Включить
                </Button>
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => bulkEnable.mutate({ ids: Array.from(selected), enabled: false })} disabled={bulkEnable.isPending}>
                  Выключить
                </Button>
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-red-300 hover:text-red-200" onClick={() => setBulkDeleteOpen(true)}>
                  <Trash2 className="size-3.5" /> Удалить
                </Button>
                <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => setSelected(new Set())}>
                  снять выбор
                </button>
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">Максимум {DEFAULTS.maxTargets} получателей в профиле.</span>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {empty ? (
            <EmptyState
              icon={<Users className="size-5" />}
              title="Список получателей пуст"
              description="Добавьте зрителей, которых бот поприветствует при старте стрима. Можно добавить вручную, списком или импортировать CSV/JSON."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button size="sm" onClick={() => setTargetDialog({ open: true, target: null })}>
                    <Plus className="size-4" /> Добавить получателя
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setBulkOpen(true)}>
                    <Users className="size-4" /> Массово
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                    <Upload className="size-4" /> Импорт
                  </Button>
                </div>
              }
            />
          ) : filtered.length === 0 ? (
            <EmptyState icon={<Search className="size-5" />} title="Ничего не найдено" description={`По запросу «${search}» получателей нет.`} />
          ) : (
            <>
              <div className="overflow-x-auto rounded-xl border border-border/70">
                <table className="w-full min-w-[940px] text-left text-[13px]">
                  <thead className="bg-black/25 text-xs text-muted-foreground">
                    <tr>
                      <th className="w-10 px-3 py-2.5">
                        <Checkbox checked={pageAllSelected ? true : pageRows.some((t) => selected.has(t.id)) ? 'indeterminate' : false} onCheckedChange={toggleSelectAllPage} aria-label="Выбрать всех на странице" />
                      </th>
                      <th className="px-3 py-2.5 font-medium">#</th>
                      <th className="px-3 py-2.5 font-medium">Пользователь</th>
                      <th className="px-3 py-2.5 font-medium">Сообщение</th>
                      <th className="px-3 py-2.5 text-right font-medium">Задержка</th>
                      <th className="px-3 py-2.5 font-medium">Активен</th>
                      <th className="px-3 py-2.5 font-medium">Последний результат</th>
                      <th className="px-3 py-2.5 text-right font-medium">Действия</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {pageRows.map((t, idx) => {
                      const order = sortedIndex(t);
                      const delay = t.delaySeconds ?? data.settings.defaultDelaySeconds;
                      const msg = t.message ?? data.settings.defaultMessage;
                      return (
                        <tr key={t.id} className={cn('transition-colors hover:bg-white/[0.02]', !t.enabled && 'opacity-70', selected.has(t.id) && 'bg-violet-500/[0.06]')}>
                          <td className="px-3 py-2.5">
                            <Checkbox checked={selected.has(t.id)} onCheckedChange={() => toggleSelect(t.id)} aria-label={`Выбрать ${t.login}`} />
                          </td>
                          <td className="px-3 py-2.5 tabular-nums text-muted-foreground">{(safePage - 1) * PAGE_SIZE + idx + 1}</td>
                          <td className="px-3 py-2.5">
                            <div className="font-medium">{t.displayName || t.login}</div>
                            <div className="text-xs text-muted-foreground">
                              @{t.login} <span className="opacity-60">· порядок {t.sortOrder}</span>
                            </div>
                          </td>
                          <td className="max-w-[260px] px-3 py-2.5">
                            <div className="truncate font-mono text-xs text-foreground/90" title={t.message ?? `по умолчанию: ${data.settings.defaultMessage}`}>
                              {t.message ? t.message : <span className="font-sans text-muted-foreground">по умолчанию: «{data.settings.defaultMessage}»</span>}
                            </div>
                            <div className="truncate text-[11px] text-muted-foreground/80" title={msg}>
                              → {renderTemplate(msg, t.displayName || t.login)}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right">
                            {t.delaySeconds === null ? (
                              <span className="text-xs text-muted-foreground">по умолч. ({delay} с)</span>
                            ) : (
                              <span className="tabular-nums">{delay} с</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <Switch
                              checked={t.enabled}
                              disabled={toggleTarget.isPending && toggleTarget.variables?.id === t.id}
                              onCheckedChange={(v) => {
                                toggleTarget.mutate({ id: t.id, enabled: v });
                              }}
                              aria-label={`${t.enabled ? 'Выключить' : 'Включить'} ${t.login}`}
                            />
                          </td>
                          <td className="px-3 py-2.5">
                            <LastResultCell target={t} />
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon-sm" aria-label={`Действия для ${t.login}`}>
                                  <MoreHorizontal className="size-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onSelect={() => setTargetDialog({ open: true, target: t })}>
                                  <Pencil /> Изменить
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem className="text-red-300 data-[highlighted]:bg-red-500/10" onSelect={() => setDeleteTarget(t)}>
                                  <Trash2 /> Удалить
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                            <span className="sr-only">{order}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 flex flex-col gap-2 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
                <span>
                  Показано {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)} из {filtered.length}
                  {search.trim() !== search ? '' : search ? ` (отфильтровано из ${targets.length})` : ''}
                </span>
                {totalPages > 1 ? (
                  <div className="flex items-center gap-1.5">
                    <Button variant="outline" size="icon-sm" onClick={() => setPage((p) => Math.max(1, Math.min(p, totalPages) - 1))} disabled={safePage <= 1} aria-label="Предыдущая страница">
                      <ChevronLeft className="size-4" />
                    </Button>
                    <span className="min-w-[86px] text-center tabular-nums text-foreground/85">
                      {safePage} / {totalPages}
                    </span>
                    <Button variant="outline" size="icon-sm" onClick={() => setPage((p) => Math.min(totalPages, Math.max(1, p) + 1))} disabled={safePage >= totalPages} aria-label="Следующая страница">
                      <ChevronRight className="size-4" />
                    </Button>
                  </div>
                ) : null}
              </div>
            </>
          )}
        </CardContent>
        <CardFooter className="justify-between text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="size-3.5 text-amber-300" /> Изменения в списке применяются к будущим запускам; уже идущий запуск использует сохранённый снимок получателей.
          </span>
        </CardFooter>
      </Card>

      {/* Runs */}
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2">
              <HistoryIcon className="size-4 text-violet-300" /> Запуски приветствия
            </CardTitle>
            <CardDescription>Последние 15 запусков (автоматические и ручные) для активного профиля. Нажмите на строку, чтобы открыть детали.</CardDescription>
          </div>
          <Button variant="secondary" size="sm" onClick={() => setTestOpen(true)} disabled={!enabledCount}>
            <Play className="size-3.5" /> Тестовый запуск
          </Button>
        </CardHeader>
        <CardContent>
          {data.runs.length === 0 ? (
            <EmptyState icon={<Sparkles className="size-5" />} title="Запусков ещё не было" description="Запустите тестовый запуск в Dry Run, чтобы увидеть расписание, или начните стрим — приветствие запустится автоматически." />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border/70">
              <table className="w-full min-w-[820px] text-left text-[13px]">
                <thead className="bg-black/25 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5 font-medium">Создан</th>
                    <th className="px-3 py-2.5 font-medium">Тип и причина</th>
                    <th className="px-3 py-2.5 font-medium">Статус</th>
                    <th className="px-3 py-2.5 font-medium">Итог</th>
                    <th className="px-3 py-2.5 text-right font-medium">Действия</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {data.runs.map((run) => {
                    const c = run.counts;
                    const done = run.status !== 'running';
                    return (
                      <tr key={run.id} className="cursor-pointer transition-colors hover:bg-white/[0.025]" onClick={() => setRunId(run.id)}>
                        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">
                          <div>{fmtDateTimeShort(run.createdAt)}</div>
                          <div className="text-[11px] text-muted-foreground">{run.completedAt ? `завершён ${fmtDateTimeShort(run.completedAt)}` : run.status === 'running' ? 'выполняется…' : '—'}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={run.isAuto ? 'info' : 'neutral'}>{run.isAuto ? 'Авто' : 'Ручной'}</Badge>
                            <span className="text-foreground/85">{REASON_LABELS[run.reason] ?? run.reason}</span>
                          </div>
                          {run.profileName ? <div className="mt-0.5 text-[11px] text-muted-foreground">профиль «{run.profileName}»</div> : null}
                        </td>
                        <td className="px-3 py-2.5">
                          <RunStatusBadge status={run.status} note={run.note} mode={run.mode} />
                        </td>
                        <td className="px-3 py-2.5">
                          {run.status === 'running' ? (
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              <Spinner className="size-3.5" />
                              <span>
                                {c.sent + c.error + c.skipped}/{c.total} · осталось {c.pending + c.sending}
                              </span>
                            </div>
                          ) : run.mode === 'dry_run' ? (
                            <span className="text-xs text-muted-foreground">
                              симулировано <span className="tabular-nums text-foreground/90">{c.simulated}</span> из {c.total}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              отправлено <span className="tabular-nums text-emerald-300">{c.sent}</span> из {c.total}
                              {c.error ? <> · ошибок <span className="tabular-nums text-red-300">{c.error}</span></> : null}
                              {c.skipped ? <> · пропущено <span className="tabular-nums">{c.skipped}</span></> : null}
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                          <Button variant="ghost" size="sm" onClick={() => setRunId(run.id)}>
                            Детали
                          </Button>
                          {run.status === 'running' && !done ? (
                            <Button variant="ghost" size="sm" className="text-red-300 hover:text-red-200" onClick={() => setCancelRunId(run.id)}>
                              Отменить
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dialogs */}
      <TargetDialog
        open={targetDialog.open}
        onOpenChange={(open) => setTargetDialog((prev) => ({ ...prev, open }))}
        target={targetDialog.target}
        defaultDelaySeconds={data.settings.defaultDelaySeconds}
        defaultMessage={data.settings.defaultMessage}
        onSaved={refreshGreeting}
      />
      <BulkAddDialog
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        defaultMessage={data.settings.defaultMessage}
        defaultDelaySeconds={data.settings.defaultDelaySeconds}
        onDone={refreshGreeting}
      />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} onDone={refreshGreeting} />
      <TestRunDialog
        open={testOpen}
        onOpenChange={setTestOpen}
        greeting={data}
        settings={accountSettings}
        connection={connection}
        automation={{
          masterEnabled: automation?.masterEnabled ?? false,
          pausedAll: automation?.pausedAll ?? false,
          dryRun: automation?.dryRun ?? false,
        }}
        onCreated={(run) => {
          refreshGreeting();
          setRunId(run.id);
        }}
      />
      <RunDetailsDialog
        runId={runId}
        onOpenChange={(open) => {
          if (!open) setRunId(null);
        }}
        details={runDetails.data}
        loading={runDetails.isLoading}
        error={runDetails.error}
        onCancel={(id) => cancelRun.mutate(id)}
        canceling={cancelRun.isPending}
      />
      <ConfirmDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        title={`Удалить выбранных получателей (${selected.size})?`}
        description="Пользователи исчезнут из списка приветствия. История запусков сохранится. Действие нельзя отменить."
        confirmLabel="Удалить"
        variant="destructive"
        loading={bulkRemove.isPending}
        onConfirm={() => bulkRemove.mutate(Array.from(selected))}
      />
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={deleteTarget ? `Удалить @${deleteTarget.login}?` : 'Удалить получателя?'}
        description="Получатель будет удалён из списка приветствия активного профиля. История запусков сохранится."
        confirmLabel="Удалить"
        variant="destructive"
        loading={removeTarget.isPending}
        onConfirm={() => {
          if (deleteTarget) removeTarget.mutate(deleteTarget.id);
        }}
      />
      <ConfirmDialog
        open={!!cancelRunId}
        onOpenChange={(open) => {
          if (!open) setCancelRunId(null);
        }}
        title="Отменить запуск приветствия?"
        description="Ожидающие получатели будут пропущены, а ещё не отправленные сообщения — отменены. Уже отправленные сообщения останутся в чате."
        confirmLabel="Отменить запуск"
        cancelLabel="Продолжить"
        variant="destructive"
        loading={cancelRun.isPending}
        onConfirm={() => {
          if (cancelRunId) cancelRun.mutate(cancelRunId);
        }}
      />
    </div>
  );

  function sortedIndex(t: GreetingTarget): number {
    return targets.findIndex((x) => x.id === t.id);
  }
}

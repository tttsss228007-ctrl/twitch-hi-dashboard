import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation, useOutlet } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { toast } from 'sonner';
import {
  Bell,
  ChevronDown,
  History as HistoryIcon,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquareText,
  Pause,
  Play,
  Settings as SettingsIcon,
  Sparkles,
  UserRound,
  X,
  Zap,
  ZapOff,
} from 'lucide-react';
import type { AccountSettings, DashboardResponse } from '@twitch-hi/shared';
import { useAuth } from '@/lib/auth';
import { api, errorMessage } from '@/lib/api';
import { applySettingsToCaches, qk, useDashboard } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { ConfirmDialog } from './ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu';
import { Tooltip } from './ui/misc';
import { AutomationStateBadge, StatusPill, connectionSummary } from './status';

const NAV = [
  { to: '/', label: 'Обзор', icon: LayoutDashboard, end: true },
  { to: '/auto-replies', label: 'Автоответы', icon: MessageSquareText },
  { to: '/greeting', label: 'Приветствие при старте', icon: Sparkles },
  { to: '/history', label: 'История', icon: HistoryIcon },
  { to: '/settings', label: 'Настройки', icon: SettingsIcon },
];

function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav className="flex flex-col gap-1" aria-label="Основная навигация">
      {NAV.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                'group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring/70',
                isActive
                  ? 'bg-gradient-to-r from-violet-500/25 to-violet-500/5 text-violet-50 shadow-[inset_0_0_0_1px_rgba(167,139,250,0.22)]'
                  : 'text-muted-foreground hover:bg-white/[0.04] hover:text-foreground',
              )
            }
          >
            {({ isActive }) => (
              <>
                <span
                  className={cn(
                    'absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-violet-400 transition-opacity',
                    isActive ? 'opacity-100' : 'opacity-0',
                  )}
                />
                <Icon className={cn('size-[18px] shrink-0 transition-colors', isActive ? 'text-violet-300' : 'text-muted-foreground group-hover:text-foreground')} />
                <span className="truncate">{item.label}</span>
              </>
            )}
          </NavLink>
        );
      })}
    </nav>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-3 px-1">
      <div className="glow-violet flex size-10 items-center justify-center rounded-xl bg-gradient-to-br from-violet-400 to-violet-700 text-base font-extrabold tracking-tight text-white">
        hi
      </div>
      <div className="min-w-0 leading-tight">
        <div className="truncate text-sm font-semibold tracking-tight">
          <span className="text-gradient">Twitch Hi</span>
        </div>
        <div className="truncate text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Automation Dashboard</div>
      </div>
    </div>
  );
}

function SidebarFooter({ state }: { state: DashboardResponse['automation'] | undefined }) {
  return (
    <div className="space-y-3 rounded-xl border border-border/70 bg-black/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">Состояние</span>
        {state ? <AutomationStateBadge state={state.state} /> : <span className="text-xs text-muted-foreground">—</span>}
      </div>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-muted-foreground">Профиль</span>
        <span className="max-w-[130px] truncate font-medium" title={state?.activeProfile?.name}>
          {state?.activeProfile?.name ?? '—'}
        </span>
      </div>
      <div className="space-y-1 text-[11px] leading-relaxed text-muted-foreground">
        <div className="flex items-center gap-1.5">
          <span className={cn('size-1.5 rounded-full', state?.autoReplyEnabled ? 'bg-emerald-400' : 'bg-zinc-600')} />
          Автоответы {state?.autoReplyEnabled ? 'включены' : 'выключены'}
        </div>
        <div className="flex items-center gap-1.5">
          <span className={cn('size-1.5 rounded-full', state?.greetingEnabled ? 'bg-emerald-400' : 'bg-zinc-600')} />
          Приветствие {state?.greetingEnabled ? 'включено' : 'выключено'}
          {state ? <span className="text-muted-foreground/70">· {state.targetsEnabled} получ.</span> : null}
        </div>
      </div>
    </div>
  );
}

function Topbar({ onOpenMenu }: { onOpenMenu: () => void }) {
  const { me, logout, loginUrl } = useAuth();
  const dashboard = useDashboard();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<'master' | 'pause' | 'resume' | null>(null);
  const [confirmPause, setConfirmPause] = useState(false);
  const d = dashboard.data;
  const conn = d?.connection;
  const summary = conn ? connectionSummary(conn) : null;

  const mutateSettings = useCallback(
    async (kind: 'master' | 'pause' | 'resume', fn: () => Promise<{ settings: AccountSettings }>, okMessage: string) => {
      setBusy(kind);
      try {
        const res = await fn();
        applySettingsToCaches(queryClient, res.settings);
        toast.success(okMessage);
      } catch (err) {
        toast.error(errorMessage(err));
      } finally {
        setBusy(null);
      }
    },
    [queryClient],
  );

  if (!me) return null;

  return (
    <header className="sticky top-0 z-30 border-b border-border/60 bg-background/70 backdrop-blur-xl">
      <div className="flex h-16 items-center gap-2 px-3 sm:gap-3 sm:px-5 lg:px-8">
        <button
          type="button"
          onClick={onOpenMenu}
          className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground lg:hidden"
          aria-label="Открыть меню"
        >
          <Menu className="size-5" />
        </button>

        <div className="min-w-0 flex-1">
          {conn && summary ? (
            <Tooltip content={conn.ready ? (conn.issues[0] ?? 'Все проверки пройдены') : conn.issues.join(' ') || 'Подключение не готово'}>
              <span className="inline-flex cursor-default">
                <StatusPill tone={summary.tone} className="max-w-[46vw] sm:max-w-none">
                  <span className="truncate">{summary.label}</span>
                </StatusPill>
              </span>
            </Tooltip>
          ) : (
            <span className="text-xs text-muted-foreground">{dashboard.isError ? 'Нет связи с сервером' : 'Проверка подключения…'}</span>
          )}
        </div>

        {d ? (
          <div className="hidden items-center gap-2 md:flex">
            {d.automation.dryRun ? <AutomationStateBadge state="dry_run" /> : null}
            {d.automation.masterEnabled ? (
              <Button
                variant="outline"
                size="sm"
                loading={busy === 'master'}
                onClick={() => void mutateSettings('master', () => api('/api/automation/master', { method: 'POST', body: { enabled: false } }), 'Автоматизация выключена')}
                title="Выключить автоматизацию (новые действия не выполняются)"
              >
                <ZapOff className="size-3.5" />
                Выключить
              </Button>
            ) : (
              <Button
                variant="default"
                size="sm"
                loading={busy === 'master'}
                onClick={() => void mutateSettings('master', () => api('/api/automation/master', { method: 'POST', body: { enabled: true } }), 'Автоматизация включена')}
                title="Включить автоматизацию"
              >
                <Zap className="size-3.5" />
                Включить
              </Button>
            )}
            {d.automation.pausedAll ? (
              <Button
                variant="success"
                size="sm"
                loading={busy === 'resume'}
                onClick={() => void mutateSettings('resume', () => api('/api/automation/resume', { method: 'POST' }), 'Pause All снят')}
              >
                <Play className="size-3.5" />
                Снять паузу
              </Button>
            ) : (
              <Button variant="warning" size="sm" onClick={() => setConfirmPause(true)} disabled={busy !== null}>
                <Pause className="size-3.5" />
                Pause All
              </Button>
            )}
          </div>
        ) : null}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex items-center gap-2 rounded-full border border-border/70 bg-white/[0.03] py-1 pl-1 pr-2 text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/70"
              aria-label="Меню аккаунта"
            >
              {me.account.profileImageUrl ? (
                <img src={me.account.profileImageUrl} alt="" className="size-7 rounded-full object-cover" referrerPolicy="no-referrer" />
              ) : (
                <span className="flex size-7 items-center justify-center rounded-full bg-violet-500/30 text-violet-100">
                  <UserRound className="size-4" />
                </span>
              )}
              <span className="hidden max-w-[110px] truncate text-sm font-medium sm:inline">@{me.account.login}</span>
              <ChevronDown className="size-3.5 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuLabel>
              <div className="truncate text-sm font-medium text-foreground">{me.account.displayName}</div>
              <div className="truncate text-xs font-normal">@{me.account.login}</div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => document.getElementById('notifications-block')?.scrollIntoView({ behavior: 'smooth' })}>
              <Bell /> Уведомления и профиль
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <a href={loginUrl('/')}>
                <Zap /> Переподключить Twitch
              </a>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-red-300 data-[highlighted]:bg-red-500/10 data-[highlighted]:text-red-200"
              onSelect={() => {
                void logout().then(() => toast.success('Вы вышли из панели. Автоматизация продолжает работать на сервере.'));
              }}
            >
              <LogOut /> Выйти
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {d ? (
        <div className="flex items-center gap-2 overflow-x-auto border-t border-border/50 px-3 py-2 md:hidden">
          {d.automation.dryRun ? <AutomationStateBadge state="dry_run" /> : null}
          {d.automation.masterEnabled ? (
            <Button
              variant="outline"
              size="sm"
              loading={busy === 'master'}
              onClick={() => void mutateSettings('master', () => api('/api/automation/master', { method: 'POST', body: { enabled: false } }), 'Автоматизация выключена')}
            >
              <ZapOff className="size-3.5" /> Выключить
            </Button>
          ) : (
            <Button
              variant="default"
              size="sm"
              loading={busy === 'master'}
              onClick={() => void mutateSettings('master', () => api('/api/automation/master', { method: 'POST', body: { enabled: true } }), 'Автоматизация включена')}
            >
              <Zap className="size-3.5" /> Включить
            </Button>
          )}
          {d.automation.pausedAll ? (
            <Button
              variant="success"
              size="sm"
              loading={busy === 'resume'}
              onClick={() => void mutateSettings('resume', () => api('/api/automation/resume', { method: 'POST' }), 'Pause All снят')}
            >
              <Play className="size-3.5" /> Снять паузу
            </Button>
          ) : (
            <Button variant="warning" size="sm" onClick={() => setConfirmPause(true)} disabled={busy !== null}>
              <Pause className="size-3.5" /> Pause All
            </Button>
          )}
        </div>
      ) : null}
      <ConfirmDialog
        open={confirmPause}
        onOpenChange={setConfirmPause}
        title="Включить Pause All?"
        description="Автоматизация приостановится: новые автоответы и приветствия не запускаются, а ожидающие отправки сообщения отменяются и не будут возобновлены задним числом."
        confirmLabel="Включить Pause All"
        variant="warning"
        loading={busy === 'pause'}
        onConfirm={() => {
          void mutateSettings('pause', () => api('/api/automation/pause', { method: 'POST' }), 'Pause All включён: ожидающие отправки отменены').then(() => setConfirmPause(false));
        }}
      />
    </header>
  );
}

/** Opens a single SSE connection per tab and fans updates out to React Query + toasts. */
function useSseBridge() {
  const queryClient = useQueryClient();
  const pending = useRef(new Set<string>());
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const flush = () => {
      timer.current = null;
      const topics = new Set(pending.current);
      pending.current.clear();
      const inv = (key: readonly unknown[]) => void queryClient.invalidateQueries({ queryKey: key });
      if (topics.has('dashboard')) inv(qk.dashboard);
      if (topics.has('autoReply')) inv(qk.autoReply);
      if (topics.has('greeting')) inv(qk.greeting);
      if (topics.has('runs')) {
        inv(qk.greeting);
        inv(['run']);
        inv(qk.dashboard);
      }
      if (topics.has('history')) inv(['history']);
      if (topics.has('settings')) {
        inv(qk.settings);
        inv(qk.dashboard);
      }
      if (topics.has('connection')) {
        inv(qk.dashboard);
        inv(qk.settings);
      }
    };
    const schedule = (topics: string[]) => {
      for (const t of topics) pending.current.add(t);
      if (timer.current === null) timer.current = window.setTimeout(flush, 180);
    };

    const es = new EventSource('/api/events', { withCredentials: true });
    let wasError = false;
    es.addEventListener('update', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { topics?: string[] };
        if (Array.isArray(data.topics)) schedule(data.topics);
      } catch {
        /* ignore malformed event */
      }
    });
    es.addEventListener('notify', (ev) => {
      try {
        const n = JSON.parse((ev as MessageEvent).data) as { type?: string; title?: string; body?: string };
        const title = n.title ?? 'Уведомление';
        const body = n.body ?? '';
        if (n.type === 'error') toast.error(title, { description: body, duration: 8000 });
        else if (n.type === 'live') toast.info(title, { description: body, duration: 6000 });
        else toast.success(title, { description: body, duration: 5000 });
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try {
            const bn = new Notification(title, { body, tag: `thd-${n.type ?? 'info'}-${title}` });
            window.setTimeout(() => bn.close(), 8000);
          } catch {
            /* some browsers require a Service Worker; toast remains */
          }
        }
      } catch {
        /* ignore */
      }
    });
    es.onopen = () => {
      // After a reconnect we may have missed updates: refresh the main views.
      if (wasError) schedule(['dashboard', 'greeting', 'settings', 'runs', 'autoReply']);
      wasError = false;
    };
    es.onerror = () => {
      wasError = true;
    };
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      es.close();
    };
  }, [queryClient]);
}

function TitleSync() {
  const location = useLocation();
  useEffect(() => {
    const item = NAV.find((n) => (n.end ? location.pathname === n.to : location.pathname.startsWith(n.to)));
    document.title = item ? `${item.label} — Twitch Hi` : 'Twitch Hi — панель автоматизации';
  }, [location.pathname]);
  return null;
}

export function AppLayout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const outlet = useOutlet();
  const reduced = useReducedMotion();
  const dashboard = useDashboard();
  const { me } = useAuth();
  useSseBridge();

  useEffect(() => {
    setMobileOpen(false);
    window.scrollTo({ top: 0 });
  }, [location.pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  const state = dashboard.data?.automation;
  const userBlock = useMemo(
    () =>
      me ? (
        <div className="flex items-center gap-2.5 rounded-xl border border-border/70 bg-black/20 px-3 py-2">
          {me.account.profileImageUrl ? (
            <img src={me.account.profileImageUrl} alt="" className="size-8 rounded-full object-cover" referrerPolicy="no-referrer" />
          ) : (
            <span className="flex size-8 items-center justify-center rounded-full bg-violet-500/25 text-violet-200">
              <UserRound className="size-4" />
            </span>
          )}
          <div className="min-w-0 leading-tight">
            <div className="truncate text-sm font-medium">{me.account.displayName}</div>
            <div className="truncate text-xs text-muted-foreground">@{me.account.login}</div>
          </div>
        </div>
      ) : null,
    [me],
  );

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[264px_minmax(0,1fr)]">
      <TitleSync />
      <aside className="sticky top-0 hidden h-dvh flex-col gap-6 border-r border-border/60 bg-black/20 px-4 py-5 backdrop-blur-xl lg:flex">
        <Brand />
        <div className="flex-1 overflow-y-auto">
          <SidebarNav />
        </div>
        <SidebarFooter state={state} />
        {userBlock}
      </aside>

      <AnimatePresence>
        {mobileOpen ? (
          <motion.div
            className="fixed inset-0 z-50 lg:hidden"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.18 }}
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
            <motion.div
              className="glass absolute inset-y-0 left-0 flex w-[290px] max-w-[85vw] flex-col gap-5 overflow-y-auto p-4"
              initial={{ x: reduced ? 0 : -300 }}
              animate={{ x: 0 }}
              exit={{ x: reduced ? 0 : -300 }}
              transition={{ type: 'tween', duration: reduced ? 0 : 0.22, ease: 'easeOut' }}
              role="dialog"
              aria-modal="true"
              aria-label="Меню"
            >
              <div className="flex items-center justify-between gap-2">
                <Brand />
                <button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
                  aria-label="Закрыть меню"
                >
                  <X className="size-5" />
                </button>
              </div>
              <SidebarNav onNavigate={() => setMobileOpen(false)} />
              <div className="mt-auto space-y-3">
                <SidebarFooter state={state} />
                {userBlock}
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <div className="flex min-h-dvh min-w-0 flex-col">
        <Topbar onOpenMenu={() => setMobileOpen(true)} />
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={location.pathname}
              initial={reduced ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={{ duration: reduced ? 0 : 0.2, ease: 'easeOut' }}
            >
              {outlet}
            </motion.div>
          </AnimatePresence>
        </main>
        <footer className="border-t border-border/50 px-4 py-4 text-center text-xs text-muted-foreground sm:px-6 lg:px-8">
          Twitch Hi Automation Dashboard · MVP · Реальные действия выполняются только при активном подключении к Twitch
        </footer>
      </div>
    </div>
  );
}

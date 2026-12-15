import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, KeyRound, LogOut, Monitor, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import type { SessionInfo, SettingsData } from '@twitch-hi/shared';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { qk } from '@/lib/queries';
import { cn, fmtDateTime, fmtRelative } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Alert } from '@/components/ui/misc';

function describeAgent(ua: string | null): string {
  if (!ua) return 'Неизвестное устройство';
  const browser = /YaBrowser/i.test(ua)
    ? 'Яндекс.Браузер'
    : /Edg\//i.test(ua)
      ? 'Microsoft Edge'
      : /OPR\//i.test(ua)
        ? 'Opera'
        : /Firefox\//i.test(ua)
          ? 'Firefox'
          : /Chrome\//i.test(ua)
            ? 'Chrome'
            : /Safari\//i.test(ua)
              ? 'Safari'
              : null;
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /Android/i.test(ua)
      ? 'Android'
      : /iPhone|iPad|iPod/i.test(ua)
        ? 'iOS'
        : /Mac OS X|Macintosh/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : null;
  if (browser && os) return `${browser} · ${os}`;
  if (browser) return browser;
  if (os) return os;
  return ua.slice(0, 60);
}

function sessionTone(s: SessionInfo): 'success' | 'muted' {
  return s.current ? 'success' : 'muted';
}

export function SecurityTab({ data, onData }: { data: SettingsData; onData: (fn: (prev: SettingsData) => SettingsData) => void }) {
  const queryClient = useQueryClient();
  const { logout, refresh } = useAuth();
  const [revokeTarget, setRevokeTarget] = useState<SessionInfo | null>(null);
  const [confirmRevokeOthers, setConfirmRevokeOthers] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const sessions = data.sessions;
  const others = sessions.filter((s) => !s.current).length;

  const revoke = useMutation({
    mutationFn: (id: string) => api<{ ok: boolean; current: boolean }>(`/api/settings/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: async (res) => {
      setRevokeTarget(null);
      if (res.current) {
        toast.success('Текущая сессия завершена. Войдите снова.');
        await logout();
        return;
      }
      toast.success('Сессия завершена');
      onData((prev) => ({ ...prev, sessions: prev.sessions.filter((s) => s.id !== revokeTarget?.id) }));
      void queryClient.invalidateQueries({ queryKey: qk.settings });
    },
    onError: (err) => {
      setRevokeTarget(null);
      toast.error('Не удалось завершить сессию', { description: errorMessage(err) });
    },
  });

  const revokeOthers = useMutation({
    mutationFn: () => api<{ revoked: number }>('/api/settings/sessions/revoke-others', { method: 'POST' }),
    onSuccess: (res) => {
      setConfirmRevokeOthers(false);
      toast.success(res.revoked > 0 ? `Завершено сессий: ${res.revoked}` : 'Других активных сессий не было');
      onData((prev) => ({ ...prev, sessions: prev.sessions.filter((s) => s.current) }));
      void queryClient.invalidateQueries({ queryKey: qk.settings });
    },
    onError: (err) => {
      setConfirmRevokeOthers(false);
      toast.error('Не удалось завершить сессии', { description: errorMessage(err) });
    },
  });

  const deleteAccount = useMutation({
    mutationFn: (confirm: string) => api<{ ok: boolean }>('/api/account', { method: 'DELETE', body: { confirm } }),
    onSuccess: async () => {
      setDeleteOpen(false);
      toast.success('Аккаунт и все данные удалены');
      await refresh();
      queryClient.clear();
    },
    onError: (err) => {
      setDeleteError(errorMessage(err));
    },
  });

  const expected = data.account.login;
  const confirmMatches = deleteConfirm.trim().replace(/^@/, '').toLowerCase() === expected.toLowerCase();

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="size-4 text-violet-300" /> Активные сессии
            </CardTitle>
            <CardDescription>
              Сессии панели — это входы через Twitch в разных браузерах. Если вы выйдете из панели, автоматизация продолжит работать на сервере; чтобы
              полностью остановить её, отключите Twitch или удалите аккаунт.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={() => setConfirmRevokeOthers(true)} disabled={others === 0 || revokeOthers.isPending}>
            <LogOut className="size-3.5" /> Завершить другие ({others})
          </Button>
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            {sessions.map((s) => (
              <div
                key={s.id}
                className={cn(
                  'flex flex-col gap-3 rounded-xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between',
                  s.current ? 'border-violet-400/35 bg-violet-500/[0.07]' : 'border-border/70 bg-black/15',
                )}
              >
                <div className="flex min-w-0 items-start gap-3">
                  <div className={cn('flex size-9 shrink-0 items-center justify-center rounded-xl', s.current ? 'bg-violet-500/15 text-violet-300' : 'bg-white/[0.04] text-muted-foreground')}>
                    <Monitor className="size-4" />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {describeAgent(s.userAgent)}
                      {s.current ? (
                        <Badge tone={sessionTone(s)}>
                          <ShieldCheck className="size-3" /> это устройство
                        </Badge>
                      ) : null}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      Вход: {fmtDateTime(s.createdAt)} · Активность: {fmtRelative(s.lastSeenAt)} · Истекает: {fmtDateTime(s.expiresAt)}
                    </div>
                    <div className="mono truncate text-[11px] text-muted-foreground/70" title={s.userAgent ?? undefined}>
                      {s.userAgent ?? 'User-Agent не передан'}
                    </div>
                  </div>
                </div>
                <Button variant="ghost" size="sm" className="shrink-0 self-start text-red-300 hover:text-red-200 sm:self-center" onClick={() => setRevokeTarget(s)}>
                  {s.current ? 'Выйти' : 'Завершить'}
                </Button>
              </div>
            ))}
            {sessions.length === 0 ? <p className="text-sm text-muted-foreground">Активных сессий не найдено.</p> : null}
          </div>
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            Завершение сессии удаляет cookie входа для этого браузера. Токены Twitch хранятся отдельно от сессий панели и не отзываются при выходе из
            панели — для этого используйте «Отключить Twitch» во вкладке «Twitch и канал».
          </p>
        </CardContent>
      </Card>

      <Card className="border-red-400/20">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-red-200">
            <ShieldAlert className="size-4" /> Опасная зона
          </CardTitle>
          <CardDescription>Необратимые действия. Внимательно прочитайте последствия перед подтверждением.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-col gap-3 rounded-xl border border-red-400/20 bg-red-500/[0.04] p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 text-sm font-medium">
                <AlertTriangle className="size-4 text-red-300" /> Удалить аккаунт и все данные
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Будут удалены: подписки EventSub, сохранённые токены Twitch (с отзывом в Twitch), профили, автоответы, получатели, запуски приветствий,
                история действий и все сессии панели. Действие необратимо. Автоматизация будет остановлена.
              </p>
            </div>
            <Button
              variant="destructive"
              size="sm"
              className="shrink-0"
              onClick={() => {
                setDeleteConfirm('');
                setDeleteError(null);
                setDeleteOpen(true);
              }}
            >
              <Trash2 className="size-3.5" /> Удалить аккаунт
            </Button>
          </div>
        </CardContent>
        <CardFooter className="text-xs text-muted-foreground">
          Аккаунт в панели привязан к вашему Twitch-пользователю @{data.account.login}. Чтобы войти снова, потребуется заново авторизовать Twitch.
        </CardFooter>
      </Card>

      <ConfirmDialog
        open={!!revokeTarget}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title={revokeTarget?.current ? 'Выйти из панели в этом браузере?' : 'Завершить сессию?'}
        description={
          revokeTarget?.current
            ? 'Текущая сессия панели будет завершена, и вам придётся войти через Twitch снова. Автоматизация на сервере продолжит работать.'
            : 'Браузер на этом устройстве потеряет доступ к панели. Автоматизация на сервере продолжит работать.'
        }
        confirmLabel={revokeTarget?.current ? 'Выйти' : 'Завершить сессию'}
        variant="destructive"
        loading={revoke.isPending}
        onConfirm={() => {
          if (revokeTarget) revoke.mutate(revokeTarget.id);
        }}
      />
      <ConfirmDialog
        open={confirmRevokeOthers}
        onOpenChange={setConfirmRevokeOthers}
        title="Завершить все другие сессии?"
        description="Все входы в панель, кроме текущего, будут завершены. Вам придётся снова войти через Twitch на тех устройствах."
        confirmLabel="Завершить другие сессии"
        variant="destructive"
        loading={revokeOthers.isPending}
        onConfirm={() => revokeOthers.mutate()}
      />

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent
          size="sm"
          title="Удалить аккаунт и все данные?"
          description="Это действие необратимо. Все данные панели и сохранённые токены Twitch будут удалены, подписки EventSub — сняты."
        >
          <div className="space-y-4">
            <Alert tone="error" title="Будут удалены без возможности восстановления">
              <ul className="list-disc space-y-0.5 pl-4">
                <li>подписки EventSub и сохранённые токены Twitch (токен будет отозван);</li>
                <li>профили, настройки автоответов и приветствия, списки получателей и белый/чёрный списки;</li>
                <li>запуски приветствий, очередь отправки и вся история действий;</li>
                <li>все сессии панели, включая текущую.</li>
              </ul>
            </Alert>
            <Field label={`Для подтверждения введите ${expected}`} error={deleteError ?? undefined} hint="Ваш Twitch-логин без @, регистр не важен.">
              <Input
                value={deleteConfirm}
                onChange={(e) => {
                  setDeleteConfirm(e.target.value);
                  setDeleteError(null);
                }}
                placeholder={expected}
                autoComplete="off"
                autoFocus
                aria-invalid={!!deleteError}
              />
            </Field>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)} disabled={deleteAccount.isPending}>
              Отмена
            </Button>
            <Button
              variant="destructive"
              loading={deleteAccount.isPending}
              disabled={!confirmMatches}
              onClick={() => {
                if (!confirmMatches) {
                  setDeleteError(`Введите ${expected} для подтверждения.`);
                  return;
                }
                deleteAccount.mutate(deleteConfirm.trim().replace(/^@/, ''));
              }}
            >
              <Trash2 className="size-4" /> Удалить навсегда
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

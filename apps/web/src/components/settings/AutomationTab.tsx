import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bell, BellRing, MonitorSmartphone, RotateCcw, Save, Volume2 } from 'lucide-react';
import type { AccountSettings, SettingsData } from '@twitch-hi/shared';
import { api, errorMessage } from '@/lib/api';
import { qk } from '@/lib/queries';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { ToggleRow } from '@/components/ui/input';
import { Alert } from '@/components/ui/misc';

type PatchKey = 'autoResume' | 'notifyBrowser' | 'notifyErrors' | 'notifyLive' | 'notifyAutoReply';
type Draft = Pick<AccountSettings, PatchKey>;

function toDraft(s: AccountSettings): Draft {
  return {
    autoResume: s.autoResume,
    notifyBrowser: s.notifyBrowser,
    notifyErrors: s.notifyErrors,
    notifyLive: s.notifyLive,
    notifyAutoReply: s.notifyAutoReply,
  };
}

export function AutomationTab({ data, onData }: { data: SettingsData; onData: (fn: (prev: SettingsData) => SettingsData) => void }) {
  const queryClient = useQueryClient();
  const server = useMemo(() => toDraft(data.settings), [data.settings]);
  const [draft, setDraft] = useState<Draft>(server);
  const dirty = JSON.stringify(draft) !== JSON.stringify(server);
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  );

  useEffect(() => {
    if (!dirty) setDraft(server);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server]);

  const patch = useMutation({
    mutationFn: (body: Partial<Draft>) => api<SettingsData>('/api/settings', { method: 'PATCH', body }),
    onSuccess: (res) => {
      onData(() => res);
      queryClient.setQueryData(qk.settings, res);
      setDraft(toDraft(res.settings));
      toast.success('Настройки сохранены');
      void queryClient.invalidateQueries({ queryKey: qk.dashboard });
      void queryClient.invalidateQueries({ queryKey: ['history'] });
    },
    onError: (err) => toast.error('Не удалось сохранить настройки', { description: errorMessage(err) }),
  });

  const save = () => {
    const body: Partial<Draft> = {};
    for (const key of Object.keys(draft) as PatchKey[]) {
      if (draft[key] !== server[key]) (body as Record<string, boolean>)[key] = draft[key];
    }
    if (!Object.keys(body).length) return;
    patch.mutate(body);
  };

  const update = <K extends PatchKey>(key: K, value: Draft[K]) => setDraft((prev) => ({ ...prev, [key]: value }));

  const requestPermission = async () => {
    if (typeof Notification === 'undefined') {
      setPermission('unsupported');
      return;
    }
    try {
      const res = await Notification.requestPermission();
      setPermission(res);
      if (res === 'granted') {
        toast.success('Браузерные уведомления разрешены', { description: 'Теперь включите переключатель «Браузерные уведомления» и сохраните настройки.' });
      } else if (res === 'denied') {
        toast.warning('Браузер заблокировал уведомления', { description: 'Разрешите уведомления для этого сайта в настройках браузера и перезагрузите страницу.' });
      } else {
        toast.info('Разрешение не выдано', { description: 'Можно попросить снова позже.' });
      }
    } catch (err) {
      toast.error('Не удалось запросить разрешение', { description: errorMessage(err) });
    }
  };

  const testNotification = () => {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      toast.warning('Браузерные уведомления недоступны', { description: 'Сначала разрешите уведомления для этого сайта.' });
      return;
    }
    try {
      const n = new Notification('Twitch Hi — проверка уведомлений', { body: 'Так будут выглядеть браузерные уведомления панели.', tag: 'thd-test' });
      window.setTimeout(() => n.close(), 5000);
      toast.success('Тестовое уведомление отправлено');
    } catch (err) {
      toast.error('Браузер не смог показать уведомление', { description: errorMessage(err) });
    }
  };

  const permissionBadge =
    permission === 'granted' ? (
      <Badge tone="success">разрешены</Badge>
    ) : permission === 'denied' ? (
      <Badge tone="error">заблокированы</Badge>
    ) : permission === 'default' ? (
      <Badge tone="warning">не запрошены</Badge>
    ) : (
      <Badge tone="muted">не поддерживаются браузером</Badge>
    );

  return (
    <div className="space-y-4">
      <Card id="notifications-block">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <BellRing className="size-4 text-violet-300" /> Уведомления
          </CardTitle>
          <CardDescription>
            Всплывающие уведомления в панели приходят всегда. Здесь настраиваются браузерные уведомления (работают, пока открыта вкладка панели) и
            то, о каких событиях сообщать.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-black/15 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 text-violet-300">
                <MonitorSmartphone className="size-4" />
              </div>
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  Разрешение браузера на уведомления {permissionBadge}
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {permission === 'unsupported'
                    ? 'Этот браузер не поддерживает Notification API. Уведомления внутри панели (тосты) продолжат работать.'
                    : permission === 'denied'
                      ? 'Уведомления заблокированы для сайта. Откройте настройки сайта в браузере (значок слева от адреса), разрешите уведомления и обновите страницу.'
                      : permission === 'granted'
                        ? 'Браузер разрешил показывать уведомления от этой панели.'
                        : 'Браузер ещё не спрашивал разрешение. Нажмите кнопку — он покажет системный запрос.'}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              {permission !== 'granted' && permission !== 'unsupported' ? (
                <Button variant="default" size="sm" onClick={() => void requestPermission()} disabled={permission === 'denied'}>
                  <Bell className="size-3.5" /> Разрешить уведомления
                </Button>
              ) : null}
              <Button variant="outline" size="sm" onClick={testNotification} disabled={permission !== 'granted'}>
                <Volume2 className="size-3.5" /> Проверить
              </Button>
            </div>
          </div>

          {draft.notifyBrowser && permission !== 'granted' ? (
            <Alert tone="warning" title="Браузерные уведомления включены в настройках, но браузер их не показывает">
              {permission === 'unsupported'
                ? 'Браузер не поддерживает уведомления — будут показываться только всплывающие уведомления в панели.'
                : permission === 'denied'
                  ? 'Разрешение заблокировано в браузере. Разрешите уведомления для сайта и обновите страницу.'
                  : 'Выдайте разрешение браузера кнопкой выше — до этого notifications работать не будут.'}
            </Alert>
          ) : null}

          <div className="space-y-2">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">О каких событиях уведомлять</div>
            <ToggleRow
              title="Браузерные уведомления"
              description={
                permission === 'granted'
                  ? 'Показывать системные уведомления браузера, когда вкладка панели открыта (в том числе свернута).'
                  : 'Показывать системные уведомления браузера. Сначала нужно разрешение браузера.'
              }
              checked={draft.notifyBrowser}
              onCheckedChange={(v) => update('notifyBrowser', v)}
            />
            <div className={draft.notifyBrowser ? 'space-y-2' : 'space-y-2 opacity-55 transition-opacity'}>
              <ToggleRow
                title="Автоответы"
                description="Когда бот ответил на приветствие зрителя (успешно или в режиме Dry Run)."
                checked={draft.notifyAutoReply}
                onCheckedChange={(v) => update('notifyAutoReply', v)}
              />
              <ToggleRow
                title="Стрим начался и приветствие"
                description="Когда начинается стрим, создаётся стрим-сессия и завершается запуск приветствия."
                checked={draft.notifyLive}
                onCheckedChange={(v) => update('notifyLive', v)}
              />
              <ToggleRow
                title="Ошибки и проблемы"
                description="Ошибки отправки сообщений, отзыв подписок EventSub, проблемы с токеном Twitch."
                checked={draft.notifyErrors}
                onCheckedChange={(v) => update('notifyErrors', v)}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <RotateCcw className="size-4 text-violet-300" /> Поведение после перезапуска
          </CardTitle>
          <CardDescription>Как вести себя автоматизации после перезапуска сервера или панели.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <ToggleRow
            title="Автоматически возобновлять автоматизацию после перезапуска"
            description={
              draft.autoResume
                ? 'Включено: после перезапуска сервера автоматизация остаётся включённой, а ожидающие отправки задания продолжают выполняться. Pause All сохраняется.'
                : 'Выключено (безопасное поведение): после перезапуска сервера автоматизация принудительно выключается. Включите её вручную в шапке или на странице «Обзор», когда убедитесь, что всё в порядке. Pause All сохраняется.'
            }
            checked={draft.autoResume}
            onCheckedChange={(v) => update('autoResume', v)}
          />
          <p className="text-xs leading-relaxed text-muted-foreground">
            Независимо от этой настройки: незавершённые приветствия, прерванные перезапуском, не отправляются повторно; отправка с неизвестным
            результатом (обрыв сети) фиксируется как ошибка без повтора, чтобы не создать дубль.
          </p>
        </CardContent>
        <CardFooter className="justify-between gap-3">
          <span className="text-xs text-muted-foreground">{dirty ? 'Есть несохранённые изменения.' : 'Все изменения сохранены.'}</span>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => setDraft(server)} disabled={!dirty || patch.isPending}>
              Сбросить
            </Button>
            <Button size="sm" onClick={save} loading={patch.isPending} disabled={!dirty}>
              <Save className="size-4" /> Сохранить
            </Button>
          </div>
        </CardFooter>
      </Card>
    </div>
  );
}

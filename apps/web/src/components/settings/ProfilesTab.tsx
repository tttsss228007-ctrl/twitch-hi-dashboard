import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Copy, Layers, MoreHorizontal, Pencil, Plus, Trash2, Users } from 'lucide-react';
import type { ProfileSummary, SettingsData } from '@twitch-hi/shared';
import { api, errorMessage } from '@/lib/api';
import { qk } from '@/lib/queries';
import { cn, fmtDateTimeShort } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Field, Input } from '@/components/ui/input';
import { Alert } from '@/components/ui/misc';

type Mode = 'create' | 'duplicate' | 'rename';

interface DialogState {
  open: boolean;
  mode: Mode;
  profile: ProfileSummary | null;
  name: string;
  copyFrom: string;
}

const EMPTY_DIALOG: DialogState = { open: false, mode: 'create', profile: null, name: '', copyFrom: '__none__' };

export function ProfilesTab({ data, onData }: { data: SettingsData; onData: (fn: (prev: SettingsData) => SettingsData) => void }) {
  const queryClient = useQueryClient();
  const profiles = data.profiles;
  const [dialog, setDialog] = useState<DialogState>(EMPTY_DIALOG);
  const [nameError, setNameError] = useState<string | null>(null);
  const [activating, setActivating] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProfileSummary | null>(null);
  const [confirmActivate, setConfirmActivate] = useState<ProfileSummary | null>(null);

  useEffect(() => {
    if (!nameError) return;
    setNameError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialog.name]);

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: qk.settings });
    void queryClient.invalidateQueries({ queryKey: qk.greeting });
    void queryClient.invalidateQueries({ queryKey: qk.autoReply });
    void queryClient.invalidateQueries({ queryKey: qk.dashboard });
    void queryClient.invalidateQueries({ queryKey: ['run'] });
  };

  const setProfiles = (next: ProfileSummary[]) => onData((prev) => ({ ...prev, profiles: next }));

  const create = useMutation({
    mutationFn: (v: { name: string; copyFromProfileId?: string }) => api<{ profile: ProfileSummary; profiles: ProfileSummary[] }>('/api/profiles', { method: 'POST', body: v }),
    onSuccess: (res) => {
      setProfiles(res.profiles);
      toast.success(`Профиль «${res.profile.name}» создан${res.profile && dialog.copyFrom !== '__none__' ? ' как копия настроек' : ''}`);
      setDialog(EMPTY_DIALOG);
      refreshAll();
    },
    onError: (err) => toast.error('Не удалось создать профиль', { description: errorMessage(err) }),
  });

  const duplicate = useMutation({
    mutationFn: (v: { id: string; name: string }) => api<{ profile: ProfileSummary; profiles: ProfileSummary[] }>(`/api/profiles/${v.id}/duplicate`, { method: 'POST', body: { name: v.name } }),
    onSuccess: (res) => {
      setProfiles(res.profiles);
      toast.success(`Создана копия профиля: «${res.profile.name}»`);
      setDialog(EMPTY_DIALOG);
      refreshAll();
    },
    onError: (err) => toast.error('Не удалось создать копию', { description: errorMessage(err) }),
  });

  const rename = useMutation({
    mutationFn: (v: { id: string; name: string }) => api<{ profile: ProfileSummary }>(`/api/profiles/${v.id}`, { method: 'PATCH', body: { name: v.name } }),
    onSuccess: (res) => {
      toast.success('Профиль переименован');
      setDialog(EMPTY_DIALOG);
      onData((prev) => ({ ...prev, profiles: prev.profiles.map((p) => (p.id === res.profile.id ? { ...p, name: res.profile.name, updatedAt: res.profile.updatedAt } : p)) }));
      refreshAll();
    },
    onError: (err) => toast.error('Не удалось переименовать профиль', { description: errorMessage(err) }),
  });

  const activate = useMutation({
    mutationFn: (id: string) => api<{ profiles: ProfileSummary[] }>(`/api/profiles/${id}/activate`, { method: 'POST' }),
    onSuccess: (res, id) => {
      setActivating(null);
      setConfirmActivate(null);
      setProfiles(res.profiles);
      const p = res.profiles.find((x) => x.id === id);
      toast.success(`Активный профиль: «${p?.name ?? ''}»`, {
        description: 'Новые автоответы и приветствия используют настройки этого профиля. Для уже идущего стрима рассылка задним числом не запускается.',
        duration: 7000,
      });
      refreshAll();
    },
    onError: (err) => {
      setActivating(null);
      setConfirmActivate(null);
      toast.error('Не удалось переключить профиль', { description: errorMessage(err) });
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api<{ ok: boolean; profiles: ProfileSummary[] }>(`/api/profiles/${id}`, { method: 'DELETE' }),
    onSuccess: (res) => {
      setProfiles(res.profiles);
      setDeleteTarget(null);
      toast.success('Профиль удалён');
      refreshAll();
    },
    onError: (err) => {
      setDeleteTarget(null);
      toast.error('Не удалось удалить профиль', { description: errorMessage(err) });
    },
  });

  const openCreate = () => setDialog({ ...EMPTY_DIALOG, open: true });
  const openDuplicate = (p: ProfileSummary) => setDialog({ open: true, mode: 'duplicate', profile: p, name: `${p.name} (копия)`.slice(0, 40), copyFrom: '__none__' });
  const openRename = (p: ProfileSummary) => setDialog({ open: true, mode: 'rename', profile: p, name: p.name, copyFrom: '__none__' });

  const submit = () => {
    const name = dialog.name.trim();
    if (!name) {
      setNameError('Укажите название профиля.');
      return;
    }
    if (name.length > 40) {
      setNameError('Не более 40 символов.');
      return;
    }
    const clash = profiles.some((p) => p.name.toLowerCase() === name.toLowerCase() && (dialog.mode !== 'rename' || p.id !== dialog.profile?.id));
    if (clash) {
      setNameError('Профиль с таким названием уже существует.');
      return;
    }
    if (dialog.mode === 'create') {
      create.mutate({ name, copyFromProfileId: dialog.copyFrom !== '__none__' ? dialog.copyFrom : undefined });
    } else if (dialog.mode === 'duplicate' && dialog.profile) {
      duplicate.mutate({ id: dialog.profile.id, name });
    } else if (dialog.mode === 'rename' && dialog.profile) {
      rename.mutate({ id: dialog.profile.id, name });
    }
  };

  const busy = create.isPending || duplicate.isPending || rename.isPending;

  return (
    <div className="space-y-4">
      <Alert tone="info" title="Что такое профили">
        Профиль — это отдельный набор настроек автоответов, сообщения приветствия и списка получателей. Можно держать несколько профилей (например,
        для разных форматов стримов) и переключать активный. Канал Twitch, подключение и общие лимиты — общие для всего аккаунта.
      </Alert>

      <Card>
        <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2">
              <Layers className="size-4 text-violet-300" /> Профили автоматизации
              <Badge tone="neutral">{profiles.length}</Badge>
            </CardTitle>
            <CardDescription>Активный профиль используется для новых запусков и автоответов. Переключение не запускает приветствие для уже идущего стрима.</CardDescription>
          </div>
          <Button size="sm" onClick={openCreate}>
            <Plus className="size-4" /> Новый профиль
          </Button>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 md:grid-cols-2">
            {profiles.map((p) => {
              const isBusy = activating === p.id || activate.isPending;
              return (
                <div
                  key={p.id}
                  className={cn(
                    'flex flex-col gap-3 rounded-xl border p-4 transition-colors',
                    p.active ? 'border-violet-400/45 bg-violet-500/[0.09] shadow-[inset_0_0_0_1px_rgba(167,139,250,0.18)]' : 'border-border/70 bg-black/15',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold">{p.name}</span>
                        {p.active ? (
                          <Badge tone="violet">
                            <Check className="size-3" /> активный
                          </Badge>
                        ) : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          <Users className="size-3" /> получателей: {p.targetsCount ?? 0}
                        </span>
                        <span>создан {fmtDateTimeShort(p.createdAt)}</span>
                        {p.updatedAt !== p.createdAt ? <span>изменён {fmtDateTimeShort(p.updatedAt)}</span> : null}
                      </div>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`Действия с профилем ${p.name}`}>
                          <MoreHorizontal className="size-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => openRename(p)}>
                          <Pencil /> Переименовать
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => openDuplicate(p)}>
                          <Copy /> Создать копию
                        </DropdownMenuItem>
                        {!p.active ? (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className="text-red-300 data-[highlighted]:bg-red-500/10" onSelect={() => setDeleteTarget(p)}>
                              <Trash2 /> Удалить
                            </DropdownMenuItem>
                          </>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  <div className="mt-auto flex flex-wrap items-center gap-2">
                    {p.active ? (
                      <span className="text-xs text-muted-foreground">Используется сейчас</span>
                    ) : (
                      <>
                        <Button size="sm" variant="secondary" loading={isBusy} onClick={() => setConfirmActivate(p)}>
                          Сделать активным
                        </Button>
                        <span className="text-xs text-muted-foreground">Настройки этого профиля станут применяться к новым событиям.</span>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
        <CardFooter className="text-xs text-muted-foreground">
          Активный профиль нельзя удалить; единственный оставшийся профиль тоже удалить нельзя. Если в профиле идёт запуск приветствия, удаление заблокировано до его
          завершения или отмены.
        </CardFooter>
      </Card>

      <Dialog
        open={dialog.open}
        onOpenChange={(open) => {
          if (!open) setDialog(EMPTY_DIALOG);
        }}
      >
        <DialogContent
          size="sm"
          title={dialog.mode === 'create' ? 'Новый профиль' : dialog.mode === 'duplicate' ? 'Копия профиля' : 'Переименовать профиль'}
          description={
            dialog.mode === 'create'
              ? 'Создаётся отдельный набор настроек. Его можно выбрать активным позже.'
              : dialog.mode === 'duplicate'
                ? `Будут скопированы настройки автоответов, приветствия и список получателей профиля «${dialog.profile?.name ?? ''}».`
                : `Текущее название: «${dialog.profile?.name ?? ''}».`
          }
        >
          <div className="space-y-4">
            <Field label="Название профиля *" error={nameError ?? undefined} hint="От 1 до 40 символов. Название должно быть уникальным (без учёта регистра).">
              <Input
                value={dialog.name}
                onChange={(e) => setDialog((prev) => ({ ...prev, name: e.target.value }))}
                placeholder="например, Основной или Стримы по пятницам"
                maxLength={40}
                autoFocus
                aria-invalid={!!nameError}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !busy) {
                    e.preventDefault();
                    submit();
                  }
                }}
              />
            </Field>
            {dialog.mode === 'create' ? (
              <Field label="Скопировать настройки из" hint="Необязательно. Новый профиль получит копию автоответов, приветствия и получателей выбранного профиля. История запусков не копируется.">
                <select
                  value={dialog.copyFrom}
                  onChange={(e) => setDialog((prev) => ({ ...prev, copyFrom: e.target.value }))}
                  className="h-9 w-full rounded-lg border border-input bg-black/25 px-3 text-sm text-foreground outline-none focus-visible:border-violet-400/60 focus-visible:ring-2 focus-visible:ring-violet-500/25"
                  aria-label="Профиль-источник для копирования"
                >
                  <option value="__none__" className="bg-[#171423]">
                    Пустой профиль (настройки по умолчанию)
                  </option>
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id} className="bg-[#171423]">
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDialog(EMPTY_DIALOG)} disabled={busy}>
              Отмена
            </Button>
            <Button onClick={submit} loading={busy}>
              {dialog.mode === 'create' ? 'Создать' : dialog.mode === 'duplicate' ? 'Создать копию' : 'Сохранить'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!confirmActivate}
        onOpenChange={(open) => {
          if (!open) setConfirmActivate(null);
        }}
        title={confirmActivate ? `Сделать профиль «${confirmActivate.name}» активным?` : 'Переключить профиль?'}
        description="Новые автоответы и запуски приветствия будут использовать настройки этого профиля. Если стрим уже идёт, приветствие для него задним числом не запускается; ожидающие задания предыдущего профиля будут отменены."
        confirmLabel="Сделать активным"
        loading={activate.isPending}
        onConfirm={() => {
          if (confirmActivate) {
            setActivating(confirmActivate.id);
            activate.mutate(confirmActivate.id);
          }
        }}
      />
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={deleteTarget ? `Удалить профиль «${deleteTarget.name}»?` : 'Удалить профиль?'}
        description="Настройки автоответов, приветствия и список получателей профиля будут удалены. История запусков сохранится. Действие нельзя отменить."
        confirmLabel="Удалить профиль"
        variant="destructive"
        loading={remove.isPending}
        onConfirm={() => {
          if (deleteTarget) remove.mutate(deleteTarget.id);
        }}
      />
    </div>
  );
}

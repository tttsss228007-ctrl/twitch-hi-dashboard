import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Info, UserPlus, Users } from 'lucide-react';
import {
  DEFAULTS,
  TWITCH_LOGIN_RE,
  normalizeLogin,
  renderTemplate,
  type BulkAddResult,
  type GreetingTarget,
} from '@twitch-hi/shared';
import { api, errorMessage } from '@/lib/api';
import { parseLoginsInput, pluralRu } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Field, Input, Textarea, ToggleRow } from '@/components/ui/input';
import { Alert } from '@/components/ui/misc';

export function TargetDialog({
  open,
  onOpenChange,
  target,
  defaultDelaySeconds,
  defaultMessage,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: GreetingTarget | null;
  defaultDelaySeconds: number;
  defaultMessage: string;
  onSaved: () => void;
}) {
  const editing = !!target;
  const [login, setLogin] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [message, setMessage] = useState('');
  const [delay, setDelay] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [sortOrder, setSortOrder] = useState('0');
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setLogin(target?.login ?? '');
    setDisplayName(target?.displayName ?? '');
    setMessage(target?.message ?? '');
    setDelay(target?.delaySeconds !== null && target?.delaySeconds !== undefined ? String(target.delaySeconds) : '');
    setEnabled(target?.enabled ?? true);
    setSortOrder(String(target?.sortOrder ?? 0));
    setErrors({});
  }, [open, target]);

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      target
        ? api(`/api/greeting/targets/${target.id}`, { method: 'PATCH', body })
        : api('/api/greeting/targets', { method: 'POST', body }),
    onSuccess: () => {
      toast.success(editing ? 'Получатель обновлён' : 'Получатель добавлен');
      onSaved();
      onOpenChange(false);
    },
    onError: (err) => toast.error('Не удалось сохранить', { description: errorMessage(err) }),
  });

  const submit = () => {
    const next: Record<string, string> = {};
    const normalized = normalizeLogin(login);
    if (!TWITCH_LOGIN_RE.test(normalized)) next.login = 'Некорректный Twitch-ник: 3–25 символов (латиница, цифры, подчёркивание).';
    if (displayName.trim().length > 50) next.displayName = 'Не более 50 символов.';
    const msg = message.trim();
    if (msg.length > 500) next.message = 'Не более 500 символов.';
    let delayValue: number | null = null;
    if (delay.trim() !== '') {
      const n = Number(delay);
      if (!Number.isInteger(n) || n < 0 || n > 3600) next.delay = 'Целое число от 0 до 3600 секунд или оставьте пустым.';
      else delayValue = n;
    }
    const order = Number(sortOrder);
    if (!Number.isInteger(order) || order < 0 || order > 100000) next.sortOrder = 'Целое число от 0 до 100000.';
    setErrors(next);
    if (Object.keys(next).length) return;

    const body: Record<string, unknown> = {
      login: normalized,
      displayName: displayName.trim() || null,
      message: msg || null,
      delaySeconds: delayValue,
      enabled,
    };
    if (editing) body.sortOrder = order;
    else if (Number.isInteger(order) && order > 0) body.sortOrder = order;
    save.mutate(body);
  };

  const name = displayName.trim() || normalizeLogin(login) || 'name';
  const effectiveDelay = delay.trim() !== '' && Number.isFinite(Number(delay)) ? Number(delay) : defaultDelaySeconds;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={editing ? 'Изменить получателя' : 'Добавить получателя'}
        description={editing ? `@${target?.login}` : 'Пользователь, которого бот поприветствует при старте стрима.'}
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Twitch-ник *" error={errors.login} hint="Можно вставить ссылку twitch.tv/… или @ник — приведём к нижнему регистру.">
              <Input value={login} onChange={(e) => setLogin(e.target.value)} placeholder="username" aria-invalid={!!errors.login} autoFocus={!editing} />
            </Field>
            <Field label="Отображаемое имя" error={errors.displayName} hint="Необязательно. Используется для {name} и в интерфейсе.">
              <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Как показывать" maxLength={50} />
            </Field>
          </div>
          <Field label="Сообщение" error={errors.message} hint={`Пусто — используется сообщение по умолчанию «${defaultMessage}». Поддерживается шаблон {name}.`}>
            <Textarea value={message} onChange={(e) => setMessage(e.target.value)} placeholder={defaultMessage} maxLength={500} rows={2} />
          </Field>
          <div className="rounded-lg border border-border/70 bg-black/20 px-3 py-2 text-[13px] text-muted-foreground">
            Предпросмотр: <span className="font-mono text-foreground/90">{renderTemplate(message.trim() || defaultMessage, name)}</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Задержка перед отправкой, сек" error={errors.delay} hint={`Пусто — по умолчанию ${defaultDelaySeconds} с (отсчёт от предыдущего сообщения).`}>
              <Input type="number" min={0} max={3600} value={delay} onChange={(e) => setDelay(e.target.value)} placeholder={String(defaultDelaySeconds)} aria-invalid={!!errors.delay} />
            </Field>
            <Field label="Порядок в списке" error={errors.sortOrder} hint="Меньше — раньше в очереди приветствия.">
              <Input type="number" min={0} max={100000} value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} aria-invalid={!!errors.sortOrder} />
            </Field>
          </div>
          <ToggleRow
            title="Получатель активен"
            description="Выключенные получатели не участвуют в автозапуске и ручных запусках, но остаются в списке."
            checked={enabled}
            onCheckedChange={setEnabled}
          />
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" /> Итоговая задержка: {effectiveDelay} с.
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={save.isPending}>
            Отмена
          </Button>
          <Button onClick={submit} loading={save.isPending}>
            {editing ? 'Сохранить' : 'Добавить'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function BulkAddDialog({
  open,
  onOpenChange,
  defaultMessage,
  defaultDelaySeconds,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultMessage: string;
  defaultDelaySeconds: number;
  onDone: () => void;
}) {
  const [raw, setRaw] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [message, setMessage] = useState('');
  const [delay, setDelay] = useState('');
  const [result, setResult] = useState<BulkAddResult | null>(null);
  const [invalid, setInvalid] = useState<string[]>([]);
  const [delayError, setDelayError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRaw('');
    setEnabled(true);
    setMessage('');
    setDelay('');
    setResult(null);
    setInvalid([]);
    setDelayError(null);
  }, [open]);

  const parsed = parseLoginsInput(raw);
  const valid: string[] = [];
  const bad: string[] = [];
  for (const l of parsed) {
    if (TWITCH_LOGIN_RE.test(l)) valid.push(l);
    else bad.push(l);
  }

  const add = useMutation({
    mutationFn: (body: unknown) => api<BulkAddResult>('/api/greeting/targets/bulk', { method: 'POST', body }),
    onSuccess: (res) => {
      setResult(res);
      setInvalid(bad);
      toast.success(`Добавлено: ${res.added}${res.skipped.length ? `, пропущено: ${res.skipped.length}` : ''}`);
      onDone();
    },
    onError: (err) => toast.error('Не удалось добавить', { description: errorMessage(err) }),
  });

  const submit = () => {
    if (!valid.length) {
      toast.error('Нет корректных ников для добавления');
      return;
    }
    let delaySeconds: number | null = null;
    if (delay.trim() !== '') {
      const n = Number(delay);
      if (!Number.isInteger(n) || n < 0 || n > 3600) {
        setDelayError('Целое число от 0 до 3600 секунд или пустое поле.');
        return;
      }
      delaySeconds = n;
    }
    setDelayError(null);
    add.mutate({ logins: valid, defaults: { enabled, message: message.trim() || null, delaySeconds } });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" title="Массовое добавление получателей" description="Вставьте список Twitch-ников — по одному на строку или через запятую/пробел. Дубликаты и уже добавленные пользователи будут пропущены.">
        {result ? (
          <div className="space-y-4">
            <Alert tone={result.added > 0 ? 'success' : 'warning'} title={`Добавлено ${result.added} ${pluralRu(result.added, 'получатель', 'получателя', 'получателей')}`}>
              {result.skipped.length ? `Пропущено: ${result.skipped.length}.` : 'Все указанные пользователи добавлены.'}
            </Alert>
            {invalid.length ? (
              <div className="rounded-xl border border-amber-400/25 bg-amber-500/[0.06] p-3 text-[13px]">
                <div className="mb-1 font-medium text-amber-100">Некорректные ники ({invalid.length})</div>
                <div className="mono max-h-28 overflow-y-auto text-xs leading-relaxed text-amber-100/80">{invalid.join(', ')}</div>
              </div>
            ) : null}
            {result.skipped.length ? (
              <div className="rounded-xl border border-border/70 bg-black/20 p-3 text-[13px]">
                <div className="mb-1 font-medium">Пропущенные ({result.skipped.length})</div>
                <ul className="max-h-40 space-y-0.5 overflow-y-auto text-xs text-muted-foreground">
                  {result.skipped.map((s) => (
                    <li key={s.login} className="flex items-center justify-between gap-3">
                      <span className="mono text-foreground/80">@{s.login}</span>
                      <span>{s.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <DialogFooter>
              <Button variant="secondary" onClick={() => setResult(null)}>
                Добавить ещё
              </Button>
              <Button onClick={() => onOpenChange(false)}>
                <CheckCircle2 className="size-4" /> Готово
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <>
            <div className="space-y-4">
              <Field
                label="Список ников"
                hint={`Распознано корректных: ${valid.length}${bad.length ? ` · некорректных: ${bad.length}` : ''}. Максимум ${DEFAULTS.maxTargets} получателей в профиле.`}
              >
                <Textarea
                  value={raw}
                  onChange={(e) => setRaw(e.target.value)}
                  rows={8}
                  className="mono text-[13px]"
                  placeholder={'friend_one\nfriend_two, friend_three\nhttps://twitch.tv/friend_four'}
                  aria-label="Список Twitch-ников"
                  autoFocus
                />
              </Field>
              {bad.length ? (
                <Alert tone="warning" title={`Некорректные ники будут пропущены (${bad.length})`}>
                  <span className="mono break-all">{bad.slice(0, 30).join(', ')}{bad.length > 30 ? '…' : ''}</span>
                </Alert>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Сообщение для новых" hint={`Пусто — «${defaultMessage}» по умолчанию.`}>
                  <Input value={message} onChange={(e) => setMessage(e.target.value)} placeholder={defaultMessage} maxLength={500} />
                </Field>
                <Field label="Задержка, сек" hint={`Пусто — по умолчанию ${defaultDelaySeconds} с.`} error={delayError ?? undefined}>
                  <Input type="number" min={0} max={3600} value={delay} onChange={(e) => setDelay(e.target.value)} placeholder={String(defaultDelaySeconds)} />
                </Field>
              </div>
              <ToggleRow title="Сразу включить новых получателей" description="Выключенные получатели останутся в списке, но не будут приветствоваться." checked={enabled} onCheckedChange={setEnabled} />
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={add.isPending}>
                Отмена
              </Button>
              <Button onClick={submit} loading={add.isPending} disabled={!valid.length}>
                <Users className="size-4" /> Добавить {valid.length || ''}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export { UserPlus };

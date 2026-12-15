import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  BadgeCheck,
  Ban,
  Check,
  FlaskConical,
  Info,
  MessageSquareText,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  TestTube2,
  Timer,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  DEFAULTS,
  SENSITIVITY_LABELS,
  TWITCH_LIMITS,
  cleanGreetings,
  matchGreeting,
  type AutoReplyData,
  type AutoReplySettings,
  type Sensitivity,
} from '@twitch-hi/shared';
import { api, errorMessage } from '@/lib/api';
import { qk, useAutoReply, useDashboard } from '@/lib/queries';
import { cn, parseLoginsInput, pluralRu } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Switch, Textarea, ToggleRow } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, PageLoader, SectionTitle } from '@/components/ui/misc';

interface Draft {
  enabled: boolean;
  greetings: string[];
  replyText: string;
  audienceMode: 'all' | 'selected';
  sensitivity: Sensitivity;
  caseSensitive: boolean;
  cooldownSeconds: number;
  replyToParent: boolean;
  whiteList: string;
  blackList: string;
}

function fromData(d: AutoReplyData): Draft {
  const s = d.settings;
  return {
    enabled: s.enabled,
    greetings: s.greetings.slice(),
    replyText: s.replyText,
    audienceMode: s.audienceMode,
    sensitivity: s.sensitivity,
    caseSensitive: s.caseSensitive,
    cooldownSeconds: s.cooldownSeconds,
    replyToParent: s.replyToParent,
    whiteList: d.whiteList.map((e) => e.login).join('\n'),
    blackList: d.blackList.map((e) => e.login).join('\n'),
  };
}

function toBody(d: Draft) {
  return {
    enabled: d.enabled,
    greetings: cleanGreetings(d.greetings),
    replyText: d.replyText.trim(),
    audienceMode: d.audienceMode,
    sensitivity: d.sensitivity,
    caseSensitive: d.caseSensitive,
    cooldownSeconds: Math.round(Number(d.cooldownSeconds) || 0),
    replyToParent: d.replyToParent,
    whiteList: parseLoginsInput(d.whiteList),
    blackList: parseLoginsInput(d.blackList),
  };
}

function GreetingEditor({
  greetings,
  onChange,
  disabled,
}: {
  greetings: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const add = () => {
    const parts = value
      .split(',')
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (!parts.length) return;
    const next = greetings.slice();
    for (const part of parts) {
      if (part.length > 50) {
        setError(`Фраза «${part.slice(0, 20)}…» длиннее 50 символов.`);
        return;
      }
      if (next.some((g) => g.toLowerCase() === part.toLowerCase())) {
        setError(`Фраза «${part}» уже есть в списке.`);
        continue;
      }
      if (next.length >= 30) {
        setError('Не более 30 вариантов приветствия.');
        break;
      }
      next.push(part);
    }
    onChange(next);
    setValue('');
    if (!error) setError(null);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {greetings.map((g) => (
          <span
            key={g}
            className="inline-flex items-center gap-1.5 rounded-full border border-violet-400/25 bg-violet-500/10 py-1 pl-3 pr-1.5 text-sm text-violet-100"
          >
            <span className="max-w-[220px] truncate">{g}</span>
            <button
              type="button"
              disabled={disabled || greetings.length <= 1}
              onClick={() => onChange(greetings.filter((x) => x !== g))}
              className="inline-flex size-5 items-center justify-center rounded-full text-violet-200/70 transition-colors hover:bg-violet-500/30 hover:text-white disabled:pointer-events-none disabled:opacity-30"
              aria-label={`Удалить фразу ${g}`}
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
        {!greetings.length ? <span className="text-sm text-muted-foreground">Добавьте хотя бы одну фразу — например, «hi».</span> : null}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add();
            }
          }}
          placeholder="Добавить фразу: hi, привет…"
          disabled={disabled}
          aria-label="Новая фраза-триггер"
          maxLength={120}
        />
        <Button type="button" variant="secondary" onClick={add} disabled={disabled || !value.trim()}>
          <Plus className="size-4" /> Добавить
        </Button>
      </div>
      {error ? <p className="text-xs text-red-300">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>Быстро добавить:</span>
        {['hi', 'hello', 'hey', 'привет', 'хай', 'ку', 'йо'].map((preset) => {
          const exists = greetings.some((g) => g.toLowerCase() === preset);
          return (
            <button
              key={preset}
              type="button"
              disabled={disabled || exists || greetings.length >= 30}
              onClick={() => onChange([...greetings, preset])}
              className={cn(
                'rounded-full border px-2 py-0.5 text-xs transition-colors',
                exists
                  ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-300'
                  : 'border-border bg-white/[0.03] text-muted-foreground hover:border-violet-400/40 hover:text-foreground',
                'disabled:pointer-events-none disabled:opacity-60',
              )}
            >
              {exists ? '✓ ' : '+ '}
              {preset}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PhraseTester({ draft }: { draft: Draft }) {
  const [text, setText] = useState('');
  const greetings = useMemo(() => cleanGreetings(draft.greetings), [draft.greetings]);
  const result = useMemo(() => {
    if (!text.trim()) return null;
    return matchGreeting(text, { greetings, sensitivity: draft.sensitivity, caseSensitive: draft.caseSensitive });
  }, [text, greetings, draft.sensitivity, draft.caseSensitive]);
  const self = text.trim().toLowerCase() === (draft.replyText.trim().toLowerCase() || 'hi');

  return (
    <div className="space-y-2 rounded-xl border border-border/70 bg-black/20 p-4">
      <div className="flex items-center gap-2 text-sm font-medium">
        <TestTube2 className="size-4 text-violet-300" /> Проверка фразы
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Локальная проверка по текущим (в том числе несохранённым) настройкам. Ничего не отправляется в Twitch.
      </p>
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Введите сообщение зрителя, например: hi chat!" aria-label="Тестовое сообщение" maxLength={200} />
      {result ? (
        <div
          className={cn(
            'flex items-start gap-2 rounded-lg border px-3 py-2 text-[13px] leading-relaxed',
            result.matched ? 'border-emerald-400/25 bg-emerald-500/[0.08] text-emerald-100' : 'border-white/10 bg-white/[0.03] text-muted-foreground',
          )}
        >
          {result.matched ? <Check className="mt-0.5 size-4 shrink-0 text-emerald-300" /> : <Info className="mt-0.5 size-4 shrink-0" />}
          <span>
            {result.matched ? (
              <>
                Сработает по фразе «{result.term}» → ответ <span className="mono rounded bg-black/30 px-1">{draft.replyText.trim() || '—'}</span>
                {self ? ' (текст ответа совпадает с сообщением)' : ''}
              </>
            ) : (
              'Не сработает: сообщение не содержит выбранных приветствий с учётом чувствительности и регистра.'
            )}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export function AutoRepliesPage() {
  const query = useAutoReply();
  const dashboard = useDashboard();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showValidation, setShowValidation] = useState(false);
  const profileRef = useRef<string | null>(null);

  useEffect(() => {
    if (query.data && profileRef.current !== query.data.profile.id) {
      profileRef.current = query.data.profile.id;
      setDraft(fromData(query.data));
      setShowValidation(false);
    }
  }, [query.data]);

  const baseline = useMemo(() => (query.data ? fromData(query.data) : null), [query.data]);
  const dirty = !!draft && !!baseline && JSON.stringify(draft) !== JSON.stringify(baseline);

  const save = useMutation({
    mutationFn: (payload: ReturnType<typeof toBody>) => api<AutoReplyData>('/api/auto-reply', { method: 'PUT', body: payload }),
    onSuccess: (res) => {
      queryClient.setQueryData(qk.autoReply, res);
      setDraft(fromData(res));
      setShowValidation(false);
      toast.success('Настройки автоответов сохранены');
      void queryClient.invalidateQueries({ queryKey: qk.dashboard });
      void queryClient.invalidateQueries({ queryKey: qk.settings });
    },
    onError: (err) => toast.error('Не удалось сохранить', { description: errorMessage(err) }),
  });

  if (query.isLoading && !query.data) return <PageLoader label="Загрузка настроек автоответов…" />;
  if (query.isError && !query.data) {
    return (
      <Alert tone="error" title="Не удалось загрузить настройки">
        {errorMessage(query.error)}
      </Alert>
    );
  }
  if (!query.data || !draft) return null;

  const data = query.data;
  const d = dashboard.data;
  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));

  const validation: string[] = [];
  if (!draft.replyText.trim()) validation.push('Укажите текст ответа.');
  if (draft.replyText.trim().length > 500) validation.push('Текст ответа не должен превышать 500 символов.');
  if (!draft.greetings.length) validation.push('Добавьте хотя бы один вариант приветствия.');
  if (Number(draft.cooldownSeconds) < DEFAULTS.cooldownMinSeconds) validation.push(`Cooldown не может быть меньше ${DEFAULTS.cooldownMinSeconds} с.`);
  if (parseLoginsInput(draft.whiteList).length > DEFAULTS.maxAudienceEntries) validation.push(`Белый список: не более ${DEFAULTS.maxAudienceEntries} пользователей.`);
  if (parseLoginsInput(draft.blackList).length > DEFAULTS.maxAudienceEntries) validation.push(`Чёрный список: не более ${DEFAULTS.maxAudienceEntries} пользователей.`);
  const whiteCount = parseLoginsInput(draft.whiteList).length;
  const blackCount = parseLoginsInput(draft.blackList).length;

  const onSave = () => {
    if (validation.length) {
      setShowValidation(true);
      toast.error('Проверьте настройки', { description: validation[0] });
      return;
    }
    save.mutate(toBody(draft));
  };

  const onReset = () => {
    setDraft(fromData(data));
    setShowValidation(false);
  };

  const conn = d?.connection;
  const dryRun = d?.automation.dryRun ?? false;

  return (
    <div className="space-y-6">
      <SectionTitle
        title="Автоответы"
        description={`Ответ на приветствие в чате канала. Активный профиль: «${data.profile.name}».`}
        action={
          <>
            {dirty ? <Badge tone="warning">Есть несохранённые изменения</Badge> : null}
            <Button variant="ghost" size="sm" onClick={onReset} disabled={!dirty || save.isPending}>
              <RotateCcw className="size-3.5" /> Сбросить
            </Button>
            <Button size="sm" onClick={onSave} loading={save.isPending} disabled={!dirty && !save.isPending}>
              <Save className="size-4" /> Сохранить
            </Button>
          </>
        }
      />

      {showValidation && validation.length ? (
        <Alert tone="error" title="Исправьте ошибки перед сохранением">
          <ul className="list-disc space-y-0.5 pl-4">
            {validation.map((v) => (
              <li key={v}>{v}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {d && conn && !conn.ready ? (
        <Alert tone="warning" title="Автоответы не будут отправляться, пока подключение не готово">
          {conn.issues[0] ?? 'Подключите канал и дождитесь активных подписок EventSub.'}{' '}
          <Link to="/settings" className="underline">
            Перейти в настройки
          </Link>
        </Alert>
      ) : null}
      {dryRun ? (
        <Alert tone="info" title="Сейчас включён Dry Run">
          Автоответы будут только симулироваться и записываться в историю — реальные сообщения в Twitch не отправляются.
        </Alert>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[0.9fr_1.1fr]">
        <div className="space-y-4">
          <Card>
            <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
              <div className="space-y-1">
                <CardTitle className="flex items-center gap-2">
                  <MessageSquareText className="size-4 text-violet-300" /> Автоответ на приветствия
                </CardTitle>
                <CardDescription>
                  {draft.enabled
                    ? 'Включён: на приветствия зрителей бот отвечает в чате.'
                    : 'Выключен: сообщения чата читаются, но автоответы не создаются.'}
                </CardDescription>
              </div>
              <Switch checked={draft.enabled} onCheckedChange={(v) => update('enabled', v)} aria-label="Включить автоответы" />
            </CardHeader>
            <CardContent className="space-y-4">
              <Field label="Фразы-триггеры" hint="Сообщение считается приветствием, если срабатывает правило чувствительности ниже.">
                <GreetingEditor greetings={draft.greetings} onChange={(next) => update('greetings', next)} disabled={save.isPending} />
              </Field>
              <Field
                label="Текст ответа"
                hint={`${draft.replyText.trim().length}/500 символов. Одинаковые сообщения в один канал Twitch пропускает не чаще раза в ${TWITCH_LIMITS.duplicateMessageSeconds + 1} с — планировщик соблюдает это автоматически.`}
                error={showValidation && !draft.replyText.trim() ? 'Укажите текст ответа' : undefined}
              >
                <Textarea
                  value={draft.replyText}
                  onChange={(e) => update('replyText', e.target.value)}
                  placeholder="hi"
                  maxLength={500}
                  rows={2}
                  aria-label="Текст ответа"
                />
              </Field>
              <ToggleRow
                title="Отвечать на сообщение (reply)"
                description="Ответ привязывается к сообщению зрителя как родительскому. Если Twitch отклонит reply, попробуйте выключить — сообщение уйдёт обычным."
                checked={draft.replyToParent}
                onCheckedChange={(v) => update('replyToParent', v)}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="size-4 text-violet-300" /> Защита от спама
              </CardTitle>
              <CardDescription>Ограничения, чтобы бот не флудил и не получил ограничения от Twitch.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label="Cooldown на зрителя, сек"
                  hint={`Минимум ${DEFAULTS.cooldownMinSeconds} с. Повторно одному и тому же зрителю бот ответит не раньше, чем через это время.`}
                  error={showValidation && Number(draft.cooldownSeconds) < DEFAULTS.cooldownMinSeconds ? `Минимум ${DEFAULTS.cooldownMinSeconds} с` : undefined}
                >
                  <Input
                    type="number"
                    min={DEFAULTS.cooldownMinSeconds}
                    max={86400}
                    value={Number.isFinite(Number(draft.cooldownSeconds)) ? draft.cooldownSeconds : ''}
                    onChange={(e) => update('cooldownSeconds', e.target.value === '' ? 0 : Number(e.target.value))}
                  />
                </Field>
                <Field label="Чувствительность" hint={SENSITIVITY_LABELS[draft.sensitivity].description}>
                  <Select value={draft.sensitivity} onValueChange={(v) => update('sensitivity', v as Sensitivity)}>
                    <SelectTrigger aria-label="Чувствительность">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(SENSITIVITY_LABELS) as Sensitivity[]).map((key) => (
                        <SelectItem key={key} value={key}>
                          {SENSITIVITY_LABELS[key].title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              <ToggleRow
                title="Учитывать регистр"
                description="Если выключено, «Hi», «HI» и «hi» считаются одинаковыми."
                checked={draft.caseSensitive}
                onCheckedChange={(v) => update('caseSensitive', v)}
              />
              <div className="rounded-xl border border-border/70 bg-black/20 p-4">
                <div className="mb-2 flex items-center justify-between gap-2 text-sm font-medium">
                  <span className="inline-flex items-center gap-2">
                    <FlaskConical className="size-4 text-violet-300" /> Примеры срабатывания
                  </span>
                  <Badge tone="neutral">
                    <Timer className="size-3" /> cooldown {Math.max(0, Number(draft.cooldownSeconds) || 0)} с
                  </Badge>
                </div>
                <ul className="space-y-1 text-[13px] text-muted-foreground">
                  {['hi', 'Hi chat!', 'hello everyone', 'this', 'привет 👋', '/me hi'].map((sample) => {
                    const r = matchGreeting(sample, { greetings: cleanGreetings(draft.greetings), sensitivity: draft.sensitivity, caseSensitive: draft.caseSensitive });
                    return (
                      <li key={sample} className="flex items-center justify-between gap-3">
                        <span className="mono truncate text-foreground/80">{sample}</span>
                        <span className={r.matched ? 'shrink-0 text-emerald-300' : 'shrink-0 text-muted-foreground/70'}>{r.matched ? 'ответит' : 'пропустит'}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Users className="size-4 text-violet-300" /> Кому отвечать
              </CardTitle>
              <CardDescription>Выберите, отвечать всем зрителям или только из белого списка. Чёрный список имеет приоритет всегда.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Аудитория автоответов">
                {(
                  [
                    { value: 'all', title: 'Всем зрителям', text: 'Отвечать на приветствия любого пользователя, кроме чёрного списка.', icon: Users },
                    { value: 'selected', title: 'Только выбранным', text: 'Отвечать только тем, кто добавлен в белый список.', icon: UserCheck },
                  ] as const
                ).map((opt) => {
                  const active = draft.audienceMode === opt.value;
                  const Icon = opt.icon;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => update('audienceMode', opt.value)}
                      className={cn(
                        'rounded-xl border p-3.5 text-left transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring/70',
                        active ? 'border-violet-400/50 bg-violet-500/[0.12] shadow-[inset_0_0_0_1px_rgba(167,139,250,0.25)]' : 'border-border/70 bg-black/15 hover:border-violet-400/25',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 text-sm font-medium">
                          <Icon className={cn('size-4', active ? 'text-violet-300' : 'text-muted-foreground')} /> {opt.title}
                        </span>
                        {active ? <BadgeCheck className="size-4 text-violet-300" /> : null}
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{opt.text}</p>
                    </button>
                  );
                })}
              </div>

              <div className="grid gap-3 lg:grid-cols-2">
                <div className="space-y-2 rounded-xl border border-border/70 bg-black/15 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-sm font-medium">
                      <UserCheck className="size-4 text-emerald-300" /> Белый список
                    </span>
                    <Badge tone={draft.audienceMode === 'selected' ? 'info' : 'muted'}>{draft.audienceMode === 'selected' ? 'активен' : 'не используется'}</Badge>
                  </div>
                  <Textarea
                    value={draft.whiteList}
                    onChange={(e) => update('whiteList', e.target.value)}
                    placeholder={'один Twitch-ник на строку\nнапример:\nstreamer_friend'}
                    rows={6}
                    className="mono text-[13px]"
                    aria-label="Белый список"
                    disabled={save.isPending}
                  />
                  <p className="text-xs text-muted-foreground">
                    {whiteCount} {pluralRu(whiteCount, 'пользователь', 'пользователя', 'пользователей')}. Ники можно вводить через запятую, пробел или с новой строки; @ и ссылки на twitch.tv отбрасываются.
                  </p>
                </div>
                <div className="space-y-2 rounded-xl border border-border/70 bg-black/15 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-sm font-medium">
                      <Ban className="size-4 text-red-300" /> Чёрный список
                    </span>
                    <Badge tone="muted">приоритет выше белого</Badge>
                  </div>
                  <Textarea
                    value={draft.blackList}
                    onChange={(e) => update('blackList', e.target.value)}
                    placeholder={'один Twitch-ник на строку\nнапример:\ntroll_account'}
                    rows={6}
                    className="mono text-[13px]"
                    aria-label="Чёрный список"
                    disabled={save.isPending}
                  />
                  <p className="text-xs text-muted-foreground">
                    {blackCount} {pluralRu(blackCount, 'пользователь', 'пользователя', 'пользователей')}. Этим зрителям бот не отвечает никогда, даже если они в белом списке.
                  </p>
                </div>
              </div>
              {draft.audienceMode === 'selected' && whiteCount === 0 ? (
                <Alert tone="warning" title="Белый список пуст">
                  В режиме «Только выбранным» автоответы не будут срабатывать, пока вы не добавите хотя бы одного пользователя.
                </Alert>
              ) : null}
            </CardContent>
          </Card>

          <PhraseTester draft={draft} />

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ShieldAlert className="size-4 text-violet-300" /> Ограничения Twitch
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-[13px] leading-relaxed text-muted-foreground">
              <p>
                <span className="text-foreground/90">Частота:</span> не более {TWITCH_LIMITS.chatMessagesPer30s} сообщений за 30 секунд на канал (лимит
                Twitch). Свой лимит можно задать в «Настройках» → «Лимиты».
              </p>
              <p>
                <span className="text-foreground/90">Одинаковый текст:</span> Twitch отклоняет повторную отправку того же текста в течение{' '}
                {TWITCH_LIMITS.duplicateMessageSeconds} с. Планировщик выдерживает паузу минимум {TWITCH_LIMITS.duplicateMessageSeconds + 1} с между
                одинаковыми сообщениями (включая приветствия и автоответы вместе).
              </p>
              <p>
                <span className="text-foreground/90">Права:</span> отправка работает, если аккаунт, через который выполнен вход, является владельцем
                канала, модератором или VIP. Иначе Twitch вернёт ошибку — она попадёт в историю с понятным объяснением.
              </p>
              <p>
                <span className="text-foreground/90">Ответы на собственные сообщения:</span> бот игнорирует сообщения, отправленные с аккаунта
                панели, и служебные <span className="mono">user_intro</span>.
              </p>
            </CardContent>
            <CardFooter>
              <span className="text-xs text-muted-foreground">Не забудьте сохранить изменения.</span>
              <Button className="ml-auto" size="sm" onClick={onSave} loading={save.isPending} disabled={!dirty}>
                <Save className="size-4" /> Сохранить
              </Button>
            </CardFooter>
          </Card>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Clock, Gauge, History as HistoryIcon, Save, ShieldCheck, Timer } from 'lucide-react';
import { DEFAULTS, TWITCH_LIMITS, type SettingsData } from '@twitch-hi/shared';
import { api, errorMessage } from '@/lib/api';
import { qk } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { Alert } from '@/components/ui/misc';

interface Draft {
  rateLimitPer30s: string;
  duplicateGuardSeconds: string;
  eventMaxAgeSeconds: string;
  historyRetentionDays: string;
}

function toDraft(d: SettingsData['settings']): Draft {
  return {
    rateLimitPer30s: String(d.rateLimitPer30s),
    duplicateGuardSeconds: String(d.duplicateGuardSeconds),
    eventMaxAgeSeconds: String(d.eventMaxAgeSeconds),
    historyRetentionDays: String(d.historyRetentionDays),
  };
}

export function LimitsTab({ data, onData }: { data: SettingsData; onData: (fn: (prev: SettingsData) => SettingsData) => void }) {
  const queryClient = useQueryClient();
  const server = useMemo(() => toDraft(data.settings), [data.settings]);
  const [draft, setDraft] = useState<Draft>(server);
  const [errors, setErrors] = useState<Partial<Record<keyof Draft, string>>>({});
  const dirty = JSON.stringify(draft) !== JSON.stringify(server);

  useEffect(() => {
    if (!dirty) setDraft(server);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server]);

  const patch = useMutation({
    mutationFn: (body: Record<string, number>) => api<SettingsData>('/api/settings', { method: 'PATCH', body }),
    onSuccess: (res) => {
      onData(() => res);
      queryClient.setQueryData(qk.settings, res);
      setDraft(toDraft(res.settings));
      setErrors({});
      toast.success('Лимиты сохранены', { description: 'Новые значения применяются к следующими отправкам и запускам.' });
      void queryClient.invalidateQueries({ queryKey: qk.dashboard });
      void queryClient.invalidateQueries({ queryKey: ['history'] });
    },
    onError: (err) => toast.error('Не удалось сохранить лимиты', { description: errorMessage(err) }),
  });

  const validate = (): { ok: boolean; body?: Record<string, number> } => {
    const next: Partial<Record<keyof Draft, string>> = {};
    const parse = (key: keyof Draft, min: number, max: number, label: string): number | null => {
      const raw = draft[key].trim();
      const n = Number(raw);
      if (raw === '' || !Number.isInteger(n) || n < min || n > max) {
        next[key] = `${label}: целое число от ${min} до ${max}.`;
        return null;
      }
      return n;
    };
    const rate = parse('rateLimitPer30s', 1, TWITCH_LIMITS.chatMessagesPer30s, 'Лимит');
    const dup = parse('duplicateGuardSeconds', TWITCH_LIMITS.duplicateMessageSeconds + 1, 120, 'Пауза');
    const age = parse('eventMaxAgeSeconds', 5, 300, 'Возраст события');
    const retention = parse('historyRetentionDays', 1, 365, 'Срок хранения');
    setErrors(next);
    if (Object.keys(next).length) return { ok: false };
    const body: Record<string, number> = {};
    if (rate !== null && String(rate) !== server.rateLimitPer30s) body.rateLimitPer30s = rate;
    if (dup !== null && String(dup) !== server.duplicateGuardSeconds) body.duplicateGuardSeconds = dup;
    if (age !== null && String(age) !== server.eventMaxAgeSeconds) body.eventMaxAgeSeconds = age;
    if (retention !== null && String(retention) !== server.historyRetentionDays) body.historyRetentionDays = retention;
    return { ok: true, body };
  };

  const save = () => {
    const res = validate();
    if (!res.ok) {
      toast.error('Проверьте значения лимитов');
      return;
    }
    if (!res.body || !Object.keys(res.body).length) return;
    patch.mutate(res.body);
  };

  const resetDefaults = () => {
    setDraft({
      rateLimitPer30s: String(DEFAULTS.rateLimitPer30s),
      duplicateGuardSeconds: String(DEFAULTS.duplicateGuardSeconds),
      eventMaxAgeSeconds: String(DEFAULTS.eventMaxAgeSeconds),
      historyRetentionDays: String(DEFAULTS.historyRetentionDays),
    });
    setErrors({});
  };

  const update = (key: keyof Draft, value: string) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const rateNum = Math.max(0, Number(draft.rateLimitPer30s) || 0);
  const dupNum = Math.max(0, Number(draft.duplicateGuardSeconds) || 0);

  return (
    <div className="space-y-4">
      <Alert tone="info" title="Жёсткие лимиты Twitch соблюдаются всегда">
        Планировщик никогда не отправит больше {TWITCH_LIMITS.chatMessagesPer30s} сообщений за 30 секунд и не повторит тот же текст в тот же канал
        чаще, чем раз в {TWITCH_LIMITS.duplicateMessageSeconds} секунд (на практике — минимум {TWITCH_LIMITS.duplicateMessageSeconds + 1} с). Настройки ниже
        могут только ужесточить эти ограничения, но не ослабить их.
      </Alert>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Gauge className="size-4 text-violet-300" /> Частота отправки
            </CardTitle>
            <CardDescription>Общий лимит сообщений на канал для автоответов и приветствий вместе.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field
              label="Сообщений за 30 секунд"
              error={errors.rateLimitPer30s}
              hint={`От 1 до ${TWITCH_LIMITS.chatMessagesPer30s} (лимит Twitch — ${TWITCH_LIMITS.chatMessagesPer30s}). По умолчанию ${DEFAULTS.rateLimitPer30s}.`}
              action={<Badge tone="neutral">сейчас: {data.settings.rateLimitPer30s}</Badge>}
            >
              <Input
                type="number"
                min={1}
                max={TWITCH_LIMITS.chatMessagesPer30s}
                value={draft.rateLimitPer30s}
                onChange={(e) => update('rateLimitPer30s', e.target.value)}
                aria-invalid={!!errors.rateLimitPer30s}
              />
            </Field>
            <div className="rounded-xl border border-border/70 bg-black/15 p-4 text-[13px] leading-relaxed text-muted-foreground">
              При лимите <span className="text-foreground/90">{rateNum || '—'} сообщ. / 30 с</span> очередь из 20 сообщений растянется минимум на{' '}
              <span className="text-foreground/90">{rateNum > 0 ? Math.ceil(20 / Math.min(rateNum, TWITCH_LIMITS.chatMessagesPer30s)) * 30 - 30 : '—'} с</span>{' '}
              (без учёта задержек получателей и паузы одинаковых текстов).
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Timer className="size-4 text-violet-300" /> Защита от одинаковых сообщений
            </CardTitle>
            <CardDescription>Пауза между отправками одного и того же текста в один канал (ключ — канал + текст).</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field
              label="Пауза между одинаковыми текстами, сек"
              error={errors.duplicateGuardSeconds}
              hint={`От ${TWITCH_LIMITS.duplicateMessageSeconds + 1} до 120 секунд. По умолчанию ${DEFAULTS.duplicateGuardSeconds} с.`}
              action={<Badge tone="neutral">сейчас: {data.settings.duplicateGuardSeconds} с</Badge>}
            >
              <Input
                type="number"
                min={TWITCH_LIMITS.duplicateMessageSeconds + 1}
                max={120}
                value={draft.duplicateGuardSeconds}
                onChange={(e) => update('duplicateGuardSeconds', e.target.value)}
                aria-invalid={!!errors.duplicateGuardSeconds}
              />
            </Field>
            <div className="rounded-xl border border-border/70 bg-black/15 p-4 text-[13px] leading-relaxed text-muted-foreground">
              Действует сквозным образом: если автоответ «hi» ушёл только что, приветствие с тем же текстом «hi» будет ждать как минимум{' '}
              <span className="text-foreground/90">{dupNum || '—'} с</span>. Это предотвращает ошибку Twitch <span className="mono text-xs">msg_duplicate</span>.
              Учитываются и сообщения, отправленные до перезапуска.
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Clock className="size-4 text-violet-300" /> Устаревшие события
            </CardTitle>
            <CardDescription>Защита от обработки старых сообщений чата после сбоев доставки.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field
              label="Максимальный возраст события, сек"
              error={errors.eventMaxAgeSeconds}
              hint={`От 5 до 300 секунд. По умолчанию ${DEFAULTS.eventMaxAgeSeconds} с. Сообщения чата старше этого возраста не получают автоответ.`}
              action={<Badge tone="neutral">сейчас: {data.settings.eventMaxAgeSeconds} с</Badge>}
            >
              <Input
                type="number"
                min={5}
                max={300}
                value={draft.eventMaxAgeSeconds}
                onChange={(e) => update('eventMaxAgeSeconds', e.target.value)}
                aria-invalid={!!errors.eventMaxAgeSeconds}
              />
            </Field>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Слишком поздний автоответ выглядит странно в чате, а после простоя сервера Twitch может дослать накопившиеся события. Устаревшие
              сообщения фиксируются в истории как пропущенные с причиной, но не отправляются.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HistoryIcon className="size-4 text-violet-300" /> Срок хранения истории
            </CardTitle>
            <CardDescription>Как долго хранятся записи журнала действий, запуски приветствий и детали отправки.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field
              label="Хранить историю, дней"
              error={errors.historyRetentionDays}
              hint={`От 1 до 365 дней. По умолчанию ${DEFAULTS.historyRetentionDays} дней. Старые записи удаляются автоматически при обслуживании.`}
              action={<Badge tone="neutral">сейчас: {data.settings.historyRetentionDays} дн.</Badge>}
            >
              <Input
                type="number"
                min={1}
                max={365}
                value={draft.historyRetentionDays}
                onChange={(e) => update('historyRetentionDays', e.target.value)}
                aria-invalid={!!errors.historyRetentionDays}
              />
            </Field>
            <p className="text-xs leading-relaxed text-muted-foreground">
              История используется для разбора ошибок и статистики. Экспортируйте важные данные в CSV или JSON заранее: после истечения срока записи
              удаляются безвозвратно.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardFooter className="justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <ShieldCheck className="size-3.5 text-violet-300" />
            {dirty ? 'Есть несохранённые изменения.' : 'Все изменения сохранены.'}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" onClick={resetDefaults} disabled={patch.isPending}>
              Значения по умолчанию
            </Button>
            <Button variant="ghost" size="sm" onClick={() => { setDraft(server); setErrors({}); }} disabled={!dirty || patch.isPending}>
              Сбросить
            </Button>
            <Button size="sm" onClick={save} loading={patch.isPending} disabled={!dirty}>
              <Save className="size-4" /> Сохранить лимиты
            </Button>
          </div>
        </CardFooter>
      </Card>
    </div>
  );
}

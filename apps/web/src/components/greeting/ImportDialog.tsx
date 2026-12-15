import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, FileUp, Info, Upload } from 'lucide-react';
import { DEFAULTS, TWITCH_LOGIN_RE, normalizeLogin, type ImportEntry } from '@twitch-hi/shared';
import { api, errorMessage } from '@/lib/api';
import { cn, pluralRu } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/input';
import { Alert } from '@/components/ui/misc';

interface ImportResult {
  added: number;
  updated: number;
  skipped: number;
  skippedList: Array<{ login: string; reason: string }>;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',' || c === ';' || c === '\t') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') field += c;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function parseBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  if (['true', '1', 'yes', 'y', 'да', 'вкл', 'on'].includes(s)) return true;
  if (['false', '0', 'no', 'n', 'нет', 'выкл', 'off'].includes(s)) return false;
  return undefined;
}

function parseInt0(v: unknown, min: number, max: number): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  if (!Number.isInteger(n) || n < min || n > max) return undefined;
  return n;
}

function cleanEntry(raw: Record<string, unknown>): { entry?: ImportEntry; error?: string } {
  const loginRaw = raw.login ?? raw.user ?? raw.username ?? raw.nick ?? raw['ник'] ?? raw['логин'];
  const login = normalizeLogin(String(loginRaw ?? ''));
  if (!TWITCH_LOGIN_RE.test(login)) return { error: 'некорректный ник' };
  const dn = raw.displayName ?? raw.display_name ?? raw.name ?? raw['имя'];
  const msg = raw.message ?? raw.text ?? raw['сообщение'];
  const delayRaw = raw.delaySeconds ?? raw.delay_seconds ?? raw.delay ?? raw['задержка'];
  const orderRaw = raw.sortOrder ?? raw.sort_order ?? raw.order ?? raw['порядок'];
  const enabledRaw = raw.enabled ?? raw['включен'];
  const entry: ImportEntry = { login };
  if (dn !== undefined && dn !== null && String(dn).trim()) entry.displayName = String(dn).trim().slice(0, 50);
  if (msg !== undefined && msg !== null && String(msg).trim()) {
    const text = String(msg).trim();
    if (text.length > 500) return { error: 'сообщение длиннее 500 символов' };
    entry.message = text;
  }
  if (delayRaw !== undefined && delayRaw !== null && String(delayRaw).trim() !== '') {
    const d = parseInt0(delayRaw, 0, 3600);
    if (d === undefined) return { error: 'задержка должна быть целым числом 0–3600' };
    entry.delaySeconds = d;
  }
  if (orderRaw !== undefined && orderRaw !== null && String(orderRaw).trim() !== '') {
    const o = parseInt0(orderRaw, 0, 100000);
    if (o !== undefined) entry.sortOrder = o;
  }
  const en = parseBool(enabledRaw);
  if (en !== undefined) entry.enabled = en;
  return { entry };
}

function parseImportText(text: string): { entries: ImportEntry[]; errors: string[]; format: 'json' | 'csv' } {
  const trimmed = text.trim();
  const entries: ImportEntry[] = [];
  const errors: string[] = [];
  if (!trimmed) return { entries, errors, format: 'csv' };

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    let data: unknown;
    try {
      data = JSON.parse(trimmed);
    } catch {
      return { entries, errors: ['Некорректный JSON: проверьте синтаксис файла.'], format: 'json' };
    }
    const list = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as any).entries) ? (data as any).entries : null;
    if (!list) return { entries, errors: ['JSON должен быть массивом объектов с полем login или объектом { "entries": [...] }.'], format: 'json' };
    list.forEach((item: unknown, idx: number) => {
      if (!item || typeof item !== 'object') {
        errors.push(`Запись ${idx + 1}: ожидался объект`);
        return;
      }
      const r = cleanEntry(item as Record<string, unknown>);
      if (r.entry) entries.push(r.entry);
      else errors.push(`Запись ${idx + 1}: ${r.error}`);
    });
    return { entries, errors, format: 'json' };
  }

  const rows = parseCsv(trimmed);
  if (!rows.length) return { entries, errors, format: 'csv' };
  const first = rows[0].map((c) => c.trim().toLowerCase());
  const known = ['login', 'user', 'username', 'ник', 'логин', 'display_name', 'displayname', 'message', 'delay_seconds', 'enabled', 'sort_order'];
  const hasHeader = first.some((c) => known.includes(c)) && first.includes(first.find((c) => ['login', 'user', 'username', 'ник', 'логин'].includes(c)) ?? '');
  const idx = (names: string[]) => (hasHeader ? rows[0].findIndex((c) => names.includes(c.trim().toLowerCase())) : -1);
  const iLogin = hasHeader ? idx(['login', 'user', 'username', 'ник', 'логин']) : 0;
  const iName = hasHeader ? idx(['display_name', 'displayname', 'name', 'имя']) : 1;
  const iMsg = hasHeader ? idx(['message', 'text', 'сообщение']) : 2;
  const iDelay = hasHeader ? idx(['delay_seconds', 'delayseconds', 'delay', 'задержка']) : 3;
  const iEnabled = hasHeader ? idx(['enabled', 'включен']) : 4;
  const iOrder = hasHeader ? idx(['sort_order', 'sortorder', 'order', 'порядок']) : 5;
  const dataRows = hasHeader ? rows.slice(1) : rows;
  if (iLogin < 0) return { entries, errors: ['В CSV не найден столбец login.'], format: 'csv' };
  dataRows.forEach((r, n) => {
    const raw: Record<string, unknown> = { login: r[iLogin] ?? '' };
    if (iName >= 0) raw.displayName = r[iName];
    if (iMsg >= 0) raw.message = r[iMsg];
    if (iDelay >= 0) raw.delaySeconds = r[iDelay];
    if (iEnabled >= 0) raw.enabled = r[iEnabled];
    if (iOrder >= 0) raw.sortOrder = r[iOrder];
    const res = cleanEntry(raw);
    if (res.entry) entries.push(res.entry);
    else errors.push(`Строка ${n + (hasHeader ? 2 : 1)}: ${res.error}`);
  });
  return { entries, errors, format: 'csv' };
}

export function ImportDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [fileError, setFileError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setText('');
    setFileName(null);
    setMode('merge');
    setFileError(null);
    setResult(null);
    if (fileRef.current) fileRef.current.value = '';
  }, [open]);

  const parsed = useMemo(() => (text.trim() ? parseImportText(text) : null), [text]);
  const uniqueEntries = useMemo(() => {
    const map = new Map<string, ImportEntry>();
    for (const e of parsed?.entries ?? []) map.set(e.login, e);
    return Array.from(map.values());
  }, [parsed]);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    setFileError(null);
    if (file.size > DEFAULTS.importMaxBytes) {
      setFileError(`Файл больше ${Math.round(DEFAULTS.importMaxBytes / 1024)} КБ. Разделите список на части.`);
      setText('');
      return;
    }
    try {
      setText(await file.text());
    } catch {
      setFileError('Не удалось прочитать файл.');
    }
  };

  const run = useMutation({
    mutationFn: () => api<ImportResult>('/api/greeting/targets/import', { method: 'POST', body: { mode, entries: uniqueEntries } }),
    onSuccess: (res) => {
      setResult(res);
      toast.success(`Импорт завершён: добавлено ${res.added}, обновлено ${res.updated}${res.skipped ? `, пропущено ${res.skipped}` : ''}`);
      onDone();
    },
    onError: (err) => toast.error('Не удалось импортировать', { description: errorMessage(err) }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        title="Импорт получателей"
        description="Загрузите CSV или JSON-файл, либо вставьте содержимое в поле ниже. Поддерживаются колонки login, display_name, message, delay_seconds, enabled, sort_order."
      >
        {result ? (
          <div className="space-y-4">
            <Alert
              tone={result.added + result.updated > 0 ? 'success' : 'warning'}
              title={`Готово: добавлено ${result.added}, обновлено ${result.updated}, пропущено ${result.skipped}`}
            >
              Изменения применены к активному профилю.
            </Alert>
            {result.skippedList.length ? (
              <div className="rounded-xl border border-border/70 bg-black/20 p-3 text-[13px]">
                <div className="mb-1 font-medium">Пропущенные записи ({result.skippedList.length})</div>
                <ul className="max-h-44 space-y-0.5 overflow-y-auto text-xs text-muted-foreground">
                  {result.skippedList.map((s, i) => (
                    <li key={`${s.login}-${i}`} className="flex items-center justify-between gap-3">
                      <span className="mono text-foreground/80">{s.login || '—'}</span>
                      <span>{s.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>
                <CheckCircle2 className="size-4" /> Готово
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <label
                htmlFor="import-file"
                className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-violet-400/30 bg-violet-500/[0.04] px-4 py-6 text-center transition-colors hover:bg-violet-500/[0.08]"
              >
                <FileUp className="size-6 text-violet-300" />
                <span className="text-sm font-medium">{fileName ? `Выбран файл: ${fileName}` : 'Выбрать CSV или JSON файл'}</span>
                <span className="text-xs text-muted-foreground">до {Math.round(DEFAULTS.importMaxBytes / 1024)} КБ · максимум {DEFAULTS.maxImportEntries} записей</span>
                <input
                  id="import-file"
                  ref={fileRef}
                  type="file"
                  accept=".csv,.json,.txt,text/csv,application/json,text/plain"
                  className="sr-only"
                  onChange={(e) => void onFile(e.target.files?.[0])}
                />
              </label>
              {fileError ? <p className="mt-2 text-xs text-red-300">{fileError}</p> : null}
            </div>

            <Field label="Или вставьте содержимое файла" hint="CSV с заголовком (login,message,delay_seconds…) или JSON-массив объектов. Без заголовка CSV: login, display_name, message, delay_seconds, enabled, sort_order.">
              <Textarea
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setFileName(null);
                }}
                rows={7}
                className="mono text-[12px]"
                placeholder={'login,display_name,message,delay_seconds,enabled\nfriend_one,Друг,"Привет, {name}!",10,true\nfriend_two,,hi,5,true'}
                aria-label="Содержимое импорта"
              />
            </Field>

            {parsed ? (
              <div className="space-y-2 rounded-xl border border-border/70 bg-black/20 p-3.5">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Info className="size-4 text-violet-300" />
                  <span className="font-medium">Предпросмотр:</span>
                  <span>
                    {uniqueEntries.length} {pluralRu(uniqueEntries.length, 'запись', 'записи', 'записей')} к импорту
                  </span>
                  <span className="text-muted-foreground">· формат {parsed.format.toUpperCase()}</span>
                  {parsed.errors.length ? <span className="text-amber-300">· ошибок: {parsed.errors.length}</span> : null}
                </div>
                {uniqueEntries.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {uniqueEntries.slice(0, 12).map((e) => (
                      <span key={e.login} className="mono rounded-full border border-border bg-white/[0.03] px-2 py-0.5 text-xs text-foreground/80">
                        @{e.login}
                      </span>
                    ))}
                    {uniqueEntries.length > 12 ? <span className="px-1 text-xs text-muted-foreground">и ещё {uniqueEntries.length - 12}…</span> : null}
                  </div>
                ) : null}
                {parsed.errors.length ? (
                  <ul className="max-h-28 space-y-0.5 overflow-y-auto text-xs leading-relaxed text-amber-200/85">
                    {parsed.errors.slice(0, 30).map((e, i) => (
                      <li key={i}>• {e}</li>
                    ))}
                    {parsed.errors.length > 30 ? <li>…и ещё {parsed.errors.length - 30}</li> : null}
                  </ul>
                ) : null}
              </div>
            ) : null}

            <div>
              <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Режим импорта</div>
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Режим импорта">
                {(
                  [
                    { value: 'merge', title: 'Объединить', text: 'Новые пользователи добавляются, существующие обновляются по указанным полям. Остальные остаются.' },
                    { value: 'replace', title: 'Заменить список', text: 'Текущий список получателей полностью заменяется содержимым файла.' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={mode === opt.value}
                    onClick={() => setMode(opt.value)}
                    className={cn(
                      'rounded-xl border p-3 text-left transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring/70',
                      mode === opt.value
                        ? opt.value === 'replace'
                          ? 'border-red-400/50 bg-red-500/[0.08]'
                          : 'border-violet-400/50 bg-violet-500/[0.12]'
                        : 'border-border/70 bg-black/15 hover:border-violet-400/25',
                    )}
                  >
                    <div className="text-sm font-medium">{opt.title}</div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{opt.text}</p>
                  </button>
                ))}
              </div>
              {mode === 'replace' ? (
                <Alert tone="warning" className="mt-2" title="Внимание: текущий список будет удалён">
                  Все получатели активного профиля, которых нет в импортируемом файле, будут удалены. История запусков сохранится.
                </Alert>
              ) : null}
            </div>

            <DialogFooter>
              <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={run.isPending}>
                Отмена
              </Button>
              <Button onClick={() => run.mutate()} loading={run.isPending} disabled={!uniqueEntries.length || uniqueEntries.length > DEFAULTS.maxImportEntries} variant={mode === 'replace' ? 'destructive' : 'default'}>
                <Upload className="size-4" /> {mode === 'replace' ? 'Заменить список' : 'Импортировать'}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

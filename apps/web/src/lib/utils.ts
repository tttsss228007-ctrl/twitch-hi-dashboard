import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

const dateTimeFmt = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dateTimeShortFmt = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });

export function fmtDateTime(value: string | number | Date | null | undefined): string {
  const d = toDate(value);
  return d ? dateTimeFmt.format(d) : '—';
}

export function fmtDateTimeShort(value: string | number | Date | null | undefined): string {
  const d = toDate(value);
  return d ? dateTimeShortFmt.format(d) : '—';
}

export function fmtTime(value: string | number | Date | null | undefined): string {
  const d = toDate(value);
  return d ? timeFmt.format(d) : '—';
}

export function fmtDate(value: string | number | Date | null | undefined): string {
  const d = toDate(value);
  return d ? dateFmt.format(d) : '—';
}

/** "5 с назад", "3 мин назад", "2 ч назад" — or "только что". */
export function fmtRelative(value: string | number | Date | null | undefined, now = Date.now()): string {
  const d = toDate(value);
  if (!d) return '—';
  const diff = Math.round((now - d.getTime()) / 1000);
  if (diff < 0) {
    const future = Math.abs(diff);
    if (future < 60) return `через ${future} с`;
    if (future < 3600) return `через ${Math.round(future / 60)} мин`;
    return `через ${Math.round(future / 3600)} ч`;
  }
  if (diff < 5) return 'только что';
  if (diff < 60) return `${diff} с назад`;
  if (diff < 3600) return `${Math.floor(diff / 60)} мин назад`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)} ч назад`;
  return `${Math.floor(diff / 86_400)} дн назад`;
}

export function fmtDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  if (m < 60) return rest ? `${m} мин ${rest} с` : `${m} мин`;
  const h = Math.floor(m / 60);
  return `${h} ч ${m % 60} мин`;
}

export function fmtEta(ms: number): string {
  return ms > 0 ? `${fmtDuration(Math.ceil(ms / 1000))}` : 'сейчас';
}

export function pluralRu(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/** Splits a textarea / pasted list into normalised logins (one per line, comma or space separated). */
export function parseLoginsInput(raw: string): string[] {
  const parts = raw
    .split(/[\s,;]+/)
    .map((p) => p.trim().replace(/^@+/, '').replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '').replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);
  return Array.from(new Set(parts));
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function shortId(id: string | null | undefined, len = 8): string {
  if (!id) return '—';
  return id.length > len ? id.slice(0, len) : id;
}

export type Tone = 'neutral' | 'violet' | 'success' | 'error' | 'warning' | 'info' | 'muted';

export function resultTone(result: string): Tone {
  switch (result) {
    case 'sent':
    case 'ok':
    case 'completed':
      return 'success';
    case 'error':
    case 'dropped':
      return 'error';
    case 'warning':
    case 'paused':
      return 'warning';
    case 'simulated':
      return 'violet';
    case 'queued':
    case 'started':
      return 'info';
    case 'skipped':
    case 'cancelled':
      return 'muted';
    default:
      return 'neutral';
  }
}

export function itemStatusTone(status: string): Tone {
  switch (status) {
    case 'sent':
      return 'success';
    case 'error':
      return 'error';
    case 'simulated':
      return 'violet';
    case 'sending':
      return 'info';
    case 'skipped':
      return 'muted';
    default:
      return 'neutral';
  }
}

export type Sensitivity = 'whole_message' | 'word' | 'substring';

export interface MatcherOptions {
  greetings: string[];
  sensitivity: Sensitivity;
  caseSensitive: boolean;
}

export interface MatchResult {
  matched: boolean;
  term?: string;
  index?: number;
}

const EDGE_JUNK = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF\u00AD]/g;

/**
 * Normalises chat text before matching: NFKC, strips the /me prefix, removes
 * zero-width characters, collapses whitespace and optionally lowercases.
 * Locale-independent toLowerCase() is used on purpose (no Turkish-I surprises).
 */
export function normalizeText(input: string, caseSensitive = false): string {
  let text = String(input ?? '').normalize('NFKC');
  text = text.replace(/^\s*\/me\s+/i, '');
  text = text.replace(ZERO_WIDTH, '');
  if (!caseSensitive) text = text.toLowerCase();
  return text.replace(/\s+/g, ' ').trim();
}

function stripEdges(text: string): string {
  return text.replace(EDGE_JUNK, '').replace(/\s+/g, ' ').trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Validates and cleans a list of greeting variants. */
export function cleanGreetings(greetings: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of greetings) {
    const cleaned = String(raw ?? '').replace(/\s+/g, ' ').trim();
    const key = cleaned.toLowerCase();
    if (!cleaned || seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

export function matchGreeting(text: string, opts: MatcherOptions): MatchResult {
  const normalized = normalizeText(text, opts.caseSensitive);
  if (!normalized) return { matched: false };

  const terms = cleanGreetings(opts.greetings ?? []);
  for (const rawTerm of terms) {
    const term = normalizeText(rawTerm, opts.caseSensitive);
    if (!term) continue;

    if (opts.sensitivity === 'whole_message') {
      if (stripEdges(normalized) === stripEdges(term)) return { matched: true, term: rawTerm, index: 0 };
      continue;
    }

    if (opts.sensitivity === 'word') {
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}_])${escapeRegExp(term).replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}_])`,
        'u',
      );
      const m = pattern.exec(normalized);
      if (m) return { matched: true, term: rawTerm, index: m.index };
      continue;
    }

    // substring
    const idx = normalized.indexOf(term);
    if (idx !== -1) return { matched: true, term: rawTerm, index: idx };
  }
  return { matched: false };
}

export const SENSITIVITY_LABELS: Record<Sensitivity, { title: string; description: string }> = {
  whole_message: {
    title: 'Только всё сообщение',
    description: '«hi!» — сработает, «this» и «hi chat» — нет.',
  },
  word: {
    title: 'Отдельное слово или фраза',
    description: '«hi chat» — сработает, «this» — нет. Рекомендуемый режим.',
  },
  substring: {
    title: 'Подстрока',
    description: '«this» тоже сработает. Возможны ложные срабатывания.',
  },
};

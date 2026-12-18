/** Pure helpers for the dashboard (filtering, sorting, grouping): unit-tested. */
import { dueSortKey } from '../shared/srs';
import type { VocabWord, WordStatus } from '../shared/vocab';
import { fmtDate, t } from '../shared/i18n';
import type { StudyLang } from '../shared/languages';

export type SortKey = 'newest' | 'oldest' | 'frequent' | 'due' | 'alpha';
export const SORT_KEYS: SortKey[] = ['newest', 'oldest', 'frequent', 'due', 'alpha'];
export const sortLabel = (k: SortKey) => t().sort[k];

export interface Filters {
  query: string;
  status: WordStatus | 'all';
  videoId: string | 'all';
  sort: SortKey;
}

/** Frequency = times seen in subtitles you watched + times you looked the word up. */
export const frequency = (w: VocabWord) => w.encounters + w.lookups;

export function filterWords(words: VocabWord[], f: Filters): VocabWord[] {
  const q = f.query.trim().toLowerCase();
  return words.filter((w) =>
    (f.status === 'all' || w.status === f.status)
    && (f.videoId === 'all' || w.contexts.some((c) => c.videoId === f.videoId))
    && (!q || w.id.includes(q) || w.translation.toLowerCase().includes(q)
      || w.contexts.some((c) => c.sentence.toLowerCase().includes(q) || c.videoTitle.toLowerCase().includes(q))));
}

export function sortWords(words: VocabWord[], sort: SortKey): VocabWord[] {
  const out = [...words];
  switch (sort) {
    case 'newest': return out.sort((a, b) => b.addedAt - a.addedAt);
    case 'oldest': return out.sort((a, b) => a.addedAt - b.addedAt);
    case 'frequent': return out.sort((a, b) => frequency(b) - frequency(a) || b.addedAt - a.addedAt);
    // To Learn words by due date (never-reviewed first), then Known / Don't Learn.
    case 'due': return out.sort((a, b) => dueSortKey(a) - dueSortKey(b) || frequency(b) - frequency(a) || a.addedAt - b.addedAt);
    case 'alpha': return out.sort((a, b) => a.id.localeCompare(b.id));
  }
}

const dayStart = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** "Today", "Yesterday", weekday names within the last week, otherwise a date. */
export function dateGroupLabel(ts: number, now = Date.now()): string {
  const days = Math.round((dayStart(now) - dayStart(ts)) / 86_400_000);
  if (days <= 0) return t().dates.today;
  if (days === 1) return t().dates.yesterday;
  if (days < 7) return fmtDate(ts, { weekday: 'long' });
  return fmtDate(ts, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Groups consecutive words (already sorted by date) by their date-added label. */
export function groupByDate(words: VocabWord[], now = Date.now()): { label: string; words: VocabWord[] }[] {
  const groups: { label: string; words: VocabWord[] }[] = [];
  for (const w of words) {
    const label = dateGroupLabel(w.addedAt, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.words.push(w);
    else groups.push({ label, words: [w] });
  }
  return groups;
}

export function videoSources(words: VocabWord[]): { videoId: string; title: string; count: number }[] {
  const map = new Map<string, { videoId: string; title: string; count: number }>();
  for (const w of words) {
    for (const vid of new Set(w.contexts.map((c) => c.videoId))) {
      const c = w.contexts.find((x) => x.videoId === vid)!;
      const e = map.get(vid) ?? { videoId: vid, title: c.videoTitle || vid, count: 0 };
      e.count++;
      map.set(vid, e);
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
}

export function countByStatus(words: VocabWord[]): Record<WordStatus | 'all', number> {
  const c = { all: words.length, learning: 0, known: 0, ignored: 0 };
  for (const w of words) c[w.status]++;
  return c;
}

// Scripts that separate words with spaces: there the match must be a whole word.
const SPACED = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{M}'’-]+$/u;

/**
 * Splits a sentence so the given word (case-insensitive, whole word) can be highlighted.
 * `word` is the plain word (no language prefix). Japanese, Chinese and Korean words are matched anywhere
 * in the sentence (no spaces between words, Korean particles attach to the word).
 */
export function splitForHighlight(sentence: string, word: string, lang: StudyLang = 'en'): { text: string; hit: boolean }[] {
  if (!word) return [{ text: sentence, hit: false }];
  const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['’]");
  const re = lang === 'en'
    ? new RegExp(`(?<![A-Za-z'’])(${esc})(?![A-Za-z])`, 'gi')
    : SPACED.test(word)
      // An apostrophe may come before the word (French / Italian elision: l'été).
      ? new RegExp(`(?<![\\p{L}\\p{M}])(${esc})(?![\\p{L}\\p{M}])`, 'giu')
      : new RegExp(`(${esc})`, 'giu');
  const parts: { text: string; hit: boolean }[] = [];
  let last = 0;
  for (const m of sentence.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) parts.push({ text: sentence.slice(last, i), hit: false });
    parts.push({ text: m[0], hit: true });
    last = i + m[0].length;
  }
  if (last < sentence.length) parts.push({ text: sentence.slice(last), hit: false });
  return parts;
}

export const formatTime = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
};

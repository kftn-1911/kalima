/**
 * Personal vocabulary, stored only in Kalima's local IndexedDB (store "words").
 * Used by the service worker (for YouTube tabs) and directly by the dashboard page.
 * One record per word (normalized), so saving a word twice updates it instead of duplicating it.
 */
import { dbDeleteMany, dbGet, dbGetAll, dbPutRecords, dbUpdateRecords, openDb, promisify, STORES } from './db';
import { sanitizeSrs, type ReviewResult, type SrsState } from './srs';
import { t } from './i18n';
import { DEFAULT_TRANSLATION_LANG, isStudyLang, langOfId, wordKey, type LangCode, type StudyLang } from './languages';

export type WordStatus = 'learning' | 'known' | 'ignored';
export const WORD_STATUSES: WordStatus[] = ['learning', 'known', 'ignored'];
/** Status name in the current interface language. */
export const statusLabel = (s: WordStatus) => t().status[s];

export interface WordContext {
  sentence: string;
  /** Translation of the sentence, when it was available (in the word's translation language). */
  sentenceAr?: string;
  videoId: string;
  videoTitle: string;
  /** Second in the video where the sentence was shown. */
  timeSec: number;
  addedAt: number;
}

export interface VocabWord {
  /**
   * The record key: the normalized word (lower-case, straight apostrophes) for English,
   * "<language>:<word>" for other languages (see shared/languages.ts).
   */
  id: string;
  /** Language the word belongs to. Absent on English words saved before languages existed. */
  lang?: StudyLang;
  /** The word as first saved (e.g. "Tuesday"). */
  word: string;
  /** Translation (Google Translate, editable), in translationLang. */
  translation: string;
  /** Language of `translation` and of the contexts' sentence translations. Absent = Arabic (older words). */
  translationLang?: LangCode;
  status: WordStatus;
  /** Where you met the word, newest first, at most MAX_CONTEXTS. */
  contexts: WordContext[];
  addedAt: number;
  updatedAt: number;
  /** Times the word appeared in subtitles you watched after saving it. */
  encounters: number;
  /** Times you opened its word card. */
  lookups: number;
  lastSeenAt: number | null;
  /** Spaced-repetition state; absent until the word's first review. */
  srs?: SrsState;
}

/** One answer in a review session. */
export interface ReviewRecord {
  id?: number;
  wordId: string;
  at: number;
  result: ReviewResult;
  /** Interval (days) and ease after this answer. */
  interval: number;
  ease: number;
}

export const MAX_CONTEXTS = 10;
export const VOCAB_VERSION_STORAGE_KEY = 'vocabVersion';

/** Language of a saved word (English for words saved before languages existed). */
export const wordLang = (w: Pick<VocabWord, 'lang'>): StudyLang => w.lang ?? 'en';

export const normalizeWordId = (w: string) => w.replace(/[’‘]/g, "'").trim().toLowerCase();
export const contextUrl = (c: Pick<WordContext, 'videoId' | 'timeSec'>) =>
  `https://www.youtube.com/watch?v=${encodeURIComponent(c.videoId)}&t=${Math.max(0, Math.floor(c.timeSec))}s`;

/** Lets YouTube tabs and other pages know the vocabulary changed (they refresh word highlights). */
async function notifyChanged() {
  try { await chrome.storage.local.set({ [VOCAB_VERSION_STORAGE_KEY]: Date.now() }); } catch { /* not in an extension context (tests) */ }
}

export const getWord = (id: string) => dbGet<VocabWord>(STORES.words, normalizeWordId(id));
export const getAllWords = () => dbGetAll<VocabWord>(STORES.words);

/**
 * id → status for every saved word. Reads only the keys of the "status" index (no word records), so it
 * stays cheap with tens of thousands of words; YouTube tabs ask for it after every vocabulary change.
 */
export async function getStatusMap(): Promise<Record<string, WordStatus>> {
  const db = await openDb();
  const index = db.transaction(STORES.words, 'readonly').objectStore(STORES.words).index('status');
  const map: Record<string, WordStatus> = {};
  await Promise.all(WORD_STATUSES.map(async (st) => {
    const keys = (await promisify(index.getAllKeys(IDBKeyRange.only(st)))) as string[];
    for (const k of keys) map[k] = st;
  }));
  return map;
}

function addContext(contexts: WordContext[], ctx: WordContext): WordContext[] {
  const same = (c: WordContext) => c.videoId === ctx.videoId && c.sentence === ctx.sentence;
  return [ctx, ...contexts.filter((c) => !same(c))].slice(0, MAX_CONTEXTS);
}

export interface SaveWordInput {
  word: string;
  /** Language of the word; English when absent. */
  lang?: StudyLang;
  translation: string;
  /** Language of the translation; Arabic when absent. */
  translationLang?: LangCode;
  status: WordStatus;
  context?: Omit<WordContext, 'addedAt'>;
}

/** Language a word's translation is in (Arabic for words saved before this was recorded). */
export const translationLang = (w: Pick<VocabWord, 'translationLang'>): LangCode => w.translationLang ?? DEFAULT_TRANSLATION_LANG;
/** The stored form of a translation language: absent for Arabic, as on older words. */
const langField = (l: LangCode | undefined): Partial<VocabWord> => ({ translationLang: l && l !== DEFAULT_TRANSLATION_LANG ? l : undefined });

/** Creates the word, or updates status / adds the new context if it is already saved. */
export async function saveWord(input: SaveWordInput, now = Date.now()): Promise<VocabWord> {
  const lang = input.lang ?? 'en';
  const id = wordKey(input.word, lang);
  if (!id) throw new Error('Empty word');
  const ctx = input.context ? { ...input.context, sentence: input.context.sentence.trim(), addedAt: now } : null;
  const [saved] = await dbUpdateRecords<VocabWord>(STORES.words, [id], (cur) => {
    if (cur) {
      return {
        ...cur,
        status: input.status,
        // An empty translation is filled in, together with the language it is in.
        ...(cur.translation ? {} : { translation: input.translation, ...langField(input.translationLang) }),
        contexts: ctx ? addContext(cur.contexts, ctx) : cur.contexts,
        updatedAt: now,
      };
    }
    return {
      id,
      ...(lang !== 'en' ? { lang } : {}),
      ...(input.translationLang && input.translationLang !== DEFAULT_TRANSLATION_LANG ? { translationLang: input.translationLang } : {}),
      word: input.word.trim(),
      translation: input.translation.trim(),
      status: input.status,
      contexts: ctx ? [ctx] : [],
      addedAt: now,
      updatedAt: now,
      encounters: 0,
      lookups: 0,
      lastSeenAt: null,
    };
  });
  await notifyChanged();
  return saved;
}

export async function setStatus(ids: string[], status: WordStatus, now = Date.now()): Promise<number> {
  const updated = await dbUpdateRecords<VocabWord>(STORES.words, ids.map(normalizeWordId), (cur) =>
    cur && cur.status !== status ? { ...cur, status, updatedAt: now } : undefined);
  if (updated.length) await notifyChanged();
  return updated.length;
}

export async function updateTranslation(id: string, translation: string, now = Date.now()): Promise<void> {
  await dbUpdateRecords<VocabWord>(STORES.words, [normalizeWordId(id)], (cur) =>
    cur ? { ...cur, translation: translation.trim(), updatedAt: now } : undefined);
  await notifyChanged();
}

export async function deleteWords(ids: string[]): Promise<void> {
  await dbDeleteMany(STORES.words, ids.map(normalizeWordId));
  await notifyChanged();
}

/** Puts back a word exactly as it was (undo of a removal). Returns the stored record, or null if invalid. */
export async function restoreWord(raw: unknown): Promise<VocabWord | null> {
  const w = sanitizeWord(raw);
  if (!w) return null;
  await dbPutRecords(STORES.words, [w]);
  await notifyChanged();
  return w;
}

/** Counts appearances in watched subtitles. `ids` may repeat (one entry per appearance). */
export async function recordEncounters(ids: string[], now = Date.now()): Promise<void> {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(normalizeWordId(id), (counts.get(normalizeWordId(id)) ?? 0) + 1);
  // Statistics only: no notifyChanged(), statuses did not change.
  await dbUpdateRecords<VocabWord>(STORES.words, [...counts.keys()], (cur, key) =>
    cur ? { ...cur, encounters: cur.encounters + (counts.get(String(key)) ?? 0), lastSeenAt: now } : undefined);
}

export async function recordLookup(id: string, now = Date.now()): Promise<VocabWord | undefined> {
  const [w] = await dbUpdateRecords<VocabWord>(STORES.words, [normalizeWordId(id)], (cur) =>
    cur ? { ...cur, lookups: cur.lookups + 1, lastSeenAt: now } : undefined);
  return w;
}

// ------------------------------------------------------------------ backup: export / import

export const EXPORT_FORMAT = 'kalima-vocabulary';
/** Version 2 adds review history and spaced-repetition state. Version 1 files still import. */
export interface VocabExport { format: typeof EXPORT_FORMAT; version: 2; exportedAt: string; count: number; words: VocabWord[]; reviews: ReviewRecord[] }

export function buildExport(words: VocabWord[], reviews: ReviewRecord[] = [], now = new Date()): VocabExport {
  return { format: EXPORT_FORMAT, version: 2, exportedAt: now.toISOString(), count: words.length, words, reviews: reviews.map(({ id: _id, ...r }) => r) };
}

export function sanitizeReview(raw: unknown): ReviewRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const wordId = normalizeWordId(str(r.wordId, 104));
  if (!wordId || (r.result !== 'remembered' && r.result !== 'forgot')) return null;
  const at = num(r.at, NaN);
  if (!Number.isFinite(at)) return null;
  return { wordId, at, result: r.result, interval: Math.max(0, num(r.interval)), ease: num(r.ease, 2.5) };
}

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown, dflt = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : dflt);

/** Validates one imported record; returns null if it is unusable. Unknown fields are dropped. */
export function sanitizeWord(raw: unknown): VocabWord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const word = str(r.word, 100).trim();
  const rawId = str(r.id, 104);
  // Language: stated, or read from the id prefix; English for old backups.
  const lang: StudyLang = isStudyLang(r.lang) ? r.lang : rawId ? langOfId(normalizeWordId(rawId)) : 'en';
  const id = rawId && langOfId(normalizeWordId(rawId)) === lang ? normalizeWordId(rawId) : wordKey(word, lang);
  if (!id || !word) return null;
  const status = WORD_STATUSES.includes(r.status as WordStatus) ? (r.status as WordStatus) : 'learning';
  const contexts = (Array.isArray(r.contexts) ? r.contexts : [])
    .map((c): WordContext | null => {
      if (!c || typeof c !== 'object') return null;
      const o = c as Record<string, unknown>;
      const sentence = str(o.sentence).trim();
      const videoId = str(o.videoId, 64);
      if (!sentence || !/^[\w-]{1,64}$/.test(videoId)) return null;
      return {
        sentence,
        ...(str(o.sentenceAr) ? { sentenceAr: str(o.sentenceAr) } : {}),
        videoId,
        videoTitle: str(o.videoTitle, 300),
        timeSec: Math.max(0, num(o.timeSec)),
        addedAt: num(o.addedAt, Date.now()),
      };
    })
    .filter((c): c is WordContext => !!c)
    .slice(0, MAX_CONTEXTS);
  const addedAt = num(r.addedAt, Date.now());
  return {
    id, word, status, contexts,
    ...(lang !== 'en' ? { lang } : {}),
    ...(isStudyLang(r.translationLang) && r.translationLang !== DEFAULT_TRANSLATION_LANG ? { translationLang: r.translationLang } : {}),
    translation: str(r.translation, 500).trim(),
    addedAt,
    updatedAt: num(r.updatedAt, addedAt),
    encounters: Math.max(0, Math.floor(num(r.encounters))),
    lookups: Math.max(0, Math.floor(num(r.lookups))),
    lastSeenAt: typeof r.lastSeenAt === 'number' ? r.lastSeenAt : null,
    ...(sanitizeSrs(r.srs) ? { srs: sanitizeSrs(r.srs) } : {}),
  };
}

export function parseImport(text: string): { words: VocabWord[]; reviews: ReviewRecord[] } {
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error(t().importErr.json); }
  const d = data as Partial<VocabExport>;
  if (!d || d.format !== EXPORT_FORMAT || !Array.isArray(d.words)) {
    throw new Error(t().importErr.notBackup);
  }
  if (typeof d.version === 'number' && d.version > 2) {
    throw new Error(t().importErr.newer);
  }
  return {
    words: d.words.map(sanitizeWord).filter((w): w is VocabWord => !!w),
    reviews: (Array.isArray(d.reviews) ? d.reviews : []).map(sanitizeReview).filter((r): r is ReviewRecord => !!r),
  };
}

/** Combines a saved word with an imported copy: nothing already saved is lost. */
export function mergeWord(a: VocabWord, b: VocabWord): VocabWord {
  const newer = b.updatedAt > a.updatedAt ? b : a;
  // Review progress: keep whichever copy was reviewed most recently.
  const srs = (b.srs?.lastReviewedAt ?? -1) > (a.srs?.lastReviewedAt ?? -1) ? b.srs : a.srs;
  let contexts = [...a.contexts];
  for (const c of [...b.contexts].reverse()) contexts = addContext(contexts, c);
  contexts.sort((x, y) => y.addedAt - x.addedAt);
  return {
    ...newer,
    id: a.id,
    word: a.addedAt <= b.addedAt ? a.word : b.word,
    translation: newer.translation || a.translation || b.translation,
    contexts: contexts.slice(0, MAX_CONTEXTS),
    addedAt: Math.min(a.addedAt, b.addedAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
    encounters: Math.max(a.encounters, b.encounters),
    lookups: Math.max(a.lookups, b.lookups),
    lastSeenAt: Math.max(a.lastSeenAt ?? 0, b.lastSeenAt ?? 0) || null,
    ...(srs ? { srs } : {}),
  };
}

export async function importWords(words: VocabWord[]): Promise<{ added: number; merged: number }> {
  let added = 0, merged = 0;
  const byId = new Map<string, VocabWord>();
  for (const w of words) byId.set(w.id, byId.has(w.id) ? mergeWord(byId.get(w.id)!, w) : w);
  await dbUpdateRecords<VocabWord>(STORES.words, [...byId.keys()], (cur, key) => {
    const incoming = byId.get(String(key))!;
    if (cur) { merged++; return mergeWord(cur, incoming); }
    added++;
    return incoming;
  });
  await notifyChanged();
  return { added, merged };
}

/** Spreadsheet-friendly export (UTF-8 with BOM so Excel shows every script correctly). */
export function toCsv(words: VocabWord[]): string {
  const esc = (v: string | number) => {
    const s = String(v);
    // Leading = + - @ would be run as formulas by spreadsheet apps: neutralize.
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const header = ['word', 'translation', 'status', 'context', 'video', 'url', 'added', 'encounters', 'language', 'translation_language'];
  const rows = words.map((w) => {
    const c = w.contexts[0];
    return [w.word, w.translation, statusLabel(w.status), c?.sentence ?? '', c?.videoTitle ?? '', c ? contextUrl(c) : '',
      new Date(w.addedAt).toISOString().slice(0, 10), w.encounters, w.lang ?? 'en', translationLang(w)].map(esc).join(',');
  });
  return '﻿' + [header.join(','), ...rows].join('\r\n');
}

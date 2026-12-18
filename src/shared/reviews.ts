/**
 * Review history and statistics. Everything stays in the local IndexedDB ("reviews" store).
 */
import { openDb, promisify, STORES, txDone } from './db';
import { applyReview, DAY_MS, dayKey, endOfDay, startOfDay, type ReviewResult } from './srs';
import { normalizeWordId, VOCAB_VERSION_STORAGE_KEY, wordLang, type ReviewRecord, type VocabWord } from './vocab';
import { langOfId, type StudyLang } from './languages';

/** One language's words: each language has its own list, review queue and statistics. */
export const wordsIn = (words: VocabWord[], lang: StudyLang) => words.filter((w) => wordLang(w) === lang);
/** One language's review answers (the language is part of the word id). */
export const reviewsIn = (reviews: ReviewRecord[], lang: StudyLang) => reviews.filter((r) => langOfId(r.wordId) === lang);

async function notifyChanged() {
  try { await chrome.storage.local.set({ [VOCAB_VERSION_STORAGE_KEY]: Date.now() }); } catch { /* tests */ }
}

/**
 * Records one answer: updates the word's schedule and appends to the history in ONE transaction,
 * so the two can never disagree (e.g. if the page is closed mid-way).
 */
export async function recordReview(id: string, result: ReviewResult, now = Date.now()): Promise<VocabWord | null> {
  const db = await openDb();
  const tx = db.transaction([STORES.words, STORES.reviews], 'readwrite');
  const words = tx.objectStore(STORES.words);
  const word = (await promisify(words.get(normalizeWordId(id)))) as VocabWord | undefined;
  if (!word) { tx.abort(); await txDone(tx).catch(() => {}); return null; }
  const srs = applyReview(word.srs, result, now);
  const next: VocabWord = { ...word, srs };
  words.put(next);
  tx.objectStore(STORES.reviews).add({ wordId: word.id, at: now, result, interval: srs.interval, ease: srs.ease } satisfies ReviewRecord);
  await txDone(tx);
  await notifyChanged();
  return next;
}

export async function getAllReviews(): Promise<ReviewRecord[]> {
  const db = await openDb();
  return promisify(db.transaction(STORES.reviews, 'readonly').objectStore(STORES.reviews).getAll()) as Promise<ReviewRecord[]>;
}

export async function getReviewsForWord(id: string): Promise<ReviewRecord[]> {
  const db = await openDb();
  const idx = db.transaction(STORES.reviews, 'readonly').objectStore(STORES.reviews).index('wordId');
  const list = (await promisify(idx.getAll(normalizeWordId(id)))) as ReviewRecord[];
  return list.sort((a, b) => b.at - a.at);
}

/** Adds imported history, skipping answers already present (same word, same moment). */
export async function importReviews(reviews: ReviewRecord[]): Promise<number> {
  if (!reviews.length) return 0;
  const existing = new Set((await getAllReviews()).map((r) => `${r.wordId}@${r.at}`));
  const fresh = reviews.filter((r) => !existing.has(`${r.wordId}@${r.at}`));
  const db = await openDb();
  const tx = db.transaction(STORES.reviews, 'readwrite');
  const os = tx.objectStore(STORES.reviews);
  for (const { id: _id, ...r } of fresh) os.add(r);
  await txDone(tx);
  return fresh.length;
}

// ------------------------------------------------------------------ statistics (pure)

/** Words whose first-ever review happened today (they count against the new-words-per-day limit). */
export function newIntroducedToday(reviews: ReviewRecord[], now: number): number {
  const first = new Map<string, number>();
  for (const r of reviews) first.set(r.wordId, Math.min(first.get(r.wordId) ?? Infinity, r.at));
  const start = startOfDay(now);
  let n = 0;
  for (const at of first.values()) if (at >= start) n++;
  return n;
}

export interface DayStat { day: string; date: number; remembered: number; forgot: number; added: number }

/** One entry per day for the last `days` days (oldest first). */
export function dailyStats(reviews: ReviewRecord[], words: VocabWord[], now: number, days = 14): DayStat[] {
  const out: DayStat[] = [];
  const index = new Map<string, DayStat>();
  for (let i = days - 1; i >= 0; i--) {
    // Step back by calendar days (robust to daylight-saving changes).
    const d = new Date(startOfDay(now));
    d.setDate(d.getDate() - i);
    const s: DayStat = { day: dayKey(d.getTime()), date: d.getTime(), remembered: 0, forgot: 0, added: 0 };
    out.push(s);
    index.set(s.day, s);
  }
  for (const r of reviews) { const s = index.get(dayKey(r.at)); if (s) s[r.result]++; }
  for (const w of words) { const s = index.get(dayKey(w.addedAt)); if (s) s.added++; }
  return out;
}

export interface Summary {
  reviewedToday: number;
  rememberedToday: number;
  /** Share of "remembered" answers today, null before the first answer. */
  accuracyToday: number | null;
  /** Consecutive days with at least one review, ending today (or yesterday if not reviewed yet today). */
  streak: number;
  dueToday: number;
  dueTomorrow: number;
  newWaiting: number;
  addedToday: number;
  /** To Learn words with an interval of 21 days or more. */
  mature: number;
  totalReviews: number;
}

export function summarize(reviews: ReviewRecord[], words: VocabWord[], now: number): Summary {
  const today = dayKey(now);
  const todays = reviews.filter((r) => dayKey(r.at) === today);
  const remembered = todays.filter((r) => r.result === 'remembered').length;
  const days = new Set(reviews.map((r) => dayKey(r.at)));
  let streak = 0;
  const cursor = new Date(startOfDay(now));
  if (!days.has(today)) cursor.setDate(cursor.getDate() - 1);
  while (days.has(dayKey(cursor.getTime()))) { streak++; cursor.setDate(cursor.getDate() - 1); }
  const learning = words.filter((w) => w.status === 'learning');
  const eod = endOfDay(now);
  return {
    reviewedToday: todays.length,
    rememberedToday: remembered,
    accuracyToday: todays.length ? remembered / todays.length : null,
    streak,
    dueToday: learning.filter((w) => w.srs && w.srs.due <= eod).length,
    dueTomorrow: learning.filter((w) => w.srs && w.srs.due > eod && w.srs.due <= eod + DAY_MS).length,
    newWaiting: learning.filter((w) => !w.srs).length,
    addedToday: words.filter((w) => dayKey(w.addedAt) === today).length,
    mature: learning.filter((w) => (w.srs?.interval ?? 0) >= 21).length,
    totalReviews: reviews.length,
  };
}

// ------------------------------------------------------------------ preferences

export interface ReviewPrefs { newPerDay: number; speakWord: boolean }
export const DEFAULT_REVIEW_PREFS: ReviewPrefs = { newPerDay: 20, speakWord: true };
const PREFS_KEY = 'reviewPrefs';

export async function loadReviewPrefs(): Promise<ReviewPrefs> {
  try {
    const raw = (await chrome.storage.local.get(PREFS_KEY))[PREFS_KEY] as Partial<ReviewPrefs> | undefined;
    return {
      newPerDay: typeof raw?.newPerDay === 'number' && raw.newPerDay >= 0 ? Math.min(200, Math.floor(raw.newPerDay)) : DEFAULT_REVIEW_PREFS.newPerDay,
      speakWord: typeof raw?.speakWord === 'boolean' ? raw.speakWord : DEFAULT_REVIEW_PREFS.speakWord,
    };
  } catch {
    return { ...DEFAULT_REVIEW_PREFS };
  }
}

export async function saveReviewPrefs(p: ReviewPrefs) {
  await chrome.storage.local.set({ [PREFS_KEY]: p });
}

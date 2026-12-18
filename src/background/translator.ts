/**
 * Translation service used by the service worker: cache first, then Google for what is missing —
 * through the free Google Translate address or the official Cloud API, whichever the user chose.
 * Both are Google Translate; translations are cached in the same store.
 * - Identical texts are translated once: cache in IndexedDB + de-duplication of concurrent requests.
 * - Characters actually sent to Google are counted per month so the user can watch billing.
 */
import { dbClear, dbCount, dbDelete, dbGet, dbGetMany, dbIncrement, dbPut, dbPutMany, STORES, type CachedTranslation } from '../shared/db';
import { googleTranslate, makeBatches, TranslationError } from './google';
import { FREE_MAX_CHARS, FREE_MAX_SEGMENTS, freeTranslate } from './google-free';
import type { TranslationMode } from '../shared/translation-types';
import { DEFAULT_TRANSLATION_LANG, languageInfo, type LangCode, type StudyLang } from '../shared/languages';

const SOURCE: StudyLang = 'en';
const KEY_NAME = 'googleApiKey';
const MODE_NAME = 'translationMode';

export const normalizeText = (s: string) => s.replace(/\s+/g, ' ').trim();
/** English keys are unchanged since v0.1 ("en>ar:…"), so existing caches stay valid. */
const cacheKey = (text: string, from: StudyLang, to: LangCode) => `${from}>${to}:${text}`;
export const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

export async function getApiKey(): Promise<string | null> {
  const k = await dbGet<string>(STORES.secrets, KEY_NAME);
  return k && k.trim() ? k.trim() : null;
}
export const saveApiKey = (key: string) => dbPut(STORES.secrets, KEY_NAME, key.trim());

/** The user's choice; until they choose: the official API if a key is saved, otherwise free. */
export async function getMode(): Promise<TranslationMode> {
  const m = await dbGet<string>(STORES.secrets, MODE_NAME);
  if (m === 'free' || m === 'cloud') return m;
  return (await getApiKey()) ? 'cloud' : 'free';
}
export const setMode = (mode: TranslationMode) => dbPut(STORES.secrets, MODE_NAME, mode);
export const removeApiKey = () => dbDelete(STORES.secrets, KEY_NAME);
export const clearCache = () => dbClear(STORES.translations);
export const cachedCount = () => dbCount(STORES.translations);
export const charsThisMonth = async () => (await dbGet<number>(STORES.usage, monthKey())) ?? 0;

const inFlight = new Map<string, Promise<string>>();

/**
 * Translates lines from `from` (the language being studied; English by default) into `to` (the learner's
 * own language; Arabic by default). Lines already in `to` are returned as they are.
 */
export async function translateTexts(texts: string[], fetchImpl: typeof fetch = fetch, from: StudyLang = SOURCE, to: LangCode = DEFAULT_TRANSLATION_LANG): Promise<string[]> {
  if (from === to) return texts.map(normalizeText);
  const source = languageInfo(from).google;
  const target = languageInfo(to).google;
  const key = (t: string) => cacheKey(t, from, to);
  const norm = texts.map(normalizeText);
  const unique = [...new Set(norm.filter(Boolean))];
  const result = new Map<string, string>();

  const cached = await dbGetMany<CachedTranslation>(STORES.translations, unique.map(key));
  const toFetch: string[] = [];
  const waiting: Promise<void>[] = [];
  unique.forEach((t, i) => {
    const hit = cached[i];
    if (hit) result.set(t, hit.text);
    else if (inFlight.has(key(t))) waiting.push(inFlight.get(key(t))!.then((v) => { result.set(t, v); }));
    else toFetch.push(t);
  });

  if (toFetch.length) {
    // Register every line as in flight *before* the next await, so a concurrent request for the
    // same line (another tab, or an overlapping batch) waits for this one instead of re-sending it.
    const deferred = new Map<string, { resolve: (v: string) => void; reject: (e: unknown) => void }>();
    for (const t of toFetch) {
      const p = new Promise<string>((resolve, reject) => deferred.set(t, { resolve, reject }));
      p.catch(() => {}); // waiters get the error through their own await
      inFlight.set(key(t), p);
    }
    try {
      const mode = await getMode();
      const apiKey = mode === 'cloud' ? await getApiKey() : null;
      if (mode === 'cloud' && !apiKey) throw new TranslationError('no-key', 'No Google Cloud API key saved.');
      const batches = mode === 'cloud' ? makeBatches(toFetch) : makeBatches(toFetch, FREE_MAX_SEGMENTS, FREE_MAX_CHARS);
      for (const batch of batches) {
        const translated = apiKey
          ? await googleTranslate(apiKey, batch, target, source, fetchImpl)
          : await freeTranslate(batch, target, source, fetchImpl);
        const now = Date.now();
        batch.forEach((t, i) => { result.set(t, translated[i]); deferred.get(t)!.resolve(translated[i]); });
        await dbPutMany(STORES.translations, batch.map((t, i) => [key(t), { text: translated[i], at: now } satisfies CachedTranslation]));
        if (apiKey) await dbIncrement(STORES.usage, monthKey(), batch.reduce((n, t) => n + t.length, 0)); // billed chars only
      }
    } catch (e) {
      for (const d of deferred.values()) d.reject(e); // no-op for lines already resolved
      throw e;
    } finally {
      for (const t of toFetch) inFlight.delete(key(t));
    }
  }
  await Promise.all(waiting);
  return norm.map((t) => (t ? result.get(t) ?? '' : ''));
}

/** Translates a sample sentence with the given key, bypassing cache and stored key. */
export async function testKey(key: string, fetchImpl: typeof fetch = fetch, to: LangCode = DEFAULT_TRANSLATION_LANG): Promise<string> {
  const sample = 'Good morning! How are you today?';
  // English speakers test with Spanish, so the result visibly differs from the sample.
  const target = to === 'en' ? 'es' : languageInfo(to).google;
  const [out] = await googleTranslate(key.trim(), [sample], target, SOURCE, fetchImpl);
  await dbIncrement(STORES.usage, monthKey(), sample.length); // Google bills the test too
  return out;
}

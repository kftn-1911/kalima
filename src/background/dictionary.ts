/**
 * English definitions, parts of speech, examples and pronunciation audio from the Free Dictionary API
 * (https://dictionaryapi.dev, no key). Used ONLY for English definitions; translation is always Google.
 * Requested only when you open a word card or the dictionary panel; results are cached locally.
 */
import { dbGet, dbPut, STORES } from '../shared/db';
import type { DictionaryEntry } from '../shared/dictionary-types';
import { t } from '../shared/i18n';

export const DICTIONARY_ENDPOINT = 'https://api.dictionaryapi.dev/api/v2/entries/en/';
const NOT_FOUND_TTL_MS = 7 * 24 * 3600 * 1000; // re-check unknown words after a week
const MAX_DEFS_PER_POS = 4;

interface CacheEntry { entry: DictionaryEntry | null; at: number }

/** Merges the API's list of entries into one compact entry; null if nothing usable. */
export function parseDictionaryResponse(word: string, json: unknown): DictionaryEntry | null {
  if (!Array.isArray(json) || !json.length) return null;
  let phonetic: string | undefined;
  let audioUrl: string | undefined;
  const byPos = new Map<string, { definitions: { definition: string; example?: string }[]; synonyms: Set<string> }>();

  for (const e of json as any[]) {
    if (!phonetic && typeof e?.phonetic === 'string' && e.phonetic) phonetic = e.phonetic;
    for (const p of Array.isArray(e?.phonetics) ? e.phonetics : []) {
      if (!phonetic && typeof p?.text === 'string' && p.text) phonetic = p.text;
      const a = typeof p?.audio === 'string' ? p.audio : '';
      if (/^https:\/\//.test(a) && (!audioUrl || /-us\.mp3$/.test(a))) audioUrl = a;
    }
    for (const m of Array.isArray(e?.meanings) ? e.meanings : []) {
      const pos = typeof m?.partOfSpeech === 'string' ? m.partOfSpeech : '';
      if (!pos) continue;
      const slot = byPos.get(pos) ?? { definitions: [], synonyms: new Set<string>() };
      for (const d of Array.isArray(m?.definitions) ? m.definitions : []) {
        if (typeof d?.definition !== 'string' || !d.definition) continue;
        if (slot.definitions.length >= MAX_DEFS_PER_POS) break;
        slot.definitions.push({ definition: d.definition, ...(typeof d.example === 'string' && d.example ? { example: d.example } : {}) });
      }
      for (const s of Array.isArray(m?.synonyms) ? m.synonyms : []) if (typeof s === 'string' && slot.synonyms.size < 6) slot.synonyms.add(s);
      byPos.set(pos, slot);
    }
  }
  const meanings = [...byPos.entries()]
    .filter(([, v]) => v.definitions.length)
    .map(([partOfSpeech, v]) => ({ partOfSpeech, definitions: v.definitions, synonyms: [...v.synonyms] }));
  if (!meanings.length) return null;
  return { word, phonetic, audioUrl, meanings };
}

/** `unsupported`: no dictionary for the word's language (only English has definitions). */
export type DefineResult = { ok: true; entry: DictionaryEntry | null; unsupported?: boolean } | { ok: false; message: string };

export async function lookupDefinition(word: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<DefineResult> {
  const key = word.trim().toLowerCase();
  if (!/^[a-z][a-z' -]{0,60}$/.test(key)) return { ok: true, entry: null };
  const cached = await dbGet<CacheEntry>(STORES.definitions, key);
  if (cached && (cached.entry || now - cached.at < NOT_FOUND_TTL_MS)) return { ok: true, entry: cached.entry };

  let res: Response;
  try {
    res = await fetchImpl(DICTIONARY_ENDPOINT + encodeURIComponent(key));
  } catch (e) {
    return { ok: false, message: t().dict.unreachable };
  }
  if (res.status === 404) {
    await dbPut(STORES.definitions, key, { entry: null, at: now } satisfies CacheEntry);
    return { ok: true, entry: null };
  }
  if (!res.ok) return { ok: false, message: t().dict.http(res.status) };
  let json: unknown;
  try { json = await res.json(); } catch { return { ok: false, message: t().dict.invalid }; }
  const entry = parseDictionaryResponse(key, json);
  await dbPut(STORES.definitions, key, { entry, at: now } satisfies CacheEntry);
  return { ok: true, entry };
}

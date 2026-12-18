/** Messages between content scripts / extension pages and the background service worker. */
import type { SaveWordInput, VocabWord, WordStatus } from './vocab';
import { t } from './i18n';

export type TranslationErrorCode =
  | 'no-key'          // no API key saved yet
  | 'invalid-key'     // Google says the key is wrong
  | 'api-disabled'    // Cloud Translation API not enabled in the key's project
  | 'billing'         // billing not enabled on the project
  | 'key-restricted'  // key restrictions (referrer / IP / API) block the request
  | 'quota'           // quota or rate limit hit
  | 'network'         // offline or Google unreachable
  | 'free-blocked'    // free Google Translate address refused the request or changed its format
  | 'unknown';

/**
 * free  = Google Translate's free web address (no key; unofficial, may be rate-limited or change).
 * cloud = official Google Cloud Translation API with the user's own key.
 */
export type TranslationMode = 'free' | 'cloud';

export interface TranslationErrorInfo { code: TranslationErrorCode; message: string }

export type TranslateResult =
  | { ok: true; translations: string[] }
  | { ok: false; error: TranslationErrorInfo };

export type BackgroundRequest =
  | { type: 'kalima:translate'; texts: string[]; /** language of the texts (StudyLang); English when absent */ from?: string; /** language to translate into; the saved setting when absent */ to?: string }
  /** Tests a key without saving it (and without using the cache). */
  | { type: 'kalima:testKey'; key: string }
  | { type: 'kalima:saveKey'; key: string }
  | { type: 'kalima:removeKey' }
  | { type: 'kalima:getTranslationInfo' }
  | { type: 'kalima:clearTranslationCache' }
  | { type: 'kalima:setTranslationMode'; mode: TranslationMode }
  | { type: 'kalima:openOptions' }
  // ---- vocabulary & dictionary (Phase 3)
  /** Word card: translation of a single word + its saved record, if any. */
  | { type: 'kalima:lookupWord'; word: string; lang?: string; to?: string; /** count as a lookup (click, not hover) */ count?: boolean }
  | { type: 'kalima:saveWord'; input: SaveWordInput }
  | { type: 'kalima:setWordStatus'; ids: string[]; status: WordStatus }
  /** Word card: remove a word from the vocabulary (returns the removed record, for undo). */
  | { type: 'kalima:removeWord'; word: string }
  /** Undo of removeWord: the record removeWord returned. */
  | { type: 'kalima:restoreWord'; word: VocabWord }
  | { type: 'kalima:getWordStatuses' }
  | { type: 'kalima:recordEncounters'; ids: string[] }
  | { type: 'kalima:define'; word: string; lang?: string }
  | { type: 'kalima:openDashboard'; word?: string };

export interface LookupResult {
  translation: string | null;
  error: TranslationErrorInfo | null;
  saved: VocabWord | null;
}

export interface TranslationInfo {
  mode: TranslationMode;
  hasKey: boolean;
  /** Last 4 characters of the saved key, so the user can tell which key is in use. */
  keyHint: string | null;
  cachedCount: number;
  /** Characters sent to the official (billed) API this calendar month; cache hits and free mode not counted. */
  charsThisMonth: number;
  month: string;
}

/** Bumped in chrome.storage.local whenever the key changes, so open YouTube tabs retry translation. */
export const KEY_VERSION_STORAGE_KEY = 'translationKeyVersion';

/** Error text in the current interface language. */
export const errorText = (code: TranslationErrorCode) => t().errors[code] ?? t().errors.unknown;

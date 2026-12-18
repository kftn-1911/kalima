/**
 * Background service worker. Event-driven: Chrome starts it for a message and stops it when idle,
 * so it costs nothing while you are not watching videos.
 * It is the only place that reads the Google API key and talks to Google (free web address or Cloud API).
 */
import { errorText, KEY_VERSION_STORAGE_KEY, type BackgroundRequest, type TranslateResult, type TranslationInfo } from '../shared/translation-types';
import { TranslationError } from './google';
import { lookupDefinition } from './dictionary';
import { deleteWords, getStatusMap, getWord, normalizeWordId, recordEncounters, recordLookup, restoreWord, saveWord, setStatus, translationLang, WORD_STATUSES, type SaveWordInput } from '../shared/vocab';
import type { LookupResult } from '../shared/translation-types';
import { setLang, t } from '../shared/i18n';
import { loadSettings, saveSettings } from '../shared/settings';
import { defaultsForBrowser, isStudyLang, wordKey, type StudyLang } from '../shared/languages';

const langOf = (v: unknown): StudyLang => (isStudyLang(v) ? v : 'en');
import { cachedCount, charsThisMonth, clearCache, getApiKey, getMode, monthKey, removeApiKey, saveApiKey, setMode, testKey, translateTexts } from './translator';

const MAX_TEXTS_PER_MESSAGE = 200;
const MAX_TEXT_LENGTH = 1000;

/**
 * Key management is only allowed from Kalima's own pages (options/popup), never from content scripts.
 * Content scripts report the web page's URL/origin (youtube.com); extension pages report our own
 * origin. (sender.tab can't be used: the options page in a tab has one too.)
 */
export function fromExtensionPage(sender: chrome.runtime.MessageSender, extensionId = chrome.runtime.id): boolean {
  const own = `chrome-extension://${extensionId}`;
  return sender.id === extensionId
    && (sender.origin ? sender.origin === own : true)
    && !!sender.url && sender.url.startsWith(`${own}/`);
}

function toError(e: unknown): TranslateResult {
  if (e instanceof TranslationError) return { ok: false, error: { code: e.code, message: `${errorText(e.code)}${e.code === 'unknown' || e.code === 'network' ? ` (${e.message})` : ''}` } };
  console.error('[Kalima] Translation failed:', e);
  return { ok: false, error: { code: 'unknown', message: `${errorText('unknown')} (${e instanceof Error ? e.message : String(e)})` } };
}

function sanitizeSaveInput(raw: unknown): SaveWordInput | null {
  const r = raw as Partial<SaveWordInput> | null;
  if (!r || typeof r.word !== 'string' || !/\p{L}/u.test(r.word) || r.word.length > 100) return null;
  if (!WORD_STATUSES.includes(r.status as never)) return null;
  const c = r.context;
  return {
    word: r.word,
    lang: langOf(r.lang),
    ...(isStudyLang(r.translationLang) ? { translationLang: r.translationLang } : {}),
    translation: typeof r.translation === 'string' ? r.translation.slice(0, 500) : '',
    status: r.status!,
    context: c && typeof c.sentence === 'string' && typeof c.videoId === 'string' && /^[\w-]{1,64}$/.test(c.videoId)
      ? {
        sentence: c.sentence.slice(0, 1000),
        ...(typeof c.sentenceAr === 'string' && c.sentenceAr ? { sentenceAr: c.sentenceAr.slice(0, 1000) } : {}),
        videoId: c.videoId,
        videoTitle: typeof c.videoTitle === 'string' ? c.videoTitle.slice(0, 300) : '',
        timeSec: typeof c.timeSec === 'number' && Number.isFinite(c.timeSec) ? Math.max(0, c.timeSec) : 0,
      }
      : undefined,
  };
}

/** Readable text for database failures (vocabulary, history, caches). */
export function storageErrorMessage(e: unknown): string {
  const name = (e as { name?: string } | null)?.name ?? '';
  if (name === 'QuotaExceededError') return t().storage.full;
  if (name === 'InvalidStateError' || name === 'VersionError') return t().storage.busy;
  return t().storage.other(e instanceof Error ? e.message : String(e));
}

async function bumpKeyVersion() {
  await chrome.storage.local.set({ [KEY_VERSION_STORAGE_KEY]: Date.now() });
}

async function handle(msg: BackgroundRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  switch (msg.type) {
    case 'kalima:translate': {
      if (!Array.isArray(msg.texts) || msg.texts.length > MAX_TEXTS_PER_MESSAGE || msg.texts.some((t) => typeof t !== 'string' || t.length > MAX_TEXT_LENGTH)) {
        return { ok: false, error: { code: 'unknown', message: t().invalidRequest } } satisfies TranslateResult;
      }
      try {
        const to = isStudyLang(msg.to) ? msg.to : (await loadSettings()).translationLanguage;
        return { ok: true, translations: await translateTexts(msg.texts, fetch, langOf(msg.from), to) } satisfies TranslateResult;
      } catch (e) {
        return toError(e);
      }
    }
    case 'kalima:getTranslationInfo': {
      const key = await getApiKey();
      return {
        mode: await getMode(),
        hasKey: !!key,
        keyHint: key ? key.slice(-4) : null,
        cachedCount: await cachedCount(),
        charsThisMonth: await charsThisMonth(),
        month: monthKey(),
      } satisfies TranslationInfo;
    }
    case 'kalima:openOptions':
      await chrome.runtime.openOptionsPage();
      return true;

    case 'kalima:lookupWord': {
      const word = String(msg.word ?? '').slice(0, 100);
      const lang = langOf(msg.lang);
      const id = wordKey(word, lang);
      const to = isStudyLang(msg.to) ? msg.to : (await loadSettings()).translationLanguage;
      const saved = (msg.count ? await recordLookup(id) : await getWord(id)) ?? null;
      // A saved translation is used only if it is in the language you translate into now.
      let translation: string | null = saved && translationLang(saved) === to ? saved.translation || null : null;
      let error = null;
      if (!translation) {
        try { [translation] = await translateTexts([word], fetch, lang, to); } catch (e) { const r = toError(e); if (!r.ok) error = r.error; }
      }
      return { translation, error, saved } satisfies LookupResult;
    }
    case 'kalima:saveWord': {
      const input = sanitizeSaveInput(msg.input);
      if (!input) return { ok: false, message: t().invalidWord };
      return { ok: true, word: await saveWord(input) };
    }
    case 'kalima:setWordStatus':
      if (!WORD_STATUSES.includes(msg.status) || !Array.isArray(msg.ids)) return { ok: false };
      await setStatus(msg.ids.map(String).slice(0, 5000), msg.status);
      return { ok: true, word: (await getWord(String(msg.ids[0] ?? ''))) ?? null };
    case 'kalima:removeWord': {
      const id = normalizeWordId(String(msg.word ?? '').slice(0, 100));
      const removed = id ? (await getWord(id)) ?? null : null;
      if (removed) await deleteWords([id]); // review answers stay in the history and statistics
      return { ok: true, removed };
    }
    case 'kalima:restoreWord': {
      const word = await restoreWord(msg.word);
      return word ? { ok: true, word } : { ok: false, message: t().invalidWord };
    }
    case 'kalima:getWordStatuses':
      return getStatusMap();
    case 'kalima:recordEncounters':
      if (Array.isArray(msg.ids) && msg.ids.length) await recordEncounters(msg.ids.map(String).slice(0, 2000));
      return true;
    case 'kalima:define':
      // The dictionary (dictionaryapi.dev) is English-only: other languages show the translation without a definition.
      if (langOf(msg.lang) !== 'en') return { ok: true, entry: null, unsupported: true };
      return lookupDefinition(String(msg.word ?? ''));
    case 'kalima:openDashboard': {
      const hash = msg.word ? `#word=${encodeURIComponent(normalizeWordId(String(msg.word)))}` : '';
      await chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html${hash}`) });
      return true;
    }
  }

  if (!fromExtensionPage(sender)) return { ok: false, error: { code: 'unknown', message: t().notAllowed } };
  switch (msg.type) {
    case 'kalima:testKey':
      try {
        return { ok: true, translations: [await testKey(String(msg.key ?? ''), fetch, (await loadSettings()).translationLanguage)] } satisfies TranslateResult;
      } catch (e) {
        return toError(e);
      }
    case 'kalima:saveKey':
      await saveApiKey(String(msg.key ?? ''));
      await bumpKeyVersion();
      return true;
    case 'kalima:removeKey':
      await removeApiKey();
      await bumpKeyVersion();
      return true;
    case 'kalima:clearTranslationCache':
      await clearCache();
      return true;
    case 'kalima:setTranslationMode':
      if (msg.mode !== 'free' && msg.mode !== 'cloud') return false;
      await setMode(msg.mode);
      await bumpKeyVersion(); // open YouTube tabs retry with the new service
      return true;
  }
  return null;
}

// Messages are written in the interface language the user chose. The worker can be restarted at any time,
// so the setting is read before every message (a cheap local read).

chrome.runtime.onMessage.addListener((msg: BackgroundRequest, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('kalima:')) return false;
  loadSettings().then((s) => setLang(s.uiLanguage)).then(() => handle(msg, sender)).then(sendResponse, (e) => {
    if (msg.type === 'kalima:translate' || msg.type === 'kalima:testKey') sendResponse(toError(e));
    else {
      console.error(`[Kalima] ${msg.type} failed:`, e);
      sendResponse({ ok: false, message: storageErrorMessage(e) });
    }
  });
  return true; // async response
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason !== 'install') return;
  // First install: start from the browser's languages (see defaultsForBrowser; the interface is Arabic when
  // translating into Arabic, English otherwise), unless settings already exist. Then open settings, where
  // both languages are the first thing shown.
  void (async () => {
    try {
      const has = (await chrome.storage.local.get('settings')).settings;
      if (!has) {
        const langs = [chrome.i18n.getUILanguage(), ...await chrome.i18n.getAcceptLanguages().catch(() => [] as string[])];
        const picked = defaultsForBrowser(langs);
        await saveSettings({ uiLanguage: picked.translationLanguage === 'ar' ? 'ar' : 'en', ...picked });
      }
    } catch (e) { console.error('[Kalima] Could not set first-run languages:', e); }
    await chrome.runtime.openOptionsPage();
  })();
});

/**
 * User preferences, kept in chrome.storage.local (local to this computer, survives restarts and updates).
 * Stored as a flat object so new defaults merge cleanly when future versions add settings.
 */
import { DEFAULT_LANG, LANGS, type Lang } from './i18n';
import { DEFAULT_STUDY_LANG, DEFAULT_TRANSLATION_LANG, isStudyLang, type LangCode, type StudyLang } from './languages';

export interface Settings {
  /** Language of Kalima's own interface (menus, buttons, messages). */
  uiLanguage: Lang;
  /**
   * The language you are learning: its YouTube captions are shown and translated, and words you save go
   * to that language's own list. (The "en…" settings below style this line whatever its language.)
   */
  studyLanguage: StudyLang;
  /** The language subtitles and words are translated into (your own language). The "ar…" settings style it. */
  translationLanguage: LangCode;
  /** Master switch for the whole YouTube overlay. */
  enabled: boolean;
  showEnglish: boolean;
  /** Hide YouTube's own caption box while Kalima shows subtitles, so text is not drawn twice. */
  hideNativeCaptions: boolean;
  /** Color saved words in the English subtitles by status (To Learn / Known / Don't Learn). */
  statusColors: boolean;
  learningColor: string;
  knownColor: string;
  ignoredColor: string;
  /** Font size in px for a 720px-tall player; scales with the player (theater, fullscreen). */
  enFontSize: number;
  enColor: string;
  /** Translation line (Google Translate, free or Cloud API). Hidden = nothing is sent to Google. */
  showArabic: boolean;
  arFontSize: number;
  arColor: string;
  /** 0 = transparent, 1 = solid black behind the text. */
  backgroundOpacity: number;
  /** Distance of the subtitle block from the bottom of the player, in % of player height. */
  bottomOffset: number;
}

export const DEFAULT_SETTINGS: Settings = {
  uiLanguage: DEFAULT_LANG,
  studyLanguage: DEFAULT_STUDY_LANG,
  translationLanguage: DEFAULT_TRANSLATION_LANG,
  enabled: true,
  showEnglish: true,
  hideNativeCaptions: true,
  enFontSize: 26,
  enColor: '#ffffff',
  showArabic: true,
  statusColors: true,
  learningColor: '#fb923c', // orange, like the "Save to learn" button
  knownColor: '#5eead4',    // teal, like the "Known" button
  ignoredColor: '#9ca3af',  // grey: words you chose not to learn fade back
  arFontSize: 26,
  arColor: '#fcd34d',
  backgroundOpacity: 0.7,
  bottomOffset: 8,
};

export const SETTINGS_LIMITS = {
  enFontSize: { min: 14, max: 48, step: 1 },
  arFontSize: { min: 14, max: 48, step: 1 },
  backgroundOpacity: { min: 0, max: 1, step: 0.05 },
  bottomOffset: { min: 2, max: 60, step: 1 },
} as const;

const KEY = 'settings';

/** Keeps only known keys with the right type; anything else falls back to the default. */
export function sanitizeSettings(raw: unknown): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object') return out;
  const src = raw as Record<string, unknown>;
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const v = src[key];
    if (typeof v === typeof DEFAULT_SETTINGS[key]) (out as unknown as Record<string, unknown>)[key] = v;
  }
  for (const [key, lim] of Object.entries(SETTINGS_LIMITS) as [keyof typeof SETTINGS_LIMITS, { min: number; max: number }][]) {
    out[key] = Math.min(lim.max, Math.max(lim.min, out[key]));
  }
  for (const key of ['enColor', 'arColor', 'learningColor', 'knownColor', 'ignoredColor'] as const) {
    if (!/^#[0-9a-f]{6}$/i.test(out[key])) out[key] = DEFAULT_SETTINGS[key];
  }
  if (!LANGS.includes(out.uiLanguage)) out.uiLanguage = DEFAULT_SETTINGS.uiLanguage;
  if (!isStudyLang(out.studyLanguage)) out.studyLanguage = DEFAULT_SETTINGS.studyLanguage;
  if (!isStudyLang(out.translationLanguage)) out.translationLanguage = DEFAULT_SETTINGS.translationLanguage;
  return out;
}

/**
 * Settings change for a new pair of languages. Studying the language you translate into makes no sense:
 * choosing it on one side swaps the two.
 */
export function chooseLanguages(cur: Pick<Settings, 'studyLanguage' | 'translationLanguage'>, study: StudyLang, to: LangCode): Pick<Settings, 'studyLanguage' | 'translationLanguage'> {
  if (study === to) {
    if (study !== cur.studyLanguage) to = cur.studyLanguage;
    else study = cur.translationLanguage;
  }
  return { studyLanguage: study, translationLanguage: to };
}

/** Never throws: if Chrome's storage is unavailable, Kalima keeps working with default settings. */
export async function loadSettings(): Promise<Settings> {
  try {
    const data = await chrome.storage.local.get(KEY);
    return sanitizeSettings(data[KEY]);
  } catch (err) {
    console.error('[Kalima] Could not read settings, using defaults:', err);
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = sanitizeSettings({ ...(await loadSettings()), ...patch });
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

export function onSettingsChanged(cb: (s: Settings) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && changes[KEY]) cb(sanitizeSettings(changes[KEY].newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

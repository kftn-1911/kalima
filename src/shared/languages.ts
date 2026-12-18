/**
 * Languages Kalima works with. The same list serves two choices:
 * - the language you study: which YouTube caption track is shown, what Google Translate translates from,
 *   and where saved words go (every studied language has its own word list and review queue);
 * - the language you translate into (your own language): what Google Translate translates to.
 *
 * Word ids: English words keep the plain normalized word as their id ("experts"), exactly as in the first
 * versions, so vocabularies saved before languages existed stay valid without any migration. Words of every
 * other language are stored as "<code>:<word>" ("fr:pain"), so the same spelling in two languages never
 * collides (English "pain" and French "pain" are two different words). Codes are always two letters.
 */
export type StudyLang =
  | 'en' | 'ar' | 'fr' | 'es' | 'de' | 'it' | 'pt' | 'tr' | 'ru' | 'ja' | 'ko' | 'zh'
  | 'nl' | 'pl' | 'sv' | 'da' | 'no' | 'fi' | 'cs' | 'el' | 'uk' | 'ro' | 'hu'
  | 'he' | 'fa' | 'ur' | 'hi' | 'bn' | 'ta' | 'id' | 'ms' | 'vi' | 'th' | 'tl' | 'sw';
/** Any language of the list (a studied language or a translation language). */
export type LangCode = StudyLang;

export interface LanguageInfo {
  code: StudyLang;
  /** Name in Arabic and in English (for the two interface languages). */
  ar: string;
  en: string;
  /** Voice language for the browser's speech synthesis (also used for lower-casing and word splitting). */
  speech: string;
  /** Language code sent to Google Translate. */
  google: string;
  /** Written right to left. */
  rtl?: true;
  /** Other codes YouTube uses for this language's captions ("iw" for Hebrew, "fil" for Filipino). */
  yt?: string[];
}

export const LANGUAGES: LanguageInfo[] = [
  { code: 'en', ar: 'الإنجليزية', en: 'English', speech: 'en-US', google: 'en' },
  { code: 'ar', ar: 'العربية', en: 'Arabic', speech: 'ar-SA', google: 'ar', rtl: true },
  { code: 'fr', ar: 'الفرنسية', en: 'French', speech: 'fr-FR', google: 'fr' },
  { code: 'es', ar: 'الإسبانية', en: 'Spanish', speech: 'es-ES', google: 'es' },
  { code: 'de', ar: 'الألمانية', en: 'German', speech: 'de-DE', google: 'de' },
  { code: 'it', ar: 'الإيطالية', en: 'Italian', speech: 'it-IT', google: 'it' },
  { code: 'pt', ar: 'البرتغالية', en: 'Portuguese', speech: 'pt-BR', google: 'pt' },
  { code: 'tr', ar: 'التركية', en: 'Turkish', speech: 'tr-TR', google: 'tr' },
  { code: 'ru', ar: 'الروسية', en: 'Russian', speech: 'ru-RU', google: 'ru' },
  { code: 'ja', ar: 'اليابانية', en: 'Japanese', speech: 'ja-JP', google: 'ja' },
  { code: 'ko', ar: 'الكورية', en: 'Korean', speech: 'ko-KR', google: 'ko' },
  { code: 'zh', ar: 'الصينية', en: 'Chinese', speech: 'zh-CN', google: 'zh-CN' },
  { code: 'nl', ar: 'الهولندية', en: 'Dutch', speech: 'nl-NL', google: 'nl' },
  { code: 'pl', ar: 'البولندية', en: 'Polish', speech: 'pl-PL', google: 'pl' },
  { code: 'sv', ar: 'السويدية', en: 'Swedish', speech: 'sv-SE', google: 'sv' },
  { code: 'da', ar: 'الدنماركية', en: 'Danish', speech: 'da-DK', google: 'da' },
  { code: 'no', ar: 'النرويجية', en: 'Norwegian', speech: 'nb-NO', google: 'no', yt: ['nb', 'nn'] },
  { code: 'fi', ar: 'الفنلندية', en: 'Finnish', speech: 'fi-FI', google: 'fi' },
  { code: 'cs', ar: 'التشيكية', en: 'Czech', speech: 'cs-CZ', google: 'cs' },
  { code: 'el', ar: 'اليونانية', en: 'Greek', speech: 'el-GR', google: 'el' },
  { code: 'uk', ar: 'الأوكرانية', en: 'Ukrainian', speech: 'uk-UA', google: 'uk' },
  { code: 'ro', ar: 'الرومانية', en: 'Romanian', speech: 'ro-RO', google: 'ro' },
  { code: 'hu', ar: 'المجرية', en: 'Hungarian', speech: 'hu-HU', google: 'hu' },
  { code: 'he', ar: 'العبرية', en: 'Hebrew', speech: 'he-IL', google: 'iw', rtl: true, yt: ['iw'] },
  { code: 'fa', ar: 'الفارسية', en: 'Persian', speech: 'fa-IR', google: 'fa', rtl: true },
  { code: 'ur', ar: 'الأردية', en: 'Urdu', speech: 'ur-PK', google: 'ur', rtl: true },
  { code: 'hi', ar: 'الهندية', en: 'Hindi', speech: 'hi-IN', google: 'hi' },
  { code: 'bn', ar: 'البنغالية', en: 'Bengali', speech: 'bn-IN', google: 'bn' },
  { code: 'ta', ar: 'التاميلية', en: 'Tamil', speech: 'ta-IN', google: 'ta' },
  { code: 'id', ar: 'الإندونيسية', en: 'Indonesian', speech: 'id-ID', google: 'id', yt: ['in'] },
  { code: 'ms', ar: 'الملايوية', en: 'Malay', speech: 'ms-MY', google: 'ms' },
  { code: 'vi', ar: 'الفيتنامية', en: 'Vietnamese', speech: 'vi-VN', google: 'vi' },
  { code: 'th', ar: 'التايلاندية', en: 'Thai', speech: 'th-TH', google: 'th' },
  { code: 'tl', ar: 'الفلبينية', en: 'Filipino', speech: 'fil-PH', google: 'tl', yt: ['fil'] },
  { code: 'sw', ar: 'السواحيلية', en: 'Swahili', speech: 'sw-KE', google: 'sw' },
];

export const STUDY_LANGS: StudyLang[] = LANGUAGES.map((l) => l.code);
export const DEFAULT_STUDY_LANG: StudyLang = 'en';
/** Kalima started as an Arabic tool, so settings saved before this choice existed translate to Arabic. */
export const DEFAULT_TRANSLATION_LANG: LangCode = 'ar';

export const isStudyLang = (v: unknown): v is StudyLang => typeof v === 'string' && (STUDY_LANGS as string[]).includes(v);
export const languageInfo = (code: StudyLang): LanguageInfo => LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0];

/** True when a YouTube caption language code ("fr", "fr-CA", "zh-Hans", "pt-BR") is in this language. */
export function captionIsLang(captionCode: string, lang: StudyLang): boolean {
  const base = captionCode.split('-')[0].toLowerCase();
  return base === lang || !!languageInfo(lang).yt?.includes(base);
}

export const isRtlLang = (code: LangCode) => !!languageInfo(code).rtl;
export const dirOf = (code: LangCode): 'rtl' | 'ltr' => (isRtlLang(code) ? 'rtl' : 'ltr');

/**
 * Starting choices for a new install, from the browser's languages (its interface language first, then the
 * languages the person prefers for web pages): translate into the first one that is not English, and study
 * English. Many people use their browser in English, so English counts as their own language only when no
 * other known language is listed; they then study Spanish, translated into English.
 */
export function defaultsForBrowser(browserLangs: string[]): { studyLanguage: StudyLang; translationLanguage: LangCode } {
  const known = browserLangs
    .map((b) => b.split('-')[0].toLowerCase())
    .map((base) => LANGUAGES.find((l) => l.code === base || l.yt?.includes(base))?.code)
    .filter((c): c is LangCode => !!c);
  const own = known.find((c) => c !== 'en') ?? (known.length ? 'en' : DEFAULT_TRANSLATION_LANG);
  return { translationLanguage: own, studyLanguage: own === 'en' ? 'es' : 'en' };
}

/** Lower-case lookup form of a word in its language (straight apostrophes). */
export function normalizeIn(word: string, lang: StudyLang): string {
  const w = word.replace(/[’‘]/g, "'").trim();
  return lang === 'en' ? w.toLowerCase() : w.toLocaleLowerCase(languageInfo(lang).speech);
}

/** Storage id of a word: plain for English (unchanged since v0.1), "<code>:<word>" for other languages. */
export function wordKey(word: string, lang: StudyLang): string {
  const w = normalizeIn(word, lang);
  if (!w) return '';
  return lang === 'en' ? w : `${lang}:${w}`;
}

/** Language of a stored word id (ids without a known "<code>:" prefix are English). */
export function langOfId(id: string): StudyLang {
  const m = /^([a-z]{2}):/.exec(id);
  return m && isStudyLang(m[1]) && m[1] !== 'en' ? m[1] : 'en';
}

/** The word part of a stored id ("fr:pain" → "pain", "experts" → "experts"). */
export function bareWord(id: string): string {
  return langOfId(id) === 'en' ? id : id.slice(3);
}

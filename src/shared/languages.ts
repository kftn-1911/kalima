/**
 * Languages you can study with Kalima. The chosen language decides which YouTube caption track is shown,
 * what is sent to Google Translate (from that language to Arabic) and where saved words go:
 * every language has its own word list and its own review queue.
 *
 * Word ids: English words keep the plain normalized word as their id ("experts"), exactly as in the first
 * versions, so vocabularies saved before languages existed stay valid without any migration. Words of every
 * other language are stored as "<code>:<word>" ("fr:pain"), so the same spelling in two languages never
 * collides (English "pain" and French "pain" are two different words).
 */
export type StudyLang = 'en' | 'fr' | 'es' | 'de' | 'it' | 'pt' | 'tr' | 'ru' | 'ja' | 'ko' | 'zh';

export interface LanguageInfo {
  code: StudyLang;
  /** Name in Arabic and in English (for the two interface languages). */
  ar: string;
  en: string;
  /** Voice language for the browser's speech synthesis. */
  speech: string;
  /** Source language code sent to Google Translate. */
  google: string;
}

export const LANGUAGES: LanguageInfo[] = [
  { code: 'en', ar: 'الإنجليزية', en: 'English', speech: 'en-US', google: 'en' },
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
];

export const STUDY_LANGS: StudyLang[] = LANGUAGES.map((l) => l.code);
export const DEFAULT_STUDY_LANG: StudyLang = 'en';

export const isStudyLang = (v: unknown): v is StudyLang => typeof v === 'string' && (STUDY_LANGS as string[]).includes(v);
export const languageInfo = (code: StudyLang): LanguageInfo => LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0];

/** True when a YouTube caption language code ("fr", "fr-CA", "zh-Hans", "pt-BR") is in this language. */
export const captionIsLang = (captionCode: string, lang: StudyLang) => captionCode.split('-')[0].toLowerCase() === lang;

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

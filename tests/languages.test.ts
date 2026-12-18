import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bareWord, captionIsLang, defaultsForBrowser, dirOf, isStudyLang, langOfId, LANGUAGES, normalizeIn, STUDY_LANGS, wordKey } from '../src/shared/languages';
import { tokenize } from '../src/content/tokenize';
import { isCaptionFor, isEnglishCaptionFor, pickEnglishTrack, pickTrack } from '../src/content/captions/tracks';
import { joinWords, parseJson3 } from '../src/content/captions/parse';
import { resetDbConnection } from '../src/shared/db';
import {
  buildExport, getAllWords, getStatusMap, getWord, importWords, parseImport, sanitizeWord, saveWord, toCsv, translationLang, wordLang,
} from '../src/shared/vocab';
import { getAllReviews, recordReview, reviewsIn, wordsIn } from '../src/shared/reviews';
import { buildQueue } from '../src/shared/srs';
import { translateTexts } from '../src/background/translator';
import { chooseLanguages, sanitizeSettings, DEFAULT_SETTINGS } from '../src/shared/settings';
import { splitForHighlight } from '../src/dashboard/model';
import { langName, setLang, t } from '../src/shared/i18n';
import type { CaptionTrack } from '../src/shared/types';

beforeEach(() => {
  (globalThis as any).indexedDB = new IDBFactory();
  resetDbConnection();
});

const ctx = (sentence: string) => ({ sentence, videoId: 'vid00000001', videoTitle: 'Video', timeSec: 3 });
const words = (text: string, lang: Parameters<typeof tokenize>[1]) => tokenize(text, lang).filter((x) => x.word).map((x) => x.word);

describe('language ids', () => {
  it('keeps English ids exactly as before (no migration of saved words)', () => {
    expect(wordKey('Experts', 'en')).toBe('experts');
    expect(wordKey('Don’t', 'en')).toBe("don't");
    expect(langOfId('experts')).toBe('en');
    expect(bareWord('experts')).toBe('experts');
  });
  it('prefixes other languages, so the same spelling stays separate', () => {
    expect(wordKey('Pain', 'fr')).toBe('fr:pain');
    expect(wordKey('pain', 'en')).toBe('pain');
    expect(langOfId('fr:pain')).toBe('fr');
    expect(bareWord('fr:pain')).toBe('pain');
    expect(langOfId('xx:pain')).toBe('en'); // unknown prefix: not a language
  });
  it('lower-cases with the language’s own rules (Turkish dotted I)', () => {
    expect(normalizeIn('İSTANBUL', 'tr')).toBe('istanbul');
    expect(normalizeIn('IRMAK', 'tr')).toBe('ırmak');
  });
  it('lists languages with names, voices and Google codes', () => {
    expect(STUDY_LANGS[0]).toBe('en');
    for (const l of LANGUAGES) { expect(l.ar).toMatch(/^ال/); expect(l.speech).toMatch(/^[a-z]{2,3}-[A-Z]{2}$/); expect(l.code).toMatch(/^[a-z]{2}$/); expect(l.google).toBeTruthy(); }
    expect(isStudyLang('fr')).toBe(true);
    expect(isStudyLang('xx')).toBe(false);
  });
});

describe('tokenize in other languages', () => {
  it('English is unchanged', () => {
    expect(words("Don’t stop, it's 2 AM!", 'en')).toEqual(["don't", 'stop', "it's", 'am']);
  });
  it('French: accents kept, elided articles split off', () => {
    expect(words("C'est l'été à Paris, jusqu’à demain.", 'fr')).toEqual(['est', 'été', 'à', 'paris', 'jusqu', 'à', 'demain'].filter((w) => w !== 'jusqu'));
    const toks = tokenize("l'école", 'fr');
    expect(toks.map((x) => x.text).join('')).toBe("l'école"); // nothing lost from the line
    expect(toks.find((x) => x.word)?.word).toBe('école');
  });
  it('German, Spanish, Russian: whole words with their letters', () => {
    expect(words('Die Straße ist schön.', 'de')).toEqual(['die', 'straße', 'ist', 'schön']);
    expect(words('¿Qué pasó, señor?', 'es')).toEqual(['qué', 'pasó', 'señor']);
    expect(words('Привет, мир!', 'ru')).toEqual(['привет', 'мир']);
  });
  it('Japanese and Chinese (no spaces) are split into words', () => {
    const ja = words('私は学生です', 'ja');
    expect(ja.length).toBeGreaterThan(1);
    expect(ja.join('')).toBe('私は学生です');
    expect(words('我爱学习中文', 'zh').join('')).toBe('我爱学习中文');
  });
  it('numbers and punctuation are not words; the line text is preserved', () => {
    const line = 'Il a 25 ans !';
    expect(words(line, 'fr')).toEqual(['il', 'a', 'ans']);
    expect(tokenize(line, 'fr').map((x) => x.text).join('')).toBe(line);
  });
});

describe('caption track of the studied language', () => {
  const tr = (languageCode: string, kind?: string, vssId?: string): CaptionTrack => ({ baseUrl: `https://www.youtube.com/api/timedtext?lang=${languageCode}`, languageCode, kind, name: languageCode, vssId });
  const tracks = [tr('en'), tr('fr', 'asr', 'a.fr'), tr('fr-CA', undefined, '.fr-CA'), tr('es-419'), tr('es', 'asr')];

  it('picks the language, uploaded before auto-generated', () => {
    expect(pickTrack(tracks, 'fr')?.languageCode).toBe('fr-CA');
    expect(pickTrack(tracks, 'es')?.languageCode).toBe('es-419');
    expect(pickTrack(tracks, 'de')).toBeNull();
    expect(pickTrack([tr('zh-Hant'), tr('zh-Hans')], 'zh')?.languageCode).toBe('zh-Hans');
  });
  it('English choice is unchanged', () => {
    expect(pickEnglishTrack(tracks)?.languageCode).toBe('en');
    expect(pickTrack(tracks)?.languageCode).toBe('en');
  });
  it('recognizes captured caption URLs of the language (not machine translations)', () => {
    expect(captionIsLang('pt-BR', 'pt')).toBe(true);
    expect(captionIsLang('en', 'es')).toBe(false);
    expect(isCaptionFor('https://www.youtube.com/api/timedtext?v=abc&lang=fr-CA', 'abc', 'fr')).toBe(true);
    expect(isCaptionFor('https://www.youtube.com/api/timedtext?v=abc&lang=en&tlang=fr', 'abc', 'fr')).toBe(false);
    expect(isEnglishCaptionFor('https://www.youtube.com/api/timedtext?v=abc&lang=en', 'abc')).toBe(true);
  });
  it('joins auto-generated Japanese pieces without spaces, other languages with spaces', () => {
    expect(joinWords(['今日は', 'いい', '天気'])).toBe('今日はいい天気');
    expect(joinWords(['bonjour', 'à', 'tous'])).toBe('bonjour à tous');
    const body = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: '今日は', tOffsetMs: 0 }, { utf8: '天気', tOffsetMs: 500 }] }] });
    expect(parseJson3(body, { autoGenerated: true })[0].text).toBe('今日は天気');
  });
});

describe('separate vocabularies per language', () => {
  it('saves the same spelling in two languages as two words', async () => {
    await saveWord({ word: 'pain', translation: 'ألم', status: 'learning', context: ctx('No pain, no gain.') });
    await saveWord({ word: 'pain', lang: 'fr', translation: 'خبز', status: 'known', context: ctx('Du pain, s’il vous plaît.') });
    const all = await getAllWords();
    expect(all.map((w) => w.id).sort()).toEqual(['fr:pain', 'pain']);
    expect((await getWord('pain'))?.translation).toBe('ألم');
    expect((await getWord('fr:pain'))?.translation).toBe('خبز');
    expect((await getWord('pain'))?.lang).toBeUndefined(); // English records look exactly like before
    expect((await getWord('fr:pain'))?.lang).toBe('fr');
    expect(await getStatusMap()).toEqual({ pain: 'learning', 'fr:pain': 'known' });
    expect(wordsIn(all, 'fr').map((w) => w.word)).toEqual(['pain']);
    expect(wordsIn(all, 'en').map((w) => w.translation)).toEqual(['ألم']);
    expect(wordsIn(all, 'de')).toEqual([]);
  });

  it('keeps review queues and history separate', async () => {
    const now = Date.now();
    await saveWord({ word: 'house', translation: 'بيت', status: 'learning' }, now);
    await saveWord({ word: 'maison', lang: 'fr', translation: 'بيت', status: 'learning' }, now);
    await saveWord({ word: 'casa', lang: 'es', translation: 'بيت', status: 'learning' }, now);
    await recordReview('fr:maison', 'remembered', now);
    const all = await getAllWords();
    const q = (l: 'en' | 'fr' | 'es') => buildQueue(wordsIn(all, l), now, { newPerDay: 20, newDoneToday: 0 }).map((w) => w.id);
    expect(q('en')).toEqual(['house']);
    expect(q('es')).toEqual(['es:casa']);
    expect(q('fr')).toEqual([]); // just reviewed: not due today
    const reviews = await getAllReviews();
    expect(reviewsIn(reviews, 'fr')).toHaveLength(1);
    expect(reviewsIn(reviews, 'en')).toHaveLength(0);
  });

  it('backs up and restores every language, and reads old backups as English', async () => {
    await saveWord({ word: 'experts', translation: 'خبراء', status: 'learning' });
    await saveWord({ word: 'Straße', lang: 'de', translation: 'شارع', status: 'learning' });
    const file = JSON.stringify(buildExport(await getAllWords(), []));
    (globalThis as any).indexedDB = new IDBFactory();
    resetDbConnection();
    const parsed = parseImport(file);
    await importWords(parsed.words);
    const back = await getAllWords();
    expect(back.map((w) => `${w.id}|${wordLang(w)}`).sort()).toEqual(['de:straße|de', 'experts|en']);

    // A backup from v0.1 (no languages): English, ids untouched.
    const old = sanitizeWord({ id: 'experts', word: 'experts', translation: 'خبراء', status: 'learning', contexts: [], addedAt: 1, updatedAt: 1, encounters: 0, lookups: 0, lastSeenAt: null });
    expect(old?.id).toBe('experts');
    expect(old && wordLang(old)).toBe('en');
    // A word with a language but no prefixed id gets its proper id.
    expect(sanitizeWord({ word: 'Pain', lang: 'fr', status: 'learning' })?.id).toBe('fr:pain');
    // An invalid language falls back to what the id says.
    expect(sanitizeWord({ id: 'es:casa', word: 'casa', lang: 'xx' })?.lang).toBe('es');
  });

  it('CSV has a language column', async () => {
    await saveWord({ word: 'maison', lang: 'fr', translation: 'بيت', status: 'learning' });
    const csv = toCsv(await getAllWords());
    expect(csv.split('\r\n')[0].endsWith(',language,translation_language')).toBe(true);
    expect(csv.split('\r\n')[1].endsWith(',fr,ar')).toBe(true);
  });
});

describe('translation from the studied language', () => {
  function fakeFree() {
    const urls: string[] = [];
    const impl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(url));
      const q = new URLSearchParams(String(init?.body)).getAll('q');
      const sl = new URL(String(url)).searchParams.get('sl');
      return new Response(JSON.stringify(q.map((x) => `${sl}→ar(${x})`)), { status: 200 });
    });
    return { impl: impl as unknown as typeof fetch, urls };
  }

  it('sends the language’s code to Google and caches per language', async () => {
    const g = fakeFree();
    expect(await translateTexts(['pain'], g.impl, 'fr')).toEqual(['fr→ar(pain)']);
    expect(await translateTexts(['pain'], g.impl)).toEqual(['en→ar(pain)']); // English is a different translation
    expect(await translateTexts(['pain'], g.impl, 'fr')).toEqual(['fr→ar(pain)']); // from cache
    expect(g.urls).toHaveLength(2);
    expect(g.urls[0]).toContain('sl=fr');
    expect(g.urls[1]).toContain('sl=en');
  });
  it('translates into the chosen language, cached separately per target', async () => {
    const g = fakeFree();
    const tl = () => new URL(g.urls[g.urls.length - 1]).searchParams.get('tl');
    await translateTexts(['bread'], g.impl, 'en', 'fr');
    expect(tl()).toBe('fr');
    await translateTexts(['bread'], g.impl, 'en', 'ja');
    expect(tl()).toBe('ja');
    await translateTexts(['bread'], g.impl, 'en', 'fr'); // cached
    await translateTexts(['bread'], g.impl, 'en', 'he');
    expect(tl()).toBe('iw'); // Google's code for Hebrew
    expect(g.urls).toHaveLength(3);
  });
  it('sends nothing when the text is already in the target language', async () => {
    const g = fakeFree();
    expect(await translateTexts(['  hola  amigo '], g.impl, 'es', 'es')).toEqual(['hola amigo']);
    expect(g.urls).toHaveLength(0);
  });
  it('uses Google’s code for Chinese', async () => {
    const g = fakeFree();
    await translateTexts(['你好'], g.impl, 'zh');
    expect(g.urls[0]).toContain('sl=zh-CN');
  });
});

describe('translation language', () => {
  it('defaults to Arabic (as before) and is validated', () => {
    expect(DEFAULT_SETTINGS.translationLanguage).toBe('ar');
    expect(sanitizeSettings({}).translationLanguage).toBe('ar');
    expect(sanitizeSettings({ translationLanguage: 'ja' }).translationLanguage).toBe('ja');
    expect(sanitizeSettings({ translationLanguage: 'xx' }).translationLanguage).toBe('ar');
  });
  it('new installs start in the browser’s language', () => {
    expect(defaultsForBrowser(['ar-SA'])).toEqual({ translationLanguage: 'ar', studyLanguage: 'en' });
    expect(defaultsForBrowser(['fr-FR', 'fr', 'en'])).toEqual({ translationLanguage: 'fr', studyLanguage: 'en' });
    // A browser in English with Arabic among the preferred languages: still Arabic.
    expect(defaultsForBrowser(['en-US', 'en', 'ar'])).toEqual({ translationLanguage: 'ar', studyLanguage: 'en' });
    expect(defaultsForBrowser(['en-US', 'en'])).toEqual({ translationLanguage: 'en', studyLanguage: 'es' });
    expect(defaultsForBrowser(['iw'])).toEqual({ translationLanguage: 'he', studyLanguage: 'en' });
    expect(defaultsForBrowser(['xx'])).toEqual({ translationLanguage: 'ar', studyLanguage: 'en' });
  });
  it('choosing the studied language as translation language swaps the two', () => {
    const cur = { studyLanguage: 'en' as const, translationLanguage: 'ar' as const };
    expect(chooseLanguages(cur, 'fr', 'ar')).toEqual({ studyLanguage: 'fr', translationLanguage: 'ar' });
    expect(chooseLanguages(cur, 'en', 'en')).toEqual({ studyLanguage: 'ar', translationLanguage: 'en' });
    expect(chooseLanguages(cur, 'ar', 'ar')).toEqual({ studyLanguage: 'ar', translationLanguage: 'en' });
  });
  it('knows which languages are written right to left', () => {
    expect((['ar', 'he', 'fa', 'ur'] as const).map((l) => dirOf(l))).toEqual(['rtl', 'rtl', 'rtl', 'rtl']);
    expect(dirOf('fr')).toBe('ltr');
    expect(captionIsLang('iw', 'he')).toBe(true);
    expect(captionIsLang('fil', 'tl')).toBe(true);
  });
  it('Arabic can be studied, with its own word list', async () => {
    expect(isStudyLang('ar')).toBe(true);
    expect(wordKey('كتاب', 'ar')).toBe('ar:كتاب');
    expect(langOfId('ar:كتاب')).toBe('ar');
    expect(tokenize('أنا أحب القراءة.', 'ar').filter((x) => x.word).map((x) => x.text)).toEqual(['أنا', 'أحب', 'القراءة']);
  });
  it('saved words remember the language of their translation', async () => {
    const fr = await saveWord({ word: 'bread', translation: 'pain', translationLang: 'fr', status: 'learning' });
    expect(translationLang(fr)).toBe('fr');
    const ar = await saveWord({ word: 'water', translation: 'ماء', translationLang: 'ar', status: 'learning' });
    expect(ar.translationLang).toBeUndefined(); // Arabic is stored as before
    expect(translationLang(ar)).toBe('ar');
    const back = parseImport(JSON.stringify(buildExport(await getAllWords())));
    expect(translationLang(back.words.find((w) => w.id === 'bread')!)).toBe('fr');
    expect(toCsv([fr]).split('\r\n')[1].endsWith(',en,fr')).toBe(true);
  });
  it('labels follow the translation language', () => {
    setLang('en');
    expect(t().popup.arabic('fr')).toBe('French translation');
    expect(t().popup.arSize('ja')).toBe('Japanese size');
    setLang('ar');
    expect(t().popup.arabic('ar')).toBe('الترجمة إلى العربية');
    expect(t().popup.arabic('en')).toBe('الترجمة إلى الإنجليزية');
  });
});

describe('settings and texts', () => {
  it('the studied language defaults to English and is validated', () => {
    expect(DEFAULT_SETTINGS.studyLanguage).toBe('en');
    expect(sanitizeSettings({ studyLanguage: 'fr' }).studyLanguage).toBe('fr');
    expect(sanitizeSettings({ studyLanguage: 'klingon' }).studyLanguage).toBe('en');
    expect(sanitizeSettings({}).studyLanguage).toBe('en');
  });
  it('names the language in both interface languages', () => {
    setLang('ar');
    expect(langName('fr')).toBe('الفرنسية');
    expect(t().popup.english('fr')).toBe('الترجمة الفرنسية');
    expect(t().popup.english('en')).toBe('الترجمة الإنجليزية');
    expect(t().overlay.noCaptionsShort('es')).toBe('لا توجد ترجمة إسبانية لهذا الفيديو');
    setLang('en');
    expect(t().overlay.loading('de')).toBe('Loading German subtitles…');
    setLang('ar');
  });
});

describe('highlighting the word in its sentence', () => {
  const hits = (s: string, w: string, l: Parameters<typeof splitForHighlight>[2]) => splitForHighlight(s, w, l).filter((p) => p.hit).map((p) => p.text);
  it('accented and Cyrillic words, whole words only', () => {
    expect(hits("C'est l'été, en été.", 'été', 'fr')).toEqual(['été', 'été']);
    expect(hits('Les étés sont chauds', 'été', 'fr')).toEqual([]);
    expect(hits('Привет, мир! Мир большой.', 'мир', 'ru')).toEqual(['мир', 'Мир']);
  });
  it('Japanese, Chinese and Korean words are found inside the sentence', () => {
    expect(hits('私は学生です', '学生', 'ja')).toEqual(['学生']);
    expect(hits('학교에 갔어요', '학교', 'ko')).toEqual(['학교']);
  });
  it('English is unchanged', () => {
    expect(hits('Experts, expertise and experts.', 'experts', 'en')).toEqual(['Experts', 'experts']);
  });
});

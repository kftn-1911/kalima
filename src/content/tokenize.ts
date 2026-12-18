/** Splits a subtitle line into clickable words and the text between them. */
import { normalizeIn, type StudyLang } from '../shared/languages';

export interface Token {
  text: string;
  /** Lower-cased lookup form for words (curly apostrophes normalized); null for spaces/punctuation. */
  word: string | null;
}

// English: letters with optional internal apostrophes (don't, it's, rock'n'roll). Numbers are not words.
// Kept exactly as in the first versions so English word ids never change.
const WORD_RE = /[A-Za-z]+(?:['’][A-Za-z]+)*/g;
const HAS_LETTER = /\p{L}/u;

const segmenters = new Map<StudyLang, Intl.Segmenter>();

export function tokenize(text: string, lang: StudyLang = 'en'): Token[] {
  return lang === 'en' ? tokenizeEnglish(text) : tokenizeWith(text, lang);
}

function tokenizeEnglish(text: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  for (const m of text.matchAll(WORD_RE)) {
    const i = m.index ?? 0;
    if (i > last) tokens.push({ text: text.slice(last, i), word: null });
    tokens.push({ text: m[0], word: normalizeWord(m[0]) });
    last = i + m[0].length;
  }
  if (last < text.length) tokens.push({ text: text.slice(last), word: null });
  return tokens;
}

/**
 * Other languages: the browser's own word segmentation (Intl.Segmenter), which also splits languages written
 * without spaces (Japanese, Chinese) and keeps accents and apostrophes (l'école, c'est) as the language expects.
 */
function tokenizeWith(text: string, lang: StudyLang): Token[] {
  let seg = segmenters.get(lang);
  if (!seg) { seg = new Intl.Segmenter(lang, { granularity: 'word' }); segmenters.set(lang, seg); }
  const tokens: Token[] = [];
  const plain = (t: string) => {
    const prev = tokens[tokens.length - 1];
    if (prev && prev.word === null) prev.text += t; // merge spaces and punctuation
    else tokens.push({ text: t, word: null });
  };
  for (const s of seg.segment(text)) {
    if (!(s.isWordLike && HAS_LETTER.test(s.segment))) { plain(s.segment); continue; }
    // French / Italian elision: "l'école", "qu'il", "dell'anno" → the word is what follows the apostrophe.
    const el = ELISION[lang]?.exec(s.segment);
    if (el) { plain(el[1]); tokens.push({ text: el[2], word: normalizeIn(el[2], lang) }); continue; }
    tokens.push({ text: s.segment, word: normalizeIn(s.segment, lang) });
  }
  return tokens;
}

const ELISION: Partial<Record<StudyLang, RegExp>> = {
  fr: /^((?:[cdjlmnst]|qu|jusqu|lorsqu|puisqu|quoiqu)['’])(\p{L}.*)$/iu,
  it: /^((?:[ln]|un|dell|dall|nell|sull|all|quell|bell|sant|c|d|m|t|s|v)['’])(\p{L}.*)$/iu,
};

export function normalizeWord(w: string): string {
  return w.replace(/’/g, "'").toLowerCase();
}

/** Small pieces shared by the dashboard's views. */
import { speak } from '../shared/speech';
import { splitForHighlight } from './model';
import { t } from '../shared/i18n';
import { bareWord, dirOf, type StudyLang } from '../shared/languages';
import { translationLang, type VocabWord } from '../shared/vocab';

/** lang and dir attributes for a word's translation (in the language it was translated into). */
export const trAttrs = (w: Pick<VocabWord, 'translationLang'>) => ({ lang: translationLang(w), dir: dirOf(translationLang(w)) });
/** lang and dir attributes for text in a studied language. */
export const studyAttrs = (lang: StudyLang) => ({ lang, dir: dirOf(lang) });

/** A sentence with the word marked. `wordId` is the stored id (any language). */
export function Highlighted({ sentence, wordId, lang = 'en' }: { sentence: string; wordId: string; lang?: StudyLang }) {
  return <>{splitForHighlight(sentence, bareWord(wordId), lang).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;
}

export function SpeakButton({ text, big, lang = 'en' }: { text: string; big?: boolean; lang?: StudyLang }) {
  return (
    <button className={`icon-btn ${big ? 'big' : ''}`} title={`${t().card.pronounce}: ${text}`} aria-label={`${t().card.pronounce}: ${text}`}
      onClick={(e) => { e.stopPropagation(); speak(text, lang); }}>🔊</button>
  );
}

export function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

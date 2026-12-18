/**
 * Pronunciation with the browser's built-in speech synthesis (Web Speech API): works offline,
 * nothing is sent anywhere by Kalima. Uses a voice of the word's language (US English by default).
 */
import { languageInfo, type StudyLang } from './languages';

const voices = new Map<string, SpeechSynthesisVoice | null>();

function pickVoice(tag: string): SpeechSynthesisVoice | null {
  const all = speechSynthesis.getVoices();
  const base = tag.split('-')[0];
  return all.find((v) => v.lang === tag && /Google|Natural|Microsoft/i.test(v.name))
    ?? all.find((v) => v.lang === tag)
    ?? all.find((v) => v.lang.split(/[-_]/)[0] === base)
    ?? null;
}

export function speak(text: string, lang: StudyLang = 'en', rate = 0.9) {
  if (typeof speechSynthesis === 'undefined') return;
  const tag = languageInfo(lang).speech;
  if (!voices.get(tag)) voices.set(tag, pickVoice(tag));
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = tag;
  const voice = voices.get(tag);
  if (voice) u.voice = voice;
  u.rate = rate;
  speechSynthesis.speak(u);
}

if (typeof speechSynthesis !== 'undefined') {
  speechSynthesis.addEventListener?.('voiceschanged', () => voices.clear());
}

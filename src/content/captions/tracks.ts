/** Choosing a caption track in the studied language and recognizing caption URLs. Pure functions. */
import type { CaptionTrack } from '../../shared/types';
import { captionIsLang, type StudyLang } from '../../shared/languages';

/** Main variant of each language, preferred over regional ones ("en-US" over "en-IN", "pt-BR" over "pt-PT"). */
const MAIN_VARIANT: Partial<Record<StudyLang, RegExp>> = {
  en: /^en(-(US|GB))?$/i,
  pt: /^pt(-BR)?$/i,
  es: /^es(-(ES|419|MX))?$/i,
  zh: /^zh(-(Hans|CN))?$/i,
};

/**
 * Picks the caption track of the language being studied. Prefers uploaded captions (usually better punctuated
 * and timed) over auto-generated ones, and the plain / main variant of the language over regional ones.
 */
export function pickTrack(tracks: CaptionTrack[], lang: StudyLang = 'en'): CaptionTrack | null {
  const mine = tracks.filter((t) => captionIsLang(t.languageCode, lang));
  if (!mine.length) return null;
  const main = MAIN_VARIANT[lang] ?? new RegExp(`^${lang}$`, 'i');
  const score = (t: CaptionTrack) =>
    (t.kind === 'asr' ? 0 : 100)
    + (main.test(t.languageCode) ? 10 : 0)
    // Tracks named e.g. "English - CC1" or with a vssId starting "." are the main uploaded track.
    + (t.vssId?.startsWith('.') ? 5 : 0);
  return [...mine].sort((a, b) => score(b) - score(a))[0];
}

export const pickEnglishTrack = (tracks: CaptionTrack[]) => pickTrack(tracks, 'en');

/** The video id of a watch page URL, or null for any other YouTube page. */
export function getVideoId(href: string): string | null {
  try {
    const u = new URL(href);
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
    if (u.pathname === '/watch') return u.searchParams.get('v');
    const live = /^\/live\/([\w-]{6,})/.exec(u.pathname);
    return live ? live[1] : null;
  } catch {
    return null;
  }
}

/** Video id of a YouTube Shorts page (youtube.com/shorts/<id>), else null. */
export function getShortsId(href: string): string | null {
  try {
    const u = new URL(href);
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
    const m = /^\/shorts\/([\w-]{6,})/.exec(u.pathname);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export interface TimedtextInfo { videoId: string | null; lang: string | null; asr: boolean; translated: boolean }

export function parseTimedtextUrl(url: string): TimedtextInfo | null {
  try {
    const u = new URL(url, 'https://www.youtube.com');
    if (!u.pathname.includes('/api/timedtext')) return null;
    return {
      videoId: u.searchParams.get('v'),
      lang: u.searchParams.get('lang'),
      asr: u.searchParams.get('kind') === 'asr',
      translated: u.searchParams.has('tlang'),
    };
  } catch {
    return null;
  }
}

/** True when a captured caption response is the track we want for this video. */
export function matchesTrack(url: string, videoId: string, track: CaptionTrack): boolean {
  const info = parseTimedtextUrl(url);
  if (!info || info.videoId !== videoId || info.translated || !info.lang) return false;
  return info.lang === track.languageCode && info.asr === (track.kind === 'asr');
}

/** Looser match used as a fallback: any original (not machine-translated) track of this video in the language. */
export function isCaptionFor(url: string, videoId: string, lang: StudyLang = 'en'): boolean {
  const info = parseTimedtextUrl(url);
  return !!info && info.videoId === videoId && !info.translated && !!info.lang && captionIsLang(info.lang, lang);
}

export const isEnglishCaptionFor = (url: string, videoId: string) => isCaptionFor(url, videoId, 'en');

export function withFormat(url: string, fmt: string): string {
  const u = new URL(url, 'https://www.youtube.com');
  u.searchParams.set('fmt', fmt);
  return u.href;
}

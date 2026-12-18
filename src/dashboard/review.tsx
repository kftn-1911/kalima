/**
 * Review session (one language at a time): the word first → reveal the translation → Remembered / Forgot.
 * Forgotten words come back later in the same session until you remember them.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_REVIEW_PREFS, getAllReviews, loadReviewPrefs, newIntroducedToday, recordReview, reviewsIn, saveReviewPrefs, summarize, wordsIn, type ReviewPrefs,
} from '../shared/reviews';
import { speak } from '../shared/speech';
import { buildQueue, type ReviewResult } from '../shared/srs';
import { contextUrl, getAllWords, setStatus, statusLabel, type VocabWord } from '../shared/vocab';
import { fmtNum, isRtl, t } from '../shared/i18n';
import type { StudyLang } from '../shared/languages';
import { formatTime } from './model';
import { Highlighted, isTyping, SpeakButton, studyAttrs, trAttrs } from './ui';

interface Plan { due: number; fresh: number; queue: VocabWord[]; newDoneToday: number; newWaiting: number; dueTomorrow: number }

async function makePlan(prefs: ReviewPrefs, lang: StudyLang, now = Date.now()): Promise<Plan> {
  const [allWords, allReviews] = await Promise.all([getAllWords(), getAllReviews()]);
  const words = wordsIn(allWords, lang);
  const reviews = reviewsIn(allReviews, lang);
  const newDoneToday = newIntroducedToday(reviews, now);
  const queue = buildQueue(words, now, { newPerDay: prefs.newPerDay, newDoneToday });
  const sum = summarize(reviews, words, now);
  return {
    queue, newDoneToday,
    due: queue.filter((w) => w.srs).length,
    fresh: queue.filter((w) => !w.srs).length,
    newWaiting: sum.newWaiting,
    dueTomorrow: sum.dueTomorrow,
  };
}

export function ReviewView({ lang, onExit, onChanged }: { lang: StudyLang; onExit: () => void; onChanged: () => void }) {
  const [prefs, setPrefs] = useState<ReviewPrefs | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [session, setSession] = useState<VocabWord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (p: ReviewPrefs) => {
    try { setPlan(await makePlan(p, lang)); } catch (e) { setError(String(e)); }
  }, [lang]);
  useEffect(() => { loadReviewPrefs().then((p) => { setPrefs(p); void refresh(p); }); }, [refresh]);

  const updatePrefs = (patch: Partial<ReviewPrefs>) => {
    const next = { ...(prefs ?? DEFAULT_REVIEW_PREFS), ...patch };
    setPrefs(next);
    void saveReviewPrefs(next).then(() => refresh(next));
  };

  const R = t().review;
  if (error) return <div className="error-box">{R.loadError(error)}</div>;
  if (!prefs || !plan) return <div className="muted pad">{t().loading}</div>;

  if (session) {
    return <Session queue={session} prefs={prefs} lang={lang} onChanged={onChanged}
      onDone={() => { setSession(null); void refresh(prefs); }} onExit={onExit} />;
  }

  const total = plan.queue.length;
  const limitReached = plan.fresh === 0 && plan.newWaiting > 0 && plan.newDoneToday >= prefs.newPerDay;
  return (
    <div className="review-start">
      <div className="review-hero">
        <div className="hero-number">{fmtNum(total)}</div>
        <div className="hero-label">{R.toReview(total)}</div>
        <div className="hero-detail muted">{R.detail(plan.due, plan.fresh)}</div>
        {total > 0
          ? <button className="btn big-btn start-review" onClick={() => setSession(plan.queue)} autoFocus>{R.start}</button>
          : (
            <p className="muted">
              {plan.newWaiting === 0 && plan.due === 0 ? R.nothing : R.allDone}
              {plan.dueTomorrow > 0 && <> {R.dueTomorrow(plan.dueTomorrow)}</>}
              {limitReached && <> {R.limit(prefs.newPerDay, plan.newWaiting)}</>}
            </p>
          )}
      </div>
      <div className="review-prefs">
        <label>{R.newPerDay}
          <input type="number" min={0} max={200} value={prefs.newPerDay} aria-label={R.newPerDay}
            onChange={(e) => updatePrefs({ newPerDay: Math.max(0, Math.min(200, Number(e.target.value) || 0)) })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={prefs.speakWord} onChange={(e) => updatePrefs({ speakWord: e.target.checked })} />
          {R.speak}
        </label>
        <p className="muted small">{R.how}</p>
      </div>
    </div>
  );
}

function Session({ queue: initial, prefs, lang, onDone, onExit, onChanged }: {
  queue: VocabWord[]; prefs: ReviewPrefs; lang: StudyLang; onDone: () => void; onExit: () => void; onChanged: () => void;
}) {
  const [queue, setQueue] = useState(initial);
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tally, setTally] = useState({ remembered: 0, forgot: 0, removed: 0 });
  const [doneIds, setDoneIds] = useState<Set<string>>(new Set());
  const total = initial.length;
  const word = queue[0];
  const spoken = useRef<string | null>(null);

  // Pronounce each new card once (if enabled).
  useEffect(() => {
    const key = word ? `${word.id}:${queue.length}` : null;
    if (word && prefs.speakWord && spoken.current !== key) { spoken.current = key; speak(word.word, lang); }
  }, [word, queue.length, prefs.speakWord, lang]);

  const answer = useCallback(async (result: ReviewResult) => {
    if (!word || !revealed || busy) return;
    setBusy(true);
    try {
      const updated = await recordReview(word.id, result);
      setTally((t) => ({ ...t, [result]: t[result] + 1 }));
      const rest = queue.slice(1);
      if (result === 'forgot' && updated) {
        // Show it again after a few other cards (or right away if it's the last one).
        rest.splice(Math.min(3, rest.length), 0, updated);
      } else {
        setDoneIds((s) => new Set(s).add(word.id));
      }
      setQueue(rest);
      setRevealed(false);
      onChanged();
    } finally {
      setBusy(false);
    }
  }, [word, revealed, busy, queue, onChanged]);

  const remove = async (status: 'known' | 'ignored') => {
    if (!word || busy) return;
    setBusy(true);
    try {
      await setStatus([word.id], status);
      setTally((t) => ({ ...t, removed: t.removed + 1 }));
      setDoneIds((s) => new Set(s).add(word.id));
      setQueue((q) => q.slice(1).filter((w) => w.id !== word.id));
      setRevealed(false);
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      // A focused button handles its own Space/Enter (one key press must never do two things).
      if ((e.key === ' ' || e.key === 'Enter') && (e.target as HTMLElement | null)?.tagName === 'BUTTON') return;
      if (!revealed && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); setRevealed(true); }
      // Digit keys by physical position (Arabic keyboards may type ١/٢); arrows point at the button on that
      // side, and in Arabic (right-to-left) "Forgot" is the button on the right.
      const one = e.code === 'Digit1' || e.code === 'Numpad1' || e.key === '1' || e.key === '١';
      const two = e.code === 'Digit2' || e.code === 'Numpad2' || e.key === '2' || e.key === '٢';
      const towardForgot = e.key === (isRtl() ? 'ArrowRight' : 'ArrowLeft');
      const towardRemembered = e.key === (isRtl() ? 'ArrowLeft' : 'ArrowRight');
      if (revealed && (one || towardForgot)) { e.preventDefault(); void answer('forgot'); }
      else if (revealed && (two || towardRemembered)) { e.preventDefault(); void answer('remembered'); }
      else if (e.key === 'Escape') onDone();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [revealed, answer, onDone]);

  const R = t().review;
  if (!word) {
    const answered = tally.remembered + tally.forgot;
    return (
      <div className="review-start">
        <div className="review-hero">
          <div className="hero-number">✓</div>
          <div className="hero-label">{R.complete}</div>
          <div className="hero-detail">
            {R.summary(doneIds.size, answered, answered ? Math.round((tally.remembered / answered) * 100) : 0)}
            {tally.removed > 0 && R.removed(tally.removed)}
          </div>
          <div className="row-btns">
            <button className="btn" onClick={onDone} autoFocus>{R.done}</button>
            <button className="btn ghost" onClick={onExit}>{R.back}</button>
          </div>
        </div>
      </div>
    );
  }

  const ctx = word.contexts[0];
  const isNewWord = !word.srs;
  const progress = Math.round((doneIds.size / total) * 100);
  return (
    <div className="review">
      <div className="review-top">
        <div className="progress" role="progressbar" aria-valuenow={doneIds.size} aria-valuemin={0} aria-valuemax={total}
          aria-label={R.progress}><div style={{ width: `${progress}%` }} /></div>
        <span className="muted small">{R.left(doneIds.size, total, queue.length)}</span>
        <button className="link" onClick={onDone}>{R.end}</button>
      </div>

      <div className="flash" aria-live="polite">
        <div className="flash-tags">
          {isNewWord ? <span className="tag new">{R.tagNew}</span> : word.srs!.lapses > 0 && <span className="tag lapse">{R.tagForgotten(word.srs!.lapses)}</span>}
          {word.encounters > 0 && <span className="tag">{R.tagSeen(word.encounters)}</span>}
        </div>
        <div className="flash-word" {...studyAttrs(lang)}>{word.word}<SpeakButton text={word.word} lang={lang} big /></div>
        {ctx && (
          <div className="flash-ctx">
            <div className="ctx-en" {...studyAttrs(lang)}><Highlighted sentence={ctx.sentence} wordId={word.id} lang={lang} /></div>
            <a className="ctx-video" href={contextUrl(ctx)} target="_blank" rel="noreferrer" dir="auto">▶ {ctx.videoTitle || ctx.videoId} · {formatTime(ctx.timeSec)}</a>
          </div>
        )}

        {!revealed ? (
          <button className="btn big-btn show-arabic" onClick={(e) => { e.currentTarget.blur(); setRevealed(true); }}>{R.show} <kbd>{R.spaceKey}</kbd></button>
        ) : (
          <>
            <div className="flash-answer">
              <div className="flash-ar" {...trAttrs(word)}>{word.translation || '—'}</div>
              {ctx?.sentenceAr && <div className="ctx-ar" {...trAttrs(word)}>{ctx.sentenceAr}</div>}
            </div>
            <div className="answer-btns">
              <button className="btn answer forgot" disabled={busy} onClick={() => void answer('forgot')}>{R.forgot} <kbd>1</kbd></button>
              <button className="btn answer remembered" disabled={busy} onClick={() => void answer('remembered')}>{R.remembered} <kbd>2</kbd></button>
            </div>
          </>
        )}
        <div className="flash-more">
          <button className="link muted-link" disabled={busy} onClick={() => void remove('known')}>{R.knowWell(statusLabel('known'))}</button>
          <button className="link muted-link" disabled={busy} onClick={() => void remove('ignored')}>{t().card.ignore}</button>
        </div>
      </div>
    </div>
  );
}

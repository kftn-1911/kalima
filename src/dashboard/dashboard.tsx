import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { DefineResult } from '../background/dictionary';
import { speak } from '../shared/speech';
import {
  getAllReviews, getReviewsForWord, importReviews, loadReviewPrefs, newIntroducedToday, reviewsIn, wordsIn, DEFAULT_REVIEW_PREFS, type ReviewPrefs,
} from '../shared/reviews';
import { buildQueue, describeDue } from '../shared/srs';
import {
  buildExport, contextUrl, deleteWords, getAllWords, importWords, parseImport, setStatus, statusLabel, toCsv, type ReviewRecord,
  updateTranslation, VOCAB_VERSION_STORAGE_KEY, WORD_STATUSES, wordLang, type VocabWord, type WordStatus,
} from '../shared/vocab';
import {
  countByStatus, filterWords, formatTime, frequency, groupByDate, SORT_KEYS, sortLabel, sortWords,
  videoSources, type Filters, type SortKey,
} from './model';
import { ReviewView } from './review';
import { StatsView } from './stats';
import { download, Highlighted, SpeakButton } from './ui';
import { loadSettings, onSettingsChanged } from '../shared/settings';
import { applyToDocument, fmtDate, fmtDateTime, fmtNum, fmtTime, posLabel, setLang, t, type Lang } from '../shared/i18n';
import { bareWord, langOfId, STUDY_LANGS, type StudyLang } from '../shared/languages';

const PAGE = 200;

type View = 'words' | 'review' | 'stats';
function readHash(): { view: View; word: string | null } {
  const h = location.hash.slice(1);
  if (h === 'review' || h === 'stats') return { view: h, word: null };
  return { view: 'words', word: new URLSearchParams(h).get('word') };
}

// ------------------------------------------------------------------ small pieces

function StatusSelect({ value, onChange }: { value: WordStatus; onChange: (s: WordStatus) => void }) {
  return (
    <select className={`status-select st-${value}`} value={value} aria-label={t().dash.statusLabel}
      onClick={(e) => e.stopPropagation()} onChange={(e) => onChange(e.target.value as WordStatus)}>
      {WORD_STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
    </select>
  );
}

// ------------------------------------------------------------------ dictionary panel

function DictionaryPanel({ word, onClose, onChanged, notify }: {
  word: VocabWord; onClose: () => void; onChanged: () => void; notify: (m: string) => void;
}) {
  const [def, setDef] = useState<DefineResult | null>(null);
  const [history, setHistory] = useState<ReviewRecord[] | null>(null);
  useEffect(() => {
    let alive = true;
    getReviewsForWord(word.id).then((h) => alive && setHistory(h), () => alive && setHistory([]));
    return () => { alive = false; };
  }, [word.id, word.srs?.lastReviewedAt]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(word.translation);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    let alive = true;
    setDef(null);
    setEditing(false);
    setDraft(word.translation);
    chrome.runtime.sendMessage({ type: 'kalima:define', word: bareWord(word.id), lang: wordLang(word) })
      .then((r: DefineResult) => alive && setDef(r))
      .catch(() => alive && setDef({ ok: false, message: t().panel.workerError }));
    return () => { alive = false; };
  }, [word.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveTranslation = async () => {
    await updateTranslation(word.id, draft);
    setEditing(false);
    onChanged();
  };
  const remove = async () => {
    if (!confirm(L.confirmDelete(word.word))) return;
    await deleteWords([word.id]);
    notify(L.deleted(word.word));
    onClose();
    onChanged();
  };

  const entry = def?.ok ? def.entry : null;
  const L = t().panel;

  return (
    <aside className="panel" aria-label={L.dictionary(word.word)}>
      <div className="panel-head">
        <div>
          <h2 className="panel-word" dir="ltr" lang={wordLang(word)}>{word.word}</h2>
          {entry?.phonetic && <div className="phonetic" dir="ltr">{entry.phonetic}</div>}
        </div>
        <div className="panel-tools">
          <button className="icon-btn big" title={L.speak} onClick={() => speak(word.word, wordLang(word))}>🔊</button>
          {entry?.audioUrl && (
            <button className="icon-btn big" title={L.play} onClick={() => {
              audio.current?.pause();
              audio.current = new Audio(entry.audioUrl);
              void audio.current.play();
            }}>▶</button>
          )}
          <button className="icon-btn big" title={L.close} aria-label={L.closePanel} onClick={onClose}>×</button>
        </div>
      </div>

      <section className="panel-section">
        {editing ? (
          <form className="edit-row" onSubmit={(e) => { e.preventDefault(); void saveTranslation(); }}>
            <input dir="rtl" lang="ar" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={L.arabicLabel} autoFocus />
            <button className="btn" type="submit">{L.save}</button>
            <button className="btn ghost" type="button" onClick={() => setEditing(false)}>{L.cancel}</button>
          </form>
        ) : (
          <div className="panel-ar-row">
            <div className="panel-ar" dir="rtl" lang="ar">{word.translation || '—'}</div>
            <button className="link" onClick={() => setEditing(true)}>{L.edit}</button>
          </div>
        )}
        <div className="seg" role="radiogroup" aria-label={t().dash.statusLabel}>
          {WORD_STATUSES.map((s) => (
            <button key={s} role="radio" aria-checked={word.status === s} className={`seg-btn st-${s} ${word.status === s ? 'on' : ''}`}
              onClick={async () => { await setStatus([word.id], s); onChanged(); }}>{statusLabel(s)}</button>
          ))}
        </div>
        <div className="facts">
          <span>{L.added(fmtDate(word.addedAt, { day: 'numeric', month: 'short', year: 'numeric' }))}</span>
          <span>{L.seen(word.encounters)}</span>
          <span>{L.lookedUp(word.lookups)}</span>
        </div>
      </section>

      <section className="panel-section">
        <h3>{L.dictTitle}</h3>
        {!def && <div className="muted">{L.loadingDefs}</div>}
        {def && !def.ok && <div className="error-box">{def.message}</div>}
        {def?.ok && !entry && <div className="muted">{def.unsupported ? t().card.noDictionary : L.noEntry(word.word)}</div>}
        {entry?.meanings.map((m) => (
          <div className="meaning" key={m.partOfSpeech}>
            <div className="pos-tag">{posLabel(m.partOfSpeech) !== m.partOfSpeech ? `${posLabel(m.partOfSpeech)} · ` : ''}<span lang="en">{m.partOfSpeech}</span></div>
            <ol dir="ltr" lang="en">
              {m.definitions.map((d, i) => (
                <li key={i}>
                  {d.definition}
                  {d.example && <div className="example">“{d.example}”</div>}
                </li>
              ))}
            </ol>
            {m.synonyms.length > 0 && <div className="synonyms">{L.similar} <bdi dir="ltr" lang="en">{m.synonyms.join(', ')}</bdi></div>}
          </div>
        ))}
        {entry && <div className="attribution">{L.attribution}</div>}
      </section>

      <section className="panel-section">
        <h3>{L.reviewTitle}</h3>
        {word.status !== 'learning'
          ? <div className="muted">{L.onlyLearning}</div>
          : !word.srs
            ? <div className="muted">{L.notReviewed}</div>
            : <div className="facts">
              <span>{L.nextReview} <b>{describeDue(word, Date.now())}</b></span>
              <span>{L.interval(word.srs.interval)}</span>
              <span>{L.ease(word.srs.ease.toFixed(2))}</span>
              <span>{L.forgotten(word.srs.lapses)}</span>
            </div>}
        {history && history.length > 0 && (
          <ol className="history" aria-label={L.history}>
            {history.slice(0, 12).map((r) => (
              <li key={`${r.at}`} className={r.result}>
                <span>{r.result === 'remembered' ? L.remembered : L.forgot}</span>
                <span className="muted">{fmtDateTime(r.at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</span>
                <span className="muted">{L.days(r.interval)}</span>
              </li>
            ))}
          </ol>
        )}
        {history && history.length > 12 && <div className="muted small">{L.earlier(history.length - 12)}</div>}
      </section>

      <section className="panel-section">
        <h3>{L.whereMet}</h3>
        {word.contexts.length === 0 && <div className="muted">{L.noContext}</div>}
        {word.contexts.map((c, i) => (
          <div className="context" key={i}>
            <div className="ctx-en" dir="ltr" lang={wordLang(word)}><Highlighted sentence={c.sentence} wordId={word.id} lang={wordLang(word)} /></div>
            {c.sentenceAr && <div className="ctx-ar" dir="rtl" lang="ar">{c.sentenceAr}</div>}
            <a className="ctx-video" href={contextUrl(c)} target="_blank" rel="noreferrer" dir="auto">
              ▶ {c.videoTitle || c.videoId} · {formatTime(c.timeSec)}
            </a>
          </div>
        ))}
      </section>

      <button className="btn danger-ghost" onClick={remove}>{L.deleteWord}</button>
    </aside>
  );
}

// ------------------------------------------------------------------ main page

function App({ studyLanguage }: { studyLanguage: StudyLang }) {
  const [words, setWords] = useState<VocabWord[] | null>(null);
  // Each language has its own list, review and statistics. Opening a word link shows that word's language.
  const [lang, setLangView] = useState<StudyLang>(() => { const w = readHash().word; return w ? langOfId(w) : studyLanguage; });
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>({ query: '', status: 'all', videoId: 'all', sort: 'newest' });
  const [grouped, setGrouped] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(() => readHash().word);
  const [view, setView] = useState<View>(() => readHash().view);
  const [reviews, setReviews] = useState<ReviewRecord[]>([]);
  const [prefs, setPrefs] = useState<ReviewPrefs>(DEFAULT_REVIEW_PREFS);
  const [version, setVersion] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const [toast, setToast] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    Promise.all([getAllWords(), getAllReviews(), loadReviewPrefs()]).then(([w, r, p]) => {
      setWords(w); setReviews(r); setPrefs(p); setError(null); setVersion((v) => v + 1);
    }, (e) => setError(String(e)));
  }, []);
  useEffect(() => { load(); }, [load]);
  // Live updates from YouTube tabs (saving words while this page is open).
  useEffect(() => {
    const l = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && (changes[VOCAB_VERSION_STORAGE_KEY] || changes.reviewPrefs)) load();
    };
    chrome.storage.onChanged.addListener(l);
    return () => chrome.storage.onChanged.removeListener(l);
  }, [load]);
  useEffect(() => {
    const onHash = () => { const h = readHash(); setView(h.view); setOpenId(h.word); if (h.word) setLangView(langOfId(h.word)); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(null), 3500); return () => clearTimeout(t); } }, [toast]);
  // Any failed database action (full disk, blocked upgrade…) becomes a visible message, never a silent no-op.
  useEffect(() => {
    const onFail = (e: PromiseRejectionEvent) => {
      const err = e.reason as { name?: string; message?: string } | undefined;
      setToast(err?.name === 'QuotaExceededError'
        ? t().dash.diskFull
        : t().dash.wentWrong(err?.message ?? String(e.reason)));
    };
    window.addEventListener('unhandledrejection', onFail);
    return () => window.removeEventListener('unhandledrejection', onFail);
  }, []);

  const everything = words ?? [];
  const all = useMemo(() => wordsIn(everything, lang), [everything, lang]);
  const langReviews = useMemo(() => reviewsIn(reviews, lang), [reviews, lang]);
  // Languages with saved words, plus the one being learned and the one shown.
  const langCounts = useMemo(() => {
    const c = new Map<StudyLang, number>();
    for (const w of everything) c.set(wordLang(w), (c.get(wordLang(w)) ?? 0) + 1);
    return STUDY_LANGS.filter((l) => c.has(l) || l === studyLanguage || l === lang).map((l) => ({ lang: l, count: c.get(l) ?? 0 }));
  }, [everything, studyLanguage, lang]);
  const switchLang = (l: StudyLang) => { setLangView(l); setSelected(new Set()); setFilters((f) => ({ ...f, videoId: 'all' })); setLimit(PAGE); if (openId) openPanel(null); };
  const counts = useMemo(() => countByStatus(all), [all]);
  const sources = useMemo(() => videoSources(all), [all]);
  const visible = useMemo(() => sortWords(filterWords(all, filters), filters.sort), [all, filters]);
  const shown = visible.slice(0, limit);
  const dateSorted = filters.sort === 'newest' || filters.sort === 'oldest';
  const groups = useMemo(() => (grouped && dateSorted ? groupByDate(shown) : [{ label: '', words: shown }]), [shown, grouped, dateSorted]);
  const openWord = openId ? all.find((w) => w.id === openId) ?? null : null;

  const setF = (patch: Partial<Filters>) => { setFilters((f) => ({ ...f, ...patch })); setLimit(PAGE); };
  const openPanel = (id: string | null) => {
    setOpenId(id);
    history.replaceState(null, '', id ? `#word=${encodeURIComponent(id)}` : location.pathname);
  };
  const go = (v: View) => {
    setView(v);
    if (v !== 'words') setOpenId(null);
    history.replaceState(null, '', v === 'words' ? location.pathname : `#${v}`);
  };
  const reviewCount = useMemo(() => {
    const now = Date.now();
    return buildQueue(all, now, { newPerDay: prefs.newPerDay, newDoneToday: newIntroducedToday(langReviews, now) }).length;
  }, [all, langReviews, prefs]);
  const D = t().dash;
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allShownSelected = shown.length > 0 && shown.every((w) => selected.has(w.id));

  const bulkStatus = async (status: WordStatus) => {
    const n = await setStatus([...selected], status);
    setToast(D.marked(n, statusLabel(status)));
    setSelected(new Set());
    load();
  };
  const bulkDelete = async () => {
    if (!confirm(D.confirmBulkDelete(selected.size))) return;
    await deleteWords([...selected]);
    setToast(D.deleted(selected.size));
    if (openId && selected.has(openId)) openPanel(null);
    setSelected(new Set());
    load();
  };

  const stamp = () => new Date().toISOString().slice(0, 10);
  const exportJson = () => {
    // The backup holds every language.
    download(`kalima-vocabulary-${stamp()}.json`, JSON.stringify(buildExport(everything, reviews), null, 2), 'application/json');
    setToast(D.exported(everything.length, reviews.length));
  };
  const exportCsv = () => download(`kalima-vocabulary-${stamp()}.csv`, toCsv(visible), 'text/csv;charset=utf-8');
  const importFile = async (file: File) => {
    try {
      const parsed = parseImport(await file.text());
      const { added, merged } = await importWords(parsed.words);
      const answers = await importReviews(parsed.reviews);
      setToast(D.imported(parsed.words.length, added, merged, answers));
      load();
    } catch (e) {
      setToast(D.importFailed(e instanceof Error ? e.message : String(e)));
    }
  };

  const statCard = (key: WordStatus | 'all', label: string) => (
    <button className={`stat st-${key} ${filters.status === key ? 'on' : ''}`} onClick={() => setF({ status: key })} aria-pressed={filters.status === key}>
      <span className="stat-value">{fmtNum(counts[key])}</span>
      <span className="stat-label">{label}</span>
    </button>
  );

  let body: ReactNode;
  if (error) body = <div className="error-box">{D.dbError(error)}</div>;
  else if (!words) body = <div className="muted pad">{t().loading}</div>;
  else if (everything.length > 0 && all.length === 0) body = <div className="muted pad">{D.noLangWords(lang)}</div>;
  else if (all.length === 0) {
    body = (
      <div className="empty">
        <div className="empty-title">{D.emptyTitle}</div>
        <p>{D.emptyText}</p>
        <p className="muted">{D.haveBackup} <button className="link" onClick={() => fileInput.current?.click()}>{D.importIt}</button></p>
      </div>
    );
  } else if (visible.length === 0) body = <div className="muted pad">{D.noMatch}</div>;
  else {
    body = (
      <div className="list" role="table" aria-label={D.savedWords}>
        <div className="row head" role="row">
          <span role="columnheader"><input type="checkbox" aria-label={D.selectAll} checked={allShownSelected}
            onChange={() => setSelected(allShownSelected ? new Set() : new Set(shown.map((w) => w.id)))} /></span>
          <span role="columnheader">{D.col.word}</span><span role="columnheader">{D.col.arabic}</span><span role="columnheader">{D.col.context}</span>
          <span role="columnheader">{D.col.status}</span><span role="columnheader" className="num">{D.col.seen}</span>
          <span role="columnheader">{D.col.review}</span><span role="columnheader">{D.col.added}</span>
        </div>
        {groups.map((g) => (
          <div key={g.label || 'all'} className="group" role="rowgroup">
            {g.label && <div className="group-label" role="row"><span role="rowheader">{g.label} <span className="muted">· {fmtNum(g.words.length)}</span></span></div>}
            {g.words.map((w) => {
              const c = w.contexts[0];
              return (
                <div key={w.id} role="row" tabIndex={0}
                  className={`row ${openId === w.id ? 'open' : ''} ${selected.has(w.id) ? 'sel' : ''}`}
                  onClick={() => openPanel(w.id)} onKeyDown={(e) => { if (e.key === 'Enter') openPanel(w.id); }}>
                  <span role="cell" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" aria-label={D.select(w.word)} checked={selected.has(w.id)} onChange={() => toggle(w.id)} />
                  </span>
                  <span role="cell" className="cell-word" dir="ltr"><SpeakButton text={w.word} lang={lang} /><b lang={lang}>{w.word}</b></span>
                  <span role="cell" className="cell-ar" dir="rtl" lang="ar">{w.translation}</span>
                  <span role="cell" className="cell-ctx">
                    {c ? <>
                      <span className="ctx-line" dir="ltr" lang={lang}><Highlighted sentence={c.sentence} wordId={w.id} lang={lang} /></span>
                      <a className="ctx-video" href={contextUrl(c)} target="_blank" rel="noreferrer" dir="auto" onClick={(e) => e.stopPropagation()}>
                        ▶ {c.videoTitle || c.videoId}
                      </a>
                    </> : <span className="muted">—</span>}
                  </span>
                  <span role="cell"><StatusSelect value={w.status} onChange={async (s) => { await setStatus([w.id], s); load(); }} /></span>
                  <span role="cell" className="num" title={D.seenTitle}>{fmtNum(frequency(w))}</span>
                  <span role="cell" className={`due-cell small ${w.srs && w.status === 'learning' && w.srs.due <= Date.now() ? 'due-now' : 'muted'}`}>{describeDue(w, Date.now())}</span>
                  <span role="cell" className="muted small">{fmtTime(w.addedAt)}
                    {!(grouped && dateSorted) && <><br />{fmtDate(w.addedAt, { day: 'numeric', month: 'numeric', year: 'numeric' })}</>}</span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    );
    if (visible.length > limit) {
      body = <>{body}<button className="btn ghost more" onClick={() => setLimit((l) => l + PAGE)}>{D.showMore(visible.length - limit)}</button></>;
    }
  }

  return (
    <div className={`layout ${view === 'words' && openWord ? 'with-panel' : ''}`}>
      <main>
        <header className="top">
          <h1 className="brand"><img src="icons/icon48.png" alt="" width="30" height="30" /> {t().brand} <span className="sr-only">{D.title}</span></h1>
          <nav className="tabs" role="tablist" aria-label={D.tabs}>
            <button role="tab" aria-selected={view === 'words'} className={view === 'words' ? 'on' : ''} onClick={() => go('words')}>{D.words}</button>
            <button role="tab" aria-selected={view === 'review'} className={view === 'review' ? 'on' : ''} onClick={() => go('review')}>
              {D.review} {reviewCount > 0 && <span className="badge" aria-label={D.toReview(reviewCount)}>{fmtNum(reviewCount)}</span>}
            </button>
            <button role="tab" aria-selected={view === 'stats'} className={view === 'stats' ? 'on' : ''} onClick={() => go('stats')}>{D.stats}</button>
          </nav>
          {langCounts.length > 1 && (
            <select className="lang-select" value={lang} aria-label={D.language} onChange={(e) => switchLang(e.target.value as StudyLang)}>
              {langCounts.map((l) => <option key={l.lang} value={l.lang}>{D.langOption(l.lang, l.count)}</option>)}
            </select>
          )}
          {view === 'words'
            ? <input className="search" type="search" placeholder={D.search} value={filters.query}
              onChange={(e) => setF({ query: e.target.value })} aria-label={D.searchLabel} />
            : <span className="grow" />}
          <div className="top-actions">
            <button className="btn ghost" onClick={() => fileInput.current?.click()}>{D.import}</button>
            <button className="btn ghost" onClick={exportCsv} disabled={!visible.length} title={D.exportCsvTitle}>{D.exportCsv}</button>
            <button className="btn" onClick={exportJson} disabled={!everything.length} title={D.backupTitle}>{D.backup}</button>
            <input ref={fileInput} type="file" accept="application/json,.json" hidden
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }} />
          </div>
        </header>

        {view === 'review' && <ReviewView key={lang} lang={lang} onExit={() => go('words')} onChanged={load} />}
        {view === 'stats' && <StatsView words={all} lang={lang} version={version} onReview={() => go('review')} />}
        {view === 'words' && <>
        <section className="stats">
          {statCard('all', D.total)}
          {statCard('learning', statusLabel('learning'))}
          {statCard('known', statusLabel('known'))}
          {statCard('ignored', statusLabel('ignored'))}
        </section>

        <section className="toolbar">
          <select value={filters.videoId} onChange={(e) => setF({ videoId: e.target.value })} aria-label={D.filterVideo}>
            <option value="all">{D.allVideos(sources.length)}</option>
            {sources.map((s) => <option key={s.videoId} value={s.videoId}>{s.title.length > 60 ? `${s.title.slice(0, 60)}…` : s.title} ({s.count})</option>)}
          </select>
          <select value={filters.sort} onChange={(e) => setF({ sort: e.target.value as SortKey })} aria-label={D.sortLabel}>
            {SORT_KEYS.map((k) => <option key={k} value={k}>{sortLabel(k)}</option>)}
          </select>
          <label className="check"><input type="checkbox" checked={grouped} disabled={!dateSorted} onChange={(e) => setGrouped(e.target.checked)} /> {D.group}</label>
          <span className="muted grow">{D.countOf(visible.length, all.length)}</span>
        </section>

        {selected.size > 0 && (
          <section className="bulk" role="toolbar" aria-label={D.bulk}>
            <b>{D.selected(selected.size)}</b>
            <span className="muted">{D.markAs}</span>
            {WORD_STATUSES.map((s) => <button key={s} className={`chip st-${s}`} onClick={() => void bulkStatus(s)}>{statusLabel(s)}</button>)}
            <button className="chip danger" onClick={() => void bulkDelete()}>{D.delete}</button>
            <button className="link" onClick={() => setSelected(new Set())}>{D.clearSel}</button>
          </section>
        )}

        {body}
        </>}
      </main>

      {view === 'words' && openWord && <DictionaryPanel word={openWord} onClose={() => openPanel(null)} onChanged={load} notify={setToast} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function Root() {
  const [lang, setLangState] = useState<Lang | null>(null);
  const [study, setStudy] = useState<StudyLang>('en');
  useEffect(() => {
    const apply = (l: Lang, s: StudyLang) => { setLang(l); applyToDocument(); document.title = `${t().brand} — ${t().dash.title}`; setLangState(l); setStudy(s); };
    loadSettings().then((s) => apply(s.uiLanguage, s.studyLanguage));
    return onSettingsChanged((s) => apply(s.uiLanguage, s.studyLanguage));
  }, []);
  return lang ? <App key={lang} studyLanguage={study} /> : null;
}

createRoot(document.getElementById('root')!).render(<Root />);

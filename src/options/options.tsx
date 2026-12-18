import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { BackgroundRequest, TranslateResult, TranslationInfo, TranslationMode } from '../shared/translation-types';
import { applyToDocument, fmtDate, fmtNum, langName, LANGS, setLang, t, type Lang } from '../shared/i18n';
import { chooseLanguages, loadSettings, onSettingsChanged, saveSettings, type Settings } from '../shared/settings';
import { LANGUAGES, type LangCode, type StudyLang } from '../shared/languages';

const send = <T,>(msg: BackgroundRequest) => chrome.runtime.sendMessage(msg) as Promise<T>;
const fmt = (n: number) => fmtNum(n);
/** "2026-12" → "December 2026" / "ديسمبر 2026". */
const monthName = (key: string) => { const [y, m] = key.split('-').map(Number); return fmtDate(new Date(y, m - 1, 1).getTime(), { month: 'long', year: 'numeric' }); };

type TestState =
  | { kind: 'idle' }
  | { kind: 'testing' }
  | { kind: 'ok'; sample: string }
  | { kind: 'error'; message: string };

function ModeCard({ info, refresh }: { info: TranslationInfo; refresh: () => void }) {
  const O = t().options;
  const choose = async (mode: TranslationMode) => {
    await send({ type: 'kalima:setTranslationMode', mode });
    refresh();
  };
  const option = (mode: TranslationMode, title: string, text: React.ReactNode) => (
    <label className={`mode ${info.mode === mode ? 'on' : ''}`}>
      <input type="radio" name="mode" checked={info.mode === mode} onChange={() => void choose(mode)} />
      <span><b>{title}</b><small>{text}</small></span>
    </label>
  );
  return (
    <section className="card">
      <div className="card-head"><h2>{O.service}</h2></div>
      <div className="modes" role="radiogroup" aria-label={O.service}>
        {option('free', O.freeTitle, O.freeText)}
        {option('cloud', O.cloudTitle, O.cloudText)}
      </div>
    </section>
  );
}

function ApiKeyCard({ info, refresh }: { info: TranslationInfo; refresh: () => void }) {
  const O = t().options;
  const [key, setKey] = useState('');
  const [show, setShow] = useState(false);
  const [test, setTest] = useState<TestState>({ kind: 'idle' });

  const saveAndTest = async () => {
    const trimmed = key.trim();
    if (!trimmed) return;
    setTest({ kind: 'testing' });
    const res = await send<TranslateResult>({ type: 'kalima:testKey', key: trimmed });
    if (!res.ok) { setTest({ kind: 'error', message: res.error.message }); return; }
    await send({ type: 'kalima:saveKey', key: trimmed });
    setKey('');
    setTest({ kind: 'ok', sample: res.translations[0] });
    refresh();
  };

  const remove = async () => {
    if (!confirm(O.confirmRemove)) return;
    await send({ type: 'kalima:removeKey' });
    setTest({ kind: 'idle' });
    refresh();
  };

  return (
    <section className="card">
      <div className="card-head">
        <h2>{O.cloudCard}</h2>
        {info.hasKey
          ? <span className="pill ok">{O.keySaved(info.keyHint ?? '')}</span>
          : <span className="pill warn">{O.noKey}</span>}
      </div>
      <p className="muted">{O.keyIntro}</p>

      <form className="key-row" onSubmit={(e) => { e.preventDefault(); void saveAndTest(); }}>
        <input
          type={show ? 'text' : 'password'}
          placeholder={info.hasKey ? O.keyPlaceholderReplace : O.keyPlaceholder}
          dir="ltr"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          aria-label={O.keyLabel}
        />
        <button type="button" className="btn ghost" onClick={() => setShow((s) => !s)}>{show ? O.hide : O.show}</button>
        <button type="submit" className="btn" disabled={!key.trim() || test.kind === 'testing'}>
          {test.kind === 'testing' ? O.testing : O.saveTest}
        </button>
      </form>

      {test.kind === 'ok' && (
        <div className="result ok">
          {O.keyWorks}
          <div className="sample" dir="auto">{test.sample}</div>
        </div>
      )}
      {test.kind === 'error' && <div className="result err">{O.notSaved(test.message)}</div>}

      {info.hasKey && <button className="link danger" onClick={remove}>{O.removeKey}</button>}
      {test.kind === 'ok' && info.mode !== 'cloud' && (
        <button className="btn" onClick={async () => { await send({ type: 'kalima:setTranslationMode', mode: 'cloud' }); refresh(); }}>
          {O.useKey}
        </button>
      )}

      <details className="help">
        <summary>{O.howTo}</summary>
        <ol>{O.steps.map((st, i) => <li key={i}>{st}</li>)}</ol>
        <p className="muted">{O.guide}</p>
      </details>
    </section>
  );
}

function UsageCard({ info, refresh }: { info: TranslationInfo; refresh: () => void }) {
  const O = t().options;
  const [clearing, setClearing] = useState(false);
  const clear = async () => {
    if (!confirm(O.confirmClear(info.cachedCount))) return;
    setClearing(true);
    await send({ type: 'kalima:clearTranslationCache' });
    setClearing(false);
    refresh();
  };
  return (
    <section className="card">
      <div className="card-head"><h2>{O.usage}</h2></div>
      <div className="stats">
        <div className="stat">
          <div className="stat-value">{fmt(info.charsThisMonth)}</div>
          <div className="stat-label">{O.charsSent(monthName(info.month))}</div>
        </div>
        <div className="stat">
          <div className="stat-value">{fmt(info.cachedCount)}</div>
          <div className="stat-label">{O.cached}</div>
        </div>
      </div>
      <p className="muted">
        {O.usageText}{' '}<a href="https://cloud.google.com/translate/pricing" target="_blank" rel="noreferrer">{O.pricing}</a>.
      </p>
      <button className="btn ghost" onClick={clear} disabled={clearing || info.cachedCount === 0}>{O.clear}</button>
    </section>
  );
}

function PrivacyCard() {
  const O = t().options;
  return (
    <section className="card">
      <div className="card-head"><h2>{O.privacy}</h2></div>
      <ul className="plain">{O.privacyItems.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </section>
  );
}

/** The language you study and the language it is translated into (the same choice as in the popup). */
function StudyCard() {
  const [s, setS] = useState<Pick<Settings, 'studyLanguage' | 'translationLanguage'> | null>(null);
  useEffect(() => {
    loadSettings().then(setS);
    return onSettingsChanged(setS);
  }, []);
  if (!s) return null;
  const P = t().popup;
  const choose = (study: StudyLang, to: LangCode) => { const next = chooseLanguages(s, study, to); setS(next); void saveSettings(next); };
  const options = LANGUAGES.map((l) => <option key={l.code} value={l.code}>{langName(l.code)}</option>);
  return (
    <section className="card">
      <div className="card-head"><h2>{t().options.languages}</h2></div>
      <label className="lang-pick">
        <span>{P.studyLanguage}</span>
        <select value={s.studyLanguage} aria-describedby="o-study-hint" onChange={(e) => choose(e.target.value as StudyLang, s.translationLanguage)}>{options}</select>
      </label>
      <p className="muted small" id="o-study-hint">{P.studyHint}</p>
      <label className="lang-pick">
        <span>{P.translateTo}</span>
        <select value={s.translationLanguage} aria-describedby="o-translate-hint" onChange={(e) => choose(s.studyLanguage, e.target.value as LangCode)}>{options}</select>
      </label>
      <p className="muted small" id="o-translate-hint">{P.translateHint}</p>
    </section>
  );
}

function LanguageCard() {
  const [lang, setL] = useState<Lang>('ar');
  useEffect(() => { loadSettings().then((s) => setL(s.uiLanguage)); }, []);
  return (
    <section className="card">
      <div className="card-head"><h2>{t().language.label}</h2></div>
      <div className="modes" role="radiogroup" aria-label={t().language.label}>
        {LANGS.map((l) => (
          <label key={l} className={`mode ${lang === l ? 'on' : ''}`}>
            <input type="radio" name="lang" checked={lang === l} onChange={() => { setL(l); void saveSettings({ uiLanguage: l }); }} />
            <span><b>{t().language[l]}</b></span>
          </label>
        ))}
      </div>
    </section>
  );
}

function App() {
  const [info, setInfo] = useState<TranslationInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    send<TranslationInfo>({ type: 'kalima:getTranslationInfo' })
      .then((i) => { setInfo(i); setLoadError(null); })
      .catch((e) => setLoadError(String(e)));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  return (
    <main>
      <header>
        <img src="icons/icon48.png" width="36" height="36" alt="" />
        <div>
          <h1>{t().options.title}</h1>
          <p className="muted">{t().options.subtitle}</p>
        </div>
      </header>
      {loadError && <div className="result err">{t().options.workerError(loadError)}</div>}
      <StudyCard />
      <LanguageCard />
      {info && <ModeCard info={info} refresh={refresh} />}
      {info && (info.mode === 'cloud'
        ? <ApiKeyCard info={info} refresh={refresh} />
        : <details className="card optional"><summary>{t().options.optionalKey}</summary><ApiKeyCard info={info} refresh={refresh} /></details>)}
      {info && <UsageCard info={info} refresh={refresh} />}
      <PrivacyCard />
      <footer className="muted">{t().options.version(chrome.runtime.getManifest().version)}</footer>
    </main>
  );
}

function Root() {
  const [lang, setLangState] = useState<Lang | null>(null);
  useEffect(() => {
    const apply = (l: Lang) => { setLang(l); applyToDocument(); document.title = t().options.title; setLangState(l); };
    loadSettings().then((s) => apply(s.uiLanguage));
    return onSettingsChanged((s) => apply(s.uiLanguage));
  }, []);
  return lang ? <App key={lang} /> : null;
}

createRoot(document.getElementById('root')!).render(<Root />);

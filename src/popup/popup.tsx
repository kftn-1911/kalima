import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { chooseLanguages, DEFAULT_SETTINGS, SETTINGS_LIMITS, loadSettings, onSettingsChanged, saveSettings, type Settings } from '../shared/settings';
import type { TabStatus } from '../shared/types';
import { getShortsId } from '../content/captions/tracks';
import { getAllReviews, loadReviewPrefs, newIntroducedToday, reviewsIn, wordsIn } from '../shared/reviews';
import { buildQueue } from '../shared/srs';
import { getAllWords, statusLabel } from '../shared/vocab';
import { applyToDocument, fmtNum, langName, LANGS, setLang, t, type Lang } from '../shared/i18n';
import { LANGUAGES, type LangCode, type StudyLang } from '../shared/languages';

const COLORS = ['#ffffff', '#fde68a', '#a7f3d0', '#bae6fd', '#fbcfe8'];
const AR_COLORS = ['#fcd34d', '#ffffff', '#a7f3d0', '#bae6fd', '#fda4af'];
const LEARNING_COLORS = ['#fb923c', '#f87171', '#f472b6', '#facc15'];
const KNOWN_COLORS = ['#5eead4', '#4ade80', '#60a5fa', '#ffffff'];
const IGNORED_COLORS = ['#9ca3af', '#6b7280', '#a8a29e', '#ffffff'];
const openOptions = () => { void chrome.runtime.openOptionsPage(); window.close(); };
const openDashboard = (hash = '') => { void chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html${hash}`) }); window.close(); };

/** "My vocabulary" + "Review (N)": reads the local database directly (the popup is an extension page). */
/** Opens the vocabulary page; the review count is for the language being learned. */
function VocabButtons({ lang }: { lang: StudyLang }) {
  const [due, setDue] = useState<number | null>(null);
  useEffect(() => {
    const now = Date.now();
    Promise.all([getAllWords(), getAllReviews(), loadReviewPrefs()])
      .then(([w, r, p]) => setDue(buildQueue(wordsIn(w, lang), now, { newPerDay: p.newPerDay, newDoneToday: newIntroducedToday(reviewsIn(r, lang), now) }).length))
      .catch(() => setDue(null));
  }, [lang]);
  return (
    <div className="vocab-row">
      <button className="btn vocab-btn" onClick={() => openDashboard()}>{t().popup.myVocab}</button>
      <button className="btn vocab-btn review-btn" onClick={() => openDashboard('#review')}>
        {t().popup.review(due)}
      </button>
    </div>
  );
}

type TabInfo = { kind: 'loading' } | { kind: 'not-youtube' } | { kind: 'no-script' } | { kind: 'shorts'; tabId: number; videoId: string }
  | { kind: 'status'; tabId: number; status: TabStatus };

async function queryTab(): Promise<TabInfo> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || !/^https:\/\/www\.youtube\.com\//.test(tab.url)) return { kind: 'not-youtube' };
  const shorts = getShortsId(tab.url);
  if (shorts) return { kind: 'shorts', tabId: tab.id, videoId: shorts };
  try {
    const status = (await chrome.tabs.sendMessage(tab.id, { type: 'kalima:getStatus' })) as TabStatus | undefined;
    return status ? { kind: 'status', tabId: tab.id, status } : { kind: 'no-script' };
  } catch {
    // The tab was open before the extension was installed/updated, so no content script is running.
    return { kind: 'no-script' };
  }
}

function useSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const timer = useRef<number>();
  const pending = useRef<Partial<Settings>>({});
  useEffect(() => { loadSettings().then(setSettings); }, []);
  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => (s ? { ...s, ...patch } : s));
    pending.current = { ...pending.current, ...patch };
    window.clearTimeout(timer.current);
    // Small debounce so dragging a slider does not write to storage on every pixel.
    timer.current = window.setTimeout(() => {
      const p = pending.current;
      pending.current = {};
      saveSettings(p).catch((err) => console.error('[Kalima] Could not save settings:', err));
    }, 60);
  }, []);
  return [settings, update] as const;
}

function StatusCard({ info, onRetry }: { info: TabInfo; onRetry: (tabId: number) => void }) {
  const P = t().popup;
  if (info.kind === 'loading') return <div className="card muted">{P.checking}</div>;
  if (info.kind === 'not-youtube') return <div className="card muted">{P.notYoutube}</div>;
  if (info.kind === 'shorts') {
    return (
      <div className="card">
        {P.shorts}
        <button className="btn" onClick={async () => {
          await chrome.tabs.update(info.tabId, { url: `https://www.youtube.com/watch?v=${encodeURIComponent(info.videoId)}` });
          window.close();
        }}>{P.openNormal}</button>
      </div>
    );
  }
  if (info.kind === 'no-script') {
    return (
      <div className="card warn">
        {P.noScript}
        <button className="btn" onClick={async () => {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tab?.id) { await chrome.tabs.reload(tab.id); window.close(); }
        }}>{P.reloadTab}</button>
      </div>
    );
  }
  const s = info.status;
  if (!s.onWatchPage) return <div className="card muted">{P.notWatch}</div>;
  const label: Record<TabStatus['state'], string> = P.state;
  return (
    <div className={`card state-${s.state}`}>
      <div className="row between">
        <span className={`pill pill-${s.state}`}>{label[s.state]}</span>
        {(s.state === 'error' || s.state === 'no-captions') && (
          <button className="btn small" onClick={() => onRetry(info.tabId)}>{P.retry}</button>
        )}
      </div>
      {s.title && <div className="video-title" title={s.title} dir="auto">{s.title}</div>}
      {s.state === 'ready' && (
        <div className="meta">
          <span dir="auto">{s.trackName}</span>{s.autoGenerated ? ` · ${P.autoGenerated}` : ''} · {t().lines(s.cueCount)}
        </div>
      )}
      {s.message && s.state !== 'ready' && <div className="meta">{s.message}</div>}
      {s.state === 'ready' && s.arabic === 'ok' && (
        <div className="meta">{P.arabicTranslated(s.translatedCount)}</div>
      )}
      {s.state === 'ready' && s.arabic === 'error' && (
        <div className="ar-error">
          {s.arabicMessage}
          <button className="btn small" onClick={openOptions}>{P.openSettings}</button>
        </div>
      )}
    </div>
  );
}

function ColorField({ label, value, colors, onChange, disabled, preview }: { label: string; value: string; colors: string[]; onChange: (c: string) => void; disabled?: boolean; preview?: string }) {
  return (
    <div className={`field ${disabled ? 'disabled' : ''}`}>
      <span>{preview ? <b className="color-preview" style={{ color: value }}>{preview}</b> : label}</span>
      <div className="swatches">
        {colors.map((c) => (
          <button key={c} className={`swatch ${value === c ? 'active' : ''}`} style={{ background: c }}
            aria-label={`${label} ${c}`} disabled={disabled} onClick={() => onChange(c)} />
        ))}
        <input type="color" value={value} disabled={disabled} aria-label={`${label} — ${t().popup.custom}`}
          onChange={(e) => onChange(e.target.value)} />
      </div>
    </div>
  );
}

function Toggle({ label, hint, checked, onChange, disabled, ariaLabel }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; ariaLabel?: string }) {
  return (
    <label className={`toggle ${disabled ? 'disabled' : ''}`}>
      <span className="toggle-text">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-label={ariaLabel} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch" aria-hidden="true" />
    </label>
  );
}

function Slider({ label, value, display, lim, onChange, disabled }: {
  label: string; value: number; display: string; lim: { min: number; max: number; step: number };
  onChange: (v: number) => void; disabled?: boolean;
}) {
  return (
    <label className={`slider ${disabled ? 'disabled' : ''}`}>
      <span className="row between"><span>{label}</span><span className="value">{display}</span></span>
      <input type="range" min={lim.min} max={lim.max} step={lim.step} value={value} disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function App() {
  const [settings, update] = useSettings();
  const [info, setInfo] = useState<TabInfo>({ kind: 'loading' });

  useEffect(() => {
    let alive = true;
    const refresh = () => queryTab().then((i) => alive && setInfo(i));
    refresh();
    const t = setInterval(refresh, 1000); // reflect loading → ready while the popup is open
    return () => { alive = false; clearInterval(t); };
  }, []);

  const retry = async (tabId: number) => {
    await chrome.tabs.sendMessage(tabId, { type: 'kalima:reload' }).catch(() => {});
    setInfo(await queryTab());
  };

  if (!settings) return null;
  const choose = (study: StudyLang, to: LangCode) => update(chooseLanguages(settings, study, to));
  const off = !settings.enabled;
  const P = t().popup;

  return (
    <main>
      <header className="row between">
        <h1 className="brand">
          <img src="icons/icon32.png" width="22" height="22" alt="" />
          <span className="brand-ar" lang="ar" dir="rtl">كلمة</span>
          <span className="brand-en" lang="en">Kalima</span>
        </h1>
        <Toggle label="" ariaLabel={P.onOff} checked={settings.enabled} onChange={(v) => update({ enabled: v })} />
      </header>

      <StatusCard info={info} onRetry={retry} />

      <section className="study">
        <label className="lang-row study-row">
          <span>{P.studyLanguage}</span>
          <select value={settings.studyLanguage} disabled={off} aria-describedby="study-hint"
            onChange={(e) => choose(e.target.value as StudyLang, settings.translationLanguage)}>
            {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{langName(l.code)}</option>)}
          </select>
        </label>
        <p className="hint" id="study-hint">{P.studyHint}</p>
        <label className="lang-row study-row">
          <span>{P.translateTo}</span>
          <select value={settings.translationLanguage} disabled={off} aria-describedby="translate-hint"
            onChange={(e) => choose(settings.studyLanguage, e.target.value as LangCode)}>
            {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{langName(l.code)}</option>)}
          </select>
        </label>
        <p className="hint" id="translate-hint">{P.translateHint}</p>
      </section>

      <section>
        <h2>{P.subtitles}</h2>
        <Toggle label={P.english(settings.studyLanguage)} checked={settings.showEnglish} disabled={off} onChange={(v) => update({ showEnglish: v })} />
        <Toggle label={P.arabic(settings.translationLanguage)} hint={P.arabicHint}
          checked={settings.showArabic} disabled={off} onChange={(v) => update({ showArabic: v })} />
        <Toggle label={P.hideNative} hint={P.hideNativeHint}
          checked={settings.hideNativeCaptions} disabled={off} onChange={(v) => update({ hideNativeCaptions: v })} />
      </section>

      <section>
        <h2>{P.appearance}</h2>
        <Slider label={P.enSize(settings.studyLanguage)} value={settings.enFontSize} display={`${fmtNum(settings.enFontSize)}px`}
          lim={SETTINGS_LIMITS.enFontSize} disabled={off} onChange={(v) => update({ enFontSize: v })} />
        <ColorField label={P.enColor(settings.studyLanguage)} value={settings.enColor} colors={COLORS} disabled={off} onChange={(c) => update({ enColor: c })} />
        <Slider label={P.arSize(settings.translationLanguage)} value={settings.arFontSize} display={`${settings.arFontSize}px`}
          lim={SETTINGS_LIMITS.arFontSize} disabled={off || !settings.showArabic} onChange={(v) => update({ arFontSize: v })} />
        <ColorField label={P.arColor(settings.translationLanguage)} value={settings.arColor} colors={AR_COLORS} disabled={off || !settings.showArabic} onChange={(c) => update({ arColor: c })} />
        <Slider label={P.background} value={settings.backgroundOpacity} display={`${Math.round(settings.backgroundOpacity * 100)}%`}
          lim={SETTINGS_LIMITS.backgroundOpacity} disabled={off} onChange={(v) => update({ backgroundOpacity: v })} />
        <Slider label={P.position} value={settings.bottomOffset} display={`${settings.bottomOffset}%`}
          lim={SETTINGS_LIMITS.bottomOffset} disabled={off} onChange={(v) => update({ bottomOffset: v })} />
        <button className="link" disabled={off} onClick={() => update({
          enFontSize: DEFAULT_SETTINGS.enFontSize, enColor: DEFAULT_SETTINGS.enColor,
          statusColors: DEFAULT_SETTINGS.statusColors, learningColor: DEFAULT_SETTINGS.learningColor,
          knownColor: DEFAULT_SETTINGS.knownColor, ignoredColor: DEFAULT_SETTINGS.ignoredColor,
          arFontSize: DEFAULT_SETTINGS.arFontSize, arColor: DEFAULT_SETTINGS.arColor,
          backgroundOpacity: DEFAULT_SETTINGS.backgroundOpacity, bottomOffset: DEFAULT_SETTINGS.bottomOffset,
        })}>{P.reset}</button>
      </section>

      <section>
        <h2>{P.wordColors}</h2>
        <Toggle label={P.statusColors} hint={P.statusColorsHint(settings.studyLanguage)} checked={settings.statusColors} disabled={off}
          onChange={(v) => update({ statusColors: v })} />
        <ColorField label={P.colorOf(statusLabel('learning'))} value={settings.learningColor} colors={LEARNING_COLORS}
          disabled={off || !settings.statusColors} onChange={(c) => update({ learningColor: c })} preview={statusLabel('learning')} />
        <ColorField label={P.colorOf(statusLabel('known'))} value={settings.knownColor} colors={KNOWN_COLORS}
          disabled={off || !settings.statusColors} onChange={(c) => update({ knownColor: c })} preview={statusLabel('known')} />
        <ColorField label={P.colorOf(statusLabel('ignored'))} value={settings.ignoredColor} colors={IGNORED_COLORS}
          disabled={off || !settings.statusColors} onChange={(c) => update({ ignoredColor: c })} preview={statusLabel('ignored')} />
      </section>

      <VocabButtons lang={settings.studyLanguage} />
      <label className="lang-row">
        <span>{t().language.label}</span>
        <select value={settings.uiLanguage} onChange={(e) => update({ uiLanguage: e.target.value as Lang })}>
          {LANGS.map((l) => <option key={l} value={l}>{t().language[l]}</option>)}
        </select>
      </label>
      <button className="link" onClick={openOptions}>{P.settingsLink}</button>

      <footer>{P.footer(chrome.runtime.getManifest().version)}</footer>
    </main>
  );
}

// The interface language is applied before the first render (no flash of the other language); changing it
// re-renders the whole popup.
function Root() {
  const [lang, setLangState] = useState<Lang | null>(null);
  useEffect(() => {
    loadSettings().then((s) => { setLang(s.uiLanguage); applyToDocument(); setLangState(s.uiLanguage); });
    return onSettingsChanged((s) => { setLang(s.uiLanguage); applyToDocument(); setLangState(s.uiLanguage); });
  }, []);
  return lang ? <App key={lang} /> : null;
}

createRoot(document.getElementById('root')!).render(<Root />);

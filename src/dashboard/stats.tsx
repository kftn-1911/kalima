/** Daily statistics: headline numbers and a 14-day chart of review answers. */
import { useEffect, useRef, useState } from 'react';
import { dailyStats, getAllReviews, reviewsIn, summarize, type DayStat, type Summary } from '../shared/reviews';
import type { StudyLang } from '../shared/languages';
import type { VocabWord } from '../shared/vocab';
import { fmtDate, fmtNum, isRtl, t } from '../shared/i18n';

// Validated (dataviz validator, dark surface #171a21): lightness band, chroma, CVD ΔE 12.5, contrast — all pass.
const C_REMEMBERED = '#0d9488';
const C_FORGOT = '#d97706';
const DAYS = 14;

const fmtDay = (ts: number, long = false) => fmtDate(ts, long ? { weekday: 'long', day: 'numeric', month: 'long' } : { day: 'numeric', month: 'short' });

/** Statistics of one language: `words` are already that language's words. */
export function StatsView({ words, lang, version, onReview }: { words: VocabWord[]; lang: StudyLang; version: number; onReview: () => void }) {
  const [data, setData] = useState<{ sum: Summary; days: DayStat[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const now = Date.now();
    getAllReviews().then((all) => reviewsIn(all, lang)).then(
      (reviews) => setData({ sum: summarize(reviews, words, now), days: dailyStats(reviews, words, now, DAYS) }),
      (e) => setError(String(e)),
    );
  }, [words, lang, version]);

  const S = t().stats;
  if (error) return <div className="error-box">{S.loadError(error)}</div>;
  if (!data) return <div className="muted pad">{t().loading}</div>;
  const { sum, days } = data;
  const tile = (value: string | number, label: string, sub?: string) => (
    <div className="tile"><span className="tile-value">{typeof value === 'number' ? fmtNum(value) : value}</span><span className="tile-label">{label}</span>{sub && <span className="tile-sub">{sub}</span>}</div>
  );
  return (
    <div className="stats-view">
      <section className="tiles">
        {tile(sum.reviewedToday, S.answersToday, sum.accuracyToday === null ? S.noneToday : S.pctRemembered(Math.round(sum.accuracyToday * 100)))}
        {tile(sum.streak, S.streak(sum.streak), S.streakSub)}
        {tile(sum.dueToday, S.dueToday, S.newWaiting(sum.newWaiting))}
        {tile(sum.dueTomorrow, S.dueTomorrow)}
        {tile(sum.addedToday, S.savedToday)}
        {tile(sum.mature, S.mature, S.matureSub)}
      </section>
      {sum.dueToday + sum.newWaiting > 0 && <button className="btn" onClick={onReview}>{S.reviewNow}</button>}
      <ReviewChart days={days} />
    </div>
  );
}

function ReviewChart({ days }: { days: DayStat[] }) {
  const [hover, setHover] = useState<number | null>(null);
  // Draw at the real pixel width (text and bars keep their size instead of scaling with the page).
  const wrap = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(720);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => { if (e.contentRect.width > 0) setW(Math.round(e.contentRect.width)); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = 220, PADL = 32, PADB = 26, PADT = 12;
  const plotW = W - PADL - 8, plotH = H - PADB - PADT;
  const max = Math.max(4, ...days.map((d) => d.remembered + d.forgot));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => PADT + plotH - (v / top) * plotH;
  const slot = plotW / days.length;
  const bw = Math.min(28, slot * 0.6);
  const ticks = Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step);
  const empty = days.every((d) => d.remembered + d.forgot === 0);
  const S = t().stats;
  const rtl = isRtl();
  // Right-to-left readers read time from right to left: oldest day on the right, today on the left;
  // the value axis sits on the right edge.
  const slotX = (i: number) => (rtl ? W - 8 - slot * (i + 1) - (PADL - 8) : PADL + slot * i);

  return (
    <section className="chart-card">
      <div className="chart-head">
        <h2>{S.chartTitle(days.length)}</h2>
        <div className="legend" aria-hidden="true">
          <span><i style={{ background: C_REMEMBERED }} />{S.remembered}</span>
          <span><i style={{ background: C_FORGOT }} />{S.forgot}</span>
        </div>
      </div>
      <div className="chart-wrap" ref={wrap} onMouseLeave={() => setHover(null)}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={S.chartLabel(days.length)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={rtl ? 8 : PADL} x2={rtl ? W - PADL : W - 8} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis' : 'grid'} />
              <text x={rtl ? W - PADL + 6 : PADL - 6} y={y(t) + 4} className="tick" textAnchor={rtl ? 'start' : 'end'}>{fmtNum(t)}</text>
            </g>
          ))}
          {days.map((d, i) => {
            const cx = slotX(i) + slot / 2;
            const x = cx - bw / 2;
            const hR = d.remembered ? y(0) - y(d.remembered) : 0;
            const hF = d.forgot ? y(0) - y(d.forgot) : 0;
            const gap = hR && hF ? 2 : 0; // 2px surface gap between stacked segments
            // Every other day, counted back from today, so labels never collide.
            const showLabel = (days.length - 1 - i) % (slot < 44 ? 3 : 2) === 0;
            return (
              <g key={d.day}>
                {hR > 0 && <path d={barPath(x, y(0) - hR, bw, hR, !hF)} fill={C_REMEMBERED} />}
                {hF > 0 && <path d={barPath(x, y(0) - hR - gap - hF, bw, hF, true)} fill={C_FORGOT} />}
                {showLabel && <text x={cx} y={H - 8} className="tick" textAnchor="middle">{i === days.length - 1 ? S.today : fmtDay(d.date)}</text>}
                {/* Hit target: the whole day column, larger than the bar. */}
                <rect x={slotX(i)} y={PADT} width={slot} height={plotH} fill="transparent" role="img"
                  onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0}
                  aria-label={S.dayLabel(fmtDay(d.date, true), d.remembered, d.forgot, d.added)} />
                {hover === i && <line x1={cx} x2={cx} y1={PADT} y2={y(0)} className="crosshair" />}
              </g>
            );
          })}
        </svg>
        {hover !== null && (
          <div className="tooltip" style={{ left: `${((slotX(hover) + slot / 2) / W) * 100}%` }}>
            <b>{fmtDay(days[hover].date, true)}</b>
            <span><i style={{ background: C_REMEMBERED }} />{S.remembered} <b>{fmtNum(days[hover].remembered)}</b></span>
            <span><i style={{ background: C_FORGOT }} />{S.forgot} <b>{fmtNum(days[hover].forgot)}</b></span>
            <span className="muted">{S.wordsSaved}: {fmtNum(days[hover].added)}</span>
          </div>
        )}
        {empty && <div className="chart-empty muted">{S.empty}</div>}
      </div>
      <details className="table-view">
        <summary>{S.table}</summary>
        <table>
          <thead><tr><th>{S.day}</th><th>{S.remembered}</th><th>{S.forgot}</th><th>{S.wordsSaved}</th></tr></thead>
          <tbody>
            {[...days].reverse().map((d) => (
              <tr key={d.day}><td>{fmtDay(d.date, true)}</td><td>{fmtNum(d.remembered)}</td><td>{fmtNum(d.forgot)}</td><td>{fmtNum(d.added)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}

/** A bar with 4px rounded top corners (only when it is the top segment), square at the baseline. */
function barPath(x: number, yTop: number, w: number, h: number, roundTop: boolean) {
  const r = roundTop ? Math.min(4, h, w / 2) : 0;
  return `M${x},${yTop + h} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop + r} V${yTop + h} Z`;
}

function niceStep(max: number) {
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}

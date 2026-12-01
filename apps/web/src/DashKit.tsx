import { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { FloatList } from './FloatList';
import { PURPLE, MUT, fmtDate, fmtMoneyRounded, cssVars, cssPx } from './ui';
import { DrillSpec, useDrill } from './Drill';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

/* DashKit — a shared, modern dashboard toolkit so every module's dashboard reads
 * as one system: a From/To date range, a row of clickable KPI banners, a big
 * statistics panel (purple header + optional searchable filter + trend chart),
 * donut breakdown cards, and a shortcuts grid. Mobile-first (everything wraps). */

export const DASH_CAT = ['var(--lg-blue-500)', 'var(--lg-red-400)', 'var(--lg-orange-700-3)', 'var(--lg-teal-600-2)', 'var(--lg-teal-700)', 'var(--lg-teal-600-3)', 'var(--lg-magenta-400)', 'var(--lg-olive-650)'];
export const fmtInt = (n: any) => (n == null ? '0' : Number(n).toLocaleString());
/* A dashboard tile shows whole dollars, so this stays the rounded helper — but
   the rounding is now the app's one money format rather than this file's. It
   called toLocaleString() with NO locale, which is the WORKSTATION's locale: a
   machine set to German rendered $1.234 for one thousand two hundred and
   thirty-four dollars, on a council's revenue tile. See fmtMoneyRounded. */
export const fmtMoney = (n: any) => fmtMoneyRounded(n);

// ---- date range -------------------------------------------------------------
export type Range = { from: string; to: string };
const isoDay = (d: Date) => { const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
export function defaultRange(months = 12): Range {
  const to = new Date(); const from = new Date(); from.setMonth(from.getMonth() - months);
  return { from: isoDay(from), to: isoDay(to) };
}
export const fmtRange = (r: Range) => `${fmtDate(r.from)} - ${fmtDate(r.to)}`;
const RANGE_PRESETS: Array<{ label: string; months?: number; fy?: boolean }> = [
  { label: '3M', months: 3 }, { label: '6M', months: 6 }, { label: '12M', months: 12 }, { label: 'FY', fy: true },
];
export function DateRange({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const fyRange = (): Range => { const now = new Date(); const y = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1; return { from: `${y}-07-01`, to: isoDay(now) }; };
  return (
    <div className="lg-flex lg-gap-2 lg-items-center lg-wrap">
      <div className="lg-flex lg-gap-1 lg-p-1 lg-dash-kit__date-range-panel">
        {RANGE_PRESETS.map((p) => (
          <button key={p.label} onClick={() => onChange(p.fy ? fyRange() : defaultRange(p.months))}
            className="lg-fs-sm lg-fw-700 lg-pointer lg-text-muted lg-dash-kit__date-range-btn">{p.label}</button>
        ))}
      </div>
      <label className="lg-fs-sm lg-text-muted">From</label>
      <DateInput type="date" className="lg-input lg-dash-kit__dateinput-i16" wrapClassName="lg-date-input--fill lg-dash-kit__dateinput-wrap-i16" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} />
      <label className="lg-fs-sm lg-text-muted">To</label>
      <DateInput type="date" className="lg-input lg-dash-kit__dateinput-i16" wrapClassName="lg-date-input--fill lg-dash-kit__dateinput-wrap-i17" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
    </div>
  );
}

/* ---- WHY THE SECTION TITLES IN THIS FILE ARE <h2> -------------------------
 *
 * Measured across the staff app, 270 of 292 screens exposed exactly ONE heading
 * of any level in the whole tree: the screen title in the teal bar. Every
 * section title below it (a dashboard's own name, a statistics panel, a card, a
 * donut, the shortcuts strip) was a <div> or a <span> set in bold. Visually they
 * are headings and a sighted officer reads the dashboard by them; in the
 * accessibility tree there was nothing to jump to, so heading navigation, the
 * commonest way a screen-reader user moves around a long page, offered one
 * destination on a screen holding a dozen sections. That is WCAG 1.3.1 (Info
 * and Relationships, A) and it is what 2.4.6 (Headings and Labels, AA) is for.
 *
 * They are <h2> because the screen's <h1> is the title bar above them, and the
 * shell renders exactly one of those at a time. Nothing about the appearance
 * changes: a heading element carries no look of its own once font-size,
 * font-weight and margin are set, which every one of these already did except
 * the margin. */
// ---- dashboard header -------------------------------------------------------
export function DashHeader({ title, range, onRange, extra }: { title: string; range?: Range; onRange?: (r: Range) => void; extra?: ReactNode }) {
  return (
    <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-wrap lg-mb-3">
      <div className="lg-flex lg-items-center lg-gap-3">
        <span className="lg-inline-block lg-shrink-0 lg-dash-kit__dash-header-text" />
        <h2 className="lg-m-0 lg-fs-xl lg-fw-700 lg-text-ink lg-dash-kit__dash-header-heading">{title}</h2>
      </div>
      {extra}
      {range && onRange && <DateRange value={range} onChange={onRange} />}
    </div>
  );
}

// ---- KPI banner (one unified strip, iConcierge-style) -----------------------
/* `drill` names the transactions behind the figure (WP18.01, WP18.06). A tile
   that has one opens them first, and the panel's own button then goes on to
   wherever `onClick` used to go, so a figure is never more than one press from
   the rows that make it up. */
export type Kpi = { label: string; value: any; tone?: string; onClick?: () => void; hint?: string; drill?: DrillSpec };
/** A tile's press: its drill when it names one (handing on its old onClick), otherwise its onClick. */
function withDrill<T extends { onClick?: () => void; drill?: DrillSpec }>(t: T, open: (s: DrillSpec, go?: () => void) => void): (() => void) | undefined {
  return t.drill ? () => open(t.drill as DrillSpec, t.onClick) : t.onClick;
}
const CARD_SHADOW = '0 1px 3px rgba(20,20,40,.05)';
/* ---- A DASHBOARD FIGURE YOU CAN CLICK IS A BUTTON -------------------------
 *
 * Every clickable tile in this file used to be a `<div onClick>` carrying
 * `title="View these"`: no tabindex, no role, no key handler and no focusable
 * child. Clicking one navigates (clicking "Creditors 4" moves the app from Home
 * to Financials), so these are controls, and measured in a browser they were
 * unreachable ones: ninety consecutive Tab presses on Home landed on none of
 * the 100 tiles across the 15 dashboard tabs, and in the accessibility tree they
 * were static text, so they never appeared in a list of buttons either. That is
 * WCAG 2.1.1 (Keyboard, A) and 4.1.2 (Name, Role, Value, A) on the screen every
 * officer starts the day on.
 *
 * They are `<button type="button">` now, reset flush (`display:block;
 * width:100%; text-align:left; font:inherit`) so the rendered tile is
 * pixel-identical to the div it replaces. A tile with no onClick stays a div:
 * it is a figure, not a control, and a button that does nothing is worse than
 * no button.
 *
 * The NAME is the tile's own text, not the tooltip. `title="View these"` on a
 * hundred tiles would have meant a hundred identically named buttons, which
 * defeats the point of being in the list at all; `tileName` builds
 * "Creditors, 4, view these" from the label and the figure the person is
 * already reading, so the visible text is in the name (WCAG 2.5.3) and the
 * action is still stated. Where the figure is a rendered node rather than text
 * there is nothing safe to put in an aria-label, so the name falls back to the
 * tile's content, which is the same words. */
function tileName(label: string, value: any, action: string, ...extra: Array<string | undefined | null>): string {
  const v = value == null || typeof value === 'object' || typeof value === 'function' ? '' : String(value).trim();
  /* EVERYTHING THE TILE SHOWS, IN THE ORDER IT SHOWS IT. A tile also renders a
   * line of context under the figure ("0 bills due") and a change chip beside
   * it, and the name used to stop at the figure: measured on Home, the tile read
   * "DUE NOW $0.00 0 bills due" and was named "Due now, $0.00, view these", so
   * the name dropped visible text and a voice-control user saying what they
   * could see matched nothing (WCAG 2.5.3 Label in Name, Level A). The action
   * stays at the END, after the visible text, which is what 2.5.3 allows. */
  const rest = extra.map((x) => (x == null ? '' : String(x).trim())).filter(Boolean);
  return v ? [label, v, ...rest, action].join(', ') : '';
}
/* THE SAME RULE FOR A TILE THAT PAINTS THE FIGURE FIRST.
 *
 * `tileName` above is right for KpiTiles, which prints the label over the
 * figure and is named in that order. KpiRow prints them the other way round,
 * a 26px figure with the label under it, and was still named label first, so
 * the tile read "4 Creditors" and answered to "Creditors, 4, view these". The
 * words are all there and the ORDER is wrong, which is the same 2.5.3 failure:
 * the criterion asks that the visible label be contained in the accessible
 * name, and "4 Creditors" is not inside "Creditors, 4".
 *
 * Nothing measured it because no screen has yet given a KpiRow tile an
 * onClick, so the aria-label below has never been rendered. That is exactly
 * why it is worth fixing rather than leaving: the first dashboard that makes
 * one of these tiles clickable would ship the defect on every tile at once. */
function figureFirstTileName(label: string, value: any, action: string): string {
  const v = value == null || typeof value === 'object' || typeof value === 'function' ? '' : String(value).trim();
  return v ? [v, label, action].join(', ') : '';
}

// Calm KPI tiles: the figure is dark ink (not six competing colours); the tone
// survives only as a small accent dot beside the label, so the numbers read first.
export function KpiRow({ items: raw }: { items: Kpi[] }) {
  const drill = useDrill();
  const items = raw.map((k) => ({ ...k, onClick: withDrill(k, drill.open) }));
  return (
    <div className="lg-grid lg-gap-3 lg-mb-5 lg-dash-kit__div-i1">
      {drill.panel}
      {items.map((k) => {
        const hint = k.hint || (k.onClick ? 'View these' : undefined);
        const body = (
          <>
            <div className="lg-fw-800 lg-text-ink lg-fs-2xl lg-dash-kit__kpi-row-text">{k.value}</div>
            <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-flex lg-items-center lg-gap-2">
              <span className="lg-inline-block lg-shrink-0 lg-dash-kit__kpi-row-text-2 lg-dash-kit__span-i2" style={cssVars({ '--lg-dash-kit-i2-background': cssPx(k.tone || PURPLE) })} />{k.label}
            </div>
          </>
        );
        if (!k.onClick) return <div key={k.label} title={hint} className="lg-dash-kit__kpi-row-card">{body}</div>;
        return (
          <button key={k.label} type="button" onClick={k.onClick} title={hint}
            aria-label={figureFirstTileName(k.label, k.value, hint || 'View these') || undefined}
            className="lg-block lg-w-full lg-text-left lg-pointer lg-dash-kit__kpi-row-btn lg-dash-kit__kpi-row-btn--hover">
            {body}
          </button>
        );
      })}
    </div>
  );
}

// ---- statistics panel (purple header + optional search + chart) -------------
export function StatPanel({ title, titleSuffix, search, children }: { title: string; titleSuffix?: string; search?: ReactNode; children: ReactNode }) {
  return (
    <div className="lg-dash-kit__stat-panel-card">
      <h2 className="lg-m-0 lg-text-ink lg-fw-700 lg-fs-lg lg-dash-kit__stat-panel-heading">{title}{titleSuffix ? <span className="lg-fw-500 lg-text-muted">: {titleSuffix}</span> : null}</h2>
      {search && <div className="lg-dash-kit__stat-panel-card-2">{search}</div>}
      <div className="lg-p-5">{children}</div>
    </div>
  );
}

// A labelled search box that suggests from a lookup and reports the picked item.
export function StatSearch({ label, placeholder, search, active, onPick }: { label?: string; placeholder?: string; search: (q: string) => Promise<any[]>; active?: { label: string } | null; onPick: (item: any | null) => void }) {
  const [q, setQ] = useState(''); const [hits, setHits] = useState<any[]>([]); const [open, setOpen] = useState(false);
  useEffect(() => { if (!q || q.length < 2) { setHits([]); return; } const h = setTimeout(() => search(q).then((r) => { setHits(r); setOpen(true); }).catch(() => setHits([])), 220); return () => clearTimeout(h); }, [q]);
  return (
    <div className="lg-flex lg-items-center lg-gap-3">
      {label && <span className="lg-fs-md lg-fw-600 lg-nowrap lg-dash-kit__stat-search-text">{label}</span>}
      {active ? (
        <div className="lg-flex lg-items-center lg-gap-2">
          <span className="lg-text-brand lg-fs-md lg-fw-700 lg-dash-kit__stat-search-text-2">{active.label}</span>
          <button className="lg-btn--ghost lg-fs-sm lg-dash-kit__stat-search-btn" onClick={() => onPick(null)}>Clear</button>
        </div>
      ) : (
        <div className="lg-flex-1 lg-dash-kit__stat-search-layer">
          <input className="lg-input lg-m-0 lg-pr-8 lg-dash-kit__stat-search-input" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => hits.length && setOpen(true)} />
          <span className="lg-text-muted lg-dash-kit__stat-search-text-3"><DIcon k="search" size={16} /></span>
          {/* A suggestion you can only click is a suggestion a keyboard user
              watches appear and cannot take (WCAG 2.1.1, Level A): these were
              `<div onClick>` with no tabindex, no role and no key handler, so
              the box could be typed into and the list was then a dead end.
              Real buttons, reset flush so the list draws exactly as it did,
              and each one named with the text it shows plus what choosing it
              does, because "Bay 4" alone does not say it is a control. */}
          {open && hits.length > 0 && (
            <FloatList className="lg-dash-kit__floatlist-i30" maxHeight={240}>
              {hits.map((h) => (
                <button key={h.id} type="button" onClick={() => { onPick(h); setOpen(false); setQ(''); }}
                  aria-label={`Show ${[h.label || h.name, h.sub].filter(Boolean).join(', ')}`}
                  className="lg-pointer lg-fs-md lg-block lg-w-full lg-text-left lg-m-0 lg-dash-kit__stat-search-btn-2">
                  <span className="lg-fw-600 lg-dash-kit__stat-search-text">{h.label || h.name}</span>{h.sub ? <span className="lg-text-muted"> · {h.sub}</span> : null}
                </button>
              ))}
            </FloatList>
          )}
        </div>
      )}
    </div>
  );
}

// ---- donut card (clickable slices) ------------------------------------------
export type Slice = { label: string; value: number; color: string; item?: any };
export function DonutCard({ title, slices, onSlice }: { title: string; slices: Slice[]; onSlice?: (s: Slice) => void }) {
  return (
    <div className="lg-p-5 lg-dash-kit__donut-card-card">
      <h2 className="lg-fw-700 lg-text-ink lg-fs-base lg-text-center lg-dash-kit__donut-card-heading">{title}</h2>
      <Donut slices={slices} onSlice={onSlice} />
    </div>
  );
}
/* ---- THE THREE CHARTS HAVE A TEXT ALTERNATIVE ------------------------------
 *
 * The donut, the trend chart and the sparkline draw figures and nothing else.
 * Between them there were 55 <svg> elements in this file and exactly one <title>
 * (on the donut, and only when the slices are clickable), no role="img" and no
 * aria-label anywhere, so on every module dashboard and on Home, the numbers
 * a sighted officer reads off the picture were, to a screen reader, a nameless
 * graphic with nothing in it. That is WCAG 1.1.1 (Non-text Content), Level A.
 *
 * `role="img"` plus an `aria-label` built from the SAME figures the chart is
 * drawing is the right shape here rather than a description: nothing is invented,
 * the alternative is the data, and it stays correct as the data changes because
 * it is computed from it. The donut and the trend chart also print their series
 * as a text legend underneath, so a reader gets the totals twice, which is the
 * outcome to want, the label answers "what is this picture", the legend answers
 * "what are the numbers" for everybody.
 */
export function Donut({ slices, onSlice }: { slices: Slice[]; onSlice?: (s: Slice) => void }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = slices.reduce((s, x) => s + (Number(x.value) || 0), 0);
  let acc = 0; const R = 52, SW = 26, C = 2 * Math.PI * R;
  const click = onSlice ? (i: number) => onSlice(slices[i]) : undefined;
  const label = total > 0
    ? `Donut chart. ${fmtInt(total)} in total: ${slices.map((s) => `${s.label} ${fmtInt(s.value)}`).join(', ')}.`
    : 'Donut chart. Nothing to show.';
  return (
    <div className="lg-flex lg-col lg-items-center lg-gap-3">
      <svg width={168} height={168} viewBox="0 0 168 168" role="img" aria-label={label} onMouseLeave={() => setHover(null)}>
        <g transform="translate(84,84) rotate(-90)">
          <circle r={R} fill="none" stroke="var(--lg-page)" strokeWidth={SW} />
          {total > 0 && slices.map((s, i) => {
            const frac = (Number(s.value) || 0) / total; const dash = frac * C;
            const el = <circle key={i} r={R} fill="none" stroke={s.color} strokeWidth={hover === i ? SW + 4 : SW}
              strokeDasharray={`${dash} ${C - dash}`} strokeDashoffset={-acc * C} strokeLinecap="butt"
              className={`lg-dash-kit__donut-circle ${(onSlice) ? 'lg-dash-kit__circle-i3--v1a' : 'lg-dash-kit__circle-i3--v1b'} ${(hover == null || hover === i) ? 'lg-dash-kit__circle-i3--v2a' : 'lg-dash-kit__circle-i3--v2b'}`}
              onMouseEnter={() => setHover(i)} onClick={() => click?.(i)}>
              {onSlice && <title>{`${s.label}: ${fmtInt(s.value)} — click to view`}</title>}
            </circle>;
            acc += frac; return el;
          })}
        </g>
      </svg>
      {/* ---- WHERE A DONUT SLICE IS OPERATED FROM ------------------------
          A slice on a clickable donut NAVIGATES: pressing the "Overdue" arc
          moves the app to that filtered register. The arc itself cannot be a
          <button>: it is an SVG <circle> inside an `role="img"` graphic, and
          nothing inside that graphic is exposed to assistive technology at
          all, which is the right shape for a picture but leaves the function
          reachable by mouse only (WCAG 2.1.1, Level A).

          The legend underneath already lists every slice with its own label
          and figure, and it carried the very same onClick on a <span>, so it
          was a second mouse-only copy of the same control rather than the
          keyboard's way in. Each legend entry is now a real
          <button type="button">, reset flush so the legend draws exactly as it
          did, named "Overdue, 12, view these": which slice, what it holds, and
          what pressing it does. The arc keeps its click and its <title> as the
          pointer's shortcut to the same action. A donut with no onSlice stays
          plain text, because a button that does nothing is worse than none. */}
      <div className="lg-flex lg-gap-4 lg-wrap lg-justify-center">
        {slices.map((s, i) => {
          const body = <><span className="lg-dash-kit__donut-text lg-dash-kit__span-i4" style={cssVars({ '--lg-dash-kit-i4-background': cssPx(s.color) })} />{s.label} <b className="lg-dash-kit__stat-search-text">{fmtInt(s.value)}</b></>;
          if (!click) return <span key={s.label} className={`lg-dash-kit__span-i35 ${(hover === i) ? 'lg-dash-kit__span-i35--v1a' : 'lg-dash-kit__span-i35--v1b'}`}>{body}</span>;
          return (
            <button key={s.label} type="button" onClick={() => click(i)}
              aria-label={`${s.label}, ${fmtInt(s.value)}, view these`}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
              /* `fontFamily: inherit` and not the `font` shorthand: React writes
                 the style properties in object order, and a duplicated key keeps
                 its FIRST position, so `font: inherit` written after a spread
                 that already carries fontSize silently wins and the legend came
                 back at the inherited 15 px instead of 12. */
              className={`lg-p-0 lg-m-0 lg-pointer lg-dash-kit__button-i37 ${(hover === i) ? 'lg-dash-kit__button-i37--v1a' : 'lg-dash-kit__button-i37--v1b'}`}>
              {body}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---- trend line chart -------------------------------------------------------
export type TrendLine = { key: string; color: string; label: string };
export function TrendChart({ series, lines, xKey = 'label', yLabel }: { series: any[]; lines: TrendLine[]; xKey?: string; yLabel?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = 280, padL = 40, padR = 16, padT = 16, padB = 34;
  const max = Math.max(1, ...series.flatMap((s) => lines.map((l) => Number(s[l.key]) || 0)));
  const nice = niceMax(max);
  const x = (i: number) => padL + (i * (W - padL - padR)) / Math.max(1, series.length - 1);
  const y = (v: number) => H - padB - (v / nice) * (H - padB - padT);
  const path = (key: string) => series.map((s, i) => `${i ? 'L' : 'M'}${x(i)},${y(Number(s[key]) || 0)}`).join(' ');
  if (!series.length) return <div className="lg-text-muted lg-text-center lg-dash-kit__trend-chart-block">No data for this period.</div>;
  // The whole point of a trend is the shape over the period, so the alternative
  // names the period and then each line's own total across it.
  const label = `Line chart${yLabel ? ` of ${yLabel}` : ''} from ${series[0]?.[xKey] ?? ''} to ${series[series.length - 1]?.[xKey] ?? ''}. `
    + lines.map((l) => `${l.label}, ${fmtInt(series.reduce((t, s) => t + (Number(s[l.key]) || 0), 0))} in total`).join('. ') + '.';
  return (
    <div>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} onMouseLeave={() => setHover(null)}>
        {[0, 0.25, 0.5, 0.75, 1].map((f, i) => <line key={i} x1={padL} x2={W - padR} y1={y(nice * f)} y2={y(nice * f)} stroke="var(--lg-grey-50)" />)}
        {[0, 0.25, 0.5, 0.75, 1].map((f, i) => <text key={i} x={padL - 6} y={y(nice * f) + 3} fontSize={10} textAnchor="end" className="lg-dash-kit__trend-chart-text">{Math.round(nice * f)}</text>)}
        {yLabel && <text x={12} y={H / 2} fontSize={10} className="lg-dash-kit__trend-chart-text" textAnchor="middle" transform={`rotate(-90 12 ${H / 2})`}>{yLabel}</text>}
        {series.map((s, i) => <text key={i} x={x(i)} y={H - padB + 16} fontSize={10.5} textAnchor="middle" className="lg-dash-kit__trend-chart-text">{s[xKey]}</text>)}
        {lines.map((l) => <path key={l.key} d={path(l.key)} fill="none" stroke={l.color} strokeWidth={2.6} strokeLinejoin="round" />)}
        {lines.map((l) => series.map((s, i) => <circle key={l.key + i} cx={x(i)} cy={y(Number(s[l.key]) || 0)} r={hover === i ? 4.5 : 3} fill="var(--lg-white)" stroke={l.color} strokeWidth={2} />))}
        {series.map((_, i) => <rect key={'h' + i} x={x(i) - (W / series.length) / 2} y={padT} width={W / series.length} height={H - padT - padB} fill="transparent" onMouseEnter={() => setHover(i)} />)}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={padT} y2={H - padB} stroke="var(--lg-line)" strokeDasharray="3 3" />}
      </svg>
      {hover != null && (
        <div className="lg-fs-sm lg-text-center lg-dash-kit__trend-chart-block-2">
          <b>{series[hover][xKey]}</b> — {lines.map((l) => `${l.label} ${series[hover][l.key] ?? 0}`).join(' · ')}
        </div>
      )}
      <div className="lg-flex lg-gap-4 lg-justify-center lg-mt-2 lg-wrap">
        {lines.map((l) => <span key={l.key} className="lg-fs-sm lg-inline-flex lg-items-center lg-gap-1 lg-dash-kit__stat-search-text"><span className="lg-dash-kit__donut-text lg-dash-kit__span-i5" style={cssVars({ '--lg-dash-kit-i5-background': cssPx(l.color) })} />{l.label}</span>)}
      </div>
    </div>
  );
}
function niceMax(max: number) { if (max <= 5) return 5; const pow = Math.pow(10, Math.floor(Math.log10(max))); const n = max / pow; const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10; return step * pow * Math.ceil(max / (step * pow)); }

// ---- shortcuts --------------------------------------------------------------
export type Shortcut = { label: string; icon: string; onClick: () => void };
/* THE SHORTCUT ROW MEASURES ITSELF, for the same reason and by the same rule as
   the tile row. It was `flex-wrap` over buttons of a fixed 148 pixels, which
   packs as many as fit and leaves whatever is left over: six shortcuts at 1100
   pixels wrapped four-and-two with a hand's width of empty space beside the last
   two, and it read as a row that had failed to load rather than one that had
   wrapped. The defect is identical to the one the tile row had, so it gets the
   identical fix rather than a second one of its own: `dashColumns` picks a count
   that DIVIDES the item count where it can, and `dashSpan` widens a short last
   row's own buttons to close the gap. Sharing the two functions is the point,
   because the next row somebody adds to this kit should not have to rediscover
   any of it. */
export function ShortcutGrid({ items, title = 'Shortcuts' }: { items: Shortcut[]; title?: string }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [rowW, setRowW] = useState(0);
  useEffect(() => {
    const el = rowRef.current; if (!el) return;
    const upd = () => setRowW(el.clientWidth || 0);
    const ro = new ResizeObserver(upd); ro.observe(el); upd();
    return () => ro.disconnect();
  }, []);
  // A shortcut is a smaller thing than a KPI tile, so it gets its own minimum
  // (its natural 148 plus breathing room) rather than borrowing the tile's.
  const cols = dashColumns(rowW, items.length, 148, 12);
  return (
    <div className="lg-mt-4">
      <h2 className="lg-fw-700 lg-text-muted lg-fs-sm lg-uppercase lg-dash-kit__shortcut-grid-heading">{title}</h2>
      <div ref={rowRef} className="lg-grid lg-gap-3 lg-dash-kit__div-i6" style={cssVars({ '--lg-dash-kit-i6-grid-template-columns': cssPx(`repeat(${cols}, minmax(0, 1fr))`) })}>
        {items.map((s, i) => {
          const span = dashSpan(i, items.length, cols);
          return (
            <button key={s.label} onClick={s.onClick}
              className={`lg-flex lg-col lg-items-center lg-gap-2 lg-pointer lg-dash-kit__shortcut-grid-btn lg-dash-kit__shortcut-grid-btn--hover ${((span > 1)) ? 'lg-dash-kit__button-i38--v1a' : ''}`} style={cssVars({ '--lg-dash-kit-i38-grid-column': ((span > 1)) ? `span ${span}` : undefined })}>
              <span className="lg-text-brand"><DIcon k={s.icon} size={22} /></span>
              <span className="lg-fs-md lg-fw-600 lg-text-center lg-dash-kit__stat-search-text">{s.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---- two-column dashboard body (chart left, donuts right) -------------------
export function DashBody({ main, side }: { main: ReactNode; side: ReactNode }) {
  return (
    <div className="dash-body lg-grid lg-gap-4 lg-items-start lg-dash-kit__div-i7">
      <div className="lg-dash-kit__div-i8">{main}</div>
      <div className="lg-flex lg-col lg-gap-4">{side}</div>
    </div>
  );
}

/* ---- icon set (clean monochrome line icons) --------------------------------
 *
 * EVERY ONE OF THESE IS DECORATIVE, AND NOW SAYS SO.
 *
 * A <svg> with no role and no name is exposed to the accessibility tree as a
 * nameless graphic, so each of these fifty-odd icons was one more unlabelled
 * object between a screen-reader user and the text they were reading. Not one of
 * them carries information of its own: every call site in this product puts a
 * DIcon beside the words it illustrates (a shortcut tile, a KPI label, a
 * worklist row), so the icon is a picture OF the adjacent text.
 *
 * `aria-hidden="true"` on the whole set is therefore the honest answer, and it is
 * the one WCAG 1.1.1 asks for: pure decoration is implemented so that it can be
 * ignored by assistive technology. It goes on the shared props object so a case
 * added tomorrow is covered the day it is written. An icon that ever becomes the
 * ONLY content of a control needs a name on the CONTROL, see the note on
 * NAMEABLE in a11y.ts, which structurally cannot name a <button>.
 */
export function DIcon({ k, size = 20 }: { k: string; size?: number }) {
  const p = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true as const, focusable: 'false' as const };
  switch (k) {
    case 'person-plus': return <svg {...p}><circle cx="9" cy="8" r="3.2" /><path d="M3.5 20v-1.4A4 4 0 0 1 7.5 14.6h3A4 4 0 0 1 14 17.5" /><path d="M18 8v6M15 11h6" /></svg>;
    case 'bell': return <svg {...p}><path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6z" /><path d="M10 20a2 2 0 0 0 4 0" /></svg>;
    case 'grid': return <svg {...p}><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /></svg>;
    case 'search': return <svg {...p}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.2-3.2" /></svg>;
    case 'list-check': return <svg {...p}><path d="M8 6h12M8 12h12M8 18h12" /><path d="m3 6 1.2 1.2L6.5 5M3 17l1.2 1.2L6.5 16" /></svg>;
    case 'calendar': return <svg {...p}><rect x="3.5" y="4.5" width="17" height="16" rx="2" /><path d="M3.5 9h17M8 3v3M16 3v3" /></svg>;
    case 'calendar-plus': return <svg {...p}><rect x="3.5" y="4.5" width="17" height="16" rx="2" /><path d="M3.5 9h17M8 3v3M16 3v3M12 13v4M10 15h4" /></svg>;
    case 'building': return <svg {...p}><rect x="4" y="3" width="16" height="18" rx="1.5" /><path d="M8 7h2M14 7h2M8 11h2M14 11h2M10 21v-3h4v3" /></svg>;
    case 'map-pin': return <svg {...p}><path d="M12 21s7-5.5 7-11a7 7 0 1 0-14 0c0 5.5 7 11 7 11z" /><circle cx="12" cy="10" r="2.5" /></svg>;
    case 'truck': return <svg {...p}><path d="M3 6h11v9H3zM14 9h4l3 3v3h-7" /><circle cx="7" cy="18" r="1.8" /><circle cx="17.5" cy="18" r="1.8" /></svg>;
    case 'clock': return <svg {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3 2" /></svg>;
    case 'file-plus': return <svg {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M12 12v5M9.5 14.5h5" /></svg>;
    case 'invoice': return <svg {...p}><path d="M6 3h12v18l-3-1.5L12 21l-3-1.5L6 21z" /><path d="M9 8h6M9 12h6" /></svg>;
    case 'money': return <svg {...p}><rect x="2.5" y="6" width="19" height="12" rx="2" /><circle cx="12" cy="12" r="2.6" /><path d="M6 9v6M18 9v6" /></svg>;
    case 'chart': return <svg {...p}><path d="M4 4v16h16" /><path d="M8 15l3-4 3 2 4-6" /></svg>;
    case 'users': return <svg {...p}><circle cx="8.5" cy="8" r="3" /><path d="M3 20v-1.5A4 4 0 0 1 7 14.5h3a4 4 0 0 1 4 4V20" /><path d="M16 6.2a3 3 0 0 1 0 5.8M20 20v-1.5a4 4 0 0 0-3-3.8" /></svg>;
    case 'megaphone': return <svg {...p}><path d="M3 11v2a1 1 0 0 0 1 1h2l9 5V5L6 10H4a1 1 0 0 0-1 1z" /><path d="M18 8a4 4 0 0 1 0 8" /><path d="M7 14v3a2 2 0 0 0 4 0v-1" /></svg>;
    case 'chat': return <svg {...p}><path d="M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" /><path d="M8 9h8M8 12h5" /></svg>;
    case 'envelope': case 'email': case 'letter': return <svg {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg>;
    case 'phone': return <svg {...p}><path d="M6 3h3l2 5-2.5 1.5a11 11 0 0 0 5 5L16 12l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 4 6 2 2 0 0 1 6 3z" /></svg>;
    case 'mobile': return <svg {...p}><rect x="7" y="3" width="10" height="18" rx="2" /><path d="M11 18h2" /></svg>;
    case 'image': return <svg {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9" r="1.6" /><path d="m5 19 5-5 4 3 3-2 4 4" /></svg>;
    case 'link': return <svg {...p}><path d="M9 15l6-6" /><path d="M11 7l1-1a4 4 0 0 1 6 6l-1 1" /><path d="M13 17l-1 1a4 4 0 0 1-6-6l1-1" /></svg>;
    case 'file': case 'doc': return <svg {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></svg>;
    case 'person': return <svg {...p}><circle cx="12" cy="8" r="3.4" /><path d="M5 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1" /></svg>;
    case 'lock': return <svg {...p}><rect x="4.5" y="10" width="15" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>;
    case 'eye': return <svg {...p}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" /><circle cx="12" cy="12" r="3" /></svg>;
    case 'eye-off': return <svg {...p}><path d="M3 3l18 18" /><path d="M10.5 6.2A9.7 9.7 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.2 3.9M6.2 6.3A17 17 0 0 0 2 12s3.5 6 10 6a9.6 9.6 0 0 0 3.4-.6" /><path d="M9.5 9.6a3 3 0 0 0 4.2 4.2" /></svg>;
    case 'printer': return <svg {...p}><path d="M6 9V3h12v6" /><rect x="4" y="9" width="16" height="8" rx="2" /><path d="M8 17h8v4H8z" /></svg>;
    case 'trash': return <svg {...p}><path d="M4 7h16M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13" /></svg>;
    case 'download': return <svg {...p}><path d="M12 3v12M7 11l5 5 5-5M4 20h16" /></svg>;
    case 'upload': return <svg {...p}><path d="M12 21V9M7 13l5-5 5 5M4 4h16" /></svg>;
    case 'edit': return <svg {...p}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>;
    case 'warning': return <svg {...p}><path d="M12 3 2.5 20h19z" /><path d="M12 10v4M12 17h.01" /></svg>;
    case 'sparkle': return <svg {...p}><path d="M12 4l1.5 4.2L18 10l-4.5 1.8L12 16l-1.5-4.2L6 10l4.5-1.8z" /><path d="M18.5 15l.7 1.6 1.6.7-1.6.7-.7 1.6-.7-1.6-1.6-.7 1.6-.7z" /></svg>;
    case 'paperclip': return <svg {...p}><path d="M21 11.5 12.5 20a5 5 0 0 1-7-7l8-8a3.3 3.3 0 0 1 4.7 4.7l-8 8a1.7 1.7 0 0 1-2.4-2.4l7.3-7.3" /></svg>;
    case 'recycle': return <svg {...p}><path d="M4 13a8 8 0 0 1 13-6" /><path d="M20 11a8 8 0 0 1-13 6" /><path d="M17 4v3.5h-3.5M7 20v-3.5h3.5" /></svg>;
    case 'folder': return <svg {...p}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>;
    case 'mic': return <svg {...p}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" /></svg>;
    case 'compass': return <svg {...p}><circle cx="12" cy="12" r="9" /><path d="m15.5 8.5-2 5-5 2 2-5z" /></svg>;
    case 'road': return <svg {...p}><path d="M7 3 4 21M17 3l3 18M12 4v3M12 11v3M12 18v2" /></svg>;
    case 'park': case 'tree': return <svg {...p}><path d="M12 3 6 12h4l-3 5h10l-3-5h4z" /><path d="M12 17v4" /></svg>;
    case 'external': return <svg {...p}><path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" /></svg>;
    case 'check-circle': return <svg {...p}><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></svg>;
    case 'ban': return <svg {...p}><circle cx="12" cy="12" r="9" /><path d="m6 6 12 12" /></svg>;
    case 'card': case 'credit-card': return <svg {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18" /></svg>;
    case 'rss': return <svg {...p}><path d="M5 19a1 1 0 1 0 0-.01M4 11a9 9 0 0 1 9 9M4 5a15 15 0 0 1 15 15" /></svg>;
    case 'video': return <svg {...p}><rect x="3" y="6" width="12" height="12" rx="2" /><path d="m15 10 6-3v10l-6-3z" /></svg>;
    // The filled star is the one case that does not use the shared props (it
    // fills rather than strokes), so it carries the same two attributes by hand.
    case 'star': return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true" focusable="false"><path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 17l-5.2 2.6 1-5.8-4.3-4.1 5.9-.9z" /></svg>;
    case 'star-o': return <svg {...p}><path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 17l-5.2 2.6 1-5.8-4.3-4.1 5.9-.9z" /></svg>;
    default: return <svg {...p}><circle cx="12" cy="12" r="3" /></svg>;
  }
}

/* =============================================================================
 * DashKit v2 — the redesigned dashboard system (severity KPI tiles, area trend
 * chart, split meters, ratio meter, needs-attention worklist, two-column shell).
 * Shared so every module dashboard reads as one system and fills the full width.
 * Series colours are a colourblind-safe categorical triad; red/amber/green are
 * reserved strictly for status and never used as a series/accent colour.
 * ========================================================================== */
export const SERIES = { blue: 'var(--lg-blue-500-2)', orange: 'var(--lg-orange-550)', aqua: 'var(--lg-green-700-4)', violet: 'var(--lg-violet-450)', gold: 'var(--lg-amber-550-4)' };
export const STATUS: Record<string, { fg: string; bg: string; edge: string }> = {
  crit: { fg: 'var(--lg-danger)', bg: 'var(--lg-grey-50-24)', edge: 'var(--lg-red-150)' },
  warn: { fg: 'var(--lg-orange-650-7)', bg: 'var(--lg-amber-50-3)', edge: 'var(--lg-amber-200)' },
  good: { fg: 'var(--lg-teal-750)', bg: 'var(--lg-grey-50-5)', edge: 'var(--lg-green-200-5)' },
  info: { fg: 'var(--lg-blue-550-3)', bg: 'var(--lg-grey-50-25)', edge: 'var(--lg-blue-100-3)' },
  mut: { fg: 'var(--lg-grey-550)', bg: 'var(--lg-grey-50-4)', edge: 'var(--lg-grey-100-2)' },
};

export function Sparkline({ data, color, w = 68, h = 20 }: { data: number[]; color: string; w?: number; h?: number }) {
  if (!data || data.length < 2) return null;
  const max = Math.max(...data), min = Math.min(...data), rng = (max - min) || 1;
  const pts = data.map((v, i) => [(i / (data.length - 1)) * (w - 4) + 2, h - 2 - ((v - min) / rng) * (h - 6)]);
  const d = pts.map((pp, i) => (i ? 'L' : 'M') + pp[0].toFixed(1) + ' ' + pp[1].toFixed(1)).join(' ');
  const last = pts[pts.length - 1];
  // A sparkline sits inside a KPI tile whose big number is the LAST point, so the
  // one thing it adds that the tile does not already say is the direction and the
  // range. That is what the alternative says, and nothing more.
  const first = data[0], latest = data[data.length - 1];
  const dir = latest > first ? 'rising' : latest < first ? 'falling' : 'flat';
  const label = `Trend over the last ${data.length} periods, ${dir}, from ${fmtInt(first)} to ${fmtInt(latest)}`
    + (max !== min ? ` (low ${fmtInt(min)}, high ${fmtInt(max)}).` : '.');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} fill="none" role="img" aria-label={label} className="lg-block">
      <path d={d} stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" opacity={0.85} />
      <circle cx={last[0]} cy={last[1]} r={2.2} fill={color} />
    </svg>
  );
}

export type Delta = { text: string; kind: 'good' | 'bad' | 'flat' };
/* =============================================================================
 * WHEN A TILE SHOULD OPEN SOMETHING, AND WHEN IT SHOULD NOT.
 *
 * `onClick` is optional and it should stay optional, because the honest answer
 * differs and the kit now DRAWS the difference: a tile with a click target
 * carries a chevron at rest, and a tile without one carries nothing. That makes
 * the property a promise to the officer rather than an implementation detail,
 * so it has to be decided deliberately rather than by whoever was in a hurry.
 *
 * THE RULE:
 *
 *   A tile that COUNTS A LIST must open that list, filtered to what it counted.
 *   "6 ending soon" with no way to see which six is half a feature, and the
 *   officer's only recourse is to guess at the filters underneath.
 *
 *   A tile that DESCRIBES THE RECORD ON SCREEN is a fact, not a destination,
 *   and takes no click target. The step count of the process map you are
 *   already looking at does not open anything; nor does a sum of money, because
 *   there is no list of dollars to show.
 *
 * Where a tile ought to open a list and the list cannot yet be filtered that
 * way, the filter is the thing to add — see `leaseViewSql` in the registers
 * service for the shape that keeps a tile's count and its list from drifting
 * apart. `db/staffnavtest.js` holds the count of tiles with no destination to a
 * budget, so the number can fall and cannot quietly grow.
 * ===========================================================================*/
export type KpiTile = {
  key?: string; label: string; value: ReactNode; onClick?: () => void; drill?: DrillSpec;
  severity?: 'crit' | 'warn' | 'good' | 'info'; delta?: Delta; context?: string;
  spark?: number[]; sparkColor?: string;
};
/* A delta's colours are lg-dash-kit__delta--good / --bad / --flat (z-inline.css). */
/* ---- WHY THIS ROW MEASURES ITSELF ------------------------------------------
 *
 * It was `repeat(auto-fit, minmax(158px, 1fr))`, which is the right CSS for a
 * grid whose item count is unknown and the wrong one for a KPI row, because the
 * browser fits as many 158px columns as it can and then leaves whatever does
 * not divide evenly as a HOLE. Measured on the Service Requests dashboard at a
 * 1100px window: six tiles, four columns, so the second row held two tiles and
 * two tile-widths of nothing — about 330px of white space directly under the
 * numbers, on the screen whose owner's complaint was that it had too much of
 * exactly that. Every dashboard in this kit with five, six or seven tiles has
 * the same hole at some window width; nobody had looked at those widths.
 *
 * So the row picks its own column count from its measured width:
 *
 *   1. maxFit  — how many tiles of at least MIN px actually fit.
 *   2. Prefer a count that DIVIDES the tile count evenly, searching down from
 *      maxFit but not below half of it. Six tiles in a five-wide space become
 *      two rows of three rather than five and a straggler, which is both
 *      tidier and easier to read as a group.
 *   3. If nothing divides evenly (five tiles in a four-wide space), keep maxFit
 *      and let the last row's tiles SPAN the leftover columns between them, so
 *      the row is still full. A wider tile is never wrong; a hole is.
 *
 * The first paint has no measurement, so it lays the tiles out in one row and
 * the ResizeObserver corrects on the same frame the browser does layout. */
const KPI_GAP = 10, KPI_MIN = 150;
/* HOW MANY COLUMNS A SELF-MEASURING ROW SHOULD USE.
 *
 * Shared by the tile row and the shortcut row, which had the same defect: a row
 * that packs as many fixed-width items as fit and leaves the remainder as a hole
 * reads as a row that failed to load. Prefer a column count that DIVIDES the
 * item count, so there is no short last row at all, and only fall back to
 * "as many as fit" when no such count exists within half of it. `min` and `gap`
 * are parameters because a KPI tile and a shortcut button are different sizes. */
function dashColumns(width: number, n: number, min: number, gap: number): number {
  if (!width || n <= 1) return Math.max(1, n);
  const maxFit = Math.max(1, Math.min(n, Math.floor((width + gap) / (min + gap))));
  for (let c = maxFit; c >= Math.max(1, Math.ceil(maxFit / 2)); c--) if (n % c === 0) return c;
  return maxFit;
}
/** How many columns the i-th item occupies, so a short last row fills the width
 *  between its own items instead of ending in empty grid cells. */
function dashSpan(i: number, n: number, cols: number): number {
  const rem = n % cols;
  if (!rem) return 1;
  const firstOfLastRow = n - rem;
  if (i < firstOfLastRow) return 1;
  const base = Math.floor(cols / rem), extra = cols % rem;
  return base + ((i - firstOfLastRow) < extra ? 1 : 0);
}
export function KpiTiles({ items: raw }: { items: KpiTile[] }) {
  const drill = useDrill();
  const items = raw.map((t) => ({ ...t, onClick: withDrill(t, drill.open) }));
  const rowRef = useRef<HTMLDivElement>(null);
  const [rowW, setRowW] = useState(0);
  useEffect(() => {
    const el = rowRef.current; if (!el) return;
    const upd = () => setRowW(el.clientWidth || 0);
    const ro = new ResizeObserver(upd); ro.observe(el); upd();
    return () => ro.disconnect();
  }, []);
  const cols = dashColumns(rowW, items.length, KPI_MIN, KPI_GAP);
  return (
    <div ref={rowRef} className="lg-grid lg-mb-3 lg-gap-3 lg-dash-kit__div-i9" style={cssVars({ '--lg-dash-kit-i9-grid-template-columns': cssPx(`repeat(${cols}, minmax(0, 1fr))`) })}>
      {drill.panel}
      {items.map((t, i) => {
        const span = dashSpan(i, items.length, cols);
        const crit = t.severity === 'crit', warn = t.severity === 'warn';
        const stripe = crit ? STATUS.crit.fg : warn ? STATUS.warn.fg : null;
        const body = (
          <>
            {stripe && <span className="lg-dash-kit__kpi-tiles-text lg-dash-kit__span-i10" style={cssVars({ '--lg-dash-kit-i10-background': cssPx(stripe) })} />}
            {/* ====== A TILE THAT OPENS SOMETHING HAS TO LOOK LIKE IT DOES ======
                The tiles have been clickable since this kit was written, and a
                clickable one was drawn EXACTLY like a dead one until the pointer
                was over it. So the affordance existed only for somebody who had
                already guessed it was there, which is the one person who did not
                need it: everybody else read a dashboard of eight tiles, tried
                none of them, and reported the dashboard as a wall of numbers.
                A screenshot of the screen could not tell the two kinds apart at
                all, which is how this was finally noticed.

                A chevron at rest, in muted ink, brightening on hover. It costs
                no layout, it reads as "there is more behind this" in every
                interface anybody uses, and it is drawn ONLY on a tile that
                really does open something, so it stays honest. */}
            {t.onClick && (
              <span aria-hidden="true" data-tile-chevron="1" className="lg-fs-lg lg-fw-700 lg-dash-kit__kpi-tiles-text-2 lg-dash-kit__span-i11" style={cssVars({ '--lg-dash-kit-i11-color': cssPx(crit ? STATUS.crit.fg : 'var(--lg-grey-250-3)') })}>›</span>
            )}
            <div className={`lg-fs-xs lg-fw-700 lg-uppercase lg-text-muted lg-dash-kit__kpi-tiles-text-3 ${(t.onClick) ? 'lg-dash-kit__div-i12--v1a' : 'lg-dash-kit__div-i12--v1b'}`}>{t.label}</div>
            {/* PROPORTIONAL FIGURES, NOT `tabular-nums`. Equal-width digits exist
                so numbers line up down a COLUMN — table rows, axis ticks — and
                these do not line up with anything: each tile is a different
                width and the figure is a different length in every one. At 26px
                the fixed advance shows, and a "1" carrying the width of a "0"
                leaves 121 looking gappy beside 344. The kit keeps tabular
                figures where they earn their keep, in ChartTable's columns. */}
            <div className="lg-fw-800 lg-fs-2xl lg-dash-kit__kpi-tiles-text-4 lg-dash-kit__div-i13" style={cssVars({ '--lg-dash-kit-i13-color': cssPx(crit ? STATUS.crit.fg : t.severity === 'good' ? STATUS.good.fg : 'var(--lg-ink)') })}>{t.value}</div>
            {t.context && <div className="lg-fs-xs lg-fw-600 lg-mt-1 lg-dash-kit__div-i14" style={cssVars({ '--lg-dash-kit-i14-color': cssPx(crit ? STATUS.crit.fg : 'var(--lg-grey-550)') })}>{crit ? '▲ ' : ''}{t.context}</div>}
            {t.onClick && <span className="lg-visually-hidden">, view these</span>}
            {(t.delta || (t.spark && t.spark.length > 1)) && (
              <div className="lg-flex lg-items-center lg-justify-between lg-gap-2 lg-mt-2">
                {t.delta ? <span className={`lg-inline-flex lg-items-center lg-gap-1 lg-fs-xs lg-fw-700 lg-dash-kit__kpi-tiles-text-5 lg-dash-kit__delta--${t.delta.kind}`}>{t.delta.text}</span> : <span />}
                {t.spark && t.spark.length > 1 ? <Sparkline data={t.spark} color={t.sparkColor || 'var(--lg-grey-600)'} /> : null}
              </div>
            )}
          </>
        );
        if (!t.onClick) return <div key={t.key || i} className={`lg-dash-kit__div-i39 ${((span > 1)) ? 'lg-dash-kit__div-i39--v1a' : ''}`} style={cssVars({ '--lg-dash-kit-i39-border': cssPx(`1px solid ${crit ? STATUS.crit.edge : 'var(--lg-line)'}`), '--lg-dash-kit-i39-grid-column': ((span > 1)) ? `span ${span}` : undefined })}>{body}</div>;
        return (
          <button key={t.key || i} type="button" onClick={t.onClick} title="View these"
            /* Build 56 (WCAG 2.5.3, found by axe on the Venues & Fields
               dashboard): the name now comes from the tile's own text plus a
               hidden ", view these", so it always starts with exactly what
               the tile shows. */
            className={`lg-block lg-w-full lg-text-left lg-pointer lg-dash-kit__kpi-tiles-btn lg-dash-kit__button-i40 lg-dash-kit__kpi-tile--hover${crit ? ' lg-dash-kit__kpi-tile--crit' : ''} ${((span > 1)) ? 'lg-dash-kit__button-i40--v1a' : ''}`} style={cssVars({ '--lg-dash-kit-i40-border': cssPx(`1px solid ${crit ? STATUS.crit.edge : 'var(--lg-line)'}`), '--lg-dash-kit-i40-grid-column': ((span > 1)) ? `span ${span}` : undefined })}>
            {body}
          </button>
        );
      })}
    </div>
  );
}

// Card + two-column shell (main + right rail); collapses to one column narrow.
// `fill` makes the card grow to fill its flex column and its body flex, so a
// filling child (e.g. AreaTrend fill) expands to absorb spare vertical space.
export function DashCard({ title, sub, right, children, pad = true, fill }: { title: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; pad?: boolean; fill?: boolean }) {
  return (
    <div className={`lg-dash-kit__dash-card-card ${((fill)) ? 'lg-dash-kit__div-i41--v1a' : ''}`}>
      <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-wrap lg-shrink-0 lg-dash-kit__dash-card-box">
        <h2 className="lg-m-0 lg-fw-700 lg-fs-base lg-dash-kit__dash-card-heading lg-dash-kit__h2-i15">{title}{sub ? <span className="lg-fw-500 lg-text-muted lg-fs-md"> · {sub}</span> : null}</h2>
        {right}
      </div>
      <div className={`${((pad)) ? 'lg-dash-kit__div-i42--v1a' : ''} ${((fill)) ? 'lg-dash-kit__div-i42--v2a' : ''}`}>{children}</div>
    </div>
  );
}
// `fill` makes the two columns stretch to the container's height (so a `fill`
// card inside can grow); otherwise columns are natural height, top-aligned.
export function DashTwoCol({ main, rail, fill }: { main: ReactNode; rail: ReactNode; fill?: boolean }) {
  return (
    <div className={`lg-dash-2col ${((fill)) ? 'lg-dash-kit__div-i43--v1a' : ''}`}>
      <div className="lg-flex lg-col lg-gap-3 lg-dash-kit__div-i8">{main}</div>
      <div className="lg-flex lg-col lg-gap-3 lg-dash-kit__div-i8">{rail}</div>
    </div>
  );
}

// Split meter — a horizontal 2+ way split (replaces a donut for simple shares).
export type SplitPart = { label: string; value: number; color: string; onClick?: () => void };
export function SplitMeter({ parts, height = 34 }: { parts: SplitPart[]; height?: number }) {
  const total = parts.reduce((s, p) => s + (Number(p.value) || 0), 0) || 1;
  /* Build 55 (styling fixes): a segment's name is drawn only when it FITS. The
     share threshold below still decides which segments try; then each drawn
     name is measured against its segment and hidden if it would be cut off
     ("Community M"), leaving it to the legend. Measured again when the bar
     changes width. */
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = barRef.current; if (!bar) return;
    const fit = () => {
      bar.querySelectorAll<HTMLElement>('[data-seg-text]').forEach((t) => {
        const seg = t.parentElement as HTMLElement | null; if (!seg) return;
        t.classList.remove('lg-split__text--hidden');
        if (t.scrollWidth > seg.clientWidth - 16) t.classList.add('lg-split__text--hidden');
      });
    };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(bar);
    return () => ro.disconnect();
  }, [parts]);
  return (
    <div>
      {/* A segment of a clickable split meter navigates, exactly as a KPI tile
          does, and it was a `<div onClick>`: not focusable, no role, no key
          handler, so it was unreachable without a mouse (WCAG 2.1.1 Level A)
          and announced as static text (4.1.2). It is a real button now, reset
          flush so the bar draws unchanged, and named from the words it shows
          plus what pressing it does. A segment with no onClick stays a <div>:
          it is a share of a bar, not a control. */}
      <div ref={barRef} className="lg-flex lg-dash-kit__split-meter-box lg-dash-kit__div-i18" style={cssVars({ '--lg-dash-kit-i18-height': cssPx(height) })}>
        {parts.map((p, i) => {
          /* A LABEL THAT DOES NOT FIT IS DROPPED, NOT CROPPED.
           *
           * The segment carries `overflow: hidden`, so a narrow share printed
           * its label and then cut it off mid-word — "Custome", "Missed Bin
           * Colle" — which reads as a rendering fault rather than as a small
           * number. The 56px floor makes it worse, not better: it guarantees a
           * one-percent share is wide enough to start a word it cannot finish.
           *
           * Below about a sixth of the bar there is no room for a name and a
           * figure at this size, so the segment is left as a plain block of
           * colour and the legend underneath — which already prints every
           * part's name and percentage, and is not width-constrained — carries
           * it. Nothing is lost: the accessible name on the segment is built
           * from the data and is unaffected by whether the text is drawn. */
          /* ---- THE SEGMENT CARRIES THE NAME, THE LEGEND CARRIES THE FIGURE
             The rule above — a label that does not fit is dropped, not cropped
             — was right and its threshold was not big enough. Measured by
             db/shot-sweep.mjs on the Assets dashboard, the "Depreciated"
             segment is well over a sixth of the bar and still cut its own
             content off by 32 pixels, because what it was printing was the name
             AND the raw figure: "Depreciated 2037000", twenty-two characters in
             a bold 12.5px face.

             Two things were wrong with that string and only one of them was the
             width. `2037000` is a dollar amount printed with no separators and
             no sign, which is unreadable at a glance whether or not it fits: the
             eye cannot tell two million from two hundred thousand without
             counting digits. So the figure moves to the legend, which prints
             every part already and is not width-constrained, and is formatted
             on the way. The segment keeps the name alone — eleven characters
             instead of twenty-two — and the threshold goes up, because a
             segment too narrow for one word is still better as a plain block of
             colour. The accessible name is built from the data and is
             unaffected either way. */
          const share = (Number(p.value) || 0) / total;
          const text = p.value > 0 && share >= 0.16 ? p.label : '';
          if (!p.onClick) return <div key={i} className={`lg-dash-kit__div-i44 ${(p.value > 0) ? 'lg-dash-kit__div-i44--v1a' : 'lg-dash-kit__div-i44--v1b'}`} style={cssVars({ '--lg-dash-kit-i44-width': cssPx(`${(p.value / total) * 100}%`), '--lg-dash-kit-i44-background': cssPx(p.color) })}>{text ? <span data-seg-text="1" className="lg-split__text">{text}</span> : null}</div>;
          return (
            <button key={i} type="button" onClick={p.onClick}
              /* Formatted here too. A screen reader saying "two zero three
                 seven zero zero zero" is the same defect as the unseparated
                 figure on the bar, and this is the only form of it a
                 screen-reader user gets. */
              aria-label={`${p.label}, ${fmtInt(p.value)}, view these`}
              /* `fontFamily: inherit` rather than the `font` shorthand: React
                 writes style properties in object order and a duplicated key
                 keeps its FIRST position, so a `font: inherit` written after a
                 spread that already carries fontSize silently wins and the
                 segment's label came back at the inherited size, clipping a
                 word early. Box sizing is left alone, because index.html sets
                 `* { box-sizing: border-box }`, so the <div> this replaces was
                 border-box too and the segment measures the same either way. */
              className={`lg-dash-kit__button-i45 ${(p.value > 0) ? 'lg-dash-kit__button-i45--v1a' : 'lg-dash-kit__button-i45--v1b'}`} style={cssVars({ '--lg-dash-kit-i45-width': cssPx(`${(p.value / total) * 100}%`), '--lg-dash-kit-i45-background': cssPx(p.color) })}>{text ? <span data-seg-text="1" className="lg-split__text">{text}</span> : null}</button>
          );
        })}
      </div>
      {/* Build 55: the legend is a wrapping row of items (colour dot, name, then
          the share and the count) with a set gap, so entries never run into one
          another ("Hall 42% (64)Community Meeting") and a name is not broken
          across lines. */}
      <ul className="lg-split-legend">
        {parts.map((p, i) => (
          <li key={i} className="lg-split-legend__item">
            <span className="lg-split-legend__dot" aria-hidden="true" style={cssVars({ '--lg-split-dot': cssPx(p.color) })} />
            <span className="lg-split-legend__name" title={p.label}>{p.label}</span>
            <b className="lg-text-ink">{Math.round((p.value / total) * 100)}%</b>
            {/* The figure the segment no longer prints. Here it has the room to
                be formatted, which is the difference between "2037000" and a
                number somebody can read without counting digits. */}
            {p.value > 0 && <span className="lg-text-muted">({fmtInt(p.value)})</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

// Ratio meter — one "good vs bad" proportion against a target (e.g. SLA).
export function RatioMeter({ pct, headline, note, target = 0.9, goodVal, goodLabel, badVal, badLabel }: { pct: number; headline: ReactNode; note?: string; target?: number; goodVal: number; goodLabel: string; badVal: number; badLabel: string }) {
  const meets = pct >= target;
  return (
    <div>
      <div className="lg-flex lg-items-baseline lg-justify-between lg-gap-3 lg-mb-2 lg-wrap">
        <span className="lg-fs-2xl lg-fw-800 lg-dash-kit__ratio-meter-text lg-dash-kit__span-i19" style={cssVars({ '--lg-dash-kit-i19-color': cssPx(meets ? STATUS.good.fg : STATUS.crit.fg) })}>{headline}</span>
        {note && <span className="lg-fs-xs lg-fw-700 lg-dash-kit__kpi-tiles-text-5 lg-dash-kit__span-i46" style={cssVars({ '--lg-dash-kit-i46-color': cssPx((meets) ? (STATUS.good.fg) : (STATUS.crit.fg)), '--lg-dash-kit-i46-background': cssPx((meets) ? (STATUS.good.bg) : (STATUS.crit.bg)) })}>{note}</span>}
      </div>
      <div className="lg-flex lg-dash-kit__ratio-meter-panel">
        <i className="lg-block lg-dash-kit__ratio-meter-i lg-dash-kit__i-i20" style={cssVars({ '--lg-dash-kit-i20-width': cssPx(`${Math.round(pct * 100)}%`), '--lg-dash-kit-i20-background': cssPx(STATUS.good.fg) })} />
        {pct < 1 && <i className="lg-block lg-flex-1 lg-dash-kit__ratio-meter-i lg-dash-kit__i-i21" style={cssVars({ '--lg-dash-kit-i21-background': cssPx(STATUS.crit.fg) })} />}
      </div>
      <div className="lg-flex lg-justify-between lg-mt-2 lg-fs-sm lg-text-muted">
        <span>{goodLabel}&nbsp;<b className="lg-dash-kit__b-i22" style={cssVars({ '--lg-dash-kit-i22-color': cssPx(STATUS.good.fg) })}>{goodVal}</b></span>
        <span>{badLabel}&nbsp;<b className="lg-dash-kit__b-i23" style={cssVars({ '--lg-dash-kit-i23-color': cssPx(STATUS.crit.fg) })}>{badVal}</b></span>
      </div>
    </div>
  );
}

// Needs-attention worklist.
export type WorkItem = { id?: string; title: string; meta?: string; tag: string; tagKind: 'crit' | 'warn' | 'good' | 'info' | 'mut'; onClick?: () => void };
export function Worklist({ items, empty = 'Nothing needs attention right now.' }: { items: WorkItem[]; empty?: string }) {
  if (!items.length) return <div className="lg-text-muted lg-fs-md lg-dash-kit__worklist-block">{empty}</div>;
  return (
    /* A worklist row opens the record it is about, and it was a `<div onClick>`:
       mouse-only (WCAG 2.1.1) and static text in the accessibility tree (4.1.2).
       This is the "needs attention" list on a module dashboard, so it is the
       shortest route to the overdue work on the screen an officer starts from.
       Real buttons now, reset flush so the list draws unchanged, each named from
       everything it shows, its title, its detail line and its status tag, so
       "Open MTG-00002, Ordinary Council Meeting, due tomorrow, Overdue" is what
       is announced rather than a run of unattributed text. A row with no
       onClick stays a <div>; it is an entry in a list, not a control. */
    <div className="lg-flex lg-col">
      {items.map((w, i) => {
        const st = STATUS[w.tagKind];
        const body = (
          <>
            <span className="lg-shrink-0 lg-dash-kit__worklist-text lg-dash-kit__span-i24" style={cssVars({ '--lg-dash-kit-i24-background': cssPx(st.fg) })} />
            <span className="lg-flex-1 lg-dash-kit__span-i25">
              <span className="lg-block lg-fs-md lg-fw-600 lg-text-ink lg-nowrap lg-dash-kit__worklist-text-2" title={w.title}>{w.title}</span>
              {w.meta && <span className="lg-block lg-fs-sm lg-text-muted lg-mt-1 lg-nowrap lg-dash-kit__worklist-text-2" title={w.meta}>{w.meta}</span>}
            </span>
            <span className="lg-ml-auto lg-fs-xs lg-fw-700 lg-nowrap lg-dash-kit__kpi-tiles-text-5 lg-dash-kit__span-i26" style={cssVars({ '--lg-dash-kit-i26-color': cssPx(st.fg), '--lg-dash-kit-i26-background': cssPx(st.bg) })}>{w.tag}</span>
          </>
        );
        if (!w.onClick) return <div key={w.id || i} className={`lg-dash-kit__div-i47 ${(i < items.length - 1) ? 'lg-dash-kit__div-i47--v1a' : 'lg-dash-kit__div-i47--v1b'}`}>{body}</div>;
        return (
          <button key={w.id || i} type="button" onClick={w.onClick}
            aria-label={`Open ${[w.title, w.meta, w.tag].filter(Boolean).join(', ')}`}
            className={`lg-w-full lg-text-left lg-m-0 lg-pointer lg-dash-kit__button-i48 lg-dash-kit__row--hover`}
>
            {body}
          </button>
        );
      })}
    </div>
  );
}

// Area + line trend chart with a hover crosshair/tooltip, endpoints and legend.
export type TrendSeries = { key: string; label: string; color: string; values: number[]; fill?: boolean };
export function AreaTrend({ months, series, fill: fillH, height }: { months: string[]; series: TrendSeries[]; fill?: boolean; height?: number }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(560);
  const [measuredH, setMeasuredH] = useState(160);
  const [hi, setHi] = useState<number | null>(null);
  useEffect(() => {
    const el = wrapRef.current; if (!el) return;
    const upd = () => { setW(el.clientWidth || 560); setMeasuredH(el.clientHeight || 160); };
    const ro = new ResizeObserver(upd); ro.observe(el); upd();
    return () => ro.disconnect();
  }, []);
  /* ---- HOW TALL THIS CHART IS, AND WHO DECIDES --------------------------
   *
   * `fill` hands the chart every spare pixel of the container: on a dashboard
   * rendered inside a `flex: 1; min-height: 0` column that is the whole
   * remaining VIEWPORT, so on a 1080p screen the plot came out around 450px
   * for six monthly points. A trend of six numbers does not get more readable
   * with more vertical room past a point; it just becomes the page, and the
   * cards beside it are left looking like offcuts. That is the complaint this
   * kit's biggest dashboard was redesigned to answer.
   *
   * `height` is the considered alternative and the one to prefer: the caller
   * states a plot height it has actually looked at, and the card around it is
   * then sized by its content like every other card on the screen. The default
   * stays 160 so nothing that passes neither prop moves a pixel.
   *
   * `fill` is left working, and deliberately left UNCAPPED, because capping it
   * would not fix anything: the container it sits in would still stretch, so a
   * capped plot just moves the dead space from inside the chart to underneath
   * it. A dashboard that does not want a viewport-tall chart should stop asking
   * for one. */
  const baseH = Math.max(120, height || 160);
  const H = fillH ? Math.max(baseH, measuredH) : baseH;
  const m = { t: 12, r: 52, b: 24, l: 36 };
  const iw = Math.max(60, w - m.l - m.r), ih = H - m.t - m.b, n = months.length || 1;
  const all = series.flatMap((s) => s.values);
  const max = Math.max(10, Math.ceil((Math.max(...all, 0)) / 10) * 10);
  const x = (i: number) => m.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v: number) => m.t + ih - (v / max) * ih;
  const line = (vals: number[]) => vals.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)).join(' ');
  const area = (vals: number[]) => line(vals) + ` L ${x(n - 1).toFixed(1)} ${y(0).toFixed(1)} L ${x(0).toFixed(1)} ${y(0).toFixed(1)} Z`;
  const grid: number[] = []; const step = Math.max(10, max / 4); for (let g = 0; g <= max + 0.1; g += step) grid.push(Math.round(g));
  const tipLeft = hi == null ? 0 : (x(hi) + 12 > w - 140 ? x(hi) - 128 : x(hi) + 12);
  /* ---- THE END-OF-LINE LABELS, NUDGED APART ------------------------------
   *
   * Each series prints its latest value at the right-hand end of its own line.
   * When two series finish close together - which on this dashboard is the
   * normal case, because "received" and "open" track each other - the two
   * labels were drawn at the same height and overprinted into an unreadable
   * smudge. The validator checks colour, not geometry, so this is the kind of
   * thing only looking at the rendered chart finds.
   *
   * One pass, top to bottom: keep the order the lines are actually in, and push
   * any label that lands within LABEL_GAP of the one above it down to clear it,
   * then clamp the whole set inside the plot. The leader dot stays on the data
   * point, so a nudged label is still unambiguously attached to its line. */
  const LABEL_GAP = 13;
  const endLabels = (() => {
    const last = n - 1;
    const raw = series.map((s, si) => ({ si, v: s.values[last] ?? 0, dotY: y(s.values[last] ?? 0), ty: y(s.values[last] ?? 0) }));
    const order = [...raw].sort((a, b) => a.ty - b.ty);
    for (let i = 1; i < order.length; i++) {
      if (order[i].ty - order[i - 1].ty < LABEL_GAP) order[i].ty = order[i - 1].ty + LABEL_GAP;
    }
    // If pushing down ran the stack off the bottom, slide the whole stack back up.
    const overflow = order.length ? order[order.length - 1].ty - (m.t + ih) : 0;
    if (overflow > 0) for (const o of order) o.ty -= overflow;
    for (const o of order) o.ty = Math.max(m.t + 4, o.ty);
    return raw;
  })();
  // Same rule as TrendChart: the period, then each series' latest value, which is
  // the number the chart prints at the end of each line.
  const label = months.length
    ? `Area chart from ${months[0]} to ${months[months.length - 1]}. `
      + series.map((s) => `${s.label}, latest ${fmtInt(s.values[s.values.length - 1] ?? 0)}`).join('. ') + '.'
    : 'Area chart. Nothing to show.';
  /* ---- THE READOUT IS REACHABLE FROM THE KEYBOARD ------------------------
   *
   * The crosshair and its tooltip were driven by onMouseMove over transparent
   * rects, so the only way to read July's actual figure was to hover it with a
   * mouse. The table view added alongside is a real answer for somebody who
   * wants ALL the numbers, and the wrong answer for somebody who wants ONE of
   * them: they should not have to leave the chart to read a point on it.
   *
   * So the plot takes focus and the arrow keys walk it, which is the interaction
   * a mouse user already had. Focus lands on the LAST point rather than the
   * first, because the newest period is what a dashboard is read for. Home and
   * End jump to the ends, Escape drops the crosshair without leaving the chart,
   * and the point is announced through a live region so it is spoken as it moves
   * rather than only drawn.
   *
   * The <svg> keeps role="img" with the whole-chart summary as its label, which
   * is what should be heard on arrival. The per-point announcement goes through
   * the live region rather than through that label, so moving the crosshair does
   * not re-read the entire summary on every key press. */
  const stepHi = (d: number) => setHi((cur) => {
    const at = cur == null ? n - 1 : cur;
    return Math.max(0, Math.min(n - 1, at + d));
  });
  const onKey = (e: ReactKeyboardEvent<SVGSVGElement>) => {
    if (!months.length) return;
    if (e.key === 'ArrowRight') { stepHi(1); e.preventDefault(); }
    else if (e.key === 'ArrowLeft') { stepHi(-1); e.preventDefault(); }
    else if (e.key === 'Home') { setHi(0); e.preventDefault(); }
    else if (e.key === 'End') { setHi(n - 1); e.preventDefault(); }
    else if (e.key === 'Escape') { setHi(null); }
  };
  const spoken = hi == null ? '' : `${months[hi]}. ` + series.map((s) => `${s.label} ${fmtInt(s.values[hi] ?? 0)}`).join(', ') + '.';
  return (
    <div className={`${((fillH)) ? 'lg-dash-kit__div-i49--v1a' : ''}`}>
      <div ref={wrapRef} className={`lg-dash-kit__area-trend-layer ${((fillH)) ? 'lg-dash-kit__div-i50--v1a' : ''}`} style={cssVars({ '--lg-dash-kit-i50-min-height': ((fillH)) ? cssPx(baseH) : undefined })}>
        <svg width="100%" height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label={label}
          tabIndex={months.length ? 0 : -1}
          onKeyDown={onKey}
          onFocus={() => setHi((cur) => (cur == null ? n - 1 : cur))}
          onBlur={() => setHi(null)}
          onMouseLeave={() => setHi(null)}
          className="lg-block lg-dash-kit__area-trend-svg">
          {grid.map((g, i) => <g key={i}><line x1={m.l} y1={y(g)} x2={w - m.r} y2={y(g)} stroke="var(--lg-page)" /><text x={m.l - 8} y={y(g) + 3.5} textAnchor="end" fontSize={10.5} fill="var(--lg-grey-600)">{g}</text></g>)}
          {series.filter((s) => s.fill).map((s) => <path key={s.key} d={area(s.values)} fill={s.color} fillOpacity={0.12} />)}
          {series.map((s) => <path key={s.key} d={line(s.values)} fill="none" stroke={s.color} strokeWidth={s.fill ? 2.6 : 2.2} strokeLinecap="round" strokeLinejoin="round" />)}
          {/* THE FIGURE IS TEXT, SO IT WEARS A TEXT COLOUR. These labels used to
              be painted in the series colour, which is the commonest way a
              chart loses contrast without anybody noticing: a value set in a
              3:1 mark colour is a 3:1 piece of TEXT, and the rule the rest of
              this product follows is that only marks carry the palette. The
              ringed dot immediately to the label's left is the mark, and it is
              what says which line the number belongs to; the number itself is
              ordinary dark ink and readable by everyone. */}
          {endLabels.map((e) => <g key={series[e.si].key}>
            <circle cx={x(n - 1)} cy={e.dotY} r={4.2} fill="var(--lg-white)" stroke={series[e.si].color} strokeWidth={2.4} />
            <text x={x(n - 1) + 8} y={e.ty + 4} fontSize={11.5} fontWeight={700} fill="var(--lg-ink)">{e.v}</text>
          </g>)}
          {months.map((mo, i) => <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--lg-grey-550)">{mo}</text>)}
          {hi != null && <line x1={x(hi)} y1={m.t} x2={x(hi)} y2={m.t + ih} stroke="var(--lg-grey-200)" strokeWidth={1} strokeDasharray="3 3" />}
          {months.map((mo, i) => <rect key={'h' + i} x={x(i) - iw / (n * 2)} y={m.t} width={iw / n} height={ih} fill="transparent" onMouseMove={() => setHi(i)} />)}
        </svg>
        {hi != null && (
          <div className="lg-text-white lg-fs-sm lg-nowrap lg-dash-kit__area-trend-layer-2 lg-dash-kit__div-i27" style={cssVars({ '--lg-dash-kit-i27-left': cssPx(tipLeft), '--lg-dash-kit-i27-top': cssPx(m.t + 6) })}>
            <div className="lg-fw-700 lg-mb-1">{months[hi]}</div>
            {series.map((s) => <div key={s.key} className="lg-flex lg-items-center lg-gap-2 lg-mt-1"><span className="lg-dash-kit__area-trend-text lg-dash-kit__span-i28" style={cssVars({ '--lg-dash-kit-i28-background': cssPx(s.color) })} />{s.label}&nbsp;<b className="lg-tabular">{s.values[hi]}</b></div>)}
          </div>
        )}
      </div>
      {/* Spoken, not drawn. The tooltip above is the visual readout and it is
          already correct for a keyboard user, because the crosshair follows `hi`
          whichever input moved it; this is what makes the same movement audible.
          `atomic` so the month and its figures are read as one statement rather
          than as whichever words happened to change. */}
      <div aria-live="polite" aria-atomic="true" className="lg-p-0 lg-nowrap lg-dash-kit__area-trend-layer-3">{spoken}</div>
      <div className="lg-flex lg-gap-4 lg-wrap lg-mt-3">
        {/* THE LEGEND NAMES THE LINES. IT DOES NOT CARRY A NUMBER.
            It used to print each series' LATEST value, which is ambiguous
            wherever the card also states a total: on the service request board
            the legend read "Received 2" (September) directly under a sentence
            saying 41 came in over the period, and there was nothing on the
            screen to say which of the two numbers was which.
            The value was also redundant. Every line already prints its latest
            figure at its own right-hand end, ON the line, where the position
            says what the number is — which is the only place a reader can tell
            "latest" from "total" without being told. So the legend does the one
            job a legend has, which is to say which colour is which thing. */}
        {series.map((s) => <span key={s.key} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-text-muted"><span className="lg-dash-kit__area-trend-text-2 lg-dash-kit__span-i29" style={cssVars({ '--lg-dash-kit-i29-background': cssPx(s.color) })} />{s.label}</span>)}
      </div>
    </div>
  );
}

/* =============================================================================
 * DashKit v3 — the pieces the Service Requests redesign needed, added HERE
 * rather than buried in one screen, because seventeen files import this kit and
 * a breakdown, a set of ordered bands and a table view of a chart are wanted on
 * most of the seventeen.
 *
 * WHY THESE FOUR:
 *   RAMP       — ordered categories (age bands, tiers, funnel stages) are not
 *                identities, so they do not get categorical hues; they get one
 *                hue stepped light→dark. Validated as an ordinal ramp, not
 *                eyeballed — see the note on RAMP itself.
 *   BarList    — "compare magnitude, low→high" is a bar chart, and a rail on a
 *                dashboard is a narrow column, so the bars go horizontal with
 *                the label OUTSIDE the mark. It is the piece SplitMeter is not:
 *                a split meter divides one total between two or three shares; a
 *                bar list ranks many things against the biggest of them.
 *   ChartTable — the table view every chart in this kit owes its reader. An
 *                aria-label on an <svg> tells somebody what the picture is; it
 *                does not let them read the numbers off it, and it gives a
 *                sighted officer who simply wants the figures nothing at all.
 *   StatStrip  — small counts that are worth SEEING but not worth a KPI tile:
 *                the quiet corners of a register (drafts, flags) that no screen
 *                otherwise surfaces.
 * ========================================================================== */

/** Text present for assistive technology and not on the screen. Same rule as
 *  the srOnly in DataGrid/GridChrome; here so the kit does not need an import
 *  from a register to caption its own tables. */
export const dashSrOnly: CSSProperties = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 };

/* ---- ORDINAL RAMPS ---------------------------------------------------------
 *
 * An ORDERED scale (0-7 days / 8-30 days / 30+ days) is a magnitude, not a set
 * of identities, so colouring its steps with three categorical hues would say
 * "these are three different things" when what they are is three points on one
 * scale. One hue, light→dark, is the honest encoding and it survives colour
 * blindness by construction, because the channel carrying the order is
 * lightness rather than hue.
 *
 * These were not chosen by eye. They were run through the data-viz validator's
 * ordinal check against this kit's own surface (white cards, not the tool's
 * default off-white):
 *
 *   validate_palette.js "#dd8054,#c9520f,#9c3d09" --mode light \
 *       --surface "#ffffff" --ordinal
 *     PASS lightness monotone · PASS adjacent ΔL ≥ .06 (visible steps)
 *     PASS light-end contrast 2.88:1 vs surface · PASS single hue (spread 2°)
 *
 * The first two candidates FAILED and are recorded so nobody re-derives them:
 * tinting SERIES.orange toward white at 55%/30%/0% gives #e9ad95 at 1.93:1,
 * under the 2:1 floor an ordinal step must clear to be distinguishable from the
 * card behind it.
 *
 * The hue is the orange of SERIES slot 2 rather than the blue of slot 1 because
 * every ramp here so far describes a backlog. It is deliberately NOT the red of
 * STATUS.crit: status colours in this kit mean good/bad and are reserved for
 * exactly that, and a scale whose every step is already "overdue" must not
 * borrow the token that means "this one is the bad one".
 *
 * A ramp is used light-to-dark in the order the CATEGORIES run, so the darkest
 * step is always the far end of the scale (the oldest, the worst, the last).
 */
export const RAMP: Record<string, string[]> = {
  orange: ['var(--lg-orange-400)', 'var(--lg-orange-600-3)', 'var(--lg-orange-700-14)'],
};

/* ---- BAR LIST --------------------------------------------------------------
 *
 * A ranked horizontal bar list: the label above its own bar, the figure at the
 * right in ink, the bar scaled against the largest row rather than against a
 * total (these are a ranking, not a part-to-whole).
 *
 * WHY THE LABEL IS NOT INSIDE THE BAR. SplitMeter prints its label inside its
 * segment, which works for two or three near-equal shares and fails the moment
 * one of them is small: the segment is narrower than its own words, and the
 * text is cropped mid-word by the bar's `overflow: hidden`. A ranked list is
 * exactly the case where the last row is a tenth of the first, so the label
 * lives outside the mark where its length cannot be governed by its value.
 *
 * ONE COLOUR PER LIST BY DEFAULT, and that is a rule rather than a default
 * anybody should override casually. Shading each bar darker-where-bigger on
 * categories that have no natural order (request types, departments, vendors)
 * spends the one free visual channel re-stating the bar's own length, and it
 * reads as though the colour means something it does not. `colors` exists for
 * the case where the rows ARE ordered — hand it a RAMP, in the rows' own order.
 *
 * A row that navigates or filters is a real <button>, for the same reason every
 * other figure in this kit is (WCAG 2.1.1 and 4.1.2); a row that does nothing
 * stays a <div>, because a button that does nothing is worse than none. The bar
 * itself is aria-hidden: it is a picture of the number printed beside it, and
 * announcing it twice helps nobody.
 */
export type BarRow = { key?: string; label: string; value: number; meta?: string; tone?: 'crit' | 'warn' | 'good'; onClick?: () => void };
export function BarList({ rows, color = SERIES.blue, colors, unit, action = 'view these', empty = 'Nothing to show for this period.' }:
  { rows: BarRow[]; color?: string; colors?: string[]; unit?: string; action?: string; empty?: string }) {
  if (!rows.length) return <div className="lg-text-muted lg-fs-md lg-dash-kit__bar-list-block">{empty}</div>;
  const max = Math.max(1, ...rows.map((r) => Number(r.value) || 0));
  return (
    <div className="lg-flex lg-col lg-gap-2">
      {rows.map((r, i) => {
        const v = Number(r.value) || 0;
        const bar = colors ? (colors[i] || colors[colors.length - 1]) : color;
        const tone = r.tone ? STATUS[r.tone] : null;
        const body = (
          <>
            <div className="lg-flex lg-items-baseline lg-justify-between lg-gap-3 lg-mb-1">
              <span className="lg-fs-md lg-fw-600 lg-nowrap lg-dash-kit__bar-list-text lg-dash-kit__span-i25" title={r.label}>{r.label}</span>
              <span className="lg-fs-md lg-fw-700 lg-text-ink lg-nowrap lg-shrink-0">
                {fmtInt(v)}{unit ? <span className="lg-fw-500 lg-text-muted"> {unit}</span> : null}
              </span>
            </div>
            {/* THE LONGEST BAR STOPS SHORT OF THE END OF ITS TRACK, ON PURPOSE.
                A ranked bar list is scaled to the biggest ROW, not to a total, so
                a full-width bar would mean "the most common one" and be read as
                "all of it". Leaving a visible gutter at 94% keeps the track
                itself visible behind every bar, which is what says out loud that
                the scale is relative. It matters most in the case that looks
                broken and is not: when several rows tie, they are all the
                longest, and without the gutter the card renders as a stack of
                solid blocks with no track showing anywhere. */}
            <div aria-hidden="true" className="lg-dash-kit__bar-list-panel">
              <i className="lg-block lg-dash-kit__bar-list-i lg-dash-kit__i-i31" style={cssVars({ '--lg-dash-kit-i31-width': cssPx(`${Math.max(v > 0 ? 3 : 0, Math.round((v / max) * 94))}%`), '--lg-dash-kit-i31-background': cssPx(bar) })} />
            </div>
            {r.meta && <div className="lg-fs-xs lg-mt-1 lg-fw-600 lg-dash-kit__div-i32" style={cssVars({ '--lg-dash-kit-i32-color': cssPx(tone ? tone.fg : MUT) })}>{r.meta}</div>}
          </>
        );
        if (!r.onClick) return <div key={r.key || r.label || i}>{body}</div>;
        return (
          <button key={r.key || r.label || i} type="button" onClick={r.onClick}
            aria-label={[r.label, `${fmtInt(v)}${unit ? ' ' + unit : ''}`, r.meta, action].filter(Boolean).join(', ')}
            className="lg-p-0 lg-pointer lg-block lg-w-full lg-text-left lg-m-0 lg-dash-kit__bar-list-btn lg-dash-kit__bar-list-btn--hover">
            {body}
          </button>
        );
      })}
    </div>
  );
}

/* ---- THE TABLE VIEW A CHART OWES ITS READER --------------------------------
 *
 * Every chart in this kit carries `role="img"` and an aria-label computed from
 * its own data, which answers "what is this picture?" — and that is as far as
 * it goes. It does not let anybody READ the series: a screen-reader user hears
 * six months summarised in one sentence, and a sighted officer who wants the
 * actual figure for July has nowhere to get it but the hover tooltip, which is
 * mouse-only and therefore not an answer either.
 *
 * So the chart gets a twin: the same numbers as a real <table>, behind a toggle
 * that is a real button, in the SAME card. Both are on the page at once when it
 * is open, which is deliberate — the table is an alternative reading of the
 * chart rather than a replacement for it, and the officer who wants to copy a
 * figure into an email should not have to give up the shape to do it.
 *
 * `tabular-nums` here and nowhere else in this kit: figures in a column must
 * line up, and that is exactly the case the numeric-alignment feature is for.
 * (The big tile figures deliberately do NOT use it.)
 */
export function ChartTable({ caption, columns, rows, open, onToggle, id }:
  { caption: string; columns: string[]; rows: Array<Array<string | number>>; open: boolean; onToggle: () => void; id?: string }) {
  return (
    <>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={id}
        className="lg-btn--ghost lg-fs-sm lg-nowrap lg-dash-kit__stat-search-btn">
        {open ? 'Hide table' : 'Table'}<span className="lg-p-0 lg-nowrap lg-dash-kit__area-trend-layer-3"> view of {caption}</span>
      </button>
      {open && (
        <div id={id} className="lg-mt-3 lg-dash-kit__chart-table-scroll">
          <table className="lg-w-full lg-collapse">
            <caption className="lg-p-0 lg-nowrap lg-dash-kit__area-trend-layer-3">{caption}</caption>
            <thead><tr>{columns.map((c, i) => <th key={c} scope="col" className={`lg-fs-xs lg-fw-700 lg-uppercase lg-text-muted lg-nowrap lg-dash-kit__chart-table-head-cell lg-dash-kit__th-i33 ${(i) ? 'lg-dash-kit__th-i33--v1a' : 'lg-dash-kit__th-i33--v1b'}`}>{c}</th>)}</tr></thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((cell, ci) => ci === 0
                    ? <th key={ci} scope="row" className="lg-fw-600 lg-fs-md lg-text-ink lg-tabular lg-dash-kit__chart-table-head-cell-2 lg-dash-kit__th-i34">{cell}</th>
                    : <td key={ci} className="lg-text-right lg-fs-md lg-text-ink lg-tabular lg-dash-kit__chart-table-cell">{cell}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/* ---- STAT STRIP ------------------------------------------------------------
 *
 * A row of small counts. These are the figures that are worth a glance and are
 * not worth a KPI tile: on a service-request board, the drafts nobody finished
 * and the two risk flags. Given a tile each they would crowd out the six
 * figures the morning actually turns on; left off the screen entirely they are
 * invisible, because no register lists them side by side.
 *
 * A count with somewhere to go is a real <button> named from what it shows plus
 * what pressing it does; one with nowhere to go is a <div>. A `tone` paints the
 * figure with a STATUS colour and is for state only (something is waiting,
 * something is flagged) — never as decoration, and it always sits beside its
 * own words, so the colour is never the only thing saying it.
 */
export type StatChip = { label: string; value: ReactNode; tone?: 'crit' | 'warn' | 'good' | 'info'; hint?: string; onClick?: () => void };
export function StatStrip({ items }: { items: StatChip[] }) {
  return (
    <div className="lg-flex lg-col">
      {items.map((s, i) => {
        const st = s.tone ? STATUS[s.tone] : null;
        const body = (
          <>
            <span className="lg-fs-md lg-fw-600 lg-flex-1 lg-nowrap lg-dash-kit__bar-list-text lg-dash-kit__span-i25" title={s.label}>{s.label}</span>
            <span className="lg-fs-lg lg-fw-800 lg-nowrap lg-dash-kit__span-i36" style={cssVars({ '--lg-dash-kit-i36-color': cssPx(st ? st.fg : 'var(--lg-ink)') })}>{s.value}</span>
          </>
        );
        if (!s.onClick) return <div key={s.label} className={`lg-dash-kit__div-i51 ${(i < items.length - 1) ? 'lg-dash-kit__div-i51--v1a' : 'lg-dash-kit__div-i51--v1b'}`}>{body}</div>;
        return (
          <button key={s.label} type="button" onClick={s.onClick} title={s.hint || 'View these'}
            aria-label={`${s.label}, ${typeof s.value === 'object' ? '' : String(s.value)}, ${s.hint || 'view these'}`}
            className={`lg-pointer lg-block lg-w-full lg-text-left lg-m-0 lg-dash-kit__stat-strip-btn lg-dash-kit__button-i52 lg-dash-kit__stat-strip-btn--hover ${(i < items.length - 1) ? 'lg-dash-kit__button-i52--v1a' : 'lg-dash-kit__button-i52--v1b'}`}>
            {body}
          </button>
        );
      })}
    </div>
  );
}

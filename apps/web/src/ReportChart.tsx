import type { ChartType } from './api';

/* =============================================================================
 * A CHART FROM A LIST (11 November, Changes for Claude v1: "Can the Query
 * Builder create custom charts/graphs, with relevant options such as Bar, Pie,
 * Donut etc ... a report that combines a list with graphs/charts").
 *
 * Drawn as plain SVG from the rows the list returned: one label column and one
 * number column. Colours are classes (lg-chart-c0 … c7) on the council's palette
 * tokens, so a chart follows the theme like every other screen. Every chart also
 * carries its figures as a visually hidden table, because a picture of numbers
 * is not the numbers to a screen reader.
 * ===========================================================================*/
export type ChartPoint = { label: string; value: number };

const fmt = (n: number) => (Math.abs(n) >= 1000 ? n.toLocaleString('en-AU', { maximumFractionDigits: 0 }) : n.toLocaleString('en-AU', { maximumFractionDigits: 2 }));

export function chartPoints(rows: Array<Record<string, any>>, labelKey: string, valueKey: string, max = 24): ChartPoint[] {
  const out: ChartPoint[] = [];
  for (const r of rows) {
    const v = Number(r[valueKey]);
    if (!Number.isFinite(v)) continue;
    const raw = r[labelKey];
    out.push({ label: raw == null || raw === '' ? '(blank)' : String(raw).slice(0, 40), value: v });
  }
  if (out.length <= max) return out;
  const head = out.slice(0, max - 1);
  const rest = out.slice(max - 1).reduce((t, p) => t + p.value, 0);
  return [...head, { label: 'All others', value: rest }];
}

export function ReportChart({ type, points, title }: { type: ChartType; points: ChartPoint[]; title: string }) {
  if (!points.length) return <div className="lg-text-muted lg-fs-md">Nothing to chart: the list has no rows with a number in the chosen column.</div>;
  return (
    <figure className="lg-report-chart">
      {type === 'pie' || type === 'donut' ? <Pie points={points} donut={type === 'donut'} /> : type === 'line' ? <Line points={points} /> : <Bars points={points} />}
      <figcaption className="lg-sr-only">
        <table><caption>{title}</caption><tbody>{points.map((p) => <tr key={p.label}><th scope="row">{p.label}</th><td>{fmt(p.value)}</td></tr>)}</tbody></table>
      </figcaption>
    </figure>
  );
}

function Bars({ points }: { points: ChartPoint[] }) {
  const W = 720, rowH = 26, left = 180, right = 70, H = points.length * rowH + 10;
  const max = Math.max(...points.map((p) => p.value), 0) || 1;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="lg-report-chart__svg" role="img" aria-label="Bar chart">
      {points.map((p, i) => {
        const w = Math.max(0, (p.value / max) * (W - left - right));
        const y = 5 + i * rowH;
        return (
          <g key={p.label + i}>
            <text x={left - 8} y={y + rowH / 2 + 4} textAnchor="end" className="lg-report-chart__label">{p.label}</text>
            <rect x={left} y={y + 3} width={w} height={rowH - 8} rx={3} className={`lg-chart-c${i % 8}`} />
            <text x={left + w + 6} y={y + rowH / 2 + 4} className="lg-report-chart__value">{fmt(p.value)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Line({ points }: { points: ChartPoint[] }) {
  const W = 720, H = 260, padL = 50, padR = 20, padT = 16, padB = 50;
  const max = Math.max(...points.map((p) => p.value), 0) || 1;
  const min = Math.min(...points.map((p) => p.value), 0);
  const x = (i: number) => padL + (points.length === 1 ? (W - padL - padR) / 2 : (i / (points.length - 1)) * (W - padL - padR));
  const y = (v: number) => padT + (1 - (v - min) / ((max - min) || 1)) * (H - padT - padB);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
  const every = Math.max(1, Math.ceil(points.length / 10));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="lg-report-chart__svg" role="img" aria-label="Line chart">
      <line x1={padL} y1={H - padB} x2={W - padR} y2={H - padB} className="lg-report-chart__axis" />
      <text x={padL - 6} y={y(max) + 4} textAnchor="end" className="lg-report-chart__value">{fmt(max)}</text>
      <text x={padL - 6} y={y(min) + 4} textAnchor="end" className="lg-report-chart__value">{fmt(min)}</text>
      <path d={d} className="lg-report-chart__line" />
      {points.map((p, i) => (
        <g key={p.label + i}>
          <circle cx={x(i)} cy={y(p.value)} r={3.5} className="lg-chart-c0" />
          {i % every === 0 && <text x={x(i)} y={H - padB + 16} textAnchor="middle" className="lg-report-chart__label">{p.label}</text>}
        </g>
      ))}
    </svg>
  );
}

function Pie({ points, donut }: { points: ChartPoint[]; donut: boolean }) {
  const total = points.reduce((t, p) => t + Math.max(0, p.value), 0) || 1;
  const R = 110, r = donut ? 62 : 0, cx = 130, cy = 130;
  let a0 = -Math.PI / 2;
  const arcs = points.map((p, i) => {
    const frac = Math.max(0, p.value) / total;
    const a1 = a0 + frac * Math.PI * 2;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const P = (a: number, rad: number) => `${(cx + rad * Math.cos(a)).toFixed(2)} ${(cy + rad * Math.sin(a)).toFixed(2)}`;
    const d = frac >= 0.9999
      ? (donut ? `M${P(0, R)} A${R} ${R} 0 1 1 ${P(Math.PI, R)} A${R} ${R} 0 1 1 ${P(0, R)} M${P(0, r)} A${r} ${r} 0 1 0 ${P(Math.PI, r)} A${r} ${r} 0 1 0 ${P(0, r)}Z`
               : `M${P(0, R)} A${R} ${R} 0 1 1 ${P(Math.PI, R)} A${R} ${R} 0 1 1 ${P(0, R)}Z`)
      : donut
        ? `M${P(a0, R)} A${R} ${R} 0 ${large} 1 ${P(a1, R)} L${P(a1, r)} A${r} ${r} 0 ${large} 0 ${P(a0, r)}Z`
        : `M${cx} ${cy} L${P(a0, R)} A${R} ${R} 0 ${large} 1 ${P(a1, R)}Z`;
    a0 = a1;
    return { d, i, p, frac };
  });
  return (
    <div className="lg-report-chart__pie">
      <svg viewBox="0 0 260 260" className="lg-report-chart__pie-svg" role="img" aria-label={donut ? 'Donut chart' : 'Pie chart'}>
        {arcs.map((a) => <path key={a.p.label + a.i} d={a.d} className={`lg-chart-c${a.i % 8} lg-report-chart__slice`} fillRule="evenodd" />)}
        {donut && <text x={cx} y={cy + 6} textAnchor="middle" className="lg-report-chart__total">{fmt(total)}</text>}
      </svg>
      <ul className="lg-report-chart__legend">
        {arcs.map((a) => (
          <li key={a.p.label + a.i}><span className={`lg-report-chart__swatch lg-chart-bg${a.i % 8}`} aria-hidden="true" />{a.p.label} <span className="lg-text-muted">{fmt(a.p.value)} ({Math.round(a.frac * 1000) / 10}%)</span></li>
        ))}
      </ul>
    </div>
  );
}

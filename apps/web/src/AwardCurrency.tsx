import { useEffect, useState } from 'react';
import { readCsvFile } from './csv-encoding.mjs';
import { api } from './api';
import './styles/screens/batch3.css';

/* =============================================================================
 * IS OUR AWARD CURRENT? (WF-B1)
 *
 * The award register, the increases the award sets and whether each one's
 * schedule of pay rates is approved, the award's term, and the award pack BTC
 * ships with each release. Problems first, in plain sentences.
 * ========================================================================== */
/* The issue colours, by level, are lg-award-currency__issue--error / --warning / --info (z-inline.css). */
const dmy = (d?: string | null) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export function AwardCurrencyBox({ canApprove }: { canApprove: boolean }) {
  const [s, setS] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState<Record<string, string>>({});
  const [yr, setYr] = useState('');
  const load = () => api.awardCurrency().then((r) => { setS(r); setErr(null); }).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { const r = await fn(); setMsg(ok(r)); await load(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const nextText = (n: any) => !n ? '' : n.drafted ? ` The ${n.percent}% increase is drafted as a schedule of rates from ${dmy(n.scheduleDate)}, for a second officer to approve under Pay Rates.`
    : n.decide ? ` The ${n.percent}% increase from ${dmy(n.appliesFrom)} has already fallen due: say below whether to draft it or whether your rates already include it.`
    : n.waiting ? ` The schedule from ${dmy(n.scheduleDate)} is waiting for a second officer.` : '';
  async function loadFile(f: File) {
    try {
      const pack = JSON.parse((await readCsvFile(f)).text);
      const p = await api.awardCurrencyPreview(pack);
      if (!p.signatureOk) { setErr('This award pack is not signed by BTC, or it has been changed since it was signed. It has not been loaded.'); return; }
      await act(() => api.awardCurrencyLoad(pack), (r) => `Loaded the ${p.family} pack, version ${r.packVersion}.${nextText(r.next)}`);
    } catch (e: any) { setErr(e.message || 'That file is not an award pack.'); }
  }
  if (!s) return <div className="lg-award-currency__box-box-box">{err ? <div className="lg-err" role="alert">{err}</div> : <span className="lg-text-muted lg-fs-md">Checking the award…</span>}</div>;
  const shippedToLoad = s.issues.some((i: any) => i.code === 'pack_not_loaded' || i.code === 'pack_newer');
  return (
    <div className="lg-award-currency__box-box-box">
      <h3 className="lg-fs-lg lg-text-brand lg-award-currency__box-heading">Is our award current?</h3>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-md lg-mb-2">
        {s.current.length ? <>In force: <strong>{s.current.join(', ')}</strong>. </> : 'No award is recorded yet. '}
        {s.isCurrent && !s.issues.length && 'Every increase it sets is approved and nothing is outstanding.'}
      </div>
      {s.issues.map((i: any, n: number) => (
        <div key={n} className={`lg-fs-md lg-mb-2 lg-award-currency__issue lg-award-currency__issue--${i.level}`} role={i.level === 'error' ? 'alert' : undefined}>{i.text}</div>
      ))}
      {canApprove && <div className="lg-flex lg-gap-2 lg-wrap lg-award-currency__box-box">
        {shippedToLoad && <button className="lg-btn" disabled={busy} onClick={() => act(() => api.awardCurrencyLoadShipped(), (r) => `Loaded the award pack that came with this release.${(r.loaded?.[0]?.ruleCorrected || []).map((x: any) => ` ${x.code.replace(/_/g, ' ')} from ${dmy(x.effectiveFrom)} set from the award: ${x.was} to ${x.now}; check pay runs since that date.`).join('')}${nextText(r.loaded?.[0]?.next)}`)}>Load the award pack from this release</button>}
        <label className="lg-fs-md">Load an award pack from BTC <input type="file" accept="application/json,.json" onChange={(e) => { const f = e.target.files?.[0]; if (f) loadFile(f); e.target.value = ''; }} /></label>
      </div>}
      {!!s.increases.length && <>
        <div className="lg-fw-600 lg-fs-md lg-award-currency__box-box-2">Increases the award sets</div>
        <table className="lg-table"><thead><tr>{['Award', 'Increase', 'From', 'Rates from', 'Schedule', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{s.increases.map((i: any) => {
            const past = (i.scheduleDate || i.appliesFrom) < new Date().toISOString().slice(0, 10);
            const open = !i.includedReason && !['approved', 'applied', 'draft'].includes(i.scheduleStatus || '');
            return (
              <tr key={i.id}>
                <td className="lg-td">{i.award}</td><td className="lg-td">{i.percent}%</td>
                <td className="lg-td">{i.basis === 'date' ? dmy(i.appliesFrom) : `First full pay period on or after ${dmy(i.appliesFrom)}`}</td>
                <td className="lg-td">{dmy(i.scheduleDate)}</td>
                <td className="lg-td">{i.includedReason ? `Already in the rates: ${i.includedReason}` : i.scheduleStatus === 'applied' ? 'Applied' : i.scheduleStatus === 'approved' ? 'Approved' : i.scheduleStatus === 'draft' ? 'Drafted, waiting for a second officer' : past ? 'Not loaded, fallen due' : 'Not loaded yet'}</td>
                <td className="lg-td">{canApprove && open && past && <span className="lg-flex lg-gap-1 lg-wrap lg-items-center">
                  <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.awardCurrencyDecide(i.id, { action: 'draft' }), (r) => r.drafted ? `Drafted from ${dmy(r.scheduleDate)}. Back pay follows once it is approved.` : 'Nothing to draft.')}>Draft it, with back pay</button>
                  <input className="lg-input lg-award-currency__box-w-200" aria-label={`Where the ${i.percent}% increase already is`} placeholder="Where it already is" value={reason[i.id] || ''} onChange={(e) => setReason({ ...reason, [i.id]: e.target.value })} />
                  <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.awardCurrencyDecide(i.id, { action: 'included', reason: reason[i.id] || '' }), () => 'Recorded as already in the rates.')}>Already in our rates</button>
                </span>}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </>}
      {!!s.awards.length && <>
        <div className="lg-fw-600 lg-fs-md lg-award-currency__box-box-2">Award register</div>
        <table className="lg-table"><thead><tr>{['Award', 'Made', 'Operative from', 'Nominal expiry', 'Gazette', 'Pack'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{s.awards.map((a: any) => (
            <tr key={a.award}><td className="lg-td"><div>{a.award}</div>{a.summary && <div className="lg-text-muted lg-fs-sm lg-mt-1">{a.summary}</div>}</td>
              <td className="lg-td">{dmy(a.madeOn)}</td><td className="lg-td">{dmy(a.operativeFrom)}</td><td className="lg-td">{dmy(a.nominalExpiry)}{a.supersededBy ? `, replaced by ${a.supersededBy}` : ''}</td>
              <td className="lg-td">{a.gazetteRef || a.serial || ''}</td><td className="lg-td">{a.packVersion}</td></tr>
          ))}</tbody>
        </table>
      </>}
      {(!!s.minimums.length || !!s.allowances?.length) && (() => {
        const dates = Array.from(new Set([...s.minimums, ...(s.allowances || [])].map((x: any) => x.appliesFrom))).sort() as string[];
        const t = new Date().toISOString().slice(0, 10);
        const pick = yr || [...dates].reverse().find((d) => d <= t) || dates[0];
        const mins = s.minimums.filter((m: any) => m.appliesFrom === pick), als = (s.allowances || []).filter((a: any) => a.appliesFrom === pick);
        return <>
          <div className="lg-flex lg-gap-2 lg-items-end lg-award-currency__box-box-2">
            <div className="lg-fw-600 lg-fs-md">Part B of the award, from the first full pay period on or after</div>
            <select aria-label="Which year of the award's rates" className="lg-input lg-award-currency__box-select" value={pick} onChange={(e) => setYr(e.target.value)}>{dates.map((d) => <option key={d} value={d}>{dmy(d)}</option>)}</select>
          </div>
          {!!mins.length && <table className="lg-table"><caption className="lg-text-left lg-fs-md lg-text-muted lg-award-currency__box-caption">Table 1: rates of pay (entry level minimums; the council's salary system pays at or above them)</caption>
            <thead><tr>{['Band', 'Level', 'Weekly'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
            <tbody>{mins.map((m: any, n: number) => <tr key={n}><td className="lg-td">{m.band}</td><td className="lg-td">{m.level}{m.description ? <span className="lg-text-muted">, {m.description}</span> : null}</td><td className="lg-td">${m.weeklyRate.toFixed(2)}</td></tr>)}</tbody>
          </table>}
          {!!als.length && <table className="lg-table lg-mt-3" ><caption className="lg-text-left lg-fs-md lg-text-muted lg-award-currency__box-caption">Table 2: allowances</caption>
            <thead><tr>{['Clause', 'Allowance', 'Amount'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
            <tbody>{als.map((a: any, n: number) => <tr key={n}><td className="lg-td">{a.clause}</td><td className="lg-td">{a.item}</td><td className="lg-td">{a.pending ? 'Pending in the award' : a.unit === 'percent' ? `${a.amount}%` : `$${a.amount.toFixed(a.unit === 'per hour' ? 3 : 2)} ${a.unit || ''}`}</td></tr>)}</tbody>
          </table>}
        </>;
      })()}
      <div className="lg-hint lg-mt-2" >BTC signs a new award pack whenever the IRC makes or varies the award, and every release carries the latest. Loading a pack changes nobody's pay: it records the award and drafts the schedule of rates for the next increase, which a second officer approves under Pay Rates. Payroll can also be emailed before an increase falls due and before the award expires: turn on the two award reminders under Reminders.</div>
    </div>
  );
}

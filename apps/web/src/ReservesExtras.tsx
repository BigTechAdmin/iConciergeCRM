import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtMoney } from './ui';
import './styles/screens/batch5.css';

/* =============================================================================
 * RESERVES: TRANSFERS BETWEEN RESERVES, INTEREST, THE BUDGET AND THE WA
 * CASH-BACKED RESERVES STATEMENT (M07 WP02.17, WP02.18)
 * ========================================================================== */
export function ReservesExtrasPanel({ canEdit }: { canEdit: boolean }) {
  const [reserves, setReserves] = useState<any[]>([]);
  const [st, setSt] = useState<any>(null);
  const [mv, setMv] = useState<any>({ fromId: '', toId: '', amount: '', reason: '' });
  const [intr, setIntr] = useState<any>({ id: '', amount: '' });
  const [budget, setBudget] = useState<Record<string, any>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setReserves(await api.reserves()); const s = await api.reserveStatement(); setSt(s); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); await load(); return r; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); } };
  const yearId = undefined;
  return (
    <div className="lg-p-4 lg-mt-5 lg-reserves-extras__reserves-extras-panel-box">
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {canEdit && <>
        <h3 className="lg-fs-lg lg-text-brand lg-reserves-extras__reserves-extras-panel-heading">Transfer between reserves</h3>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">From<select className="lg-input" value={mv.fromId} onChange={(e) => setMv({ ...mv, fromId: e.target.value })}><option value="">Choose…</option>{reserves.map((r) => <option key={r.id} value={r.id}>{r.name} ({fmtMoney(r.closing)})</option>)}</select></label>
          <label className="lg-label">To<select className="lg-input" value={mv.toId} onChange={(e) => setMv({ ...mv, toId: e.target.value })}><option value="">Choose…</option>{reserves.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          <label className="lg-label">Amount ($)<input className="lg-input" inputMode="decimal" value={mv.amount} onChange={(e) => setMv({ ...mv, amount: e.target.value })} /></label>
          <label className="lg-label">Reason or resolution<input className="lg-input" value={mv.reason} onChange={(e) => setMv({ ...mv, reason: e.target.value })} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.reserveTransferBetween({ ...mv, amount: Number(mv.amount) }), (x) => `${fmtMoney(x.amount)} moved from ${x.from} to ${x.to}, with its journal.`); if (r) setMv({ fromId: '', toId: '', amount: '', reason: '' }); }}>Transfer</button>
        </div>
        <h3 className="lg-fs-lg lg-text-brand lg-reserves-extras__reserves-extras-panel-heading-2">Allocate interest</h3>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Reserve<select className="lg-input" value={intr.id} onChange={(e) => setIntr({ ...intr, id: e.target.value })}><option value="">Choose…</option>{reserves.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          <label className="lg-label">Interest ($)<input className="lg-input" inputMode="decimal" value={intr.amount} onChange={(e) => setIntr({ ...intr, amount: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.reserveInterest(intr.id, { amount: Number(intr.amount) }), () => 'Interest allocated.')}>Allocate</button>
        </div>
      </>}
      <h3 className="lg-fs-lg lg-text-brand lg-reserves-extras__reserves-extras-panel-heading-2">Cash-backed reserves statement {st?.year}</h3>
      {st && <div className="lg-reserves-extras__reserves-extras-panel-box-2"><table className="lg-table">
        <thead><tr>{['Reserve', 'Opening', 'To: budget', 'To: actual', 'From: budget', 'From: actual', 'Interest: budget', 'Interest: actual', 'Closing: budget', 'Closing: actual', `Prior year${st.priorYear ? ` ${st.priorYear}` : ''}`].map((h) => <th key={h} className="lg-th--last">{h}</th>)}{canEdit && <th className="lg-th--last">Budget (to, from, interest)</th>}</tr></thead>
        <tbody>{st.rows.map((r: any) => { const id = reserves.find((x) => x.code === r.code)?.id; const b = budget[id] || { transfersTo: r.budgetTo, transfersFrom: r.budgetFrom, interest: r.budgetInterest }; return <tr key={r.code}><td className="lg-td">{r.name}{r.links ? <div className="lg-hint">{r.links}</div> : null}</td>{[r.opening, r.budgetTo, r.actualTo, r.budgetFrom, r.actualFrom, r.budgetInterest, r.actualInterest, r.budgetClosing, r.actualClosing, r.priorYearClosing].map((v: number, i: number) => <td key={i} className="lg-td lg-text-right">{fmtMoney(v)}</td>)}
          {canEdit && id && <td className="lg-td lg-nowrap">{(['transfersTo', 'transfersFrom', 'interest'] as const).map((k) => <input key={k} aria-label={`Budget ${k} for ${r.name}`} className="lg-input lg-mr-1 lg-reserves-extras__reserves-extras-panel-input" inputMode="decimal" value={b[k]} onChange={(e) => setBudget({ ...budget, [id]: { ...b, [k]: e.target.value } })} />)}</td>}</tr>; })}
          <tr><td className="lg-td lg-fw-700">Total</td>{[st.totals.opening, st.totals.budgetTo, st.totals.actualTo, st.totals.budgetFrom, st.totals.actualFrom, st.totals.budgetInterest, st.totals.actualInterest, st.totals.budgetClosing, st.totals.actualClosing, null].map((v: any, i: number) => <td key={i} className="lg-td lg-text-right lg-fw-700">{v == null ? '' : fmtMoney(v)}</td>)}</tr></tbody>
      </table></div>}
      <div className="lg-flex lg-gap-2 lg-mt-2">
        {canEdit && Object.keys(budget).length > 0 && <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const fy = (await api.rateYears()).find((y: any) => y.isCurrent); await act(() => api.saveReserveBudget({ yearId: fy?.id, lines: Object.entries(budget).map(([reserveId, b]: any) => ({ reserveId, transfersTo: Number(b.transfersTo || 0), transfersFrom: Number(b.transfersFrom || 0), interest: Number(b.interest || 0) })) }), () => 'Budget saved.'); setBudget({}); }}>Save the budget</button>}
        <button type="button" className="lg-btn--ghost" onClick={() => window.open(api.reserveStatementXlsxUrl(yearId), '_blank')}>Excel</button>
      </div>
    </div>
  );
}

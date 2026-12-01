import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney } from './ui';
import { readCsvFile } from './csv-encoding.mjs';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

/* =============================================================================
 * WA REBATES AND THE CLAIM TO THE STATE (M06 WP01.03, WP01.04)
 *
 * The ratepayers with a WA pensioner or seniors rebate and the card each rests
 * on; the claims made to the State, lodged as a file, and the State's response;
 * and the rejections, corrected and resubmitted or withdrawn.
 * ========================================================================== */
const CARDS: [string, string][] = [['pensioner_concession', 'Pensioner Concession Card'], ['state_concession', 'State Concession Card'], ['seniors', 'WA Seniors Card'], ['seniors_health', 'Commonwealth Seniors Health Card'], ['dva_gold', 'DVA Gold Card'], ['dva_white', 'DVA White Card']];
const save = (name: string, content: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([content], { type: 'text/csv' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
/* readCsvFile decides the character set (UTF-8, UTF-16 or Windows-1252) instead of assuming UTF-8. */
const fileText = async (f: File): Promise<string> => (await readCsvFile(f)).text;

export function WaRebatesPanel({ canConfig }: { canConfig: boolean }) {
  const [con, setCon] = useState<any>(null);
  const [reg, setReg] = useState<any>(null);
  const [edit, setEdit] = useState<any>(null);
  const [fix, setFix] = useState<any>(null);
  const [defr, setDefr] = useState<any>(null);
  const [dform, setDform] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setCon(await api.waConcessions()); setReg(await api.waClaims()); setDefr(await api.waDefermentReport()); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { const r = await fn(); setMsg(ok(r)); await load(); return r; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); }
  };
  if (!con || !reg) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  const rc = reg.reconciliation;
  return (
    <div className="lg-p-4 lg-mt-5 lg-wa-rebates__panel-box">
      <h3 className="lg-fs-lg lg-text-brand lg-wa-rebates__panel-heading">WA pensioner and seniors rebates, {con.yearCode}</h3>
      <div className="lg-hint lg-mb-3" >Under the Rates and Charges (Rebates and Deferments) Act 1992 the State refunds each rebate. The rates and the Emergency Services Levy each have their own percentage and cap, set on the WA-PEN and WA-SEN rebates each year, and a rebate runs from the day the ratepayer became entitled. The claim and response file layouts are proposed until confirmed against the State's current specification.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-5 lg-wrap lg-fs-md lg-mb-3">
        <span>Granted on the levy <b>{fmtMoney(rc.granted)}</b></span><span>Claimed <b>{fmtMoney(rc.claimed)}</b></span><span>Held back after rejection <b>{fmtMoney(rc.heldBack)}</b></span>
        <span>Not yet claimed <b>{fmtMoney(rc.notYetClaimed)}</b></span><span>Paid by the State <b>{fmtMoney(rc.paid)}</b></span><span>Owed by the State <b>{fmtMoney(rc.owedByState)}</b></span>
      </div>
      <table className="lg-table">
        <caption className="lg-text-left lg-fs-md lg-fw-600 lg-wa-rebates__panel-caption">Ratepayers with a WA rebate</caption>
        <thead><tr><th className="lg-th--last">Assessment</th><th className="lg-th--last">Rebate</th><th className="lg-th--last">Card</th><th className="lg-th--last">From</th><th className="lg-th--last lg-text-right" >Rates rebate</th><th className="lg-th--last lg-text-right" >ESL rebate</th><th className="lg-th--last">Claim</th><th className="lg-th--last"></th></tr></thead>
        <tbody>
          {con.rows.map((r: any) => <tr key={r.id}><td className="lg-td">{r.assessmentNumber}<div className="lg-fs-sm lg-text-muted">{r.address}</div></td><td className="lg-td">{r.rebateName}</td><td className="lg-td">{r.cardLabel || 'No card recorded'} {r.cardNumber}<div className="lg-fs-sm lg-text-muted">{r.holder}</div></td><td className="lg-td">{r.entitledFrom ? fmtDate(r.entitledFrom) : ''}</td><td className="lg-td lg-text-right" >{fmtMoney(r.ratesRebate)}</td><td className="lg-td lg-text-right" >{fmtMoney(r.eslRebate)}</td><td className="lg-td lg-capitalize" >{r.claimStatus}{r.claimNumber ? ` (${r.claimNumber})` : ''}</td><td className="lg-td lg-nowrap" >{canConfig && r.rebateCode === 'WA-PEN' && <button type="button" className="lg-btn--ghost" onClick={async () => { try { const d = await api.waDeferment(r.id); setDform({ ...d, mode: 'defer', amount: d.canDeferUpTo, reason: '' }); } catch (e: any) { setErr(e.message || String(e)); } }}>Deferment</button>} {canConfig && <button type="button" className="lg-btn--ghost" onClick={() => setEdit({ assessmentId: r.id, assessmentNumber: r.assessmentNumber, rebateCode: r.rebateCode, holder: r.holder || '', cardType: r.cardType || 'pensioner_concession', cardNumber: '', from: r.entitledFrom || '' })}>Change</button>}</td></tr>)}
          {con.rows.length === 0 && <tr><td className="lg-td" colSpan={8}>No assessment has a WA rebate this year.</td></tr>}
        </tbody>
      </table>
      {edit && canConfig && (
        <div className="lg-p-3 lg-mt-3 lg-wa-rebates__panel-box-2">
          <div className="lg-fw-600 lg-mb-2">Concession on {edit.assessmentNumber}</div>
          <div className="lg-flex lg-gap-3 lg-wrap">
            <label className="lg-label">Rebate<select className="lg-input" value={edit.rebateCode || ''} onChange={(e) => setEdit({ ...edit, rebateCode: e.target.value })}><option value="">None</option><option value="WA-PEN">WA pensioner rebate</option><option value="WA-SEN">WA seniors rebate</option></select></label>
            <label className="lg-label">Name on the card<input className="lg-input" value={edit.holder} onChange={(e) => setEdit({ ...edit, holder: e.target.value })} /></label>
            <label className="lg-label">Card<select className="lg-input" value={edit.cardType} onChange={(e) => setEdit({ ...edit, cardType: e.target.value })}>{CARDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="lg-label">Card number<input className="lg-input" value={edit.cardNumber} onChange={(e) => setEdit({ ...edit, cardNumber: e.target.value })} placeholder="As printed on the card" /></label>
            <label className="lg-label">Entitled from<DateInput type="date" className="lg-input" value={edit.from} onChange={(e) => setEdit({ ...edit, from: e.target.value })} /></label>
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-2">
            <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.saveWaConcession(edit.assessmentId, edit), (x) => x.rebateCode ? `Saved. Rates rebate ${fmtMoney(x.ratesRebate)}, ESL rebate ${fmtMoney(x.eslRebate)}.` : 'The rebate was taken off.'); if (r) setEdit(null); }}>Save the concession</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </div>
      )}
      {dform && canConfig && (
        <div className="lg-p-3 lg-mt-3 lg-wa-rebates__panel-box-2">
          <div className="lg-fw-600 lg-mb-1">Deferment on {dform.assessmentNumber}</div>
          <p className="lg-fs-md lg-wa-rebates__panel-para">{dform.eligible ? `This year's rates after the rebate are ${fmtMoney(dform.netLevy)}; ${fmtMoney(dform.deferredThisYear)} is already deferred, so up to ${fmtMoney(dform.canDeferUpTo)} can be deferred now.` : 'Only a pensioner, State concession or DVA card holder with the WA pensioner rebate may defer.'} Deferred balance on the land: <b>{fmtMoney(dform.deferredBalance)}</b>.</p>
          <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
            <label className="lg-label">Action<select className="lg-input" value={dform.mode} onChange={(e) => setDform({ ...dform, mode: e.target.value })}><option value="defer">Defer rates</option><option value="reinstate">Bring deferred rates back onto the account</option><option value="writeoff">Write off deferred rates</option></select></label>
            <label className="lg-label">Amount<input inputMode="decimal" className="lg-input" value={dform.amount} onChange={(e) => setDform({ ...dform, amount: e.target.value })} /></label>
            <label className="lg-label">Reason<input className="lg-input lg-wa-rebates__input-i1" value={dform.reason} onChange={(e) => setDform({ ...dform, reason: e.target.value })} placeholder={dform.mode === 'defer' ? 'Optional' : 'For example: sale of the land'} /></label>
            <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => dform.mode === 'defer' ? api.waDefer(dform.assessmentId, { amount: dform.amount, reason: dform.reason || undefined }) : api.waReinstate(dform.assessmentId, { amount: dform.amount, reason: dform.reason, writeOff: dform.mode === 'writeoff' }), (x) => `Done. Deferred balance ${fmtMoney(x.deferredBalance)}, rates account ${fmtMoney(x.accountBalance)}.`); if (r) setDform(null); }}>Save</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setDform(null)}>Cancel</button>
          </div>
        </div>
      )}
      {canConfig && (
        <div className="lg-flex lg-gap-2 lg-wrap lg-wa-rebates__panel-block">
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.newWaClaim({}), (r) => `Claim ${r.claimNumber}: ${r.lineCount} ratepayers, ${fmtMoney(r.ratesTotal + r.eslTotal)}. Lodge it to download the file for the State.`)}>Claim everyone not yet claimed</button>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.newWaClaim({ kind: 'resubmission' }), (r) => `Resubmission ${r.claimNumber}: ${r.lineCount} corrected lines.`)}>Resubmit the corrected lines ({reg.correctedWaiting})</button>
        </div>
      )}
      <table className="lg-table">
        <caption className="lg-text-left lg-fs-md lg-fw-600 lg-wa-rebates__panel-caption">Claims to the State</caption>
        <thead><tr><th className="lg-th--last">Claim</th><th className="lg-th--last">Kind</th><th className="lg-th--last">Lodged</th><th className="lg-th--last lg-text-right" >Lines</th><th className="lg-th--last lg-text-right" >Claimed</th><th className="lg-th--last lg-text-right" >Accepted</th><th className="lg-th--last lg-text-right" >Rejected</th><th className="lg-th--last lg-text-right" >Paid</th><th className="lg-th--last"></th></tr></thead>
        <tbody>
          {reg.claims.map((c: any) => <tr key={c.id}><td className="lg-td lg-fw-600" >{c.claimNumber}</td><td className="lg-td lg-capitalize" >{c.kind}</td><td className="lg-td">{c.lodgedAt ? fmtDate(c.lodgedAt) : 'Not lodged'}</td><td className="lg-td lg-text-right" >{c.lineCount}</td><td className="lg-td lg-text-right" >{fmtMoney(c.ratesTotal + c.eslTotal)}</td><td className="lg-td lg-text-right" >{c.accepted}</td><td className="lg-td lg-text-right" >{c.rejected}</td><td className="lg-td lg-text-right" >{fmtMoney(c.paid)}</td>
            <td className="lg-td lg-nowrap" >
              {canConfig && c.status === 'draft' && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.lodgeWaClaim(c.id), (x) => `Lodged. Send ${x.fileName} to the State.`); if (r) save(r.fileName, r.content); }}>Lodge</button>}
              {c.status !== 'draft' && <button type="button" className="lg-btn--ghost" onClick={async () => { try { const r = await api.waClaimFile(c.id); save(r.fileName, r.content); } catch (e: any) { setErr(e.message || String(e)); } }}>File</button>}
              {canConfig && c.status !== 'draft' && <label className="lg-btn--ghost lg-inline-block lg-ml-2 lg-pointer" >Response<input type="file" accept=".csv,text/csv" className="lg-wa-rebates__panel-input lg-wa-rebates__input-i2" onChange={async (e) => { const f = e.target.files?.[0]; e.currentTarget.value = ''; if (f) await act(async () => api.waClaimResponse(c.id, await fileText(f)), (x) => `${x.accepted} accepted, ${x.rejected} rejected.${x.problems.length ? ` Not matched: ${x.problems.slice(0, 3).join('; ')}` : ''}`); }} /></label>}
            </td></tr>)}
          {reg.claims.length === 0 && <tr><td className="lg-td" colSpan={9}>No claim has been made this year.</td></tr>}
        </tbody>
      </table>
      {reg.rejections.length > 0 && (
        <table className="lg-table lg-mt-3" >
          <caption className="lg-text-left lg-fs-md lg-fw-600 lg-wa-rebates__panel-caption-2">Rejected by the State, waiting to be put right</caption>
          <thead><tr><th className="lg-th--last">Claim and line</th><th className="lg-th--last">Assessment</th><th className="lg-th--last">Reason</th><th className="lg-th--last lg-text-right" >Amount</th><th className="lg-th--last"></th></tr></thead>
          <tbody>{reg.rejections.map((x: any) => <tr key={x.id}><td className="lg-td">{x.claimNumber}, line {x.lineNo}</td><td className="lg-td">{x.assessmentNumber}<div className="lg-fs-sm lg-text-muted">{x.holder} · {x.cardLabel}</div></td><td className="lg-td">{x.reasonCode ? `${x.reasonCode}: ` : ''}{x.reason}</td><td className="lg-td lg-text-right" >{fmtMoney(x.amount)}</td>
            <td className="lg-td lg-nowrap" >{canConfig && <><button type="button" className="lg-btn--ghost" onClick={() => setFix({ id: x.id, cardNumber: '', holder: x.holder || '' })}>Correct</button> <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.correctWaLine(x.id, { withdraw: true }), () => 'Withdrawn. The rebate is off the assessment, so the amount is back on the ratepayer’s account.')}>Withdraw</button></>}</td></tr>)}</tbody>
        </table>
      )}
      {defr && defr.rows.length > 0 && (
        <table className="lg-table lg-mt-3" >
          <caption className="lg-text-left lg-fs-md lg-fw-600 lg-wa-rebates__panel-caption">Deferred rates, {defr.yearCode}: {fmtMoney(defr.totals.closing)} deferred at year end; {fmtMoney(defr.reconciliation.claimedFromState)} of this year's {fmtMoney(defr.reconciliation.deferredThisYear)} claimed from the State</caption>
          <thead><tr><th className="lg-th--last">Assessment</th><th className="lg-th--last lg-text-right" >Opening</th><th className="lg-th--last lg-text-right" >Deferred</th><th className="lg-th--last lg-text-right" >Brought back</th><th className="lg-th--last lg-text-right" >Written off</th><th className="lg-th--last lg-text-right" >Closing</th></tr></thead>
          <tbody>{defr.rows.map((d: any) => <tr key={d.id}><td className="lg-td">{d.assessmentNumber}<div className="lg-fs-sm lg-text-muted">{d.address}</div></td><td className="lg-td lg-text-right" >{fmtMoney(d.opening)}</td><td className="lg-td lg-text-right" >{fmtMoney(d.deferred)}</td><td className="lg-td lg-text-right" >{fmtMoney(d.reinstated)}</td><td className="lg-td lg-text-right" >{fmtMoney(d.writtenOff)}</td><td className="lg-td lg-text-right" >{fmtMoney(d.closing)}</td></tr>)}</tbody>
        </table>
      )}
      {fix && canConfig && (
        <div className="lg-p-3 lg-mt-3 lg-flex lg-gap-3 lg-wrap lg-items-end lg-wa-rebates__panel-box-2">
          <label className="lg-label">Correct card number<input className="lg-input" value={fix.cardNumber} onChange={(e) => setFix({ ...fix, cardNumber: e.target.value })} /></label>
          <label className="lg-label">Name on the card<input className="lg-input" value={fix.holder} onChange={(e) => setFix({ ...fix, holder: e.target.value })} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.correctWaLine(fix.id, { cardNumber: fix.cardNumber || undefined, holder: fix.holder || undefined }), () => 'Corrected. It will go in the next resubmission.'); if (r) setFix(null); }}>Save the correction</button>
          <button type="button" className="lg-btn--ghost" onClick={() => setFix(null)}>Cancel</button>
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { api, fetchInfFile } from './api';
import { fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* =============================================================================
 * ENFORCEMENT STAGES AND INFRINGEMENT REPORTS (M17 WP13.02 to WP13.07)
 * ========================================================================== */
const today = () => new Date().toISOString().slice(0, 10);
const saveBlob = (b: Blob, name: string) => { const u = URL.createObjectURL(b); const a = document.createElement('a'); a.href = u; a.download = name; a.click(); URL.revokeObjectURL(u); };
const openHtml = (html: string) => { const u = URL.createObjectURL(new Blob([html], { type: 'text/html' })); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000); };
const STATUS: Record<string, string> = { served: 'Served', final_demand: 'Final demand', fer_registered: 'Registered with the Registry', referred: 'Referred' };
const NOTICE: Record<string, string> = { infringement_notice: 'Infringement notice', final_demand: 'Final demand', fer_lodgement: 'Referral for enforcement' };

export function InfringementStagesPanel({ canDecide, canConfig }: { canDecide: boolean; canConfig: boolean }) {
  const [st, setSt] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [asAt, setAsAt] = useState(today());
  const [plan, setPlan] = useState<any>(null);
  const [edit, setEdit] = useState<any>(null);
  const [kind, setKind] = useState('final_demand');
  const load = () => api.infStages().then(setSt).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const go = async (fn: () => Promise<any>, done?: (r: any) => void) => { setErr(null); setMsg(null); try { const r = await fn(); done?.(r); } catch (e: any) { setErr(e.message); } };
  if (!st) return <div>{err ? <div className="lg-err" role="alert">{err}</div> : 'Loading…'}</div>;
  const mine = st.stages.filter((s: any) => s.jurisdiction === st.jurisdiction);
  const jurs = [...new Set(st.stages.map((s: any) => s.jurisdiction))] as string[];
  const saveEdit = () => go(() => api.infSaveStage(edit), () => { setEdit(null); setMsg('Stage saved.'); load(); });
  const runMove = (dryRun: boolean) => go(() => api.infProgress({ asAt, dryRun }), (r) => { setPlan(r); if (!dryRun) setMsg(`${r.moved} notice${r.moved === 1 ? '' : 's'} moved on; ${r.notified} sent a notice.`); });
  const mailout = (printOnly: boolean) => {
    if (!plan?.moves?.length) { setErr('Show what would move first; the mail-out is for those notices.'); return; }
    go(() => api.infMailout({ kind, ids: plan.moves.map((m: any) => m.id), printOnly }), (r) => { setMsg(`${r.sent} sent; ${r.toPrint} to print.`); if (r.printHtml) openHtml(r.printHtml); });
  };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {msg && <div className="lg-mb-2 lg-infringement-stages__panel-panel" role="status">{msg}</div>}
      <section className="lg-infringement-stages__panel-box-section">
        <h3 className="lg-infringement-stages__panel-h3">The stages</h3>
        <div className="lg-text-muted lg-fs-md">An unpaid notice moves to the next stage once the days for it have run since the last one (or since the notice fell due). The stage's fee is added to what is owed and its notice is sent, or printed for anyone with no electronic address. The fees supplied are placeholders to confirm against the current regulations.</div>
        <div className="lg-flex lg-gap-3 lg-items-end lg-wrap lg-mt-3">
          <label className="lg-label">Jurisdiction<select className="lg-input" value={st.jurisdiction} onChange={(e) => canConfig ? go(() => api.infSaveStageSettings({ jurisdiction: e.target.value }), load) : setErr('Changing the jurisdiction needs the configuration permission.')}>{jurs.map((j) => <option key={j} value={j}>{j}</option>)}</select></label>
          <label className="lg-label lg-items-center lg-gap-2 lg-infringement-stages__label-i1"><input type="checkbox" checked={!!st.autoProgress} onChange={(e) => canConfig ? go(() => api.infSaveStageSettings({ autoProgress: e.target.checked }), load) : setErr('Changing this needs the configuration permission.')} /> Move notices on by themselves once a day</label>
        </div>
        <table className="lg-table lg-mt-3" ><thead><tr><th className="lg-th">#</th><th className="lg-th">Stage</th><th className="lg-th">Days after</th><th className="lg-th">Fee</th><th className="lg-th">Status</th><th className="lg-th">Notice</th><th className="lg-th">Note</th><th className="lg-th"></th></tr></thead>
          <tbody>{mine.map((s: any) => <tr key={s.id} className={`${(s.isActive) ? 'lg-infringement-stages__tr-i2--v1a' : 'lg-infringement-stages__tr-i2--v1b'}`}><td className="lg-td">{s.seq}</td><td className="lg-td">{s.name}</td><td className="lg-td">{s.daysAfter}</td><td className="lg-td">{fmtMoney(s.feeAmount)}</td><td className="lg-td">{STATUS[s.statusOnEntry] || s.statusOnEntry}</td><td className="lg-td">{NOTICE[s.noticeKind] || ''}</td><td className="lg-td lg-text-muted lg-fs-sm" >{s.note}</td>
            <td className="lg-td">{canConfig && <button type="button" className="lg-btn--ghost" onClick={() => setEdit({ ...s, feeAmount: Number(s.feeAmount) })}>Edit</button>}</td></tr>)}</tbody></table>
        {canConfig && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setEdit({ jurisdiction: st.jurisdiction, code: '', name: '', seq: mine.length + 1, daysAfter: 28, feeAmount: 0, statusOnEntry: 'final_demand', noticeKind: 'final_demand', isActive: true })}>Add a stage</button>}
        {edit && <div className="lg-infringement-stages__panel-box-box">
          <div className="lg-flex lg-gap-2 lg-wrap">
            <label className="lg-label">Code<input className="lg-input" value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} /></label>
            <label className="lg-label">Name<input className="lg-input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label className="lg-label">Order<input type="number" className="lg-input" value={edit.seq} onChange={(e) => setEdit({ ...edit, seq: e.target.value })} /></label>
            <label className="lg-label">Days after<input type="number" className="lg-input" value={edit.daysAfter} onChange={(e) => setEdit({ ...edit, daysAfter: e.target.value })} /></label>
            <label className="lg-label">Fee<input type="number" step="0.01" className="lg-input" value={edit.feeAmount} onChange={(e) => setEdit({ ...edit, feeAmount: e.target.value })} /></label>
            <label className="lg-label">Status<select className="lg-input" value={edit.statusOnEntry} onChange={(e) => setEdit({ ...edit, statusOnEntry: e.target.value })}>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label className="lg-label">Notice<select className="lg-input" value={edit.noticeKind || ''} onChange={(e) => setEdit({ ...edit, noticeKind: e.target.value || null })}><option value="">None</option>{Object.entries(NOTICE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label className="lg-label lg-items-center lg-gap-2 lg-infringement-stages__label-i1"><input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Active</label>
          </div>
          <label className="lg-label">Note<input className="lg-input" value={edit.note || ''} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></label>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={saveEdit}>Save stage</button><button type="button" className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button></div>
        </div>}
      </section>
      <section className="lg-infringement-stages__panel-box-section">
        <h3 className="lg-infringement-stages__panel-h3">Move notices on</h3>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">As at<DateInput type="date" className="lg-input" value={asAt} onChange={(e) => setAsAt(e.target.value)} /></label>
          <button type="button" className="lg-btn--ghost" onClick={() => runMove(true)}>Show what would move</button>
          {canDecide && <button type="button" className="lg-btn" onClick={() => runMove(false)}>Move them on</button>}
        </div>
        {plan && <table className="lg-table lg-mt-3" ><thead><tr><th className="lg-th">Notice</th><th className="lg-th">From</th><th className="lg-th">To</th><th className="lg-th">Fee added</th><th className="lg-th"></th></tr></thead>
          <tbody>{plan.moves.map((m: any) => <tr key={m.id}><td className="lg-td">{m.noticeNumber}</td><td className="lg-td">{m.from.replace(/_/g, ' ')}</td><td className="lg-td">{m.stage}</td><td className="lg-td">{fmtMoney(m.fee)}</td>
            <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={() => go(async () => openHtml(await (await fetchInfFile(`notice/${m.id}`, { kind: m.noticeKind || 'infringement_notice' })).text()))}>View notice</button></td></tr>)}
            {!plan.moves.length && <tr><td className="lg-td lg-text-muted" colSpan={5}>Nothing is due to move on {plan.asAt}.</td></tr>}</tbody></table>}
        {canDecide && plan?.moves?.length > 0 && <div className="lg-flex lg-gap-2 lg-items-end lg-mt-3 lg-wrap">
          <label className="lg-label">Notice to send<select className="lg-input" value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(NOTICE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <button type="button" className="lg-btn--ghost" onClick={() => mailout(false)}>Send, and print the rest</button>
          <button type="button" className="lg-btn--ghost" onClick={() => mailout(true)}>Print them all</button>
        </div>}
      </section>
      <section className="lg-infringement-stages__panel-box-section">
        <h3 className="lg-infringement-stages__panel-h3">Fines Enforcement Registry lodgement</h3>
        <div className="lg-text-muted lg-fs-md">The unpaid notices at the registration stage, with penalty, costs and balance. The column layout is a proposal to confirm with the Registry.</div>
        <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => go(async () => saveBlob(await fetchInfFile('lodgement.csv'), `fer-lodgement-${today()}.csv`))}>Download the lodgement file</button>
      </section>
    </div>
  );
}

export function InfringementReportsPanel() {
  const [kind, setKind] = useState('tb');
  const [asAt, setAsAt] = useState(today());
  const [from, setFrom] = useState(`${new Date().getFullYear()}-01-01`);
  const [to, setTo] = useState(today());
  const [withPerson, setWithPerson] = useState(false);
  const [rep, setRep] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const q = () => ({ from, to, ...(withPerson ? { includePerson: 'true' } : {}) });
  const run = async () => { setErr(null); try { setRep(kind === 'tb' ? await api.infTrialBalance({ asAt }) : await api.infListing(q())); } catch (e: any) { setErr(e.message); setRep(null); } };
  useEffect(() => { run(); }, [kind]);
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Report<select className="lg-input" value={kind} onChange={(e) => { setKind(e.target.value); setRep(null); }}><option value="tb">Trial balance by notice and type</option><option value="list">Infringement listing</option></select></label>
        {kind === 'tb' ? <label className="lg-label">As at<DateInput type="date" className="lg-input" value={asAt} onChange={(e) => setAsAt(e.target.value)} /></label> : <>
          <label className="lg-label">Issued from<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="lg-label">To<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="lg-label lg-items-center lg-gap-2 lg-infringement-stages__label-i1"><input type="checkbox" checked={withPerson} onChange={(e) => setWithPerson(e.target.checked)} /> Include the offender's name and address</label></>}
        <button type="button" className="lg-btn" onClick={run}>Run</button>
        {kind === 'list' && <button type="button" className="lg-btn--ghost" onClick={() => fetchInfFile('reports/listing.csv', q()).then((b) => saveBlob(b, `infringement-listing-${today()}.csv`)).catch((e: any) => setErr(e.message))}>Export CSV</button>}
      </div>
      {rep && kind === 'tb' && <>
        <section className="lg-infringement-stages__panel-box-section"><h3 className="lg-infringement-stages__panel-h3">By offence</h3>
          <table className="lg-table"><thead><tr><th className="lg-th">Offence</th><th className="lg-th">Notices</th><th className="lg-th">Penalty</th><th className="lg-th">Additional fees</th><th className="lg-th">Balance payable</th></tr></thead>
            <tbody>{rep.byType.map((t: any) => <tr key={t.offenceCode}><td className="lg-td">{t.offenceCode} {t.offence}</td><td className="lg-td">{t.notices}</td><td className="lg-td">{fmtMoney(t.amount)}</td><td className="lg-td">{fmtMoney(t.additionalFees)}</td><td className="lg-td">{fmtMoney(t.balance)}</td></tr>)}
              <tr className="lg-fw-700"><td className="lg-td">Total</td><td className="lg-td">{rep.totals.notices}</td><td className="lg-td">{fmtMoney(rep.totals.amount)}</td><td className="lg-td">{fmtMoney(rep.totals.additionalFees)}</td><td className="lg-td">{fmtMoney(rep.totals.balance)}</td></tr></tbody></table></section>
        <section className="lg-infringement-stages__panel-box-section"><h3 className="lg-infringement-stages__panel-h3">By notice</h3>
          <table className="lg-table"><thead><tr><th className="lg-th">Notice</th><th className="lg-th">Offence</th><th className="lg-th">Issued</th><th className="lg-th">Status</th><th className="lg-th">Penalty</th><th className="lg-th">Fees</th><th className="lg-th">Balance</th></tr></thead>
            <tbody>{rep.rows.map((r: any) => <tr key={r.id}><td className="lg-td">{r.noticeNumber}</td><td className="lg-td">{r.offenceCode}</td><td className="lg-td">{r.issued}</td><td className="lg-td">{STATUS[r.status] || r.status}</td><td className="lg-td">{fmtMoney(r.amount)}</td><td className="lg-td">{fmtMoney(r.additionalFees)}</td><td className="lg-td">{fmtMoney(r.balance)}</td></tr>)}</tbody></table></section></>}
      {rep && kind === 'list' && <section className="lg-infringement-stages__panel-box-section">
        <table className="lg-table"><thead><tr><th className="lg-th">Notice</th><th className="lg-th">Offence</th><th className="lg-th">Issued</th><th className="lg-th">Status</th><th className="lg-th">Penalty</th><th className="lg-th">Fees</th><th className="lg-th">Balance</th>{rep.includePerson && <><th className="lg-th">Name</th><th className="lg-th">Address</th><th className="lg-th">Vehicle</th></>}</tr></thead>
          <tbody>{rep.rows.map((r: any) => <tr key={r.noticeNumber}><td className="lg-td">{r.noticeNumber}</td><td className="lg-td">{r.offenceCode} {r.offence}</td><td className="lg-td">{r.issued}</td><td className="lg-td">{STATUS[r.status] || r.status}</td><td className="lg-td">{fmtMoney(r.amount)}</td><td className="lg-td">{fmtMoney(r.additionalFees)}</td><td className="lg-td">{fmtMoney(r.balance)}</td>
            {rep.includePerson && <><td className="lg-td">{r.personName}</td><td className="lg-td">{r.personAddress}</td><td className="lg-td">{r.vehicle}</td></>}</tr>)}
            <tr className="lg-fw-700"><td className="lg-td">Total</td><td className="lg-td">{rep.totals.notices} notices</td><td className="lg-td"></td><td className="lg-td"></td><td className="lg-td">{fmtMoney(rep.totals.amount)}</td><td className="lg-td">{fmtMoney(rep.totals.additionalFees)}</td><td className="lg-td">{fmtMoney(rep.totals.balance)}</td>{rep.includePerson && <td className="lg-td" colSpan={3}></td>}</tr></tbody></table></section>}
    </div>
  );
}

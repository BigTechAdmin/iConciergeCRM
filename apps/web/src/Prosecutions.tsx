import { useEffect, useState } from 'react';
import { api, fetchProsecutionDoc } from './api';
import { fmtMoney } from './ui';
import './styles/screens/batch1.css';

/* =============================================================================
 * ADJUSTMENTS ON APPROVAL, AND PROSECUTIONS (WP13.10 to WP13.12)
 * ========================================================================== */
const KIND: Record<string, string> = { withdraw: 'Withdraw', write_off: 'Write off', reduce: 'Reduce' };
const openHtml = (html: string) => { const u = URL.createObjectURL(new Blob([html], { type: 'text/html' })); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000); };

export function AdjustmentsAndProsecutions({ canEdit, canDecide }: { canEdit: boolean; canDecide: boolean }) {
  const [adj, setAdj] = useState<any[]>([]); const [pros, setPros] = useState<any[]>([]); const [sel, setSel] = useState<any>(null);
  const [req, setReq] = useState<any>({ notice: '', kind: 'reduce', amount: '', reason: '' }); const [notes, setNotes] = useState<Record<string, string>>({});
  const [np, setNp] = useState<any>(null); const [out, setOut] = useState<any>({ outcome: '', fineAmount: '', costsAmount: '' });
  const [err, setErr] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const load = () => { api.infxGet('adjustments', { status: 'pending' }).then(setAdj).catch((e: any) => setErr(e.message)); api.infxGet('prosecutions').then(setPros).catch((e: any) => setErr(e.message)); };
  useEffect(() => { load(); }, []);
  const run = async (fn: () => Promise<any>, ok: (r: any) => string) => { setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); load(); return r; } catch (e: any) { setErr(e.message); } };
  const findNotice = async (num: string) => { const list: any = await api.infList({ q: num.trim() }); const n = ((list as any).rows || list || []).find((x: any) => String(x.noticeNumber).toLowerCase() === num.trim().toLowerCase()); if (!n) throw new Error(`No notice numbered ${num}.`); return n; };
  const open = async (id: string) => { try { setSel(await api.infxGet(`prosecutions/${id}`)); } catch (e: any) { setErr(e.message); } };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {msg && <div className="lg-text-success lg-mb-2">{msg}</div>}
      <section className="lg-p-4 lg-mt-4 lg-prosecutions__section-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-prosecutions__heading-spaced">Withdrawals, write-offs and reductions waiting for a decision</h3>
        <div className="lg-text-muted lg-fs-md">An officer asks, with a reason; somebody else with the authority to decide approves or declines. Nothing changes until they do.</div>
        <table className="lg-table"><thead><tr>{['Notice', 'Asked for', 'Reason', 'By', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{adj.map((a) => <tr key={a.id}><td className="lg-td">{a.noticeNumber}</td><td className="lg-td">{KIND[a.kind]}{a.amount ? ` ${fmtMoney(a.amount)}` : ''}</td><td className="lg-td">{a.reason}</td><td className="lg-td">{a.requestedBy}</td>
            <td className="lg-td">{canDecide && <span className="lg-flex lg-gap-1 lg-items-center">
              <input className="lg-input lg-prosecutions__input-w180" placeholder="Note (needed to decline)" aria-label={`Decision note for ${a.noticeNumber}`} value={notes[a.id] || ''} onChange={(e) => setNotes({ ...notes, [a.id]: e.target.value })} />
              <button type="button" className="lg-btn" onClick={() => run(() => api.infxPost(`adjustments/${a.id}/decision`, { decision: 'approve', note: notes[a.id] }), () => 'Approved.')}>Approve</button>
              <button type="button" className="lg-btn--ghost" onClick={() => run(() => api.infxPost(`adjustments/${a.id}/decision`, { decision: 'decline', note: notes[a.id] }), () => 'Declined.')}>Decline</button></span>}</td></tr>)}
            {!adj.length && <tr><td className="lg-td lg-text-muted" colSpan={5}>Nothing waiting.</td></tr>}</tbody></table>
        {canEdit && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Notice number<input className="lg-input" value={req.notice} onChange={(e) => setReq({ ...req, notice: e.target.value })} /></label>
          <label className="lg-label">Ask to<select className="lg-input" value={req.kind} onChange={(e) => setReq({ ...req, kind: e.target.value })}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          {req.kind === 'reduce' && <label className="lg-label">By<input type="number" className="lg-input lg-prosecutions__input-w100" value={req.amount} onChange={(e) => setReq({ ...req, amount: e.target.value })} /></label>}
          <label className="lg-label">Reason<input className="lg-input lg-prosecutions__input-i1" value={req.reason} onChange={(e) => setReq({ ...req, reason: e.target.value })} /></label>
          <button type="button" className="lg-btn" onClick={() => run(async () => { const n = await findNotice(req.notice); return api.infxPost(`${n.id}/adjustments`, { kind: req.kind, amount: req.amount ? Number(req.amount) : undefined, reason: req.reason }); }, () => { setReq({ notice: '', kind: 'reduce', amount: '', reason: '' }); return 'Sent for a decision.'; })}>Ask</button>
        </div>}
      </section>
      <section className="lg-p-4 lg-mt-4 lg-prosecutions__section-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-prosecutions__heading-spaced">Prosecutions</h3>
        <table className="lg-table"><thead><tr>{['Matter', 'Defendant', 'Charge', 'Court', 'Status', 'Fine and costs'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{pros.map((p) => <tr key={p.id} className="lg-pointer" onClick={() => open(p.id)}><td className="lg-td">{p.matterNumber}{p.noticeNumber ? ` (${p.noticeNumber})` : ''}</td><td className="lg-td">{p.defendantName}</td><td className="lg-td">{p.chargeText}</td><td className="lg-td">{p.court || ''}{p.hearingAt ? `, ${new Date(p.hearingAt).toLocaleDateString('en-AU')}` : ''}</td><td className="lg-td">{p.status}</td><td className="lg-td">{p.fineAmount || p.costsAmount ? fmtMoney(Number(p.fineAmount || 0) + Number(p.costsAmount || 0)) : ''}</td></tr>)}
            {!pros.length && <tr><td className="lg-td lg-text-muted" colSpan={6}>No prosecutions.</td></tr>}</tbody></table>
        {canEdit && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setNp({ notice: '', court: '', hearingAt: '', facts: '' })}>Open a prosecution</button>}
        {np && <div className="lg-p-4 lg-mt-4 lg-prosecutions__box-bg-grey-25-bordered">
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
            <label className="lg-label">From penalty notice<input className="lg-input" value={np.notice} onChange={(e) => setNp({ ...np, notice: e.target.value })} /></label>
            <label className="lg-label">Court<input className="lg-input" value={np.court} onChange={(e) => setNp({ ...np, court: e.target.value })} /></label>
            <label className="lg-label">First appearance<input type="datetime-local" className="lg-input" value={np.hearingAt} onChange={(e) => setNp({ ...np, hearingAt: e.target.value })} /></label>
          </div>
          <label className="lg-label">Further facts for the statement (one per line)<textarea className="lg-input lg-prosecutions__textarea-min-h70" value={np.facts} onChange={(e) => setNp({ ...np, facts: e.target.value })} /></label>
          <div className="lg-flex lg-gap-2 lg-mt-2">
            <button type="button" className="lg-btn" onClick={() => run(async () => { const n = await findNotice(np.notice); return api.infxPost('prosecutions', { infringementId: n.id, court: np.court, hearingAt: np.hearingAt ? new Date(np.hearingAt).toISOString() : undefined, facts: np.facts }); }, (r) => { setNp(null); return `Matter ${r.matterNumber} opened.`; })}>Open</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setNp(null)}>Cancel</button></div></div>}
        {sel && <div className="lg-p-4 lg-mt-4 lg-prosecutions__box-bg-grey-25-bordered">
          <h3 className="lg-fs-lg lg-text-brand lg-prosecutions__heading-spaced">{sel.matterNumber}: {sel.defendantName}</h3>
          <div className="lg-fs-md">{sel.chargeText}. {sel.court || 'Court not set'}{sel.hearingAt ? `, ${new Date(sel.hearingAt).toLocaleString('en-AU')}` : ''}. {sel.status}{sel.outcome ? `: ${sel.outcome}` : ''}.</div>
          <div className="lg-flex lg-gap-2 lg-mt-2">
            <button type="button" className="lg-btn--ghost" onClick={() => fetchProsecutionDoc(sel.id, 'court-attendance-notice').then(openHtml).catch((e: any) => setErr(e.message))}>Court attendance notice</button>
            <button type="button" className="lg-btn--ghost" onClick={() => fetchProsecutionDoc(sel.id, 'statement-of-facts').then(openHtml).catch((e: any) => setErr(e.message))}>Statement of material facts</button>
          </div>
          {canDecide && sel.status !== 'finalised' && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
            <label className="lg-label">Court's decision<input className="lg-input" value={out.outcome} onChange={(e) => setOut({ ...out, outcome: e.target.value })} /></label>
            <label className="lg-label">Fine<input type="number" className="lg-input lg-prosecutions__input-w110" value={out.fineAmount} onChange={(e) => setOut({ ...out, fineAmount: e.target.value })} /></label>
            <label className="lg-label">Costs<input type="number" className="lg-input lg-prosecutions__input-w110" value={out.costsAmount} onChange={(e) => setOut({ ...out, costsAmount: e.target.value })} /></label>
            <button type="button" className="lg-btn" onClick={() => run(() => api.infxPost(`prosecutions/${sel.id}/outcome`, { outcome: out.outcome, fineAmount: Number(out.fineAmount || 0), costsAmount: Number(out.costsAmount || 0) }), (r) => r.invoiceId ? `Recorded. An invoice for ${fmtMoney(r.owed)} has been raised to the defendant.` : 'Recorded.').then(() => open(sel.id))}>Record the decision</button>
          </div>}
          <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setSel(null)}>Close</button>
        </div>}
      </section>
    </div>
  );
}

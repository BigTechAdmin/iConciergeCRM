import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtDateTime, fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* =============================================================================
 * LOCAL GOVERNMENT ELECTIONS (M06 WP01.31)
 *
 * Elections and wards, elector eligibility claims for the owners and
 * occupiers roll, the roll as at the day it closes (and its file for the
 * Electoral Commission), and candidate nominations with the outcome by ward.
 * ========================================================================== */
const BASIS: Record<string, string> = { owner: 'Owner', occupier: 'Occupier', body_corporate_nominee: 'Body corporate nominee' };
const blankClaim = { propertyNumber: '', basis: 'owner', claimantName: '', postalAddress: '', bodyCorporateName: '', leaseEnds: '' };

export function ElectionsPanel({ canEdit }: { canEdit: boolean }) {
  const [elections, setElections] = useState<any[]>([]);
  const [sel, setSel] = useState('');
  const [newE, setNewE] = useState<any>(null);
  const [claims, setClaims] = useState<any[]>([]);
  const [claim, setClaim] = useState<any>({ ...blankClaim });
  const [why, setWhy] = useState<Record<string, string>>({});
  const [roll, setRoll] = useState<any>(null);
  const [noms, setNoms] = useState<any[]>([]);
  const [sum, setSum] = useState<any>(null);
  const [nom, setNom] = useState<any>({ wardId: '', candidateName: '', depositPaid: '', depositReceipt: '', eligibilityConfirmed: false });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loadAll = async () => { try { const e = await api.elections(); setElections(e); if (!sel && e[0]) setSel(e[0].id); setClaims(await api.electorClaims()); } catch (x: any) { setErr(x.message || String(x)); } };
  const loadElection = async (id: string) => { if (!id) return; try { setNoms(await api.nominations(id)); setSum(await api.nominationsSummary(id)); setRoll(null); } catch (x: any) { setErr(x.message || String(x)); } };
  useEffect(() => { loadAll(); }, []);
  useEffect(() => { loadElection(sel); }, [sel]);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); await loadAll(); await loadElection(sel); return r; } catch (x: any) { setErr(x.message || String(x)); return null; } finally { setBusy(false); } };
  const e = elections.find((x) => x.id === sel);
  return (
    <div>
      <h3 className="lg-fs-lg lg-text-brand lg-elections__margin-0-0-sp-1">Elections</h3>
      <div className="lg-hint lg-mb-3" >The owners and occupiers roll is produced from accepted eligibility claims as at the day the roll closes, and handed to the Electoral Commission as a file. Nothing is sent from here.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-items-end lg-wrap">
        <label className="lg-label">Election<select className="lg-input" value={sel} onChange={(x) => setSel(x.target.value)}>{elections.map((x) => <option key={x.id} value={x.id}>{x.name}, {fmtDate(x.electionDay)}</option>)}{elections.length === 0 && <option value="">No elections yet</option>}</select></label>
        {canEdit && !newE && <button type="button" className="lg-btn--ghost" onClick={() => setNewE({ name: '', electionDay: '', rollCloseDate: '', nominationsOpen: '', nominationsClose: '', depositAmount: '', wards: 'Whole district:1' })}>Set up an election</button>}
      </div>
      {newE && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Name<input className="lg-input" value={newE.name} onChange={(x) => setNewE({ ...newE, name: x.target.value })} /></label>
          <label className="lg-label">Election day<DateInput type="date" className="lg-input" value={newE.electionDay} onChange={(x) => setNewE({ ...newE, electionDay: x.target.value })} /></label>
          <label className="lg-label">Roll closes<DateInput type="date" className="lg-input" value={newE.rollCloseDate} onChange={(x) => setNewE({ ...newE, rollCloseDate: x.target.value })} /></label>
          <label className="lg-label">Nominations open<input type="datetime-local" className="lg-input" value={newE.nominationsOpen} onChange={(x) => setNewE({ ...newE, nominationsOpen: x.target.value })} /></label>
          <label className="lg-label">Nominations close<input type="datetime-local" className="lg-input" value={newE.nominationsClose} onChange={(x) => setNewE({ ...newE, nominationsClose: x.target.value })} /></label>
          <label className="lg-label">Deposit ($)<input className="lg-input" inputMode="decimal" value={newE.depositAmount} onChange={(x) => setNewE({ ...newE, depositAmount: x.target.value })} /></label>
          <label className="lg-label">Wards (name:vacancies, comma separated)<input className="lg-input" value={newE.wards} onChange={(x) => setNewE({ ...newE, wards: x.target.value })} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const wards = String(newE.wards).split(',').map((w) => { const [n, v] = w.split(':'); return { name: (n || '').trim(), vacancies: Number(v || 1) }; }).filter((w) => w.name); const r = await act(() => api.saveElection({ ...newE, nominationsOpen: new Date(newE.nominationsOpen).toISOString(), nominationsClose: new Date(newE.nominationsClose).toISOString(), wards }), () => 'Election saved.'); if (r) { setNewE(null); setSel(r.id); } }}>Save</button>
          <button type="button" className="lg-btn--ghost" onClick={() => setNewE(null)}>Cancel</button>
        </div>
      )}
      {e && <div className="lg-hint lg-mt-2" >Roll closes {fmtDate(e.rollCloseDate)}. Nominations {fmtDateTime(e.nominationsOpen)} to {fmtDateTime(e.nominationsClose)}. Deposit {fmtMoney(e.depositAmount)}. Wards: {e.wards.map((w: any) => `${w.name} (${w.vacancies})`).join(', ')}.</div>}

      <h4 className="lg-fs-base lg-elections__margin-sp-5-0-sp-2">Eligibility claims</h4>
      {canEdit && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
          <label className="lg-label">Property number<input className="lg-input" value={claim.propertyNumber} onChange={(x) => setClaim({ ...claim, propertyNumber: x.target.value })} /></label>
          <label className="lg-label">Basis<select className="lg-input" value={claim.basis} onChange={(x) => setClaim({ ...claim, basis: x.target.value })}>{Object.entries(BASIS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="lg-label">Claimant<input className="lg-input" value={claim.claimantName} onChange={(x) => setClaim({ ...claim, claimantName: x.target.value })} /></label>
          <label className="lg-label">Postal address<input className="lg-input" value={claim.postalAddress} onChange={(x) => setClaim({ ...claim, postalAddress: x.target.value })} /></label>
          {claim.basis === 'body_corporate_nominee' && <label className="lg-label">Body corporate<input className="lg-input" value={claim.bodyCorporateName} onChange={(x) => setClaim({ ...claim, bodyCorporateName: x.target.value })} /></label>}
          {claim.basis === 'occupier' && <label className="lg-label">Lease ends<DateInput type="date" className="lg-input" value={claim.leaseEnds} onChange={(x) => setClaim({ ...claim, leaseEnds: x.target.value })} /></label>}
          <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.receiveElectorClaim(claim), (x) => `Claim ${x.claimNumber} received.`); if (r) setClaim({ ...blankClaim }); }}>Receive claim</button>
        </div>
      )}
      <table className="lg-table lg-mt-2" >
        <thead><tr><th className="lg-th--last">Claim</th><th className="lg-th--last">Claimant</th><th className="lg-th--last">Basis</th><th className="lg-th--last">Property</th><th className="lg-th--last">Status</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
        <tbody>{claims.map((c) => <tr key={c.id}><td className="lg-td">{c.claimNumber}<div className="lg-hint">{fmtDate(c.receivedOn)}</div></td><td className="lg-td">{c.claimantName}{c.bodyCorporateName ? ` for ${c.bodyCorporateName}` : ''}</td><td className="lg-td">{BASIS[c.basis]}</td><td className="lg-td">{c.address}</td><td className="lg-td">{c.status}{c.decisionReason ? `: ${c.decisionReason}` : ''}{c.ceasedReason ? `: ${c.ceasedReason}` : ''}</td>
          {canEdit && <td className="lg-td lg-nowrap" >{['received', 'accepted'].includes(c.status) && <><input className="lg-input lg-elections__width-140px" aria-label={`Reason for claim ${c.claimNumber}`} placeholder="Reason" value={why[c.id] || ''} onChange={(x) => setWhy({ ...why, [c.id]: x.target.value })} /> {c.status === 'received' ? <><button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.decideElectorClaim(c.id, { decision: 'accepted', reason: why[c.id] }), () => 'Accepted.')}>Accept</button> <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.decideElectorClaim(c.id, { decision: 'rejected', reason: why[c.id] }), () => 'Rejected.')}>Reject</button></> : <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.decideElectorClaim(c.id, { decision: 'ceased', reason: why[c.id] }), () => 'Ceased.')}>Cease</button>}</>}</td>}</tr>)}
          {claims.length === 0 && <tr><td className="lg-td" colSpan={canEdit ? 6 : 5}>No eligibility claims.</td></tr>}</tbody>
      </table>

      {e && <>
        <h4 className="lg-fs-base lg-elections__margin-sp-5-0-sp-2">Owners and occupiers roll</h4>
        <div className="lg-flex lg-gap-2">
          <button type="button" className="lg-btn" onClick={async () => { try { setRoll(await api.electionRoll(e.id)); } catch (x: any) { setErr(x.message || String(x)); } }}>Produce the roll</button>
          <button type="button" className="lg-btn--ghost" onClick={() => window.open(api.electionRollCsvUrl(e.id), '_blank')}>File for the Electoral Commission</button>
        </div>
        {roll && (
          <div className="lg-mt-2">
            <div className="lg-hint">{roll.entries.length} on the roll as at {fmtDate(roll.rollCloses)}; {roll.excluded.length} left off.</div>
            <table className="lg-table"><thead><tr><th className="lg-th--last">Elector</th><th className="lg-th--last">Basis</th><th className="lg-th--last">Property</th></tr></thead>
              <tbody>{roll.entries.map((x: any) => <tr key={x.claimNumber}><td className="lg-td">{x.claimantName}</td><td className="lg-td">{x.basis}{x.bodyCorporateName ? `, ${x.bodyCorporateName}` : ''}</td><td className="lg-td">{x.address}</td></tr>)}</tbody></table>
            {roll.excluded.length > 0 && <div className="lg-hint lg-mt-1" >Left off: {roll.excluded.map((x: any) => `${x.claimantName} (${x.reason})`).join('; ')}.</div>}
          </div>
        )}

        <h4 className="lg-fs-base lg-elections__margin-sp-5-0-sp-2">Candidate nominations</h4>
        {canEdit && (
          <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
            <label className="lg-label">Ward<select className="lg-input" value={nom.wardId} onChange={(x) => setNom({ ...nom, wardId: x.target.value })}><option value="">Choose…</option>{e.wards.map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
            <label className="lg-label">Candidate<input className="lg-input" value={nom.candidateName} onChange={(x) => setNom({ ...nom, candidateName: x.target.value })} /></label>
            <label className="lg-label">Deposit paid ($)<input className="lg-input" inputMode="decimal" value={nom.depositPaid} onChange={(x) => setNom({ ...nom, depositPaid: x.target.value })} /></label>
            <label className="lg-label">Receipt<input className="lg-input" value={nom.depositReceipt} onChange={(x) => setNom({ ...nom, depositReceipt: x.target.value })} /></label>
            <label className="lg-label lg-items-center lg-gap-2 lg-elections__label-i1"><input type="checkbox" checked={nom.eligibilityConfirmed} onChange={(x) => setNom({ ...nom, eligibilityConfirmed: x.target.checked })} />Eligibility checked</label>
            <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.receiveNomination({ ...nom, electionId: e.id }), () => 'Nomination received.'); if (r) setNom({ wardId: '', candidateName: '', depositPaid: '', depositReceipt: '', eligibilityConfirmed: false }); }}>Receive nomination</button>
          </div>
        )}
        <table className="lg-table lg-mt-2" >
          <thead><tr><th className="lg-th--last">Ward</th><th className="lg-th--last">Candidate</th><th className="lg-th--last">Received</th><th className="lg-th--last lg-text-right" >Deposit</th><th className="lg-th--last">Status</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
          <tbody>{noms.map((n) => <tr key={n.id}><td className="lg-td">{n.ward}</td><td className="lg-td">{n.candidateName}</td><td className="lg-td">{fmtDateTime(n.receivedAt)}</td><td className="lg-td lg-text-right" >{fmtMoney(n.depositPaid)}</td><td className="lg-td">{n.status}{n.decisionReason ? `: ${n.decisionReason}` : ''}</td>
            {canEdit && <td className="lg-td lg-nowrap" >{['received', 'accepted'].includes(n.status) && <><input className="lg-input lg-elections__width-140px" aria-label={`Reason for the nomination of ${n.candidateName}`} placeholder="Reason" value={why[n.id] || ''} onChange={(x) => setWhy({ ...why, [n.id]: x.target.value })} /> {n.status === 'received' && <><button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.decideNomination(n.id, { decision: 'accepted' }), () => 'Accepted.')}>Accept</button> <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.decideNomination(n.id, { decision: 'rejected', reason: why[n.id] }), () => 'Rejected.')}>Reject</button></>} <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.decideNomination(n.id, { decision: 'withdrawn', reason: why[n.id] }), () => 'Withdrawn.')}>Withdrawn</button></>}</td>}</tr>)}
            {noms.length === 0 && <tr><td className="lg-td" colSpan={canEdit ? 6 : 5}>No nominations.</td></tr>}</tbody>
        </table>
        {sum && <div className="lg-mt-2">{sum.wards.map((w: any) => <div key={w.ward} className="lg-fs-md"><b>{w.ward}</b> ({w.vacancies} {w.vacancies === 1 ? 'vacancy' : 'vacancies'}): {w.outcome}{w.candidates.length ? `. ${w.candidates.join(', ')}` : ''}</div>)}</div>}
      </>}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { api, trustApi } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { fmtDate, fmtMoney, useFlash, StatusChip } from './ui';

/* =============================================================================
 * REVIEWS OF DETERMINATION and BOND REFUND CLAIMS, STAFF SCREENS (build 21a).
 *
 *   Reviews of Determination   (Permits & Approvals) requests to look at a
 *                              refusal or conditions again, decided by an
 *                              officer other than the original decider; the
 *                              review period and fee are set here
 *   Bond Refund Claims         (Financials, Accounts Receivable) residents'
 *                              claims for bonds held on the Trust Register: book
 *                              an inspection, raise the refund through the Trust
 *                              Register's refund flow, or decline with reasons
 * ===========================================================================*/
const RSTAT: Record<string, [string, string]> = { lodged: ['Waiting for a decision', 'var(--lg-warning)'], upheld: ['Upheld', 'var(--lg-grey-550)'], varied: ['Varied', 'var(--lg-success)'], overturned: ['Overturned', 'var(--lg-success)'], withdrawn: ['Withdrawn', 'var(--lg-grey-550)'] };
const CSTAT: Record<string, [string, string]> = { lodged: ['New', 'var(--lg-warning)'], inspecting: ['Inspection booked', 'var(--lg-warning)'], refund_raised: ['Refund raised', 'var(--lg-success)'], declined: ['Declined', 'var(--lg-red-550)'], withdrawn: ['Withdrawn', 'var(--lg-grey-550)'] };

export function PermitReviewsList({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<any>(null);
  const load = () => api.prList().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'reviewNumber', label: 'Reference' }, { key: 'permitNumber', label: 'Approval' }, { key: 'permitType', label: 'Type' }, { key: 'requestedBy', label: 'Asked for by' },
    { key: 'about', label: 'About', render: (r) => (r.about === 'refusal' ? 'The refusal' : 'Conditions'), value: (r) => r.about },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(RSTAT[r.status] || [r.status])[0]} color={(RSTAT[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    <ReviewRules canConfig={canConfig} />
    <DataGrid gridId="permit-reviews" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No reviews have been asked for.</div>} />
    {open && <ReviewDrawer review={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function ReviewDrawer({ review, canEdit, onClose }: { review: any; canEdit: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [outcome, setOutcome] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [deciding, setDeciding] = useState(false);
  const choices = review.about === 'refusal' ? [['upheld', 'Upheld: the refusal stands'], ['overturned', 'Overturned: assess the application again']] : [['upheld', 'Upheld: the conditions stand'], ['varied', 'Varied: the conditions are changed']];
  async function decide() { setBusy(true); try { await api.prDecide(review.id, { outcome, note }); onClose(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  return (
    <Drawer title={`Review ${review.reviewNumber} · ${review.permitNumber}`} width={680} onClose={onClose}
      footer={!deciding ? <><button className="lg-btn--ghost" onClick={onClose}>Close</button>{canEdit && review.status === 'lodged' && <button className="lg-btn" onClick={() => setDeciding(true)}>Decide…</button>}</>
        : <><button className="lg-btn--ghost" onClick={() => setDeciding(false)}>Back</button>{form.whyDisabled}<button {...form.saveButton(decide, { busy })} className="lg-btn">Record the decision</button></>}>
      {form.banner}
      <table className="lg-table lg-table--plain lg-mb-3"><tbody>
        <tr><th>Approval</th><td>{review.permitNumber}, {review.permitType}</td></tr><tr><th>Asked for by</th><td>{review.requestedBy}{review.lodgedInApp ? ' (in the resident app)' : ''}</td></tr>
        <tr><th>About</th><td>{review.about === 'refusal' ? 'The refusal' : 'The conditions'}</td></tr>{review.refusedReason && <tr><th>Reason refused</th><td>{review.refusedReason}</td></tr>}
        <tr><th>Grounds</th><td>{review.grounds}</td></tr>{review.invoiceNumber && <tr><th>Review fee</th><td>Invoice {review.invoiceNumber}</td></tr>}
        <tr><th>Status</th><td>{(RSTAT[review.status] || [review.status])[0]}{review.decisionNote ? `: ${review.decisionNote}` : ''}</td></tr>
      </tbody></table>
      {deciding && <><p className="lg-text-muted">A review is decided by an officer other than the one who made the original decision. Vary conditions on the approval itself, then record here what changed.</p>
        <label className="lg-label" htmlFor={form.id('o')}>Outcome<RequiredMark /></label><select {...form.require('o', 'Outcome', outcome)} className="lg-input" value={outcome} onChange={(e) => setOutcome(e.target.value)}><option value="">Choose…</option>{choices.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <label className="lg-label" htmlFor={form.id('n')}>Reasons (the applicant is told)<RequiredMark /></label><textarea {...form.require('n', 'Reasons', note)} className="lg-input" rows={5} value={note} onChange={(e) => setNote(e.target.value)} /></>}
    </Drawer>
  );
}

function ReviewRules({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [draft, setDraft] = useState<Record<string, string>>({}); const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.prRules().then(setRows).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, msg: string, k: string) => { try { await fn(); setFlash(msg); setDraft((d) => { const n = { ...d }; delete n[k]; return n; }); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  return (<div className="lg-mb-4">
    {flashRegion}{err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <table className="lg-table lg-table--plain"><thead><tr><th>Review rule</th><th>Amount</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{rows.map((r) => (<tr key={r.code}><td>{r.label}</td>
        <td>{canConfig ? <input type="number" min={0} className="lg-input lg-m-0" aria-label={r.label} value={draft[r.code] ?? (r.amount ?? '')} onChange={(e) => setDraft((d) => ({ ...d, [r.code]: e.target.value }))} /> : (r.amount == null ? 'Not set' : r.amount)}</td>
        <td>{r.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[r.code] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => act(() => api.prSaveRule(r.code, { amount: draft[r.code] }), 'Saved. Confirm it before it is used.', r.code)}>Save</button>}{!r.confirmed && r.amount != null && draft[r.code] == null && <button className="lg-btn lg-btn--sm" onClick={() => act(() => api.prConfirmRule(r.code), 'Confirmed.', r.code)}>Confirm</button>}</span>}</td></tr>))}</tbody></table>
  </div>);
}

export function BondClaims({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<any>(null);
  const load = () => api.bcList().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'claimNumber', label: 'Reference' }, { key: 'holdingReference', label: 'Holding' }, { key: 'holder', label: 'Holder' }, { key: 'holdingDescription', label: 'For' },
    { key: 'balance', label: 'Held', align: 'right', render: (r) => fmtMoney(r.balance) }, { key: 'worksCompletedOn', label: 'Works finished', render: (r) => fmtDate(r.worksCompletedOn) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(CSTAT[r.status] || [r.status])[0]} color={(CSTAT[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">Claims residents make in the app for bonds the council holds for them. A refund is raised through the Trust Register: pay it to a creditor whose bank details the council confirms by calling the resident back, and a second person approves it there.</p>
    <DataGrid gridId="bond-claims" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No bond claims.</div>} />
    {open && <ClaimDrawer claim={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function ClaimDrawer({ claim, canEdit, onClose }: { claim: any; canEdit: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [act, setAct] = useState(''); const [f, setF] = useState<Record<string, string>>({}); const [creditors, setCreditors] = useState<any[]>([]); const [busy, setBusy] = useState(false);
  useEffect(() => { if (act === 'refund') trustApi.refundDefaults(claim.holdingId).then((d: any) => setCreditors(d.creditors || [])).catch(() => setCreditors([])); }, [act, claim.holdingId]);
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const run = async (fn: () => Promise<any>) => { setBusy(true); try { await fn(); onClose(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const doIt: Record<string, () => Promise<void>> = {
    inspect: () => run(() => api.bcInspect(claim.id, { inspectionOn: f.inspectionOn })),
    refund: () => run(() => api.bcRefund(claim.id, { creditorId: f.creditorId, amount: f.amount || undefined, note: f.note })),
    decline: () => run(() => api.bcDecline(claim.id, { note: f.note })),
  };
  const label: Record<string, string> = { inspect: 'Book the inspection', refund: 'Raise the refund', decline: 'Decline' };
  const live = ['lodged', 'inspecting'].includes(claim.status);
  return (
    <Drawer title={`Bond claim ${claim.claimNumber} · ${claim.holder}`} width={680} onClose={onClose}
      footer={!act ? <><button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {canEdit && live && <button className="lg-btn--ghost" onClick={() => setAct('decline')}>Decline…</button>}
        {canEdit && claim.status === 'lodged' && <button className="lg-btn--ghost" onClick={() => setAct('inspect')}>Book an inspection</button>}
        {canEdit && live && <button className="lg-btn" onClick={() => setAct('refund')}>Raise the refund…</button>}</>
        : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(doIt[act], { busy })} className="lg-btn">{label[act]}</button></>}>
      {form.banner}
      {!act && <table className="lg-table lg-table--plain"><tbody>
        <tr><th>Holding</th><td>{claim.holdingReference}: {claim.holdingDescription}</td></tr><tr><th>Held</th><td>{fmtMoney(claim.balance)}</td></tr>
        <tr><th>Holder</th><td>{claim.holder}{claim.mobile || claim.phone ? `, call back on ${claim.mobile || claim.phone}` : ''}</td></tr>
        {claim.worksCompletedOn && <tr><th>Works finished</th><td>{fmtDate(claim.worksCompletedOn)}</td></tr>}{claim.note && <tr><th>Resident's note</th><td>{claim.note}</td></tr>}
        {claim.inspectionOn && <tr><th>Inspection</th><td>{fmtDate(claim.inspectionOn)}</td></tr>}
        <tr><th>Status</th><td>{(CSTAT[claim.status] || [claim.status])[0]}{claim.refundNumber ? `, refund ${claim.refundNumber} (${claim.refundStatus})` : ''}{claim.decisionNote ? `: ${claim.decisionNote}` : ''}</td></tr>
      </tbody></table>}
      {act === 'inspect' && <><label className="lg-label" htmlFor={form.id('d')}>Inspection date<RequiredMark /></label><DateInput {...form.require('d', 'Inspection date', f.inspectionOn || '')} type="date" className="lg-input" value={f.inspectionOn || ''} onChange={(e) => set('inspectionOn', e.target.value)} /></>}
      {act === 'refund' && <><p className="lg-text-muted">Choose the creditor the refund is paid to. If the resident has none, add them as a creditor in Accounts Payable first, with bank details confirmed by calling them back on the number the council already holds.</p>
        <label className="lg-label" htmlFor={form.id('c')}>Pay to<RequiredMark /></label><select {...form.require('c', 'Pay to', f.creditorId || '')} className="lg-input" value={f.creditorId || ''} onChange={(e) => set('creditorId', e.target.value)}><option value="">Choose…</option>{creditors.map((c) => <option key={c.id} value={c.id} disabled={!c.hasBank}>{c.name} ({c.creditorNumber}){c.hasBank ? '' : ', no bank details yet'}</option>)}</select>
        <label className="lg-label" htmlFor={form.id('a')}>Amount (all of it if left blank)</label><input id={form.id('a')} type="number" min={0} className="lg-input" value={f.amount || ''} onChange={(e) => set('amount', e.target.value)} />
        <label className="lg-label" htmlFor={form.id('n')}>Note (needed if only part is refunded; the resident is told)</label><textarea id={form.id('n')} className="lg-input" value={f.note || ''} onChange={(e) => set('note', e.target.value)} /></>}
      {act === 'decline' && <><label className="lg-label" htmlFor={form.id('n')}>Why (the resident is told)<RequiredMark /></label><textarea {...form.require('n', 'Why', f.note || '')} className="lg-input" value={f.note || ''} onChange={(e) => set('note', e.target.value)} /></>}
    </Drawer>
  );
}

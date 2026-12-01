import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { fmtDate, fmtMoney, useFlash, StatusChip } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';

/* =============================================================================
 * CERTIFICATE ORDERS, STREET NUMBERING AND INFORMATION ACCESS, STAFF SCREENS
 * (build 21b). Each lives in the module it belongs to:
 *
 *   Certificate Orders         (Certificates) certificates and map extracts
 *                              ordered and paid in the resident app; a rates
 *                              certificate can issue by itself once paid, the
 *                              rest are checked and issued here
 *   Street Numbering Requests  (Streets) numbers for new dwellings and changes
 *                              of number or address, allocated or refused
 *   Information Access (GIPA)  (Privacy & Erasure) informal, formal and
 *                              internal review applications, due dates in
 *                              working days, decisions and the disclosure log
 * ===========================================================================*/
const OSTAT: Record<string, [string, string]> = { awaiting_payment: ['Waiting for payment', 'var(--lg-warning)'], ready: ['Paid, ready to issue', 'var(--lg-warning)'], issued: ['Issued', 'var(--lg-success)'], sent: ['Sent', 'var(--lg-success)'], cancelled: ['Cancelled', 'var(--lg-grey-550)'] };
const GSTAT: Record<string, [string, string]> = { lodged: ['Lodged', 'var(--lg-warning)'], consulting: ['Consulting', 'var(--lg-warning)'], decided: ['Decided', 'var(--lg-success)'], withdrawn: ['Withdrawn', 'var(--lg-grey-550)'], invalid: ['Invalid', 'var(--lg-red-550)'] };
const ASTAT: Record<string, [string, string]> = { lodged: ['Waiting', 'var(--lg-warning)'], allocated: ['Allocated', 'var(--lg-success)'], refused: ['Refused', 'var(--lg-red-550)'], withdrawn: ['Withdrawn', 'var(--lg-grey-550)'] };
const GKIND: Record<string, string> = { informal: 'Informal', formal: 'Formal', internal_review: 'Internal review' };
const AKIND: Record<string, string> = { new_dwellings: 'Numbers for new dwellings', change_number: 'Change of number', change_address: 'Change of address' };
const DECISION: Record<string, string> = { released_full: 'Released in full', released_part: 'Released in part', refused: 'Refused', not_held: 'Not held', already_available: 'Already available', refused_to_deal: 'Refused to deal with', upheld: 'Upheld', varied: 'Varied', overturned: 'Overturned' };
const chip = (map: Record<string, [string, string]>, s: string) => <StatusChip label={(map[s] || [s])[0]} color={(map[s] || ['', 'var(--lg-grey-550)'])[1]} />;

/** The council's fees and periods for these services. Changing one clears its
 *  confirmation; nothing is charged or counted until it is confirmed. */
function InfoRules({ codes, canConfig, heading }: { codes: string[]; canConfig: boolean; heading: string }) {
  const [rows, setRows] = useState<any[]>([]); const [draft, setDraft] = useState<Record<string, string>>({}); const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.piRules().then((r: any[]) => setRows(r.filter((x) => codes.includes(x.code)))).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);
  const act = async (fn: () => Promise<any>, msg: string, k: string) => { try { await fn(); setFlash(msg); setErr(null); setDraft((d) => { const n = { ...d }; delete n[k]; return n; }); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  return (<div className="lg-mb-4">
    {flashRegion}{err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <table className="lg-table lg-table--plain"><thead><tr><th>{heading}</th><th>Amount</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{rows.map((r) => (<tr key={r.code}><td>{r.label}{r.isDays ? ' (working days)' : ''}</td>
        <td>{canConfig ? <input type="number" min={0} className="lg-input lg-m-0" aria-label={r.label} value={draft[r.code] ?? (r.amount ?? '')} onChange={(e) => setDraft((d) => ({ ...d, [r.code]: e.target.value }))} /> : (r.amount == null ? 'Not set' : r.isDays ? r.amount : fmtMoney(r.amount))}</td>
        <td>{r.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[r.code] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => act(() => api.piSaveRule(r.code, { amount: draft[r.code] }), 'Saved. Confirm it before it is used.', r.code)}>Save</button>}{!r.confirmed && r.amount != null && draft[r.code] == null && <button className="lg-btn lg-btn--sm" onClick={() => act(() => api.piConfirmRule(r.code), 'Confirmed.', r.code)}>Confirm</button>}</span>}</td></tr>))}</tbody></table>
  </div>);
}

// ---- Certificates: orders -------------------------------------------------------------
export function CertificateOrders({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<any>(null);
  const load = () => api.coList().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'orderNumber', label: 'Reference' }, { key: 'what', label: 'Ordered' }, { key: 'address', label: 'Property' }, { key: 'customerName', label: 'Ordered by', render: (r) => r.customerName || 'Council' },
    { key: 'fee', label: 'Fee', align: 'right', render: (r) => fmtMoney(r.fee) }, { key: 'orderedAt', label: 'Ordered', render: (r) => fmtDate(r.orderedAt), value: (r) => r.orderedAt },
    { key: 'status', label: 'Status', render: (r) => chip(OSTAT, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">Certificates and map extracts residents order and pay for in the app. An order becomes ready when its invoice is paid, however it was paid. A rates certificate can be set to issue by itself; the others are checked and issued here, and the resident downloads the certificate in the app.</p>
    <OrderTypes canConfig={canConfig} />
    <InfoRules codes={['map_extract_fee']} canConfig={canConfig} heading="Map extracts" />
    <DataGrid gridId="certificate-orders" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No orders yet.</div>} />
    {open && <OrderDrawer order={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function OrderTypes({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  const load = () => api.coTypes().then(setRows).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const save = (t: any, patch: any) => api.coSaveType(t.typeCode, { residentOrderable: t.residentOrderable, autoIssue: t.autoIssue, ...patch }).then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => setErr(String(e?.message || e)));
  return (<div className="lg-mb-4">
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <table className="lg-table lg-table--plain"><thead><tr><th>Certificate</th><th>Fee (from the fee schedule)</th><th>Ordered in the app</th><th>Issues itself once paid</th></tr></thead>
      <tbody>{rows.map((t) => (<tr key={t.typeCode}><td>{t.label}<div className="lg-fs-xs lg-text-muted">{t.note}</div></td>
        <td>{t.feeSet ? fmtMoney(t.fee) : 'Not set'}</td>
        <td><input type="checkbox" aria-label={`${t.label} ordered in the app`} disabled={!canConfig} checked={!!t.residentOrderable} onChange={(e) => save(t, { residentOrderable: e.target.checked })} /></td>
        <td>{t.typeCode === 'S603' ? <input type="checkbox" aria-label={`${t.label} issues itself`} disabled={!canConfig} checked={!!t.autoIssue} onChange={(e) => save(t, { autoIssue: e.target.checked })} /> : 'Checked by an officer'}</td></tr>))}</tbody></table>
  </div>);
}

function OrderDrawer({ order, canEdit, onClose }: { order: any; canEdit: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [act, setAct] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<any>) => { setBusy(true); try { await fn(); onClose(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const doIt: Record<string, () => Promise<void>> = {
    issue: () => run(() => api.coIssue(order.id, {})), sent: () => run(() => api.coSent(order.id, { note })), cancel: () => run(() => api.coCancel(order.id, { note })),
  };
  const label: Record<string, string> = { issue: 'Issue the certificate', sent: 'Record it as sent', cancel: 'Cancel the order' };
  const live = ['awaiting_payment', 'ready'].includes(order.status);
  return (
    <Drawer title={`Order ${order.orderNumber} · ${order.what}`} width={640} onClose={onClose}
      footer={!act ? <><button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {canEdit && live && <button className="lg-btn--ghost" onClick={() => setAct('cancel')}>Cancel…</button>}
        {canEdit && order.status === 'ready' && order.kind === 'certificate' && <button className="lg-btn" onClick={() => setAct('issue')}>Issue…</button>}
        {canEdit && order.status === 'ready' && order.kind === 'map_extract' && <button className="lg-btn" onClick={() => setAct('sent')}>Sent…</button>}</>
        : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(doIt[act], { busy })} className="lg-btn">{label[act]}</button></>}>
      {form.banner}
      <table className="lg-table lg-table--plain lg-mb-3"><tbody>
        <tr><th>Property</th><td>{order.address}</td></tr><tr><th>Ordered by</th><td>{order.customerName || 'Council'}{order.orderedInApp ? ' (in the resident app)' : ''}</td></tr>
        {order.purpose && <tr><th>Purpose</th><td>{order.purpose}</td></tr>}{order.extractDetail && <tr><th>Extract</th><td>{order.extractDetail}</td></tr>}
        <tr><th>Fee</th><td>{fmtMoney(order.fee)}{order.invoiceNumber ? `, invoice ${order.invoiceNumber} (${order.invoiceBalance > 0.005 ? `${fmtMoney(order.invoiceBalance)} owing` : 'paid'})` : ''}</td></tr>
        <tr><th>Status</th><td>{(OSTAT[order.status] || [order.status])[0]}{order.certificateNumber ? `, certificate ${order.certificateNumber}` : ''}{order.statusNote ? `: ${order.statusNote}` : ''}</td></tr>
      </tbody></table>
      {act === 'issue' && <p className="lg-text-muted">The certificate is issued from the property's current record, the same way as at the counter, with the fee recorded as paid on the invoice. The resident is told it is ready to download.</p>}
      {act === 'sent' && <><label className="lg-label" htmlFor={form.id('n')}>How it was sent (the resident is told)<RequiredMark /></label><textarea {...form.require('n', 'How it was sent', note)} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></>}
      {act === 'cancel' && <><p className="lg-text-muted">If the order was paid, refund the invoice in Accounts Receivable.</p><label className="lg-label" htmlFor={form.id('n')}>Why<RequiredMark /></label><textarea {...form.require('n', 'Why', note)} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></>}
    </Drawer>
  );
}

// ---- Streets: street numbering requests ------------------------------------------------
export function AddressRequests({ canEdit, canConfig, onOpenProperty }: { canEdit: boolean; canConfig: boolean; onOpenProperty?: (id: string) => void }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<any>(null);
  const load = () => api.anList().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'requestNumber', label: 'Reference' }, { key: 'kind', label: 'Asked for', render: (r) => AKIND[r.kind] || r.kind, value: (r) => r.kind }, { key: 'address', label: 'Property' },
    { key: 'applicantName', label: 'Applicant' }, { key: 'lodgedAt', label: 'Lodged', render: (r) => fmtDate(r.lodgedAt), value: (r) => r.lodgedAt },
    { key: 'status', label: 'Status', render: (r) => chip(ASTAT, r.status), value: (r) => r.status },
  ];
  return (<div>
    <ScreenTitleBar {...moduleHeader('Streets', 'Street Address Requests')} />
    <div className="lg-certificates__body">
    <p className="lg-fs-md lg-mt-0">Numbers for new dwellings once a development is approved, and changes of number or address. Allocate the numbers here and the applicant is told; then update the property register from the property.</p>
    <InfoRules codes={['numbering_fee']} canConfig={canConfig} heading="Street numbering" />
    <DataGrid gridId="address-requests" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No street numbering requests.</div>} />
    {open && <AddressDrawer req={open} canEdit={canEdit} onOpenProperty={onOpenProperty} onClose={() => { setOpen(null); load(); }} />}
    </div>
  </div>);
}

function AddressDrawer({ req, canEdit, onOpenProperty, onClose }: { req: any; canEdit: boolean; onOpenProperty?: (id: string) => void; onClose: () => void }) {
  const form = useDialogForm();
  const [act, setAct] = useState(''); const [allocated, setAllocated] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<any>) => { setBusy(true); try { await fn(); onClose(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const doIt: Record<string, () => Promise<void>> = { allocate: () => run(() => api.anAllocate(req.id, { allocated, note })), refuse: () => run(() => api.anRefuse(req.id, { note })) };
  return (
    <Drawer title={`Street numbering ${req.requestNumber}`} width={640} onClose={onClose}
      footer={!act ? <><button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {req.propertyId && onOpenProperty && <button className="lg-btn--ghost" onClick={() => onOpenProperty(req.propertyId)}>Open the property</button>}
        {canEdit && req.status === 'lodged' && <button className="lg-btn--ghost" onClick={() => setAct('refuse')}>Refuse…</button>}
        {canEdit && req.status === 'lodged' && <button className="lg-btn" onClick={() => setAct('allocate')}>Allocate…</button>}</>
        : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(doIt[act], { busy })} className="lg-btn">{act === 'allocate' ? 'Allocate' : 'Refuse'}</button></>}>
      {form.banner}
      <table className="lg-table lg-table--plain lg-mb-3"><tbody>
        <tr><th>Asked for</th><td>{AKIND[req.kind]}</td></tr><tr><th>Property</th><td>{req.address}</td></tr><tr><th>Applicant</th><td>{req.applicantName}{req.lodgedInApp ? ' (in the resident app)' : ''}</td></tr>
        {req.consentNumber && <tr><th>Consent</th><td>{req.consentNumber}</td></tr>}{req.dwellings && <tr><th>Dwellings</th><td>{req.dwellings}</td></tr>}
        {req.proposed && <tr><th>Proposed</th><td>{req.proposed}</td></tr>}<tr><th>Reason</th><td>{req.reason}</td></tr>
        {req.invoiceNumber && <tr><th>Fee</th><td>Invoice {req.invoiceNumber} ({req.invoiceBalance > 0.005 ? `${fmtMoney(req.invoiceBalance)} owing` : 'paid'})</td></tr>}
        <tr><th>Status</th><td>{(ASTAT[req.status] || [req.status])[0]}{req.allocated ? `: ${req.allocated}` : ''}{req.decisionNote ? ` (${req.decisionNote})` : ''}</td></tr>
      </tbody></table>
      {act === 'allocate' && <><label className="lg-label" htmlFor={form.id('a')}>Numbers or address allocated<RequiredMark /></label><textarea {...form.require('a', 'Allocated', allocated)} className="lg-input" rows={3} value={allocated} onChange={(e) => setAllocated(e.target.value)} />
        <label className="lg-label" htmlFor={form.id('n')}>Note to the applicant</label><textarea id={form.id('n')} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></>}
      {act === 'refuse' && <><label className="lg-label" htmlFor={form.id('n')}>Reasons (the applicant is told)<RequiredMark /></label><textarea {...form.require('n', 'Reasons', note)} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></>}
    </Drawer>
  );
}

// ---- Privacy & Erasure: information access (GIPA) --------------------------------------
export function GipaPanel({ canEdit, canDecide, canConfig }: { canEdit: boolean; canDecide: boolean; canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<any>(null); const [recording, setRecording] = useState(false);
  const load = () => api.gipaList().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'applicationNumber', label: 'Reference' }, { key: 'kind', label: 'Kind', render: (r) => GKIND[r.kind] || r.kind, value: (r) => r.kind }, { key: 'applicantName', label: 'Applicant' },
    { key: 'lodgedOn', label: 'Lodged', render: (r) => fmtDate(r.lodgedOn), value: (r) => r.lodgedOn },
    { key: 'dueBy', label: 'Due', render: (r) => (r.dueBy ? <span className={r.overdue ? 'lg-text-danger lg-fw-700' : ''}>{fmtDate(r.dueBy)}{r.overdue ? ' (overdue)' : ''}</span> : 'No statutory date'), value: (r) => r.dueBy || '' },
    { key: 'status', label: 'Status', render: (r) => chip(GSTAT, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">Applications for access to information, from the resident app or recorded here. Due dates are counted in working days on the council's public holiday calendar and fixed when the application is lodged. An internal review is decided by an officer other than the one who decided the application.</p>
    <InfoRules codes={['gipa_formal_fee', 'gipa_review_fee', 'gipa_hourly_charge', 'gipa_formal_days', 'gipa_review_days', 'gipa_review_lodge_days']} canConfig={canConfig} heading="Information access" />
    {canEdit && <div className="lg-mb-3"><button className="lg-btn" onClick={() => setRecording(true)}>Record an application</button></div>}
    <DataGrid gridId="gipa-applications" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No information access applications.</div>} />
    <DisclosureLog />
    {open && <GipaDrawer app={open} canEdit={canEdit} canDecide={canDecide} onClose={() => { setOpen(null); load(); }} />}
    {recording && <GipaRecord onClose={() => { setRecording(false); load(); }} />}
  </>);
}

function DisclosureLog() {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => { api.gipaDisclosureLog().then(setRows).catch(() => setRows([])); }, []);
  if (!rows.length) return null;
  return (<div className="lg-mt-4"><h3>Disclosure log</h3><p className="lg-fs-md lg-text-muted">Decided formal applications marked for the disclosure log. No applicant is named.</p>
    <table className="lg-table lg-table--plain"><thead><tr><th>Reference</th><th>Decided</th><th>Information</th><th>Decision</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.applicationNumber}><td>{r.applicationNumber}</td><td>{fmtDate(r.decidedOn)}</td><td>{r.informationSought}</td><td>{DECISION[r.decision] || r.decision}</td></tr>)}</tbody></table></div>);
}

function GipaRecord({ onClose }: { onClose: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<Record<string, any>>({ kind: 'informal' }); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  async function save() { setBusy(true); try { await api.gipaLodge(f); onClose(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  return (
    <Drawer title="Record an information access application" width={640} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Record</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('k')}>Kind<RequiredMark /></label><select id={form.id('k')} className="lg-input" value={f.kind} onChange={(e) => set('kind', e.target.value)}><option value="informal">Informal</option><option value="formal">Formal</option></select>
      <label className="lg-label" htmlFor={form.id('a')}>Applicant<RequiredMark /></label><input {...form.require('a', 'Applicant', f.applicantName || '')} className="lg-input" value={f.applicantName || ''} onChange={(e) => set('applicantName', e.target.value)} />
      <label className="lg-label" htmlFor={form.id('s')}>Information asked for<RequiredMark /></label><textarea {...form.require('s', 'Information asked for', f.informationSought || '')} className="lg-input" rows={5} value={f.informationSought || ''} onChange={(e) => set('informationSought', e.target.value)} />
      <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2"><input type="checkbox" checked={!!f.aboutSelf} onChange={(e) => set('aboutSelf', e.target.checked)} /> Information about the applicant themselves</label>
    </Drawer>
  );
}

function GipaDrawer({ app, canEdit, canDecide, onClose }: { app: any; canEdit: boolean; canDecide: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [act, setAct] = useState(''); const [f, setF] = useState<Record<string, any>>({}); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const run = async (fn: () => Promise<any>) => { setBusy(true); try { await fn(); onClose(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const doIt: Record<string, () => Promise<void>> = {
    decide: () => run(() => api.gipaDecide(app.id, { decision: f.decision, decisionNote: f.note, processingHours: f.hours, waiveCharge: !!f.waive, disclosureLog: !!f.log })),
    extend: () => run(() => api.gipaExtend(app.id, { extendedTo: f.to, reason: f.note })),
    invalid: () => run(() => api.gipaInvalid(app.id, { note: f.note })),
    consult: () => run(() => api.gipaConsult(app.id)),
  };
  const label: Record<string, string> = { decide: 'Record the decision', extend: 'Extend', invalid: 'Record as invalid', consult: 'Move to consultation' };
  const open = ['lodged', 'consulting'].includes(app.status);
  const choices = app.kind === 'internal_review' ? ['upheld', 'varied', 'overturned'] : app.kind === 'informal' ? ['released_full', 'released_part', 'refused', 'not_held', 'already_available'] : ['released_full', 'released_part', 'refused', 'not_held', 'already_available', 'refused_to_deal'];
  return (
    <Drawer title={`${GKIND[app.kind]} ${app.applicationNumber}`} width={700} onClose={onClose}
      footer={!act ? <><button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {canDecide && app.status === 'lodged' && <button className="lg-btn--ghost" onClick={() => setAct('invalid')}>Invalid…</button>}
        {canEdit && app.status === 'lodged' && app.kind !== 'informal' && <button className="lg-btn--ghost" onClick={() => setAct('consult')}>Consulting…</button>}
        {canEdit && open && app.kind !== 'informal' && <button className="lg-btn--ghost" onClick={() => setAct('extend')}>Extend…</button>}
        {canDecide && open && <button className="lg-btn" onClick={() => setAct('decide')}>Decide…</button>}</>
        : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(doIt[act], { busy })} className="lg-btn">{label[act]}</button></>}>
      {form.banner}
      <table className="lg-table lg-table--plain lg-mb-3"><tbody>
        <tr><th>Applicant</th><td>{app.applicantName}{app.lodgedInApp ? ' (in the resident app)' : ''}{app.aboutSelf ? ', about themselves' : ''}</td></tr>
        {app.reviewOfNumber && <tr><th>Review of</th><td>{app.reviewOfNumber}</td></tr>}
        <tr><th>{app.kind === 'internal_review' ? 'Grounds' : 'Information asked for'}</th><td>{app.informationSought}</td></tr>
        <tr><th>Lodged</th><td>{fmtDate(app.lodgedOn)}</td></tr><tr><th>Due</th><td>{app.dueBy ? fmtDate(app.dueBy) : 'No statutory date'}{app.extendedTo ? ` (extended: ${app.extensionReason})` : ''}</td></tr>
        {app.invoiceNumber && <tr><th>Fee</th><td>Invoice {app.invoiceNumber} ({app.invoiceBalance > 0.005 ? `${fmtMoney(app.invoiceBalance)} owing` : 'paid'})</td></tr>}
        <tr><th>Status</th><td>{(GSTAT[app.status] || [app.status])[0]}{app.decision ? `, ${DECISION[app.decision]}` : ''}{app.decisionNote ? `: ${app.decisionNote}` : ''}</td></tr>
        {app.processingCharge != null && <tr><th>Processing charge</th><td>{fmtMoney(app.processingCharge)} ({app.processingHours} hours)</td></tr>}
      </tbody></table>
      {act === 'decide' && <>{app.kind === 'internal_review' && <p className="lg-text-muted">Decided by an officer other than the one who decided the application.</p>}
        <label className="lg-label" htmlFor={form.id('d')}>Decision<RequiredMark /></label><select {...form.require('d', 'Decision', f.decision || '')} className="lg-input" value={f.decision || ''} onChange={(e) => set('decision', e.target.value)}><option value="">Choose…</option>{choices.map((c) => <option key={c} value={c}>{DECISION[c]}</option>)}</select>
        <label className="lg-label" htmlFor={form.id('n')}>Decision and reasons (the applicant is told)<RequiredMark /></label><textarea {...form.require('n', 'Reasons', f.note || '')} className="lg-input" rows={6} value={f.note || ''} onChange={(e) => set('note', e.target.value)} />
        {app.kind === 'formal' && <><label className="lg-label" htmlFor={form.id('h')}>Processing hours</label><input id={form.id('h')} type="number" min={0} step="0.25" className="lg-input" value={f.hours || ''} onChange={(e) => set('hours', e.target.value)} />
          <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2"><input type="checkbox" checked={!!f.waive} onChange={(e) => set('waive', e.target.checked)} /> No processing charge</label>
          <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2"><input type="checkbox" checked={!!f.log} onChange={(e) => set('log', e.target.checked)} /> Add to the disclosure log</label></>}</>}
      {act === 'extend' && <><label className="lg-label" htmlFor={form.id('t')}>New due date<RequiredMark /></label><DateInput {...form.require('t', 'New due date', f.to || '')} type="date" className="lg-input" value={f.to || ''} onChange={(e) => set('to', e.target.value)} />
        <label className="lg-label" htmlFor={form.id('n')}>Why (the applicant is told)<RequiredMark /></label><textarea {...form.require('n', 'Why', f.note || '')} className="lg-input" value={f.note || ''} onChange={(e) => set('note', e.target.value)} /></>}
      {act === 'invalid' && <><label className="lg-label" htmlFor={form.id('n')}>What makes it invalid and what to do (the applicant is told)<RequiredMark /></label><textarea {...form.require('n', 'Why', f.note || '')} className="lg-input" value={f.note || ''} onChange={(e) => set('note', e.target.value)} /></>}
      {act === 'consult' && <p className="lg-text-muted">Record that third parties are being consulted. Extend the due date separately if the council's rules allow it.</p>}
    </Drawer>
  );
}

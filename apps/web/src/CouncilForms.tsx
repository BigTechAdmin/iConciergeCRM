import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { DateInput } from './DateInput';
import { RequiredMark } from './Dialog';
import { fmtDate, fmtMoney } from './ui';
import { Settings, ActionDrawer, note, useList, tone } from './ResidentDealings';

/* =============================================================================
 * THE REST OF A COUNCIL'S FORMS, STAFF SCREENS (build 24). Each is a tab of the
 * module that owns its subject:
 *
 *   PersonalInfoRequests (Privacy & Erasure) see, correct, ask whether the
 *                        council holds, or withhold from public registers
 *   FireTimeRequests     (Pool & Fire Safety) more time for a statement, or a
 *                        penalty notice stayed while the work is done
 *   FinalInspections     (Permits & Approvals) final inspections asked for in
 *                        the app, booked, recorded; certificates of compliance
 *   RatingCategoryApps   (Rates) applications to change a rating category
 *   RebateApplications   (Rates) the voluntary rebates offered in the app
 *   BinRequests          (Waste) extra, larger, smaller or returned bins
 *   NatureStripHelp      (Job Costing) mowing help for the financial year
 * ===========================================================================*/
const W = 'var(--lg-warning)', G = 'var(--lg-success)', N = 'var(--lg-grey-550)', R = 'var(--lg-red-550)';
const err = (e: any) => String(e?.message || e);
const field = (label: string, key: string, kind: 'text' | 'date' | 'number' = 'text', required = false) => (f: any, set: any, form: any) => (<>
  <label className="lg-label" htmlFor={form.id(key)}>{label}{required && <RequiredMark />}</label>
  {kind === 'date' ? <DateInput {...(required ? form.require(key, label, f[key] || '') : { id: form.id(key) })} type="date" className="lg-input" value={f[key] || ''} onChange={(e) => set(key, e.target.value)} />
    : <input {...(required ? form.require(key, label, f[key] || '') : { id: form.id(key) })} type={kind} className="lg-input" value={f[key] || ''} onChange={(e) => set(key, e.target.value)} />}
</>);
const both = (...parts: Array<(f: any, set: any, form: any) => any>) => (f: any, set: any, form: any) => <>{parts.map((p, i) => <div key={i}>{p(f, set, form)}</div>)}</>;
const check = (label: string, key: string) => (f: any, set: any) => (<label className="lg-flex lg-gap-2 lg-items-center lg-mt-3"><input type="checkbox" checked={!!f[key]} onChange={(e) => set(key, e.target.checked)} /> {label}</label>);
const area = (label: string, key: string, required = true, rows = 6) => (f: any, set: any, form: any) => (<><label className="lg-label" htmlFor={form.id(key)}>{label}{required && <RequiredMark />}</label>
  {required ? <textarea {...form.require(key, label, f[key] || '')} className="lg-input" rows={rows} value={f[key] || ''} onChange={(e) => set(key, e.target.value)} /> : <textarea id={form.id(key)} className="lg-input" rows={rows} value={f[key] || ''} onChange={(e) => set(key, e.target.value)} />}</>);

// ---- Privacy & Erasure: personal information requests -------------------------------
const PI: Record<string, [string, string]> = { lodged: ['New', W], in_progress: ['In progress', W], completed: ['Answered', G], declined: ['Declined', R], withdrawn: ['Withdrawn', N] };
const PI_KIND: Record<string, string> = { access: 'See my information', alteration: 'Correct my information', holds: 'Does the council hold information', suppression: 'Withhold from public registers' };
export function PersonalInfoRequests({ canEdit, canDecide, canConfig }: { canEdit: boolean; canDecide: boolean; canConfig: boolean }) {
  const { rows, e, load } = useList(() => api.pirList());
  const [open, setOpen] = useState<any>(null);
  const cols: GridCol[] = [
    { key: 'requestNumber', label: 'Reference' }, { key: 'kind', label: 'Asking', render: (r) => PI_KIND[r.kind], value: (r) => r.kind }, { key: 'applicantName', label: 'Person' },
    { key: 'dueOn', label: 'Answer by', render: (r) => <span className={r.overdue ? 'lg-text-danger lg-fw-700' : ''}>{r.dueOn ? fmtDate(r.dueOn) : ''}</span>, value: (r) => r.dueOn || '' },
    { key: 'status', label: 'Status', render: (r) => tone(PI, r.status), value: (r) => r.status },
  ];
  const inventory = async (set: any) => { try { const r = await api.pirInventory(open.id); set('response', r.draft); } catch (x) { alertText(set, err(x)); } };
  return (<>
    <p className="lg-fs-md lg-mt-0">A person asks to see what the council holds about them, to have it corrected, whether the council holds information about them, or for their name and address to be withheld from the council's public registers. Start an answer from the council's own inventory of the person's records.</p>
    <Settings heading="Setting" load={() => api.pirRules()} save={(c, b) => api.pirSaveRule(c, b)} confirmRule={(c) => api.pirConfirmRule(c)} canConfig={canConfig} />
    <DataGrid gridId="personal-info-requests" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No personal information requests.</div>} />
    {open && <ActionDrawer title={`${open.requestNumber}: ${PI_KIND[open.kind]}`} onClose={() => { setOpen(null); load(); }}
      rows={[['Person', `${open.applicantName}${open.customerNumber ? ` (${open.customerNumber})` : ''}`], ['Asking', PI_KIND[open.kind]], ['Detail', open.detail], ['Should read', open.wantedChange], ['Registers', open.registers],
        ['Answer by', open.dueOn ? fmtDate(open.dueOn) : 'The council has not set a period'], ['Withheld from public registers', open.registerSuppressed ? 'Yes' : null],
        ['Status', tone(PI, open.status)], ['Answer', open.response], ['Reasons', open.decisionNote]]}
      actions={!canEdit || !['lodged', 'in_progress'].includes(open.status) ? [] : [
        ...(open.status === 'lodged' ? [{ key: 'start', label: 'Start', button: 'Start work on it', body: () => <p>Marks the request as being worked on.</p>, run: () => api.pirStart(open.id) }] : []),
        ...(canDecide ? [
          { key: 'decline', label: 'Decline…', button: 'Decline', body: note('Reasons (the person is told)'), run: (f: any) => api.pirDecline(open.id, { note: f.note }) },
          { key: 'complete', label: open.kind === 'suppression' ? 'Withhold…' : 'Answer…', button: open.kind === 'suppression' ? 'Withhold the details' : 'Send the answer', primary: true,
            body: (f: any, set: any, form: any) => (<>{open.kind === 'access' && open.customerId && <button type="button" className="lg-btn--ghost lg-btn--sm lg-mb-2" onClick={() => inventory(set)}>Start from what the council holds</button>}
              {f.alertText && <div className="lg-err lg-mb-2" role="alert">{f.alertText}</div>}
              {area(open.kind === 'alteration' ? 'What was corrected (the person reads this)' : open.kind === 'suppression' ? 'Which registers the details are withheld from (the person reads this)' : 'The answer (the person reads this)', 'response', true, 10)(f, set, form)}</>),
            run: (f: any) => api.pirComplete(open.id, { response: f.response }) },
        ] : []),
      ]} />}
  </>);
}
function alertText(set: any, msg: string) { set('alertText', msg); }

// ---- Pool & Fire Safety: more time, or a stay ---------------------------------------
const FT: Record<string, [string, string]> = { lodged: ['New', W], granted: ['Granted', G], declined: ['Declined', R], withdrawn: ['Withdrawn', N] };
export function FireTimeRequests({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const { rows, e, load } = useList(() => api.ftList());
  const [open, setOpen] = useState<any>(null);
  const cols: GridCol[] = [
    { key: 'requestNumber', label: 'Reference' }, { key: 'buildingNumber', label: 'Building', render: (r) => `${r.buildingNumber}, ${r.address || ''}`, value: (r) => r.buildingNumber },
    { key: 'kind', label: 'Asking for', render: (r) => (r.kind === 'extension' ? 'More time for the statement' : `Stay of notice ${r.noticeNumber}`), value: (r) => r.kind },
    { key: 'untilDate', label: 'Until', render: (r) => fmtDate(r.untilDate), value: (r) => r.untilDate }, { key: 'status', label: 'Status', render: (r) => tone(FT, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">An owner asks for more time to lodge the annual fire safety statement, or for a penalty notice to be stayed while the work is finished. An extension moves the due date; a stay holds the notice's further stages until the date granted.</p>
    <Settings heading="Setting" load={() => api.ftRules()} save={(c, b) => api.ftSaveRule(c, b)} confirmRule={(c) => api.ftConfirmRule(c)} canConfig={canConfig} />
    <DataGrid gridId="fire-time-requests" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No requests for more time.</div>} />
    {open && <ActionDrawer title={`${open.requestNumber}: ${open.kind === 'extension' ? 'more time' : 'stay of a notice'}`} onClose={() => { setOpen(null); load(); }}
      rows={[['Building', `${open.buildingNumber}, ${open.address || ''}`], ['Statement due', open.statementDueOn ? fmtDate(open.statementDueOn) : ''], ['Penalty notice', open.noticeNumber], ['Why', open.reason], ['The work', open.works],
        ['Asked until', fmtDate(open.untilDate)], ['Granted until', open.grantedUntil ? fmtDate(open.grantedUntil) : null], ['Status', tone(FT, open.status)], ['Note', open.decisionNote]]}
      actions={!canEdit || open.status !== 'lodged' ? [] : [
        { key: 'decline', label: 'Decline…', button: 'Decline', body: note('Reasons (the owner is told)'), run: (f) => api.ftDecline(open.id, { note: f.note }) },
        { key: 'grant', label: 'Grant…', button: 'Grant', primary: true, body: both(field('Granted until (leave empty for the date asked)', 'grantedUntil', 'date'), note('Note (optional)', false)), run: (f) => api.ftGrant(open.id, { grantedUntil: f.grantedUntil || undefined, note: f.note }) },
      ]} />}
  </>);
}

// ---- Permits & Approvals: final inspections and certificates -------------------------
const FI: Record<string, [string, string]> = { asked: ['Asked for', W], booked: ['Booked', W], passed: ['Passed', G], failed: ['Not passed', R] };
export function FinalInspections({ canEdit }: { canEdit: boolean }) {
  const [state, setState] = useState('open');
  const { rows, e, load } = useList(() => api.fiList(state));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [state]);
  const [open, setOpen] = useState<any>(null);
  const print = async (id: string) => { const c = await api.fiCertificate(id); const w = window.open('', '_blank'); if (w) { w.document.write(c.html); w.document.close(); } };
  const cols: GridCol[] = [
    { key: 'permitNumber', label: 'Approval' }, { key: 'typeName', label: 'Type' }, { key: 'location', label: 'Where' },
    { key: 'when', label: 'When', render: (r) => (r.completedDate ? fmtDate(r.completedDate) : r.scheduledDate ? fmtDate(r.scheduledDate) : r.preferredDate ? `Preferred ${fmtDate(r.preferredDate)}` : ''), value: (r) => r.completedDate || r.scheduledDate || r.preferredDate || '' },
    { key: 'state', label: 'Status', render: (r) => <>{tone(FI, r.state)}{r.certificateNumber ? <span className="lg-fs-xs lg-block">{r.certificateNumber}</span> : null}</>, value: (r) => r.state },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">The holder of an approval that needs inspecting asks for the final inspection in the app. Book it, record the result, and a pass issues a numbered certificate of compliance the holder can see in the app.</p>
    <div className="lg-flex lg-gap-2 lg-mb-3">{[['open', 'To do'], ['done', 'Done'], ['', 'All']].map(([k, l]) => <button key={k} className={state === k ? 'lg-btn lg-btn--sm' : 'lg-btn--ghost lg-btn--sm'} aria-pressed={state === k} onClick={() => setState(k)}>{l}</button>)}</div>
    <DataGrid gridId="final-inspections" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No inspections here.</div>} />
    {open && <ActionDrawer title={`${open.permitNumber}: ${open.inspectionType || 'Inspection'}`} onClose={() => { setOpen(null); load(); }}
      rows={[['Approval', `${open.permitNumber}, ${open.typeName}`], ['Where', open.location], ['Holder', open.applicantName], ['Asked in the app', open.askedInApp ? `Yes${open.requestNote ? `: ${open.requestNote}` : ''}` : null], ['Preferred day', open.preferredDate ? fmtDate(open.preferredDate) : null],
        ['Booked for', open.scheduledDate ? fmtDate(open.scheduledDate) : null], ['Inspector', open.officerName], ['Result', open.completedDate ? `${open.outcome === 'pass' ? 'Passed' : 'Not passed'} on ${fmtDate(open.completedDate)}` : null], ['Notes', open.notes],
        ['Certificate', open.certificateNumber ? <button className="lg-btn--ghost lg-btn--sm" onClick={() => print(open.id)}>{open.certificateNumber}: print</button> : null]]}
      actions={!canEdit || open.completedDate ? [] : [
        { key: 'book', label: 'Book…', button: 'Book', body: both(field('Day', 'scheduledDate', 'date', true), field('Inspector', 'officerName')), run: (f) => api.fiBook(open.id, { scheduledDate: f.scheduledDate, officerName: f.officerName }) },
        { key: 'fail', label: 'Not passed…', button: 'Record not passed', body: area('What has to be fixed (the holder is told)', 'notes'), run: (f) => api.fiResult(open.id, { outcome: 'fail', notes: f.notes }) },
        { key: 'pass', label: 'Passed…', button: 'Record the pass', primary: true, body: both(area('Notes (optional)', 'notes', false, 3), check('Do not issue a certificate of compliance', 'noCert')), run: (f) => api.fiResult(open.id, { outcome: 'pass', notes: f.notes, issueCertificate: !f.noCert }) },
      ]} />}
  </>);
}

// ---- Rates: rating category applications ----------------------------------------------
const RC: Record<string, [string, string]> = { open: ['New', W], under_review: ['Under review', W], upheld: ['Changed', G], rejected: ['Not changed', R], withdrawn: ['Withdrawn', N] };
export function RatingCategoryApps({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const { rows, e, load } = useList(() => api.rcList());
  const [open, setOpen] = useState<any>(null);
  const cols: GridCol[] = [
    { key: 'referenceNumber', label: 'Reference' }, { key: 'assessmentNumber', label: 'Assessment', render: (r) => `${r.assessmentNumber}, ${r.address || ''}`, value: (r) => r.assessmentNumber },
    { key: 'change', label: 'Change', render: (r) => `${r.previousCategory || 'None'} to ${r.requestedCategory}`, value: (r) => r.requestedCategory },
    { key: 'dueOn', label: 'Decide by', render: (r) => (r.dueOn ? fmtDate(r.dueOn) : ''), value: (r) => r.dueOn || '' }, { key: 'status', label: 'Status', render: (r) => tone(RC, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">An owner applies to change the rating category of their land, with how it is used. Upheld, the assessment's category changes from the date set; the rates from that date are adjusted in the usual way.</p>
    <Settings heading="Setting" load={() => api.rcRules()} save={(c, b) => api.rcSaveRule(c, b)} confirmRule={(c) => api.rcConfirmRule(c)} canConfig={canConfig} />
    <DataGrid gridId="rating-category-apps" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No rating category applications.</div>} />
    {open && <ActionDrawer title={`${open.referenceNumber}: rating category`} onClose={() => { setOpen(null); load(); }}
      rows={[['Assessment', `${open.assessmentNumber}, ${open.address || ''}`], ['Owner', open.applicantName], ['Now', open.previousCategory], ['Asking for', open.requestedCategory], ['How the land is used', open.reasons],
        ['Decide by', open.dueOn ? fmtDate(open.dueOn) : null], ['Status', tone(RC, open.status)], ['From', open.effectiveFrom ? fmtDate(open.effectiveFrom) : null], ['Reasons', open.outcome]]}
      actions={!canEdit || !['open', 'under_review'].includes(open.status) ? [] : [
        { key: 'reject', label: 'Reject…', button: 'Reject', body: note('Reasons (the owner is told)'), run: (f) => api.rcDecide(open.id, { decision: 'reject', note: f.note }) },
        { key: 'uphold', label: 'Uphold…', button: 'Change the category', primary: true, body: both(field('From', 'effectiveFrom', 'date', true), note('Reasons (the owner is told)')), run: (f) => api.rcDecide(open.id, { decision: 'uphold', effectiveFrom: f.effectiveFrom, note: f.note }) },
      ]} />}
  </>);
}

// ---- Rates: voluntary rebates offered in the app --------------------------------------
const RA: Record<string, [string, string]> = { lodged: ['New', W], approved: ['Approved', G], declined: ['Declined', R], withdrawn: ['Withdrawn', N] };
const EVIDENCE: Record<string, string> = { none: 'None', card: 'A concession card', organisation: 'The organisation\'s details' };
export function RebateApplications({ canEdit, canConfig, canDecide }: { canEdit: boolean; canConfig: boolean; canDecide: boolean }) {
  const { rows, e, load } = useList(() => api.raList());
  const [rebates, setRebates] = useState<any[]>([]); const [re, setRe] = useState<string | null>(null);
  const loadR = () => api.raRebates().then(setRebates).catch((x) => setRe(err(x)));
  useEffect(() => { loadR(); }, []);
  const offer = (r: any, on: boolean) => api.raOffer(r.id, { offeredInApp: on }).then((x: any[]) => { setRe(null); setRebates(x); }).catch((x) => setRe(err(x)));
  const [open, setOpen] = useState<any>(null);
  const cols: GridCol[] = [
    { key: 'applicationNumber', label: 'Reference' }, { key: 'rebate', label: 'Rebate' }, { key: 'assessmentNumber', label: 'Assessment', render: (r) => `${r.assessmentNumber}, ${r.address || ''}`, value: (r) => r.assessmentNumber },
    { key: 'applicantName', label: 'Applicant' }, { key: 'status', label: 'Status', render: (r) => tone(RA, r.status), value: (r) => r.status },
  ];
  const amount = (r: any) => (r.calcBasis === 'flat' ? fmtMoney(r.flatAmount) : `${Number(r.percent || 0)}%${r.maxAmount ? ` up to ${fmtMoney(r.maxAmount)}` : ''}`);
  return (<>
    <p className="lg-fs-md lg-mt-0">The council's own rebates offered in the app: for example a seniors health card rebate, or a subsidy for a community organisation. Set the amount and switch a rebate on under Rates, Classifications; then offer it here. Approved, the rebate goes on the assessment.</p>
    {re && <div className="lg-err lg-mb-3" role="alert">{re}</div>}
    <table className="lg-table lg-table--plain lg-mb-4"><thead><tr><th>Rebate</th><th>Amount</th><th>Evidence asked for</th><th>Switched on</th><th>Offered in the app</th></tr></thead>
      <tbody>{rebates.map((r) => <tr key={r.id}><td>{r.name}<div className="lg-fs-xs lg-text-muted">{r.appDescription}</div></td><td>{amount(r)}</td><td>{EVIDENCE[r.evidenceKind] || r.evidenceKind}</td><td>{r.isActive ? 'Yes' : 'No'}</td>
        <td><input type="checkbox" aria-label={`${r.name} offered in the app`} disabled={!canConfig || (!r.isActive && !r.offeredInApp)} checked={!!r.offeredInApp} onChange={(ev) => offer(r, ev.target.checked)} /></td></tr>)}</tbody></table>
    <DataGrid gridId="rebate-applications" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No rebate applications.</div>} />
    {open && <ActionDrawer title={`${open.applicationNumber}: ${open.rebate}`} onClose={() => { setOpen(null); load(); }}
      rows={[['Assessment', `${open.assessmentNumber}, ${open.address || ''}`], ['Applicant', open.applicantName], ['Card', open.cardNumber ? `${open.cardNumber}, expires ${fmtDate(open.cardExpiry)}` : null], ['Organisation', open.organisationName], ['ABN', open.organisationAbn],
        ['What it does', open.organisationPurpose], ['Rebate already on the assessment', open.currentRebate], ['Status', tone(RA, open.status)], ['Note', open.decisionNote]]}
      actions={!canEdit || !canDecide || open.status !== 'lodged' ? [] : [
        { key: 'decline', label: 'Decline…', button: 'Decline', body: note('Reasons (the applicant is told)'), run: (f) => api.raDecide(open.id, { decision: 'decline', note: f.note }) },
        { key: 'approve', label: 'Approve…', button: 'Approve', primary: true, body: note('Note (optional)', false), run: (f) => api.raDecide(open.id, { decision: 'approve', note: f.note }) },
      ]} />}
  </>);
}

// ---- Waste: bins for a property --------------------------------------------------------
const BR: Record<string, [string, string]> = { lodged: ['New', W], approved: ['Approved', W], delivered: ['Done', G], declined: ['Declined', R], withdrawn: ['Withdrawn', N] };
export function BinRequests({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const { rows, e, load } = useList(() => api.brList());
  const [levy, setLevy] = useState<any[] | null>(null);
  const [open, setOpen] = useState<any>(null);
  const cols: GridCol[] = [
    { key: 'requestNumber', label: 'Reference' }, { key: 'address', label: 'Property' }, { key: 'kindLabel', label: 'Asking for', render: (r) => `${r.kindLabel}: ${r.binType}${r.sizeLitres ? `, ${r.sizeLitres} litres` : ''}${r.quantity > 1 ? ` x ${r.quantity}` : ''}`, value: (r) => r.kind },
    { key: 'lodgedAt', label: 'Asked', render: (r) => fmtDate(r.lodgedAt), value: (r) => r.lodgedAt }, { key: 'status', label: 'Status', render: (r) => tone(BR, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">A household asks for an extra bin, a larger or smaller bin, or to give an extra bin back. Approving invoices the delivery fee; when the bin is delivered or collected, the property's bins are updated and extra bins are listed for the rates levy.</p>
    <Settings heading="Charge" load={() => api.brRules()} save={(c, b) => api.brSaveRule(c, b)} confirmRule={(c) => api.brConfirmRule(c)} canConfig={canConfig} />
    <div className="lg-mb-3"><button className="lg-btn--ghost lg-btn--sm" onClick={() => (levy ? setLevy(null) : api.brLevy().then(setLevy))}>{levy ? 'Hide' : 'Show'} the extra bins for the rates levy</button></div>
    {levy && <table className="lg-table lg-table--plain lg-mb-4"><thead><tr><th>Property</th><th>Assessment</th><th>Bin</th><th>Extra</th><th>Annual charge</th><th>From</th></tr></thead>
      <tbody>{levy.map((l, i) => <tr key={i}><td>{l.address}</td><td>{l.assessmentNumber || ''}</td><td>{l.binType}</td><td>{l.extraQuantity}</td><td>{l.annualCharge == null ? '' : fmtMoney(l.annualCharge)}</td><td>{fmtDate(l.fromDate)}</td></tr>)}
        {!levy.length && <tr><td colSpan={6} className="lg-text-muted">No extra bins.</td></tr>}</tbody></table>}
    <DataGrid gridId="bin-requests" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No bin requests.</div>} />
    {open && <ActionDrawer title={`${open.requestNumber}: ${open.kindLabel}`} onClose={() => { setOpen(null); load(); }}
      rows={[['Property', open.address], ['Household', open.applicantName], ['Bin', `${open.binType}${open.sizeLitres ? `, ${open.sizeLitres} litres` : ''}`], ['How many', open.quantity], ['Why', open.reason],
        ['Annual charge', open.annualCharge == null ? null : fmtMoney(open.annualCharge)], ['Delivery fee', open.deliveryFee == null ? null : fmtMoney(open.deliveryFee)], ['Done on', open.deliveredOn ? fmtDate(open.deliveredOn) : null], ['Status', tone(BR, open.status)], ['Note', open.decisionNote]]}
      actions={!canEdit ? [] : open.status === 'lodged' ? [
        { key: 'decline', label: 'Decline…', button: 'Decline', body: note('Reason (the household is told)'), run: (f) => api.brDecline(open.id, { note: f.note }) },
        { key: 'approve', label: 'Approve…', button: 'Approve', primary: true, body: both(check('Waive the delivery fee', 'waive'), note('Note (needed if the fee is waived)', false)), run: (f) => api.brApprove(open.id, { waiveDelivery: !!f.waive, note: f.note }) },
      ] : open.status === 'approved' ? [
        { key: 'deliver', label: open.kind === 'return_additional' ? 'Collected…' : 'Delivered…', button: 'Record it', primary: true, body: field('On', 'deliveredOn', 'date'), run: (f) => api.brDeliver(open.id, { deliveredOn: f.deliveredOn || undefined }) },
      ] : []} />}
  </>);
}

// ---- Job Costing: nature strip mowing help -------------------------------------------
const NS: Record<string, [string, string]> = { lodged: ['New', W], approved: ['Approved', G], declined: ['Declined', R], ended: ['Ended', N], withdrawn: ['Withdrawn', N] };
export function NatureStripHelp({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const { rows, e, load } = useList(() => api.nsList());
  const [open, setOpen] = useState<any>(null);
  const cols: GridCol[] = [
    { key: 'requestNumber', label: 'Reference' }, { key: 'address', label: 'Property' }, { key: 'applicantName', label: 'Household' },
    { key: 'yearEndsOn', label: 'Year to', render: (r) => fmtDate(r.yearEndsOn), value: (r) => r.yearEndsOn }, { key: 'nextMow', label: 'Next mow', render: (r) => (r.status === 'approved' && r.nextMow ? fmtDate(r.nextMow) : ''), value: (r) => r.nextMow || '' },
    { key: 'status', label: 'Status', render: (r) => tone(NS, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">A household that owns and lives at a property and cannot keep its nature strip mown asks the council to do it for the financial year. Approving puts the property on a recurring mowing schedule (Recurring Work), which raises the work orders the crews are scheduled for.</p>
    <Settings heading="Setting" load={() => api.nsRules()} save={(c, b) => api.nsSaveRule(c, b)} confirmRule={(c) => api.nsConfirmRule(c)} canConfig={canConfig} />
    <DataGrid gridId="nature-strip-help" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No requests for mowing help.</div>} />
    {open && <ActionDrawer title={`${open.requestNumber}: nature strip mowing`} onClose={() => { setOpen(null); load(); }}
      rows={[['Property', open.address], ['Household', open.applicantName], ['Why', open.reason], ['Lives there', open.livesThere ? 'Yes' : 'No'], ['Financial year to', fmtDate(open.yearEndsOn)],
        ['Evidence seen', open.evidenceSighted ? 'Yes' : null], ['Next mow', open.status === 'approved' && open.nextMow ? fmtDate(open.nextMow) : null], ['Status', tone(NS, open.status)], ['Note', open.decisionNote]]}
      actions={!canEdit ? [] : open.status === 'lodged' ? [
        { key: 'decline', label: 'Decline…', button: 'Decline', body: note('Reason (the household is told)'), run: (f) => api.nsDecline(open.id, { note: f.note }) },
        { key: 'approve', label: 'Approve…', button: 'Approve', primary: true, body: both(check('I have seen the evidence that the household cannot mow it (for example a medical certificate)', 'seen'), field('First mow', 'firstMow', 'date'), note('Note (optional)', false)),
          run: (f) => api.nsApprove(open.id, { evidenceSighted: !!f.seen, firstMow: f.firstMow || undefined, note: f.note }) },
      ] : open.status === 'approved' ? [
        { key: 'end', label: 'End…', button: 'End the help', body: note('Reason (the household is told)'), run: (f) => api.nsDecline(open.id, { note: f.note }) },
      ] : []} />}
  </>);
}

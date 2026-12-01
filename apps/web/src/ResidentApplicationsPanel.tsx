import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol, type GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { fmtDate, useFlash, StatusChip } from './ui';

/* =============================================================================
 * APPLICATIONS FROM THE RESIDENT APP, THE OFFICER'S QUEUE (16 November).
 *
 * Shown as a tab in the module that owns each kind: Companion Animals
 * (animals), Pool & Fire Safety (pools and pool inspections, and buildings for
 * fire safety statements) and Food & Health (premises). Approving creates the
 * record in that module with what the officer checked; declining needs the
 * reason the resident is shown.
 * ===========================================================================*/
export type ResAppQueue = 'animals' | 'pools' | 'fire' | 'premises';
const STATUS_LABEL: Record<string, string> = { submitted: 'Waiting for a decision', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn by the resident' };
const STATUS_TONE: Record<string, string> = { submitted: 'var(--lg-warning)', approved: 'var(--lg-success)', declined: 'var(--lg-red-550)', withdrawn: 'var(--lg-grey-550)' };
const INTRO: Record<ResAppQueue, string> = {
  animals: 'Animals residents have asked to add to the register in the app. Check the microchip and the owner, then approve to add the animal to the Animal Register on the owner’s account.',
  pools: 'Pools residents have asked to add to the pool barrier register, and barrier inspections they have asked for. Approving a pool adds it to Swimming Pools on the owner’s account; approving an inspection books it for the day you choose, which the resident is shown.',
  fire: 'Buildings residents have asked to add so they can lodge the annual fire safety statement in the app. Choose where the fire safety schedule comes from, then approve to add the building to the Fire Safety Register.',
  premises: 'Food and health businesses residents have registered in the app. Check the details, then approve to add the business to Regulated Premises on the proprietor’s account.',
};
/** Each kind's answers, labelled, in the order an officer reads them. */
const FIELDS: Record<string, Array<[string, string]>> = {
  animal: [['species', 'Species'], ['name', 'Name'], ['microchip', 'Microchip number'], ['breed', 'Breed'], ['colour', 'Colour'], ['sex', 'Sex'], ['desexed', 'Desexed'], ['dateOfBirth', 'Date of birth']],
  pool: [['poolKind', 'Kind of pool'], ['stateRegisterRef', 'NSW Swimming Pool Register reference'], ['barrierDetail', 'The barrier'], ['wantInspection', 'Asked for an inspection']],
  pool_inspection: [['preferredFrom', 'Earliest date that suits'], ['reason', 'Why'], ['access', 'Getting in']],
  premises: [['tradingName', 'Trading name'], ['premisesKind', 'Kind of business'], ['abn', 'ABN'], ['proprietorName', 'Proprietor'], ['openedOn', 'Opening date'], ['activities', 'What the business does']],
  fire_building: [['name', 'Building'], ['buildingClass', 'Building class'], ['scheduleReference', 'Schedule or consent reference'], ['scheduleDated', 'Schedule dated'], ['managingAgent', 'Managing agent'], ['agentEmail', 'Agent email']],
};
const EDITABLE: Record<string, string[]> = {
  animal: ['name', 'microchip', 'breed', 'colour'], pool: ['stateRegisterRef', 'barrierDetail'], pool_inspection: [],
  premises: ['tradingName', 'abn', 'proprietorName'], fire_building: ['name', 'buildingClass', 'scheduleReference'],
};
const SCHEDULE_SOURCES: Array<[string, string]> = [['development_consent', 'Development consent'], ['cdc', 'Complying development certificate'], ['construction_certificate', 'Construction certificate'], ['fire_safety_order', 'Fire safety order'], ['undertaking', 'Undertaking'], ['legacy', 'Legacy schedule held by the council']];
const show = (v: any) => (v === true ? 'Yes' : v === false ? 'No' : v == null || v === '' ? '' : String(v).replace(/_/g, ' '));

export function ResidentApplicationsPanel({ queue, canEdit }: { queue: ResAppQueue; canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState('submitted');
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.resAppsList(queue, status || undefined).then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, [queue, status]); // eslint-disable-line react-hooks/exhaustive-deps
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' },
    { key: 'label', label: 'Application' },
    { key: 'customer', label: 'Resident' },
    { key: 'address', label: 'Where', render: (r) => <>{r.address || ''}{r.address && !r.councilProperty && r.kind !== 'pool_inspection' ? <span className="lg-text-muted"> (typed by the resident)</span> : null}</> },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={STATUS_LABEL[r.status] || r.status} color={STATUS_TONE[r.status] || 'var(--lg-grey-550)'} />, value: (r) => STATUS_LABEL[r.status] || r.status },
    { key: 'createdAt', label: 'Lodged', render: (r) => fmtDate(r.createdAt) },
    { key: 'createdRecordRef', label: 'Record created', render: (r) => r.createdRecordRef || '' },
  ];
  const actions: GridAction[] = [{ label: 'Open', onClick: (r) => setOpen(r.id) }];
  return (<>
    {flashRegion}
    <p className="lg-fs-md lg-mt-0">{INTRO[queue]}</p>
    <div className="lg-flex lg-gap-3 lg-wrap lg-mb-3">
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">Show
        <select className="lg-input lg-m-0" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="submitted">Waiting for a decision</option><option value="approved">Approved</option><option value="declined">Declined</option><option value="withdrawn">Withdrawn</option><option value="">Every application</option>
        </select></label>
    </div>
    <DataGrid gridId={`resapps-${queue}`} columns={cols} rows={rows} error={err} actions={actions} onRowClick={(r) => setOpen(r.id)}
      empty={<div className="lg-text-muted">{status === 'submitted' ? 'Nothing is waiting. Applications residents make in the app appear here.' : 'No applications.'}</div>} />
    {open && <ApplicationDrawer queue={queue} id={open} canEdit={canEdit} onClose={() => setOpen(null)} onDone={(m) => { setOpen(null); setFlash(m); load(); }} />}
  </>);
}

function ApplicationDrawer({ queue, id, canEdit, onClose, onDone }: { queue: ResAppQueue; id: string; canEdit: boolean; onClose: () => void; onDone: (m: string) => void }) {
  const form = useDialogForm();
  const [a, setA] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [bookedFor, setBookedFor] = useState(''); const [source, setSource] = useState(''); const [note, setNote] = useState('');
  const [declining, setDeclining] = useState(false); const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.resAppGet(queue, id).then((r: any) => { setA(r); if (r.details?.preferredFrom) setBookedFor(r.details.preferredFrom); }).catch((e: any) => setErr(String(e?.message || e))); }, [queue, id]);
  const pending = a?.status === 'submitted';
  async function approve() {
    setBusy(true);
    try {
      const r: any = await api.resAppApprove(queue, id, { details: edits, bookedFor: bookedFor || undefined, scheduleSource: source || undefined, note: note || undefined });
      onDone(a.kind === 'pool_inspection' ? `${a.reference} approved: the inspection is booked for ${fmtDate(r.bookedFor)}.` : `${a.reference} approved and ${r.createdRecordRef} created.`);
    } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  async function decline() {
    setBusy(true);
    try { await api.resAppDecline(queue, id, reason); onDone(`${a.reference} declined. The resident is shown the reason in the app.`); }
    catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  const footer = !a || !pending || !canEdit ? <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    : declining
      ? <><button className="lg-btn--ghost" onClick={() => setDeclining(false)}>Back</button>{form.whyDisabled}<button {...form.saveButton(decline, { busy })} className="lg-btn lg-btn--danger">{busy ? 'Declining…' : 'Decline'}</button></>
      : <><button className="lg-btn--ghost" onClick={() => setDeclining(true)}>Decline…</button>{form.whyDisabled}<button {...form.saveButton(approve, { busy })} className="lg-btn">{busy ? 'Approving…' : a.kind === 'pool_inspection' ? 'Book the inspection' : 'Approve and add to the register'}</button></>;
  return (
    <Drawer title={a ? `${a.label} ${a.reference}` : 'Application from the app'} width={680} onClose={onClose} footer={footer}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {a && (<>
        <table className="lg-table lg-table--plain lg-mb-3"><tbody>
          <tr><th>Resident</th><td>{a.customer}{a.email ? `, ${a.email}` : ''}{a.mobile ? `, ${a.mobile}` : ''}</td></tr>
          <tr><th>Where</th><td>{a.address}{a.kind === 'pool_inspection' && a.poolNumber ? ` (pool ${a.poolNumber})` : ''}{!a.councilProperty && a.kind !== 'pool_inspection' ? ' (typed by the resident: match it to a property before approving if you can)' : ''}</td></tr>
          <tr><th>Status</th><td>{STATUS_LABEL[a.status] || a.status}{a.decidedAt ? `, ${fmtDate(a.decidedAt)}` : ''}</td></tr>
          {a.createdRecordRef && <tr><th>Record created</th><td>{a.createdRecordRef}</td></tr>}
          {a.bookedFor && <tr><th>Inspection booked for</th><td>{fmtDate(a.bookedFor)}</td></tr>}
          {a.decisionNote && <tr><th>{a.status === 'declined' ? 'Reason given' : 'Note'}</th><td>{a.decisionNote}</td></tr>}
          {(FIELDS[a.kind] || []).map(([k, label]) => (
            <tr key={k}><th>{label}</th><td>{pending && canEdit && !declining && (EDITABLE[a.kind] || []).includes(k)
              ? <input className="lg-input lg-m-0" aria-label={label} value={edits[k] ?? (a.details?.[k] ?? '')} onChange={(e) => setEdits((p) => ({ ...p, [k]: e.target.value }))} />
              : show(a.details?.[k])}</td></tr>
          ))}
        </tbody></table>
        {pending && canEdit && !declining && a.kind === 'pool_inspection' && (<>
          <label className="lg-label" htmlFor={form.id('booked')}>Book the inspection for<RequiredMark /></label>
          <DateInput {...form.require('booked', 'The inspection date', bookedFor)} type="date" className="lg-input" value={bookedFor} onChange={(e) => setBookedFor(e.target.value)} />
        </>)}
        {pending && canEdit && !declining && a.kind === 'fire_building' && (<>
          <label className="lg-label" htmlFor={form.id('source')}>Where the fire safety schedule comes from<RequiredMark /></label>
          <select {...form.require('source', 'Where the schedule comes from', source)} className="lg-input" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">Choose…</option>{SCHEDULE_SOURCES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </>)}
        {pending && canEdit && !declining && (<>
          <label className="lg-label lg-mt-3" htmlFor={form.id('note')}>Note on the decision (optional, the resident sees it)</label>
          <textarea id={form.id('note')} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} />
        </>)}
        {pending && canEdit && declining && (<>
          <label className="lg-label" htmlFor={form.id('reason')}>Why it is declined<RequiredMark /></label>
          <textarea {...form.require('reason', 'The reason', reason)} className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="The resident is shown this in the app." />
        </>)}
      </>)}
    </Drawer>
  );
}

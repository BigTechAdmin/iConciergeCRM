import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { fmtDate, useFlash, StatusChip } from './ui';

/* =============================================================================
 * ANIMALS AND OTHER SERVICES, STAFF SCREENS (build 21d).
 *
 *   AnimalChanges   (Animals) a new owner, a new address or a microchip, told
 *                   to the council in the app; a transfer the new owner has
 *                   not accepted in the app, an address off the owner's
 *                   account and every microchip are completed here
 *   AssistedBins    (Waste) carry-out bin services, approved for the council's
 *                   review period, declined or ended with reasons
 * ===========================================================================*/
const W = 'var(--lg-warning)', G = 'var(--lg-success)', N = 'var(--lg-grey-550)', R = 'var(--lg-red-550)';
const AQ: Record<string, [string, string]> = { lodged: ['New', W], awaiting_new_owner: ['Waiting for the new owner', W], completed: ['Done', G], declined: ['Declined', R], withdrawn: ['Withdrawn', N] };
const AB: Record<string, [string, string]> = { lodged: ['New', W], approved: ['Approved', G], declined: ['Declined', R], ended: ['Ended', N], withdrawn: ['Withdrawn', N] };
const KIND: Record<string, string> = { change_owner: 'New owner', change_address: 'New address', microchip: 'Microchip' };
const chip = (map: Record<string, [string, string]>, s: string) => <StatusChip label={(map[s] || [s])[0]} color={(map[s] || ['', N])[1]} />;
const err = (e: any) => String(e?.message || e);

function Rule({ load, save, confirmRule, canConfig }: { load: () => Promise<any[]>; save: (c: string, b: any) => Promise<any>; confirmRule: (c: string) => Promise<any>; canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [draft, setDraft] = useState<Record<string, string>>({}); const [e, setE] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const reload = () => load().then(setRows).catch((x) => setE(err(x)));
  useEffect(() => { reload(); /* eslint-disable-next-line */ }, []);
  const act = async (fn: () => Promise<any>, msg: string, k: string) => { try { await fn(); setFlash(msg); setE(null); setDraft((d) => { const n = { ...d }; delete n[k]; return n; }); reload(); } catch (x) { setE(err(x)); } };
  return (<div className="lg-mb-4">{flashRegion}{e && <div className="lg-err lg-mb-3" role="alert">{e}</div>}
    <table className="lg-table lg-table--plain"><thead><tr><th>Setting</th><th>Value</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{rows.map((r) => (<tr key={r.code}><td>{r.label}</td>
        <td>{canConfig ? <input type="number" min={1} className="lg-input lg-m-0" aria-label={r.label} value={draft[r.code] ?? (r.amount ?? '')} onChange={(ev) => setDraft((d) => ({ ...d, [r.code]: ev.target.value }))} /> : (r.amount ?? 'Not set')}</td>
        <td>{r.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[r.code] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => act(() => save(r.code, { amount: draft[r.code] }), 'Saved. Confirm it before it is used.', r.code)}>Save</button>}{!r.confirmed && r.amount != null && draft[r.code] == null && <button className="lg-btn lg-btn--sm" onClick={() => act(() => confirmRule(r.code), 'Confirmed.', r.code)}>Confirm</button>}</span>}</td></tr>))}</tbody></table>
  </div>);
}

function CustomerPick({ value, onChange }: { value?: string; onChange: (id: string) => void }) {
  const [q, setQ] = useState(''); const [hits, setHits] = useState<any[]>([]);
  const find = async () => { if (q.trim().length < 2) return; try { setHits(await api.searchCustomers(q.trim())); } catch { setHits([]); } };
  return (<div>
    <div className="lg-flex lg-gap-2"><input className="lg-input lg-m-0" aria-label="Find the new owner" placeholder="Name, email or customer number" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } }} /><button type="button" className="lg-btn--ghost" onClick={find}>Find</button></div>
    {hits.slice(0, 8).map((h: any) => <label key={h.id} className="lg-flex lg-gap-2 lg-items-center lg-mt-2"><input type="radio" name="newowner" checked={value === h.id} onChange={() => onChange(h.id)} /> {h.name} {h.customerNumber ? `(${h.customerNumber})` : ''}</label>)}
  </div>);
}

export function AnimalChanges({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [e, setE] = useState<string | null>(null); const [open, setOpen] = useState<any>(null);
  const load = () => api.aqList().then((r: any[]) => { setE(null); setRows(r); }).catch((x) => { setE(err(x)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'requestNumber', label: 'Reference' }, { key: 'kind', label: 'Change', render: (r) => KIND[r.kind], value: (r) => r.kind },
    { key: 'animal', label: 'Animal', render: (r) => `${r.animalName || ''} (${r.animalNumber})`, value: (r) => r.animalNumber }, { key: 'ownerName', label: 'Owner' },
    { key: 'lodgedAt', label: 'Told', render: (r) => fmtDate(r.lodgedAt), value: (r) => r.lodgedAt }, { key: 'status', label: 'Status', render: (r) => chip(AQ, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">Changes owners tell the council about in the app. A move to another property on the owner's own account is done at once and listed here as done; a new owner who has the app accepts the transfer there. Complete the rest here: choose the new owner, check the address, or verify the microchip. A change of owner is flagged for lodgement with the state register.</p>
    <Rule canConfig={canConfig} load={() => api.aqRules()} save={api.aqSaveRule} confirmRule={api.aqConfirmRule} />
    <DataGrid gridId="animal-changes" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No changes from the app.</div>} />
    {open && <ChangeDrawer q={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function ChangeDrawer({ q, canEdit, onClose }: { q: any; canEdit: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [act, setAct] = useState(''); const [f, setF] = useState<Record<string, any>>({}); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const run = async (fn: () => Promise<any>) => { setBusy(true); try { await fn(); onClose(); } catch (x) { form.fail(err(x)); } finally { setBusy(false); } };
  const live = ['lodged', 'awaiting_new_owner'].includes(q.status);
  const what = q.kind === 'change_owner' ? `To ${q.newOwnerName || q.newOwnerEmail}` : q.kind === 'change_address' ? (q.newPropertyAddress || q.newAddress) : `${q.microchipNumber}${q.microchipImplanter ? `, implanted by ${q.microchipImplanter}` : ''}${q.microchipImplantedOn ? ` on ${fmtDate(q.microchipImplantedOn)}` : ''}`;
  return (
    <Drawer title={`${KIND[q.kind]} ${q.requestNumber} · ${q.animalName || q.animalNumber}`} width={640} onClose={onClose}
      footer={!act ? <><button className="lg-btn--ghost" onClick={onClose}>Close</button>{canEdit && live && <><button className="lg-btn--ghost" onClick={() => setAct('decline')}>Decline…</button><button className="lg-btn" onClick={() => setAct('complete')}>Complete…</button></>}</>
        : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(() => run(() => act === 'complete' ? api.aqComplete(q.id, { customerId: f.customerId, note: f.note }) : api.aqDecline(q.id, { note: f.note })), { busy })} className="lg-btn">{act === 'complete' ? 'Complete' : 'Decline'}</button></>}>
      {form.banner}
      <table className="lg-table lg-table--plain lg-mb-3"><tbody>
        <tr><th>Animal</th><td>{q.animalName} ({q.animalNumber}), {q.species}{q.breed ? `, ${q.breed}` : ''}</td></tr><tr><th>Owner</th><td>{q.ownerName}</td></tr>
        <tr><th>{KIND[q.kind]}</th><td>{what}</td></tr>{q.kind === 'microchip' && <tr><th>Recorded now</th><td>{q.currentMicrochip || 'None'}</td></tr>}
        {q.note && <tr><th>Owner's note</th><td>{q.note}</td></tr>}<tr><th>Status</th><td>{(AQ[q.status] || [q.status])[0]}{q.decisionNote ? `: ${q.decisionNote}` : ''}</td></tr>
      </tbody></table>
      {act === 'complete' && q.kind === 'change_owner' && !q.newOwnerCustomerId && <><label className="lg-label" htmlFor={form.id('c')}>New owner<RequiredMark /></label><CustomerPick value={f.customerId} onChange={(id) => set('customerId', id)} /></>}
      {act === 'complete' && q.kind === 'microchip' && <p className="lg-text-muted">Check the number against the implanter's record or a scan before completing; it replaces the microchip on the register.</p>}
      {act && <><label className="lg-label" htmlFor={form.id('n')}>{act === 'decline' ? 'Reason (the owner is told)' : 'Note'}{act === 'decline' && <RequiredMark />}</label>
        {act === 'decline' ? <textarea {...form.require('n', 'Reason', f.note || '')} className="lg-input" value={f.note || ''} onChange={(ev) => set('note', ev.target.value)} /> : <textarea id={form.id('n')} className="lg-input" value={f.note || ''} onChange={(ev) => set('note', ev.target.value)} />}</>}
    </Drawer>
  );
}

export function AssistedBins({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [e, setE] = useState<string | null>(null); const [open, setOpen] = useState<any>(null);
  const load = () => api.abList().then((r: any[]) => { setE(null); setRows(r); }).catch((x) => { setE(err(x)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'requestNumber', label: 'Reference' }, { key: 'address', label: 'Property' }, { key: 'applicantName', label: 'Applicant' },
    { key: 'reviewOn', label: 'Review by', render: (r) => (r.reviewOn ? <span className={r.reviewDue ? 'lg-text-danger lg-fw-700' : ''}>{fmtDate(r.reviewOn)}{r.reviewDue ? ' (due)' : ''}</span> : ''), value: (r) => r.reviewOn || '' },
    { key: 'status', label: 'Status', render: (r) => chip(AB, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">Households that cannot take their bins to the kerb. Approve for the review period below (the crew then collects from where the bins are kept), decline with the reason, or end a service at review.</p>
    <Rule canConfig={canConfig} load={() => api.abRules()} save={api.abSaveRule} confirmRule={api.abConfirmRule} />
    <DataGrid gridId="assisted-bins" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No assisted services.</div>} />
    {open && <AssistedDrawer s={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function AssistedDrawer({ s, canEdit, onClose }: { s: any; canEdit: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [act, setAct] = useState(''); const [f, setF] = useState<Record<string, any>>({}); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const go = async () => { setBusy(true); try { await api.abDecide(s.id, { status: act, startsOn: f.startsOn, note: f.note }); onClose(); } catch (x) { form.fail(err(x)); } finally { setBusy(false); } };
  const label: Record<string, string> = { approved: 'Approve', declined: 'Decline', ended: 'End the service' };
  return (
    <Drawer title={`Assisted service ${s.requestNumber}`} width={620} onClose={onClose}
      footer={!act ? <><button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {canEdit && s.status === 'lodged' && <><button className="lg-btn--ghost" onClick={() => setAct('declined')}>Decline…</button><button className="lg-btn" onClick={() => setAct('approved')}>Approve…</button></>}
        {canEdit && s.status === 'approved' && <button className="lg-btn--ghost" onClick={() => setAct('ended')}>End…</button>}</>
        : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(go, { busy })} className="lg-btn">{label[act]}</button></>}>
      {form.banner}
      <table className="lg-table lg-table--plain lg-mb-3"><tbody>
        <tr><th>Property</th><td>{s.address}</td></tr><tr><th>Applicant</th><td>{s.applicantName}{s.lodgedInApp ? ' (in the resident app)' : ''}</td></tr>
        <tr><th>Why</th><td>{s.reason}</td></tr><tr><th>No one else can</th><td>{s.noOneElse ? 'Yes' : 'Not stated'}</td></tr>{s.binLocation && <tr><th>Bins kept</th><td>{s.binLocation}</td></tr>}
        <tr><th>Status</th><td>{(AB[s.status] || [s.status])[0]}{s.startsOn ? `, from ${fmtDate(s.startsOn)}` : ''}{s.reviewOn ? `, review by ${fmtDate(s.reviewOn)}` : ''}{s.decisionNote ? `: ${s.decisionNote}` : ''}</td></tr>
      </tbody></table>
      {act === 'approved' && <><label className="lg-label" htmlFor={form.id('s')}>Starts on (today if blank)</label><DateInput id={form.id('s')} type="date" className="lg-input" value={f.startsOn || ''} onChange={(ev) => set('startsOn', ev.target.value)} /></>}
      {act && <><label className="lg-label" htmlFor={form.id('n')}>{act === 'approved' ? 'Note to the household' : 'Reason (the household is told)'}{act !== 'approved' && <RequiredMark />}</label>
        {act === 'approved' ? <textarea id={form.id('n')} className="lg-input" value={f.note || ''} onChange={(ev) => set('note', ev.target.value)} /> : <textarea {...form.require('n', 'Reason', f.note || '')} className="lg-input" value={f.note || ''} onChange={(ev) => set('note', ev.target.value)} />}</>}
    </Drawer>
  );
}

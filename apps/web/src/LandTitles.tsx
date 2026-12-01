import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol, type GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { KpiTiles, type KpiTile } from './DashKit';
import { fmtDate, fmtMoney, useFlash, StatusChip } from './ui';

/* =============================================================================
 * THE LAND TITLES REGISTER, STAFF SCREENS (build 17a).
 *
 *   Land Titles Register   every title, who holds it and what is registered
 *                          against it, with its dealing history; open a title
 *   Dealings               lodged, requisitioned, registered or rejected, in
 *                          the order lodged; register one to change the title
 *   Title Searches         searches asked for, issued as a certificate
 *   Land Title Fees        (Setup and Maintenance) the council's fees,
 *                          confirmed before anything is lodged
 * ===========================================================================*/
export const DEALING_LABEL: Record<string, string> = {
  transfer: 'Transfer', transmission: 'Transmission (on death or bankruptcy)', mortgage: 'Mortgage', discharge_of_mortgage: 'Discharge of mortgage',
  lease: 'Lease', surrender_of_lease: 'Surrender of lease', caveat: 'Caveat', withdrawal_of_caveat: 'Withdrawal of caveat',
  easement: 'Easement', covenant: 'Covenant', release_of_easement: 'Release of easement',
};
const OWNER_KINDS = ['transfer', 'transmission'];
const CREATE_KINDS: Record<string, string> = { mortgage: 'Mortgagee (the lender)', lease: 'Lessee', caveat: 'Caveator', easement: 'Who has the benefit', covenant: 'Who has the benefit' };
const END_KINDS: Record<string, string> = { discharge_of_mortgage: 'mortgage', surrender_of_lease: 'lease', withdrawal_of_caveat: 'caveat', release_of_easement: 'easement' };
const DSTATUS: Record<string, [string, string]> = {
  lodged: ['Lodged', 'var(--lg-warning)'], requisitioned: ['Requisitioned', 'var(--lg-info)'], registered: ['Registered', 'var(--lg-success)'],
  rejected: ['Rejected', 'var(--lg-red-550)'], withdrawn: ['Withdrawn', 'var(--lg-grey-550)'],
};
const TENANCY: Record<string, string> = { sole: 'Sole proprietor', joint: 'Joint tenants', common: 'Tenants in common' };

export function LandTitlesDashboard({ onGo }: { onGo: (t: string) => void }) {
  const [d, setD] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.ltDashboard().then(setD).catch((e: any) => setErr(String(e?.message || e))); }, []);
  if (!d) return <div className="lg-text-muted">{err || 'Loading…'}</div>;
  const tiles: KpiTile[] = [
    { label: 'Current titles', value: d.titles, onClick: () => onGo('titles') },
    { label: 'Dealings lodged', value: d.lodged, onClick: () => onGo('dealings'), severity: d.lodged > 0 ? 'warn' : undefined },
    { label: 'Requisitioned', value: d.requisitioned, onClick: () => onGo('dealings') },
    { label: 'Registered in 30 days', value: d.registered30, onClick: () => onGo('dealings'), severity: 'good' },
    { label: 'Searches waiting', value: d.searches, onClick: () => onGo('searches'), severity: d.searches > 0 ? 'warn' : undefined },
    { label: 'Fees not confirmed', value: d.unconfirmedFees, onClick: () => onGo('ltfees'), severity: d.unconfirmedFees > 0 ? 'crit' : 'good' },
  ];
  return <KpiTiles items={tiles} />;
}

// ---- the register ----------------------------------------------------------------
export function LandTitlesRegister({ canEdit, canRegister }: { canEdit: boolean; canRegister: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null); const [create, setCreate] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  // The grid's own Filter row searches each column, proprietors included.
  const load = () => api.ltTitles().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'titleRef', label: 'Title' }, { key: 'landDescription', label: 'Land' }, { key: 'address', label: 'Property' },
    { key: 'proprietors', label: 'Registered proprietors' },
    { key: 'interests', label: 'Interests', align: 'right' }, { key: 'pending', label: 'Dealings waiting', align: 'right' },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={r.status === 'current' ? 'Current' : 'Cancelled'} color={r.status === 'current' ? 'var(--lg-success)' : 'var(--lg-grey-550)'} />, value: (r) => r.status },
  ];
  const actions: GridAction[] = [{ label: 'Open', onClick: (r) => setOpen(r.id) }];
  return (<>
    {flashRegion}
    <DataGrid gridId="lt-titles" columns={cols} rows={rows} error={err} actions={actions} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Open a title' : undefined} onCreate={canEdit ? () => setCreate(true) : undefined}
      empty={<div className="lg-text-muted">No titles on the register yet. Open a title to start it.</div>} />
    {create && <TitleForm onClose={() => setCreate(false)} onSaved={(m) => { setCreate(false); setFlash(m); load(); }} />}
    {open && <TitleDrawer id={open} canEdit={canEdit} canRegister={canRegister} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

type Prop = { name: string; customer: CustomerPick | null; shareNum: string; shareDen: string };
const blankProp = (): Prop => ({ name: '', customer: null, shareNum: '1', shareDen: '1' });
function ProprietorRows({ rows, setRows }: { rows: Prop[]; setRows: (r: Prop[]) => void }) {
  return (<>
    {rows.map((p, i) => (
      <div key={i} className="lg-flex lg-gap-2 lg-items-end lg-mb-2 lg-wrap">
        <div className="lg-flex-2"><label className="lg-label">Name</label><input className="lg-input lg-m-0" aria-label={`Proprietor ${i + 1} name`} value={p.name} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></div>
        <div className="lg-flex-2"><label className="lg-label">Customer record (optional)</label><CustomerTypeahead value={p.customer} onChange={(c) => setRows(rows.map((x, j) => (j === i ? { ...x, customer: c, name: x.name || c?.customerName || '' } : x)))} placeholder="Link a customer…" /></div>
        {rows.length > 1 && <div className="lg-flex-1"><label className="lg-label">Share</label><div className="lg-flex lg-gap-1 lg-items-center"><input className="lg-input lg-m-0" aria-label={`Proprietor ${i + 1} share numerator`} value={p.shareNum} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, shareNum: e.target.value } : x)))} /> / <input className="lg-input lg-m-0" aria-label={`Proprietor ${i + 1} share denominator`} value={p.shareDen} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, shareDen: e.target.value } : x)))} /></div></div>}
        {rows.length > 1 && <button type="button" className="lg-btn--ghost lg-btn--sm" aria-label={`Remove proprietor ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>}
      </div>
    ))}
    <button type="button" className="lg-btn--ghost" onClick={() => setRows([...rows, blankProp()])}>Add a proprietor</button>
    {rows.length > 1 && <p className="lg-fs-md lg-text-muted lg-mt-1">Leave every share at 1/1 for joint tenants (who hold the whole together); give shares that add up to the whole for tenants in common.</p>}
  </>);
}
const propsBody = (rows: Prop[]) => rows.map((p) => ({ name: p.name, customerId: p.customer?.customerId || null, shareNum: p.shareNum, shareDen: p.shareDen }));

function TitleForm({ onClose, onSaved }: { onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [titleRef, setTitleRef] = useState(''); const [land, setLand] = useState(''); const [area, setArea] = useState(''); const [notes, setNotes] = useState('');
  const [props, setProps] = useState<Prop[]>([blankProp()]); const [busy, setBusy] = useState(false);
  async function save() { setBusy(true); try { await api.ltCreateTitle({ titleRef, landDescription: land, areaSqm: area || null, notes: notes || null, proprietors: propsBody(props) }); onSaved(`Title ${titleRef} opened.`); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  return (
    <Drawer title="Open a title" width={760} onClose={onClose} footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Opening…' : 'Open the title'}</button></>}>
      {form.banner}
      <p className="lg-fs-md lg-mt-0">This is how the register is loaded. After a title is open, only a registered dealing changes who holds it.</p>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('ref')}>Title reference<RequiredMark /></label><input {...form.require('ref', 'Title reference', titleRef)} className="lg-input" value={titleRef} onChange={(e) => setTitleRef(e.target.value)} placeholder="For example Portion 44a" /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('area')}>Area (square metres)</label><input id={form.id('area')} type="number" min={0} className="lg-input" value={area} onChange={(e) => setArea(e.target.value)} /></div>
      </div>
      <label className="lg-label" htmlFor={form.id('land')}>The land<RequiredMark /></label><textarea {...form.require('land', 'The land', land)} className="lg-input" value={land} onChange={(e) => setLand(e.target.value)} />
      <h3 className="lg-mt-3">Registered proprietors</h3>
      <span hidden {...form.require('prop', 'A proprietor', props.some((p) => p.name.trim()) ? 'y' : '')} />
      <ProprietorRows rows={props} setRows={setProps} />
      <label className="lg-label lg-mt-3" htmlFor={form.id('notes')}>Notes</label><textarea id={form.id('notes')} className="lg-input" value={notes} onChange={(e) => setNotes(e.target.value)} />
    </Drawer>
  );
}

function TitleDrawer({ id, canEdit, canRegister, onClose }: { id: string; canEdit: boolean; canRegister: boolean; onClose: () => void }) {
  const [t, setT] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [lodge, setLodge] = useState(false); const [dealing, setDealing] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.ltTitle(id).then(setT).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Drawer title={t ? `Title ${t.titleRef}` : 'Title'} width={820} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Close</button>{canEdit && t?.status === 'current' && <button className="lg-btn" onClick={() => setLodge(true)}>Lodge a dealing</button>}</>}>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {t && (<>
        <table className="lg-table lg-table--plain lg-mb-3"><tbody>
          <tr><th>Land</th><td>{t.landDescription}</td></tr>
          {t.address && <tr><th>Property</th><td>{t.address}</td></tr>}
          {t.areaSqm != null && <tr><th>Area</th><td>{t.areaSqm.toLocaleString('en-AU')} m²</td></tr>}
          <tr><th>Status</th><td>{t.status === 'current' ? 'Current' : 'Cancelled'}</td></tr>
        </tbody></table>
        <h3>Registered proprietors</h3>
        <table className="lg-table lg-table--plain lg-mb-3"><thead><tr><th>Name</th><th>Share</th><th>Holding</th><th>By</th><th>Ended by</th></tr></thead>
          <tbody>{t.proprietors.map((p: any) => <tr key={p.id} className={p.current ? '' : 'lg-text-muted'}><td>{p.name}</td><td>{p.share}</td><td>{TENANCY[p.tenancy] || p.tenancy}</td><td>{p.fromDealing || 'Opening entry'}</td><td>{p.endedBy || ''}</td></tr>)}</tbody></table>
        <h3>Registered interests</h3>
        {t.interests.length === 0 ? <p className="lg-text-muted">None.</p> : (
          <table className="lg-table lg-table--plain lg-mb-3"><thead><tr><th>Interest</th><th>Party</th><th>Details</th><th>Registered by</th><th>Discharged by</th></tr></thead>
            <tbody>{t.interests.map((i: any) => <tr key={i.id} className={i.current ? '' : 'lg-text-muted'}><td>{i.kind.charAt(0).toUpperCase() + i.kind.slice(1)}{i.termTo ? ` to ${fmtDate(i.termTo)}` : ''}</td><td>{i.partyName}</td><td>{i.details || ''}</td><td>{i.registeredBy || ''}</td><td>{i.dischargedBy || ''}</td></tr>)}</tbody></table>
        )}
        <h3>Dealings</h3>
        {t.dealings.length === 0 ? <p className="lg-text-muted">None.</p> : (
          <table className="lg-table lg-table--plain"><thead><tr><th>Dealing</th><th>Kind</th><th>Lodged by</th><th>Lodged</th><th>Status</th></tr></thead>
            <tbody>{t.dealings.map((d: any) => <tr key={d.id}><td><button type="button" className="lg-linklike" onClick={() => setDealing(d.id)}>{d.dealingNumber}</button></td><td>{d.label}</td><td>{d.lodgerName}</td><td>{fmtDate(d.lodgedAt)}</td><td>{(DSTATUS[d.status] || [d.status])[0]}</td></tr>)}</tbody></table>
        )}
      </>)}
      {lodge && t && <LodgeForm title={t} onClose={() => setLodge(false)} onSaved={(m) => { setLodge(false); setFlash(m); load(); }} />}
      {dealing && <DealingDrawer id={dealing} canEdit={canEdit} canRegister={canRegister} onClose={() => { setDealing(null); load(); }} />}
    </Drawer>
  );
}

function LodgeForm({ title, onClose, onSaved }: { title: any; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [kind, setKind] = useState(''); const [lodger, setLodger] = useState<CustomerPick | null>(null); const [lodgerName, setLodgerName] = useState('');
  const [props, setProps] = useState<Prop[]>([blankProp()]); const [partyName, setPartyName] = useState(''); const [details, setDetails] = useState(''); const [termTo, setTermTo] = useState('');
  const [target, setTarget] = useState(''); const [consideration, setConsideration] = useState(''); const [busy, setBusy] = useState(false);
  const targets = (title.interests || []).filter((i: any) => i.current && END_KINDS[kind] === i.kind);
  async function save() {
    setBusy(true);
    try {
      const r: any = await api.ltLodge({ titleId: title.id, kind, lodgedByCustomerId: lodger?.customerId || null, lodgerName: lodgerName || lodger?.customerName || null,
        proprietors: OWNER_KINDS.includes(kind) ? propsBody(props) : undefined, partyName: partyName || undefined, details: details || undefined, termTo: termTo || undefined,
        targetInterestId: target || undefined, consideration: consideration || null });
      onSaved(`${r.label} ${r.dealingNumber} lodged on ${title.titleRef}.${r.invoiceNumber ? ` Fee invoice ${r.invoiceNumber}.` : ''}`);
    } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title={`Lodge a dealing on ${title.titleRef}`} width={760} onClose={onClose} footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Lodging…' : 'Lodge'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('kind')}>Kind of dealing<RequiredMark /></label>
      <select {...form.require('kind', 'Kind of dealing', kind)} className="lg-input" value={kind} onChange={(e) => { setKind(e.target.value); setTarget(''); }}>
        <option value="">Choose…</option>{Object.entries(DEALING_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <label className="lg-label lg-mt-3">Lodged by (customer record, optional; the fee is raised on it)</label>
      <CustomerTypeahead value={lodger} onChange={setLodger} placeholder="Search customers…" />
      <label className="lg-label lg-mt-2" htmlFor={form.id('lodger')}>Lodger’s name (solicitor, conveyancer or party)</label>
      <input id={form.id('lodger')} className="lg-input" value={lodgerName} onChange={(e) => setLodgerName(e.target.value)} placeholder={lodger?.customerName || ''} />
      {OWNER_KINDS.includes(kind) && (<>
        <h3 className="lg-mt-3">New registered proprietors</h3>
        <ProprietorRows rows={props} setRows={setProps} />
        <label className="lg-label lg-mt-3" htmlFor={form.id('cons')}>Consideration ($, optional)</label><input id={form.id('cons')} type="number" min={0} className="lg-input" value={consideration} onChange={(e) => setConsideration(e.target.value)} />
      </>)}
      {CREATE_KINDS[kind] && (<>
        <label className="lg-label lg-mt-3" htmlFor={form.id('party')}>{CREATE_KINDS[kind]}<RequiredMark /></label><input {...form.require('party', CREATE_KINDS[kind], partyName)} className="lg-input" value={partyName} onChange={(e) => setPartyName(e.target.value)} />
        {kind === 'lease' && (<><label className="lg-label" htmlFor={form.id('term')}>Lease ends<RequiredMark /></label><DateInput {...form.require('term', 'Lease ends', termTo)} type="date" className="lg-input" value={termTo} onChange={(e) => setTermTo(e.target.value)} /></>)}
        <label className="lg-label" htmlFor={form.id('det')}>Details</label><textarea id={form.id('det')} className="lg-input" value={details} onChange={(e) => setDetails(e.target.value)} />
      </>)}
      {END_KINDS[kind] && (<>
        <label className="lg-label lg-mt-3" htmlFor={form.id('target')}>The {END_KINDS[kind]} it ends<RequiredMark /></label>
        <select {...form.require('target', `The ${END_KINDS[kind]} it ends`, target)} className="lg-input" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">{targets.length ? 'Choose…' : `There is no current ${END_KINDS[kind]} on this title`}</option>
          {targets.map((i: any) => <option key={i.id} value={i.id}>{i.partyName}{i.registeredBy ? ` (${i.registeredBy})` : ''}</option>)}
        </select>
      </>)}
    </Drawer>
  );
}

// ---- dealings ------------------------------------------------------------------
export function LandDealings({ canEdit, canRegister }: { canEdit: boolean; canRegister: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [status, setStatus] = useState('pending'); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const load = () => api.ltDealings(status || undefined).then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  const cols: GridCol[] = [
    { key: 'dealingNumber', label: 'Dealing' }, { key: 'label', label: 'Kind' }, { key: 'titleRef', label: 'Title' }, { key: 'lodgerName', label: 'Lodged by' },
    { key: 'lodgedAt', label: 'Lodged', render: (r) => fmtDate(r.lodgedAt) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(DSTATUS[r.status] || [r.status])[0]} color={(DSTATUS[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
    { key: 'invoiceBalance', label: 'Fee owing', align: 'right', render: (r) => (r.invoiceBalance == null ? '' : fmtMoney(r.invoiceBalance)), value: (r) => Number(r.invoiceBalance) || 0 },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">Dealings register in the order they were lodged on each title. Open one to examine it, requisition it, or register it so the title changes.</p>
    <div className="lg-flex lg-gap-3 lg-mb-3"><label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">Show
      <select className="lg-input lg-m-0" value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="pending">Waiting to be registered</option><option value="registered">Registered</option><option value="rejected">Rejected</option><option value="withdrawn">Withdrawn</option><option value="">Every dealing</option>
      </select></label></div>
    <DataGrid gridId="lt-dealings" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      empty={<div className="lg-text-muted">{status === 'pending' ? 'Nothing is waiting. Lodge a dealing from the title it is on.' : 'No dealings.'}</div>} />
    {open && <DealingDrawer id={open} canEdit={canEdit} canRegister={canRegister} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function DealingDrawer({ id, canEdit, canRegister, onClose }: { id: string; canEdit: boolean; canRegister: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [d, setD] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<'view' | 'requisition' | 'reject'>('view'); const [note, setNote] = useState(''); const [consent, setConsent] = useState(false); const [busy, setBusy] = useState(false);
  const load = () => api.ltDealing(id).then(setD).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<any>) => { setBusy(true); try { await fn(); setMode('view'); setNote(''); await load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const pending = d && ['lodged', 'requisitioned'].includes(d.status);
  const blocked = d && d.waitingBehind?.length > 0;
  const needsConsent = d && d.currentCaveats?.length > 0 && !['withdrawal_of_caveat', 'caveat'].includes(d.kind);
  let footer = <button className="lg-btn--ghost" onClick={onClose}>Close</button>;
  if (pending && mode === 'requisition') footer = <><button className="lg-btn--ghost" onClick={() => setMode('view')}>Back</button>{form.whyDisabled}<button {...form.saveButton(() => run(() => api.ltRequisition(id, note)), { busy })} className="lg-btn">Requisition</button></>;
  else if (pending && mode === 'reject') footer = <><button className="lg-btn--ghost" onClick={() => setMode('view')}>Back</button>{form.whyDisabled}<button {...form.saveButton(() => run(() => api.ltReject(id, note)), { busy })} className="lg-btn lg-btn--danger">Reject</button></>;
  else if (pending) footer = <>
    <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    {canEdit && <button className="lg-btn--ghost" onClick={() => run(() => api.ltWithdraw(id))}>Withdraw</button>}
    {canRegister && d.status === 'lodged' && <button className="lg-btn--ghost" onClick={() => setMode('requisition')}>Requisition…</button>}
    {canRegister && d.status === 'requisitioned' && <button className="lg-btn--ghost" onClick={() => run(() => api.ltAnswered(id))}>Requisition answered</button>}
    {canRegister && <button className="lg-btn--ghost" onClick={() => setMode('reject')}>Reject…</button>}
    {canRegister && d.status === 'lodged' && <button className="lg-btn" onClick={() => run(() => api.ltRegister(id, { caveatConsent: consent }))}>Register</button>}
  </>;
  return (
    <Drawer title={d ? `${d.label} ${d.dealingNumber}` : 'Dealing'} width={720} onClose={onClose} footer={footer}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {d && (<>
        {blocked && pending && <div className="lg-banner lg-mb-3" role="status">Waiting behind {d.waitingBehind.map((w: any) => `${w.label} ${w.dealingNumber}`).join(', ')}, lodged on this title first. It registers after {d.waitingBehind.length === 1 ? 'that one is' : 'those are'} registered, rejected or withdrawn.</div>}
        <table className="lg-table lg-table--plain lg-mb-3"><tbody>
          <tr><th>Title</th><td>{d.titleRef}: {d.landDescription}</td></tr>
          <tr><th>Status</th><td>{(DSTATUS[d.status] || [d.status])[0]}{d.registeredAt ? `, ${fmtDate(d.registeredAt)}` : ''}</td></tr>
          <tr><th>Lodged</th><td>{fmtDate(d.lodgedAt)} by {d.lodgerName}{d.lodgedInApp ? ' (in the resident app)' : ''}</td></tr>
          {d.parties?.proprietors && <tr><th>New proprietors</th><td>{d.parties.proprietors.map((p: any) => `${p.name}${p.shareDen > 1 ? ` (${p.shareNum}/${p.shareDen})` : ''}`).join(', ')}{d.parties.tenancy && d.parties.tenancy !== 'sole' ? `, ${TENANCY[d.parties.tenancy].toLowerCase()}` : ''}</td></tr>}
          {d.parties?.partyName && <tr><th>Party</th><td>{d.parties.partyName}{d.parties.termTo ? `, to ${fmtDate(d.parties.termTo)}` : ''}</td></tr>}
          {d.parties?.details && <tr><th>Details</th><td>{d.parties.details}</td></tr>}
          {d.targetKind && <tr><th>Ends</th><td>The {d.targetKind} to {d.targetParty}</td></tr>}
          {d.consideration != null && <tr><th>Consideration</th><td>{fmtMoney(d.consideration)}</td></tr>}
          {d.invoiceNumber && <tr><th>Fee</th><td>Invoice {d.invoiceNumber}{d.invoiceBalance > 0.005 ? `, ${fmtMoney(d.invoiceBalance)} owing` : ', paid'}</td></tr>}
          {d.requisitionNote && <tr><th>Requisition</th><td>{d.requisitionNote}</td></tr>}
          {d.decisionNote && <tr><th>{d.status === 'rejected' ? 'Reason' : 'Note'}</th><td>{d.decisionNote}</td></tr>}
        </tbody></table>
        {pending && canRegister && mode === 'view' && needsConsent && (
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> A caveat by {d.currentCaveats.map((c: any) => c.partyName).join(', ')} is on this title: the caveator’s consent is held, or the caveat has lapsed</label>
        )}
        {mode !== 'view' && (<><label className="lg-label" htmlFor={form.id('note')}>{mode === 'requisition' ? 'What the lodger must put right' : 'Why it is rejected'}<RequiredMark /></label>
          <textarea {...form.require('note', 'The note', note)} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></>)}
      </>)}
    </Drawer>
  );
}

// ---- searches --------------------------------------------------------------------
export function LandTitleSearches({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [status, setStatus] = useState('requested'); const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null); const [create, setCreate] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.ltSearches(status || undefined).then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  const cols: GridCol[] = [
    { key: 'searchNumber', label: 'Search' }, { key: 'titleRefAsked', label: 'Title asked for' }, { key: 'requesterName', label: 'For' },
    { key: 'requestedInApp', label: 'Asked in the app', render: (r) => (r.requestedInApp ? 'Yes' : 'No') },
    { key: 'createdAt', label: 'Asked', render: (r) => fmtDate(r.createdAt) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={r.status === 'requested' ? 'Waiting' : r.status === 'issued' ? 'Issued' : 'Refused'} color={r.status === 'issued' ? 'var(--lg-success)' : r.status === 'refused' ? 'var(--lg-red-550)' : 'var(--lg-warning)'} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    <div className="lg-flex lg-gap-3 lg-mb-3"><label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">Show
      <select className="lg-input lg-m-0" value={status} onChange={(e) => setStatus(e.target.value)}><option value="requested">Waiting</option><option value="issued">Issued</option><option value="refused">Refused</option><option value="">Every search</option></select></label></div>
    <DataGrid gridId="lt-searches" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Search a title' : undefined} onCreate={canEdit ? () => setCreate(true) : undefined}
      empty={<div className="lg-text-muted">No searches.</div>} />
    {create && <SearchForm onClose={() => setCreate(false)} onSaved={(m) => { setCreate(false); setFlash(m); load(); }} />}
    {open && <SearchDrawer id={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
  </>);
}
function SearchForm({ onClose, onSaved }: { onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [titleRef, setTitleRef] = useState(''); const [cust, setCust] = useState<CustomerPick | null>(null); const [name, setName] = useState(''); const [purpose, setPurpose] = useState(''); const [busy, setBusy] = useState(false);
  async function save() { setBusy(true); try { const r: any = await api.ltRequestSearch({ titleRef, customerId: cust?.customerId || null, requesterName: name || cust?.customerName || null, purpose: purpose || null, issueNow: true }); onSaved(`Search ${r.searchNumber} ${r.status === 'issued' ? 'issued' : 'recorded'}.`); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  return (
    <Drawer title="Search a title" onClose={onClose} footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Searching…' : 'Search and issue'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('ref')}>Title reference<RequiredMark /></label><input {...form.require('ref', 'Title reference', titleRef)} className="lg-input" value={titleRef} onChange={(e) => setTitleRef(e.target.value)} />
      <label className="lg-label lg-mt-3">For (customer record, optional; the fee is raised on it)</label><CustomerTypeahead value={cust} onChange={setCust} placeholder="Search customers…" />
      <label className="lg-label lg-mt-2" htmlFor={form.id('name')}>Name</label><input id={form.id('name')} className="lg-input" value={name} onChange={(e) => setName(e.target.value)} placeholder={cust?.customerName || ''} />
      <label className="lg-label" htmlFor={form.id('purpose')}>Purpose</label><input id={form.id('purpose')} className="lg-input" value={purpose} onChange={(e) => setPurpose(e.target.value)} />
    </Drawer>
  );
}
function SearchDrawer({ id, canEdit, onClose }: { id: string; canEdit: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [s, setS] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [refusing, setRefusing] = useState(false); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const load = () => api.ltSearch(id).then(setS).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<any>) => { setBusy(true); try { await fn(); setRefusing(false); await load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const waiting = s?.status === 'requested';
  const c = s?.certificate;
  return (
    <Drawer title={s ? `Search ${s.searchNumber}` : 'Search'} width={720} onClose={onClose}
      footer={!waiting || !canEdit ? <button className="lg-btn--ghost" onClick={onClose}>Close</button>
        : refusing ? <><button className="lg-btn--ghost" onClick={() => setRefusing(false)}>Back</button>{form.whyDisabled}<button {...form.saveButton(() => run(() => api.ltRefuseSearch(id, note)), { busy })} className="lg-btn lg-btn--danger">Refuse</button></>
          : <><button className="lg-btn--ghost" onClick={() => setRefusing(true)}>Refuse…</button><button className="lg-btn" onClick={() => run(() => api.ltIssueSearch(id))}>Issue the certificate</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {s && (<>
        <table className="lg-table lg-table--plain lg-mb-3"><tbody>
          <tr><th>Title asked for</th><td>{s.titleRefAsked}{s.titleId ? '' : ' (no such title on the register)'}</td></tr>
          <tr><th>For</th><td>{s.requesterName}{s.requestedInApp ? ' (asked in the resident app)' : ''}</td></tr>
          {s.purpose && <tr><th>Purpose</th><td>{s.purpose}</td></tr>}
          {s.invoiceNumber && <tr><th>Fee</th><td>Invoice {s.invoiceNumber}</td></tr>}
          {s.decisionNote && <tr><th>Reason refused</th><td>{s.decisionNote}</td></tr>}
        </tbody></table>
        {c && (<div className="lg-dup-group">
          <b>Title search certificate {s.searchNumber}, as at {new Date(c.asAt).toLocaleString('en-AU')}</b>
          <p className="lg-fs-md lg-mt-1">Title {c.titleRef}: {c.landDescription}{c.address ? ` (${c.address})` : ''}{c.status === 'cancelled' ? '. CANCELLED.' : ''}</p>
          <p className="lg-fs-md"><b>Registered proprietors:</b> {c.proprietors.map((p: any) => `${p.name}${p.share !== 'Whole' ? ` (${p.share})` : ''}`).join(', ') || 'None'}</p>
          <p className="lg-fs-md"><b>Interests:</b> {c.interests.length ? c.interests.map((i: any) => `${i.kind} to ${i.partyName}${i.registeredBy ? ` (${i.registeredBy})` : ''}`).join('; ') : 'None'}</p>
          <p className="lg-fs-md"><b>Dealings lodged and not yet registered:</b> {c.pendingDealings.length ? c.pendingDealings.map((d: any) => `${d.label} ${d.dealingNumber}`).join(', ') : 'None'}</p>
        </div>)}
        {waiting && refusing && (<><label className="lg-label" htmlFor={form.id('note')}>Why it is refused<RequiredMark /></label><textarea {...form.require('note', 'The reason', note)} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></>)}
      </>)}
    </Drawer>
  );
}

// ---- fees (Setup and Maintenance) -------------------------------------------------
export function LandTitleFees({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [draft, setDraft] = useState<Record<string, string>>({});
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.ltFees().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const save = async (r: any) => { try { await api.ltSaveFee(r.kind, { amount: draft[r.kind] ?? r.amount, taxable: r.taxable }); setFlash(`${r.label} fee saved. Confirm it before it is used.`); setDraft((d) => { const n = { ...d }; delete n[r.kind]; return n; }); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  const confirmFee = async (r: any) => { try { await api.ltConfirmFee(r.kind); setFlash(`${r.label} fee confirmed.`); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  return (<>
    {flashRegion}
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <p className="lg-fs-md lg-mt-0">The council’s fee for each kind of dealing and for a title search. Nothing is lodged in a kind whose fee has not been confirmed. Changing a fee clears its confirmation. A fee of $0 is allowed.</p>
    <table className="lg-table lg-table--plain"><thead><tr><th>Dealing</th><th>Fee ($)</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{rows.map((r) => (<tr key={r.kind}><td>{r.label}</td>
        <td>{canConfig ? <input type="number" min={0} step="0.01" className="lg-input lg-m-0" aria-label={`${r.label} fee`} value={draft[r.kind] ?? (r.amount ?? '')} onChange={(e) => setDraft((d) => ({ ...d, [r.kind]: e.target.value }))} /> : (r.amount == null ? 'Not set' : fmtMoney(r.amount))}</td>
        <td>{r.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[r.kind] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => save(r)}>Save</button>}{!r.confirmed && r.amount != null && draft[r.kind] == null && <button className="lg-btn lg-btn--sm" onClick={() => confirmFee(r)}>Confirm</button>}</span>}</td></tr>))}</tbody></table>
  </>);
}

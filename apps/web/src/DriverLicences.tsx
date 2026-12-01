import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { KpiTiles, type KpiTile } from './DashKit';
import { fmtDate, useFlash, StatusChip } from './ui';

/* =============================================================================
 * DRIVER LICENCES AND PHOTO IDENTITY CARDS, STAFF SCREENS (build 18b).
 *
 *   Driver Licences       every licence, its classes, demerit points and
 *                         status; record a test, issue, renew, add a class,
 *                         record demerit points, suspend, print the card
 *   Photo Identity Cards  cards issued on the proof of identity sighted
 *   Licensing Fees        (Setup and Maintenance) fees and rules, confirmed
 * ===========================================================================*/
const CLASSES: Array<[string, string]> = [['C', 'Car'], ['R', 'Rider (motorcycle)'], ['LR', 'Light rigid'], ['MR', 'Medium rigid'], ['HR', 'Heavy rigid'], ['HC', 'Heavy combination'], ['MC', 'Multi combination']];
const LSTATUS: Record<string, [string, string]> = { current: ['Current', 'var(--lg-success)'], suspended: ['Suspended', 'var(--lg-red-550)'], disqualified: ['Disqualified', 'var(--lg-red-550)'], cancelled: ['Cancelled', 'var(--lg-grey-550)'], expired: ['Expired', 'var(--lg-warning)'] };

export function LicenceDashboard({ onGo }: { onGo: (t: string) => void }) {
  const [d, setD] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.dlDashboard().then(setD).catch((e: any) => setErr(String(e?.message || e))); }, []);
  if (!d) return <div className="lg-text-muted">{err || 'Loading…'}</div>;
  const tiles: KpiTile[] = [
    { label: 'Current licences', value: d.current, onClick: () => onGo('licences'), severity: 'good' },
    { label: 'Expiring in 60 days', value: d.dueIn60, onClick: () => onGo('licences'), severity: d.dueIn60 > 0 ? 'warn' : undefined },
    { label: 'Suspended or disqualified', value: d.suspended, onClick: () => onGo('licences') },
    { label: 'Photo identity cards', value: d.photoCards, onClick: () => onGo('photocards') },
    { label: 'Fees and rules not confirmed', value: d.unconfirmedFees, onClick: () => onGo('dlfees'), severity: d.unconfirmedFees > 0 ? 'crit' : 'good' },
  ];
  return <KpiTiles items={tiles} />;
}

/** A card laid out to print: the council prints it on its card printer. */
function CardPreview({ card, onClose }: { card: any; onClose: () => void }) {
  return (
    <Drawer title={card.kind === 'licence' ? 'Licence card' : 'Photo identity card'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Close</button><button className="lg-btn" onClick={() => window.print()}>Print</button></>}>
      <div className="lg-id-card" role="img" aria-label={`${card.kind === 'licence' ? 'Driver licence' : 'Photo identity card'} ${card.number} for ${card.holder}`}>
        <div className="lg-id-card__photo">Photo</div>
        <div><div className="lg-id-card__kind">{card.kind === 'licence' ? 'DRIVER LICENCE' : 'PHOTO IDENTITY CARD'}</div>
          <div className="lg-id-card__name">{card.holder}</div>
          <div>Number {card.number}</div>
          {card.classes && <div>Class {card.classes.join(' ')}{card.conditions ? ` · Conditions ${card.conditions}` : ''}</div>}
          <div>Expires {fmtDate(card.expires)}</div>
          <div className="lg-id-card__ver">Card {card.version}</div></div>
      </div>
    </Drawer>
  );
}

export function DriverLicencesList({ canEdit, canRegister }: { canEdit: boolean; canRegister: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const [mode, setMode] = useState<'' | 'issue' | 'test'>('');
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.dlLicences().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'licenceNumber', label: 'Licence' }, { key: 'holder', label: 'Holder' }, { key: 'classes', label: 'Classes' },
    { key: 'expiresOn', label: 'Expires', render: (r) => fmtDate(r.expiresOn) }, { key: 'points', label: 'Demerit points', align: 'right' },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(LSTATUS[r.status] || [r.status])[0]} color={(LSTATUS[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    {canEdit && <div className="lg-flex lg-gap-2 lg-mb-3"><button className="lg-btn--ghost" onClick={() => setMode('test')}>Record a test or eyesight check</button></div>}
    <DataGrid gridId="dl-licences" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Issue a licence' : undefined} onCreate={canEdit ? () => setMode('issue') : undefined} empty={<div className="lg-text-muted">No licences yet.</div>} />
    {mode === 'test' && <TestForm onClose={() => setMode('')} onSaved={(m) => { setMode(''); setFlash(m); }} />}
    {mode === 'issue' && <IssueForm onClose={() => setMode('')} onSaved={(m, id) => { setMode(''); setFlash(m); load(); setOpen(id); }} />}
    {open && <LicenceDrawer id={open} canEdit={canEdit} canRegister={canRegister} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function TestForm({ onClose, onSaved }: { onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [who, setWho] = useState<CustomerPick | null>(null); const [f, setF] = useState<Record<string, string>>({}); const [busy, setBusy] = useState(false);
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  async function save() { setBusy(true); try { await api.dlRecordTest({ customerId: who?.customerId, ...f }); onSaved(`${f.kind === 'eyesight' ? 'Eyesight check' : `${f.kind === 'knowledge' ? 'Knowledge' : 'Driving'} test`} recorded for ${who?.customerName}.`); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  return (
    <Drawer title="Record a test" onClose={onClose} footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Record it</button></>}>
      {form.banner}
      <label className="lg-label">Person<RequiredMark /></label><CustomerTypeahead value={who} onChange={setWho} placeholder="Search customers…" /><span hidden {...form.require('who', 'The person', who?.customerId || '')} />
      <div className="lg-flex lg-gap-3 lg-mt-2"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('kind')}>Test<RequiredMark /></label><select {...form.require('kind', 'Test', f.kind || '')} className="lg-input" value={f.kind || ''} onChange={(e) => set('kind', e.target.value)}><option value="">Choose…</option><option value="knowledge">Knowledge test</option><option value="driving">Driving test</option><option value="eyesight">Eyesight check</option></select></div>
        {f.kind && f.kind !== 'eyesight' && <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('cls')}>Class<RequiredMark /></label><select {...form.require('cls', 'Class', f.classCode || '')} className="lg-input" value={f.classCode || ''} onChange={(e) => set('classCode', e.target.value)}><option value="">Choose…</option>{CLASSES.map(([v, l]) => <option key={v} value={v}>{v}: {l}</option>)}</select></div>}</div>
      <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('on')}>Date<RequiredMark /></label><DateInput {...form.require('on', 'Date', f.testedOn || '')} type="date" className="lg-input" value={f.testedOn || ''} onChange={(e) => set('testedOn', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('res')}>Result<RequiredMark /></label><select {...form.require('res', 'Result', f.result || '')} className="lg-input" value={f.result || ''} onChange={(e) => set('result', e.target.value)}><option value="">Choose…</option><option value="pass">Passed</option><option value="fail">Failed</option></select></div></div>
      <label className="lg-label" htmlFor={form.id('ex')}>Examiner<RequiredMark /></label><input {...form.require('ex', 'Examiner', f.examiner || '')} className="lg-input" value={f.examiner || ''} onChange={(e) => set('examiner', e.target.value)} />
      <label className="lg-label" htmlFor={form.id('notes')}>Notes</label><textarea id={form.id('notes')} className="lg-input" value={f.notes || ''} onChange={(e) => set('notes', e.target.value)} />
    </Drawer>
  );
}

function IssueForm({ onClose, onSaved }: { onClose: () => void; onSaved: (m: string, id: string) => void }) {
  const form = useDialogForm();
  const [who, setWho] = useState<CustomerPick | null>(null); const [classes, setClasses] = useState<string[]>(['C']); const [years, setYears] = useState('5'); const [conditions, setConditions] = useState(''); const [busy, setBusy] = useState(false);
  async function save() { setBusy(true); try { const r: any = await api.dlIssue({ customerId: who?.customerId, classes, termYears: Number(years), conditions: conditions || null }); onSaved(`Licence ${r.licenceNumber} issued. Print the card from the licence.`, r.id); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  return (
    <Drawer title="Issue a licence" onClose={onClose} footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Issue</button></>}>
      {form.banner}
      <p className="lg-fs-md lg-mt-0">Each class needs a passed knowledge test and a passed driving test for it, and the licence needs a passed eyesight check, all recent enough under the council’s rules.</p>
      <label className="lg-label">Person<RequiredMark /></label><CustomerTypeahead value={who} onChange={setWho} placeholder="Search customers…" /><span hidden {...form.require('who', 'The person', who?.customerId || '')} />
      <fieldset className="lg-mt-2"><legend className="lg-label">Classes</legend>{CLASSES.map(([v, l]) => <label key={v} className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={classes.includes(v)} onChange={(e) => setClasses((c) => (e.target.checked ? [...c, v] : c.filter((x) => x !== v)))} /> {v}: {l}</label>)}</fieldset>
      <span hidden {...form.require('cls', 'A class', classes.length ? 'y' : '')} />
      <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('yrs')}>Term</label><select id={form.id('yrs')} className="lg-input" value={years} onChange={(e) => setYears(e.target.value)}><option value="1">1 year</option><option value="3">3 years</option><option value="5">5 years</option></select></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('cond')}>Conditions</label><input id={form.id('cond')} className="lg-input" value={conditions} onChange={(e) => setConditions(e.target.value)} placeholder="For example S (glasses)" /></div></div>
    </Drawer>
  );
}

function LicenceDrawer({ id, canEdit, canRegister, onClose }: { id: string; canEdit: boolean; canRegister: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [l, setL] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [act, setAct] = useState(''); const [f, setF] = useState<Record<string, string>>({}); const [busy, setBusy] = useState(false); const [card, setCard] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.dlLicence(id).then(setL).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const run = async (fn: () => Promise<any>, msg: (r: any) => string) => { setBusy(true); try { const r = await fn(); setFlash(msg(r)); setAct(''); setF({}); await load(); return r; } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const doIt: Record<string, () => Promise<any>> = {
    renew: () => run(() => api.dlRenew(id, { termYears: Number(f.years || 5) }), (r) => `Renewed to ${fmtDate(r.renewedTo)}.`),
    cls: () => run(() => api.dlAddClass(id, { classCode: f.classCode }), () => `Class ${f.classCode} added.`),
    demerit: () => run(() => api.dlDemerit(id, { points: f.points, offence: f.offence, offenceDate: f.offenceDate, reference: f.reference }), () => 'Demerit points recorded.'),
    suspend: () => run(() => api.dlSuspend(id, { kind: f.kind, fromDate: f.fromDate, toDate: f.toDate, reason: f.reason }), () => 'Suspension recorded.'),
    cancel: () => run(() => api.dlCancel(id, { reason: f.reason }), () => 'Licence cancelled.'),
  };
  const label: Record<string, string> = { renew: 'Renew', cls: 'Add the class', demerit: 'Record', suspend: 'Suspend', cancel: 'Cancel the licence' };
  const footer = !act ? <>
    <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    {canEdit && l?.status === 'current' && <button className="lg-btn--ghost" onClick={() => setAct('cls')}>Add a class</button>}
    {canEdit && l && <button className="lg-btn--ghost" onClick={() => setAct('demerit')}>Demerit points</button>}
    {canRegister && l && ['current', 'suspended'].includes(l.status) && <button className="lg-btn--ghost" onClick={() => setAct('suspend')}>Suspend</button>}
    {canRegister && l && l.status !== 'cancelled' && <button className="lg-btn--ghost" onClick={() => setAct('cancel')}>Cancel</button>}
    {canEdit && l?.status === 'current' && <button className="lg-btn--ghost" onClick={async () => { setBusy(true); try { const r: any = await api.dlPrintCard(id, {}); setCard(r.card); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }}>{l.cardVersion ? 'Reprint card' : 'Print card'}</button>}
    {canEdit && l && ['current', 'expired'].includes(l.status) && <button className="lg-btn" onClick={() => setAct('renew')}>Renew</button>}
  </> : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(doIt[act], { busy })} className="lg-btn">{busy ? 'Saving…' : label[act]}</button></>;
  return (
    <Drawer title={l ? `Licence ${l.licenceNumber} · ${l.holder}` : 'Licence'} width={780} onClose={onClose} footer={footer}>
      {flashRegion}{err && <div className="lg-err" role="alert">{err}</div>}{form.banner}
      {l?.upForSuspension && !act && <div className="lg-err lg-mb-3" role="alert">{l.points} demerit points are counting, at or over the council’s threshold of {l.threshold}. The licence is up for suspension: an officer decides and records it.</div>}
      {l && !act && (<>
        <table className="lg-table lg-table--plain lg-mb-3"><tbody>
          <tr><th>Status</th><td>{(LSTATUS[l.status] || [l.status])[0]}</td></tr><tr><th>Issued</th><td>{fmtDate(l.issuedOn)}</td></tr><tr><th>Expires</th><td>{fmtDate(l.expiresOn)}</td></tr>
          {l.conditions && <tr><th>Conditions</th><td>{l.conditions}</td></tr>}<tr><th>Card</th><td>{l.cardVersion ? `Version ${l.cardVersion}, printed ${fmtDate(l.cardPrintedAt)}` : 'Not printed yet'}</td></tr>
          <tr><th>Demerit points counting</th><td>{l.points}{l.threshold != null ? ` of ${l.threshold}` : ''}</td></tr>
        </tbody></table>
        <h3>Classes</h3><table className="lg-table lg-table--plain lg-mb-3"><thead><tr><th>Class</th><th>Granted</th></tr></thead><tbody>{l.classes.filter((c: any) => c.current).map((c: any) => <tr key={c.id}><td>{c.classCode}: {c.label}</td><td>{fmtDate(c.grantedOn)}</td></tr>)}</tbody></table>
        {l.demerits.length > 0 && (<><h3>Demerit points</h3><table className="lg-table lg-table--plain lg-mb-3"><thead><tr><th>Offence</th><th>Date</th><th>Points</th><th>Counts until</th></tr></thead><tbody>{l.demerits.map((d: any) => <tr key={d.id} className={d.counting ? '' : 'lg-text-muted'}><td>{d.offence}</td><td>{fmtDate(d.offenceDate)}</td><td>{d.points}</td><td>{fmtDate(d.countsUntil)}</td></tr>)}</tbody></table></>)}
        {l.suspensions.length > 0 && (<><h3>Suspensions</h3><table className="lg-table lg-table--plain"><thead><tr><th>Why</th><th>From</th><th>To</th><th>Reason</th></tr></thead><tbody>{l.suspensions.map((s: any) => <tr key={s.id}><td>{s.kind}</td><td>{fmtDate(s.fromDate)}</td><td>{s.toDate ? fmtDate(s.toDate) : 'Until lifted'}</td><td>{s.reason}</td></tr>)}</tbody></table></>)}
      </>)}
      {act === 'renew' && <><label className="lg-label" htmlFor={form.id('yrs')}>Term</label><select id={form.id('yrs')} className="lg-input" value={f.years || '5'} onChange={(e) => set('years', e.target.value)}><option value="1">1 year</option><option value="3">3 years</option><option value="5">5 years</option></select><p className="lg-fs-md">Renewal needs a recent passed eyesight check, and runs from the current expiry.</p></>}
      {act === 'cls' && <><label className="lg-label" htmlFor={form.id('cls')}>Class<RequiredMark /></label><select {...form.require('cls', 'Class', f.classCode || '')} className="lg-input" value={f.classCode || ''} onChange={(e) => set('classCode', e.target.value)}><option value="">Choose…</option>{CLASSES.map(([v, lb]) => <option key={v} value={v}>{v}: {lb}</option>)}</select></>}
      {act === 'demerit' && <><div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('pts')}>Points<RequiredMark /></label><input {...form.require('pts', 'Points', f.points || '')} type="number" min={1} max={20} className="lg-input" value={f.points || ''} onChange={(e) => set('points', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('od')}>Offence date<RequiredMark /></label><DateInput {...form.require('od', 'Offence date', f.offenceDate || '')} type="date" className="lg-input" value={f.offenceDate || ''} onChange={(e) => set('offenceDate', e.target.value)} /></div></div>
        <label className="lg-label" htmlFor={form.id('off')}>Offence<RequiredMark /></label><input {...form.require('off', 'Offence', f.offence || '')} className="lg-input" value={f.offence || ''} onChange={(e) => set('offence', e.target.value)} />
        <label className="lg-label" htmlFor={form.id('ref')}>Penalty notice or court reference</label><input id={form.id('ref')} className="lg-input" value={f.reference || ''} onChange={(e) => set('reference', e.target.value)} /></>}
      {act === 'suspend' && <><label className="lg-label" htmlFor={form.id('k')}>Why<RequiredMark /></label><select {...form.require('k', 'Why', f.kind || '')} className="lg-input" value={f.kind || ''} onChange={(e) => set('kind', e.target.value)}><option value="">Choose…</option><option value="demerit">Demerit points</option><option value="court">Court order</option><option value="medical">Medical</option><option value="unpaid">Unpaid fines</option><option value="disqualification">Disqualification</option><option value="other">Other</option></select>
        <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('fd')}>From</label><DateInput id={form.id('fd')} type="date" className="lg-input" value={f.fromDate || ''} onChange={(e) => set('fromDate', e.target.value)} /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('td')}>To{f.kind !== 'disqualification' && <RequiredMark />}</label><DateInput id={form.id('td')} type="date" className="lg-input" value={f.toDate || ''} onChange={(e) => set('toDate', e.target.value)} /></div></div>
        <label className="lg-label" htmlFor={form.id('r')}>Reason (the holder is told)<RequiredMark /></label><textarea {...form.require('r', 'Reason', f.reason || '')} className="lg-input" value={f.reason || ''} onChange={(e) => set('reason', e.target.value)} /></>}
      {act === 'cancel' && <><label className="lg-label" htmlFor={form.id('r')}>Reason<RequiredMark /></label><textarea {...form.require('r', 'Reason', f.reason || '')} className="lg-input" value={f.reason || ''} onChange={(e) => set('reason', e.target.value)} /></>}
      {card && <CardPreview card={card} onClose={() => setCard(null)} />}
    </Drawer>
  );
}

export function PhotoIdCards({ canEdit }: { canEdit: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [issuing, setIssuing] = useState(false); const [card, setCard] = useState<any>(null);
  const [who, setWho] = useState<CustomerPick | null>(null); const [poi, setPoi] = useState(''); const [photo, setPhoto] = useState(false); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.dlPhotoCards().then((r: any[]) => setRows(r)).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  async function issue() { setBusy(true); try { const r: any = await api.dlIssuePhotoCard({ customerId: who?.customerId, poiDocuments: poi, photoTaken: photo }); setFlash(`Photo card ${r.cardNumber} issued.`); setIssuing(false); setCard(r.card); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  const cols: GridCol[] = [{ key: 'cardNumber', label: 'Card' }, { key: 'holder', label: 'Holder' }, { key: 'issuedOn', label: 'Issued', render: (r) => fmtDate(r.issuedOn) }, { key: 'expiresOn', label: 'Expires', render: (r) => fmtDate(r.expiresOn) }, { key: 'status', label: 'Status' }, { key: 'cardVersion', label: 'Card version', align: 'right' }];
  return (<>
    {flashRegion}
    <DataGrid gridId="dl-photocards" columns={cols} rows={rows} error={err} createLabel={canEdit ? 'Issue a photo card' : undefined} onCreate={canEdit ? () => setIssuing(true) : undefined}
      actions={canEdit ? [{ label: 'Replace (reprint)', onClick: async (r) => { try { const c: any = await api.dlReplacePhotoCard(r.id); setCard(c.card); load(); } catch (e: any) { setErr(String(e?.message || e)); } } }] : []}
      empty={<div className="lg-text-muted">No photo identity cards yet.</div>} />
    {issuing && <Drawer title="Issue a photo identity card" onClose={() => setIssuing(false)} footer={<><button className="lg-btn--ghost" onClick={() => setIssuing(false)}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(issue, { busy })} className="lg-btn">Issue</button></>}>
      {form.banner}
      <label className="lg-label">Person<RequiredMark /></label><CustomerTypeahead value={who} onChange={setWho} placeholder="Search customers…" /><span hidden {...form.require('who', 'The person', who?.customerId || '')} />
      <label className="lg-label lg-mt-2" htmlFor={form.id('poi')}>Proof of identity sighted, one per line (at least two)<RequiredMark /></label><textarea {...form.require('poi', 'Proof of identity', poi.split(/\n/).filter((x) => x.trim()).length >= 2 ? poi : '')} className="lg-input" value={poi} onChange={(e) => setPoi(e.target.value)} placeholder={'Australian passport\nElectricity account'} />
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={photo} onChange={(e) => setPhoto(e.target.checked)} /> The photograph has been taken</label><span hidden {...form.require('photo', 'The photograph', photo ? 'y' : '')} />
    </Drawer>}
    {card && <CardPreview card={card} onClose={() => setCard(null)} />}
  </>);
}

export function LicensingFees({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [draft, setDraft] = useState<Record<string, string>>({});
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.dlFees().then((r: any[]) => setRows(r)).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const save = async (r: any) => { try { await api.dlSaveFee(r.code, { amount: draft[r.code] }); setFlash(`${r.label} saved. Confirm it before it is used.`); setDraft((d) => { const n = { ...d }; delete n[r.code]; return n; }); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  const confirmRow = async (r: any) => { try { await api.dlConfirmFee(r.code); setFlash(`${r.label} confirmed.`); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  const unit = (code: string) => (/days$/.test(code) ? 'days' : code === 'demerit_threshold' ? 'points' : code === 'demerit_years' ? 'years' : code === 'photo_id_needs_no_licence' ? '1 or 0' : '$');
  return (<>
    {flashRegion}{err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <p className="lg-fs-md lg-mt-0">The licensing fees, and the rules: how long a test and an eyesight check can be relied on, the demerit threshold and how long a point counts, and whether a photo card is only for someone without a driver licence. Each is the council’s to set and confirm.</p>
    <table className="lg-table lg-table--plain"><thead><tr><th>Fee or rule</th><th>Amount</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{rows.map((r) => (<tr key={r.code}><td>{r.label}</td>
        <td>{canConfig ? <span className="lg-flex lg-gap-1 lg-items-center"><input type="number" min={0} className="lg-input lg-m-0" aria-label={r.label} value={draft[r.code] ?? (r.amount ?? '')} onChange={(e) => setDraft((d) => ({ ...d, [r.code]: e.target.value }))} /> {unit(r.code)}</span> : (r.amount == null ? 'Not set' : `${r.amount} ${unit(r.code)}`)}</td>
        <td>{r.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[r.code] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => save(r)}>Save</button>}{!r.confirmed && r.amount != null && draft[r.code] == null && <button className="lg-btn lg-btn--sm" onClick={() => confirmRow(r)}>Confirm</button>}</span>}</td></tr>))}</tbody></table>
  </>);
}

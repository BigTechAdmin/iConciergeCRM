import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { fmtDate, useFlash, StatusChip } from './ui';

/* =============================================================================
 * BUSINESS NAMES AND LIQUOR LICENCES, STAFF SCREENS (build 19a).
 *
 *   Business Names       the register: check a name is free, register it,
 *                        decide applications from the app, renew, change the
 *                        holder, cancel
 *   Liquor Licences      the register: issue, renew, change the nominee,
 *                        conditions, compliance inspections and breaches
 *   Registry Fees        (Setup and Maintenance) fees and rules for both
 * ===========================================================================*/
const TYPES: Array<[string, string]> = [['individual', 'Individual'], ['partnership', 'Partnership'], ['company', 'Company'], ['trust', 'Trust'], ['association', 'Association'], ['other', 'Other']];
const CLASSES: Array<[string, string]> = [['general', 'General'], ['on_premises', 'On-premises'], ['packaged', 'Packaged'], ['club', 'Club'], ['limited', 'Limited'], ['producer', 'Producer']];
const BSTATUS: Record<string, [string, string]> = { pending: ['Waiting for a decision', 'var(--lg-warning)'], registered: ['Registered', 'var(--lg-success)'], lapsed: ['Lapsed', 'var(--lg-warning)'], cancelled: ['Cancelled', 'var(--lg-grey-550)'], refused: ['Refused', 'var(--lg-red-550)'] };
const LSTATUS: Record<string, [string, string]> = { current: ['Current', 'var(--lg-success)'], suspended: ['Suspended', 'var(--lg-red-550)'], cancelled: ['Cancelled', 'var(--lg-grey-550)'], expired: ['Expired', 'var(--lg-warning)'], surrendered: ['Surrendered', 'var(--lg-grey-550)'] };

export function BusinessNames({ canEdit, canRegister }: { canEdit: boolean; canRegister: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false); const [f, setF] = useState<Record<string, string>>({ entityType: '', termYears: '3' }); const [holder, setHolder] = useState<CustomerPick | null>(null);
  const [check, setCheck] = useState<any>(null); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.bnList().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!f.name || f.name.trim().length < 2) { setCheck(null); return; } const t = setTimeout(() => api.bnAvailable(f.name).then(setCheck).catch(() => setCheck(null)), 300); return () => clearTimeout(t); }, [f.name]);
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  async function add() { setBusy(true); try { const r: any = await api.bnApply({ ...f, termYears: Number(f.termYears), holderCustomerId: holder?.customerId || null, holderName: f.holderName || holder?.customerName, registerNow: true }); setFlash(`${r.name} registered as ${r.regNumber}.`); setAdding(false); setF({ entityType: '', termYears: '3' }); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  const cols: GridCol[] = [
    { key: 'regNumber', label: 'Reference' }, { key: 'name', label: 'Business name' }, { key: 'holder', label: 'Holder' }, { key: 'entityType', label: 'Kind' },
    { key: 'renewBy', label: 'Renew by', render: (r) => fmtDate(r.renewBy) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(BSTATUS[r.status] || [r.status])[0]} color={(BSTATUS[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    <DataGrid gridId="bn-names" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Register a name' : undefined} onCreate={canEdit ? () => setAdding(true) : undefined} empty={<div className="lg-text-muted">No business names yet.</div>} />
    {adding && <Drawer title="Register a business name" width={700} onClose={() => setAdding(false)} footer={<><button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(add, { busy })} className="lg-btn">Register</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('n')}>Business name<RequiredMark /></label><input {...form.require('n', 'Business name', f.name || '')} className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} />
      {check && <div className={check.available ? 'lg-banner lg-mt-1' : 'lg-err lg-mt-1'} role="status">{check.available ? 'This name is free.' : 'This name (or one that differs only in punctuation, “the”, “and” or Pty Ltd) is already registered or applied for.'}</div>}
      <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('t')}>Kind<RequiredMark /></label><select {...form.require('t', 'Kind', f.entityType)} className="lg-input" value={f.entityType} onChange={(e) => set('entityType', e.target.value)}><option value="">Choose…</option>{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('abn')}>ABN</label><input id={form.id('abn')} className="lg-input" value={f.abn || ''} onChange={(e) => set('abn', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('yrs')}>Term</label><select id={form.id('yrs')} className="lg-input" value={f.termYears} onChange={(e) => set('termYears', e.target.value)}><option value="1">1 year</option><option value="3">3 years</option></select></div></div>
      <label className="lg-label" htmlFor={form.id('act')}>What the business does</label><input id={form.id('act')} className="lg-input" value={f.activity || ''} onChange={(e) => set('activity', e.target.value)} />
      <label className="lg-label lg-mt-2">Holder (customer record)</label><CustomerTypeahead value={holder} onChange={setHolder} placeholder="Search customers…" />
      <label className="lg-label lg-mt-2" htmlFor={form.id('hn')}>Or the holder’s name</label><input id={form.id('hn')} className="lg-input" value={f.holderName || ''} onChange={(e) => set('holderName', e.target.value)} placeholder={holder?.customerName || ''} />
      <span hidden {...form.require('h', 'The holder', holder?.customerId || f.holderName || '')} />
    </Drawer>}
    {open && <NameDrawer id={open} canEdit={canEdit} canRegister={canRegister} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function NameDrawer({ id, canEdit, canRegister, onClose }: { id: string; canEdit: boolean; canRegister: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [b, setB] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [act, setAct] = useState(''); const [f, setF] = useState<Record<string, string>>({}); const [to, setTo] = useState<CustomerPick | null>(null); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.bnGet(id).then(setB).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const run = async (fn: () => Promise<any>, msg: string) => { setBusy(true); try { await fn(); setFlash(msg); setAct(''); setF({}); await load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const doIt: Record<string, () => Promise<void>> = {
    register: () => run(() => api.bnDecide(id, { decision: 'register' }), 'Registered.'),
    refuse: () => run(() => api.bnDecide(id, { decision: 'refuse', note: f.note }), 'Refused. The applicant is told why.'),
    renew: () => run(() => api.bnRenew(id, { termYears: Number(f.years || 3) }), 'Renewed.'),
    holder: () => run(() => api.bnHolder(id, { holderCustomerId: to?.customerId || null, holderName: f.holderName || to?.customerName }), 'Holder changed.'),
    cancel: () => run(() => api.bnCancel(id, { note: f.note }), 'Cancelled.'),
  };
  const label: Record<string, string> = { refuse: 'Refuse', renew: 'Renew', holder: 'Change the holder', cancel: 'Cancel the name' };
  const footer = !act ? <>
    <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    {canRegister && b?.status === 'pending' && <><button className="lg-btn--ghost" onClick={() => setAct('refuse')}>Refuse…</button><button className="lg-btn" onClick={doIt.register}>Register</button></>}
    {canEdit && b?.status === 'registered' && <button className="lg-btn--ghost" onClick={() => setAct('holder')}>Change holder</button>}
    {canRegister && ['registered', 'lapsed'].includes(b?.status) && <button className="lg-btn--ghost" onClick={() => setAct('cancel')}>Cancel</button>}
    {canEdit && ['registered', 'lapsed'].includes(b?.status) && <button className="lg-btn" onClick={() => setAct('renew')}>Renew</button>}
  </> : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(doIt[act], { busy })} className="lg-btn">{label[act]}</button></>;
  return (
    <Drawer title={b ? `${b.name} · ${b.regNumber}` : 'Business name'} width={720} onClose={onClose} footer={footer}>
      {flashRegion}{err && <div className="lg-err" role="alert">{err}</div>}{form.banner}
      {b && !act && (<>
        <table className="lg-table lg-table--plain lg-mb-3"><tbody>
          <tr><th>Status</th><td>{(BSTATUS[b.status] || [b.status])[0]}{b.appliedInApp ? ' (applied in the resident app)' : ''}</td></tr><tr><th>Kind</th><td>{b.entityType}</td></tr>
          {b.abn && <tr><th>ABN</th><td>{b.abn}</td></tr>}{b.activity && <tr><th>What it does</th><td>{b.activity}</td></tr>}
          {b.registeredOn && <tr><th>Registered</th><td>{fmtDate(b.registeredOn)}</td></tr>}{b.renewBy && <tr><th>Renew by</th><td>{fmtDate(b.renewBy)}</td></tr>}
          {b.decisionNote && <tr><th>Note</th><td>{b.decisionNote}</td></tr>}
        </tbody></table>
        <h3>Holders</h3><table className="lg-table lg-table--plain"><thead><tr><th>Holder</th><th>From</th><th>To</th></tr></thead><tbody>{b.holders.map((h: any) => <tr key={h.id} className={h.current ? '' : 'lg-text-muted'}><td>{h.holderName}</td><td>{fmtDate(h.fromDate)}</td><td>{h.toDate ? fmtDate(h.toDate) : 'Current'}</td></tr>)}</tbody></table>
      </>)}
      {act === 'renew' && <><label className="lg-label" htmlFor={form.id('y')}>Term</label><select id={form.id('y')} className="lg-input" value={f.years || '3'} onChange={(e) => set('years', e.target.value)}><option value="1">1 year</option><option value="3">3 years</option></select></>}
      {act === 'holder' && <><label className="lg-label">New holder (customer record)</label><CustomerTypeahead value={to} onChange={setTo} placeholder="Search customers…" /><label className="lg-label lg-mt-2" htmlFor={form.id('hn')}>Or their name</label><input id={form.id('hn')} className="lg-input" value={f.holderName || ''} onChange={(e) => set('holderName', e.target.value)} /><span hidden {...form.require('h', 'The new holder', to?.customerId || f.holderName || '')} /></>}
      {(act === 'refuse' || act === 'cancel') && <><label className="lg-label" htmlFor={form.id('note')}>Why<RequiredMark /></label><textarea {...form.require('note', 'Why', f.note || '')} className="lg-input" value={f.note || ''} onChange={(e) => set('note', e.target.value)} /></>}
    </Drawer>
  );
}

export function LiquorLicences({ canEdit, canRegister }: { canEdit: boolean; canRegister: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false); const [f, setF] = useState<Record<string, string>>({ licenceClass: '' }); const [lic, setLic] = useState<CustomerPick | null>(null); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.liqList().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  async function add() { setBusy(true); try { const r: any = await api.liqIssue({ ...f, customerId: lic?.customerId || null, licenseeName: f.licenseeName || lic?.customerName, conditions: String(f.conditions || '').split('\n').filter((x) => x.trim()) }); setFlash(`Licence ${r.licenceNumber} issued.`); setAdding(false); setF({ licenceClass: '' }); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  const cols: GridCol[] = [
    { key: 'licenceNumber', label: 'Licence' }, { key: 'classLabel', label: 'Class' }, { key: 'licenseeName', label: 'Licensee' }, { key: 'premises', label: 'Premises' }, { key: 'nominee', label: 'Nominee' },
    { key: 'expiresOn', label: 'Expires', render: (r) => fmtDate(r.expiresOn) }, { key: 'openBreaches', label: 'Open breaches', align: 'right' },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(LSTATUS[r.status] || [r.status])[0]} color={(LSTATUS[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    <DataGrid gridId="liq-licences" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Issue a licence' : undefined} onCreate={canEdit ? () => setAdding(true) : undefined} empty={<div className="lg-text-muted">No liquor licences yet.</div>} />
    {adding && <Drawer title="Issue a liquor licence" width={700} onClose={() => setAdding(false)} footer={<><button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(add, { busy })} className="lg-btn">Issue</button></>}>
      {form.banner}
      <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('c')}>Class<RequiredMark /></label><select {...form.require('c', 'Class', f.licenceClass)} className="lg-input" value={f.licenceClass} onChange={(e) => set('licenceClass', e.target.value)}><option value="">Choose…</option>{CLASSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        <div className="lg-flex-2"><label className="lg-label" htmlFor={form.id('p')}>Premises<RequiredMark /></label><input {...form.require('p', 'Premises', f.premises || '')} className="lg-input" value={f.premises || ''} onChange={(e) => set('premises', e.target.value)} /></div></div>
      <label className="lg-label">Licensee (customer record)</label><CustomerTypeahead value={lic} onChange={setLic} placeholder="Search customers…" />
      <label className="lg-label lg-mt-2" htmlFor={form.id('ln')}>Or the licensee’s name</label><input id={form.id('ln')} className="lg-input" value={f.licenseeName || ''} onChange={(e) => set('licenseeName', e.target.value)} /><span hidden {...form.require('l', 'The licensee', lic?.customerId || f.licenseeName || '')} />
      <label className="lg-label" htmlFor={form.id('nom')}>Approved manager (nominee)<RequiredMark /></label><input {...form.require('nom', 'Nominee', f.nomineeName || '')} className="lg-input" value={f.nomineeName || ''} onChange={(e) => set('nomineeName', e.target.value)} />
      <label className="lg-label" htmlFor={form.id('th')}>Trading hours</label><input id={form.id('th')} className="lg-input" value={f.tradingHours || ''} onChange={(e) => set('tradingHours', e.target.value)} placeholder="For example 10am to midnight, Monday to Saturday" />
      <label className="lg-label" htmlFor={form.id('cond')}>Conditions, one per line</label><textarea id={form.id('cond')} className="lg-input" value={f.conditions || ''} onChange={(e) => set('conditions', e.target.value)} />
    </Drawer>}
    {open && <LicenceDrawer id={open} canEdit={canEdit} canRegister={canRegister} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function LicenceDrawer({ id, canEdit, canRegister, onClose }: { id: string; canEdit: boolean; canRegister: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [l, setL] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [act, setAct] = useState(''); const [f, setF] = useState<Record<string, string>>({}); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.liqGet(id).then(setL).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const run = async (fn: () => Promise<any>, msg: string) => { setBusy(true); try { await fn(); setFlash(msg); setAct(''); setF({}); await load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  const doIt: Record<string, () => Promise<void>> = {
    renew: () => run(() => api.liqRenew(id), 'Renewed for a year.'),
    nominee: () => run(() => api.liqNominee(id, { name: f.name }), 'Nominee changed.'),
    condition: () => run(() => api.liqCondition(id, { condition: f.condition }), 'Condition added.'),
    inspect: () => run(() => api.liqInspect(id, { inspectedOn: f.inspectedOn, inspector: f.inspector, outcome: f.outcome, findings: f.findings, rectifyBy: f.rectifyBy }), 'Inspection recorded.'),
    status: () => run(() => api.liqStatus(id, { status: f.status, note: f.note }), 'Status changed.'),
    removeCond: () => run(() => api.liqRemoveCondition(f.condId, { note: f.note }), 'Condition removed.'),
  };
  const label: Record<string, string> = { renew: 'Renew', nominee: 'Change nominee', condition: 'Add condition', inspect: 'Record inspection', status: 'Change status', removeCond: 'Remove condition' };
  const footer = !act ? <>
    <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    {canEdit && l && <button className="lg-btn--ghost" onClick={() => setAct('inspect')}>Record an inspection</button>}
    {canEdit && l?.status === 'current' && <><button className="lg-btn--ghost" onClick={() => setAct('nominee')}>Change nominee</button><button className="lg-btn--ghost" onClick={() => setAct('condition')}>Add a condition</button></>}
    {canRegister && l && <button className="lg-btn--ghost" onClick={() => setAct('status')}>Suspend or cancel</button>}
    {canEdit && ['current', 'expired'].includes(l?.status) && <button className="lg-btn" onClick={doIt.renew}>Renew</button>}
  </> : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(doIt[act], { busy })} className="lg-btn">{label[act]}</button></>;
  return (
    <Drawer title={l ? `${l.licenceNumber} · ${l.premises}` : 'Liquor licence'} width={780} onClose={onClose} footer={footer}>
      {flashRegion}{err && <div className="lg-err" role="alert">{err}</div>}{form.banner}
      {l && !act && (<>
        <table className="lg-table lg-table--plain lg-mb-3"><tbody>
          <tr><th>Class</th><td>{l.classLabel}</td></tr><tr><th>Licensee</th><td>{l.licenseeName}</td></tr><tr><th>Status</th><td>{(LSTATUS[l.status] || [l.status])[0]}{l.statusNote ? `: ${l.statusNote}` : ''}</td></tr>
          <tr><th>Expires</th><td>{fmtDate(l.expiresOn)}</td></tr>{l.tradingHours && <tr><th>Trading hours</th><td>{l.tradingHours}</td></tr>}
        </tbody></table>
        <h3>Nominees</h3><table className="lg-table lg-table--plain lg-mb-3"><tbody>{l.nominees.map((n: any) => <tr key={n.id} className={n.current ? '' : 'lg-text-muted'}><td>{n.name}</td><td>{fmtDate(n.fromDate)} to {n.toDate ? fmtDate(n.toDate) : 'now'}</td></tr>)}</tbody></table>
        <h3>Conditions</h3>{l.conditions.filter((c: any) => c.current).length === 0 ? <p className="lg-text-muted">None.</p> : <ul>{l.conditions.filter((c: any) => c.current).map((c: any) => <li key={c.id}>{c.condition} {canEdit && <button type="button" className="lg-linklike" onClick={() => { setF({ condId: c.id }); setAct('removeCond'); }}>Remove</button>}</li>)}</ul>}
        <h3>Inspections</h3>{l.inspections.length === 0 ? <p className="lg-text-muted">None recorded.</p> : <table className="lg-table lg-table--plain"><thead><tr><th>Date</th><th>Outcome</th><th>Found</th><th>Put right by</th><th></th></tr></thead><tbody>{l.inspections.map((i: any) => <tr key={i.id}><td>{fmtDate(i.inspectedOn)}</td><td>{i.outcome === 'breach' ? 'Breach' : 'Compliant'}</td><td>{i.findings || ''}</td><td className={i.overdue ? 'lg-err' : ''}>{i.rectifyBy ? fmtDate(i.rectifyBy) : ''}{i.rectifiedOn ? ` (put right ${fmtDate(i.rectifiedOn)})` : i.overdue ? ' (overdue)' : ''}</td><td>{canEdit && i.outcome === 'breach' && !i.rectifiedOn && <button type="button" className="lg-linklike" onClick={async () => { try { await api.liqRectified(i.id, {}); load(); } catch (e: any) { setErr(String(e?.message || e)); } }}>Put right</button>}</td></tr>)}</tbody></table>}
      </>)}
      {act === 'nominee' && <><label className="lg-label" htmlFor={form.id('n')}>New nominee<RequiredMark /></label><input {...form.require('n', 'New nominee', f.name || '')} className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} /></>}
      {act === 'condition' && <><label className="lg-label" htmlFor={form.id('c')}>Condition<RequiredMark /></label><textarea {...form.require('c', 'Condition', f.condition || '')} className="lg-input" value={f.condition || ''} onChange={(e) => set('condition', e.target.value)} /></>}
      {act === 'inspect' && <><div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('on')}>Inspected on<RequiredMark /></label><DateInput {...form.require('on', 'Inspected on', f.inspectedOn || '')} type="date" className="lg-input" value={f.inspectedOn || ''} onChange={(e) => set('inspectedOn', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('o')}>Outcome<RequiredMark /></label><select {...form.require('o', 'Outcome', f.outcome || '')} className="lg-input" value={f.outcome || ''} onChange={(e) => set('outcome', e.target.value)}><option value="">Choose…</option><option value="compliant">Compliant</option><option value="breach">Breach</option></select></div></div>
        <label className="lg-label" htmlFor={form.id('i')}>Inspector<RequiredMark /></label><input {...form.require('i', 'Inspector', f.inspector || '')} className="lg-input" value={f.inspector || ''} onChange={(e) => set('inspector', e.target.value)} />
        {f.outcome === 'breach' && <><label className="lg-label" htmlFor={form.id('fd')}>What was found<RequiredMark /></label><textarea {...form.require('fd', 'What was found', f.findings || '')} className="lg-input" value={f.findings || ''} onChange={(e) => set('findings', e.target.value)} />
          <label className="lg-label" htmlFor={form.id('rb')}>To be put right by<RequiredMark /></label><DateInput {...form.require('rb', 'To be put right by', f.rectifyBy || '')} type="date" className="lg-input" value={f.rectifyBy || ''} onChange={(e) => set('rectifyBy', e.target.value)} /></>}</>}
      {act === 'removeCond' && <><label className="lg-label" htmlFor={form.id('rn')}>Why the condition is removed<RequiredMark /></label><textarea {...form.require('rn', 'Why', f.note || '')} className="lg-input" value={f.note || ''} onChange={(e) => set('note', e.target.value)} /></>}
      {act === 'status' && <><label className="lg-label" htmlFor={form.id('s')}>Status<RequiredMark /></label><select {...form.require('s', 'Status', f.status || '')} className="lg-input" value={f.status || ''} onChange={(e) => set('status', e.target.value)}><option value="">Choose…</option><option value="suspended">Suspended</option><option value="cancelled">Cancelled</option><option value="surrendered">Surrendered</option><option value="current">Current again</option></select>
        <label className="lg-label" htmlFor={form.id('nt')}>Reason (the licensee is told)</label><textarea id={form.id('nt')} className="lg-input" value={f.note || ''} onChange={(e) => set('note', e.target.value)} /></>}
    </Drawer>
  );
}

export function RegistryFees({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [draft, setDraft] = useState<Record<string, string>>({});
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.bnFees().then((r: any[]) => setRows(r)).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const save = async (r: any) => { try { await api.bnSaveFee(r.code, { amount: draft[r.code] }); setFlash(`${r.label} saved. Confirm it before it is used.`); setDraft((d) => { const n = { ...d }; delete n[r.code]; return n; }); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  const confirmRow = async (r: any) => { try { await api.bnConfirmFee(r.code); setFlash(`${r.label} confirmed.`); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  return (<>
    {flashRegion}{err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <p className="lg-fs-md lg-mt-0">Fees for business names and liquor licences, and whether an unrectified breach stops a liquor licence being renewed. Each is the council’s to set and confirm.</p>
    <table className="lg-table lg-table--plain"><thead><tr><th>Fee or rule</th><th>Amount</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{rows.map((r) => (<tr key={r.code}><td>{r.label}</td>
        <td>{canConfig ? <input type="number" min={0} className="lg-input lg-m-0" aria-label={r.label} value={draft[r.code] ?? (r.amount ?? '')} onChange={(e) => setDraft((d) => ({ ...d, [r.code]: e.target.value }))} /> : (r.amount == null ? 'Not set' : r.amount)}</td>
        <td>{r.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[r.code] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => save(r)}>Save</button>}{!r.confirmed && r.amount != null && draft[r.code] == null && <button className="lg-btn lg-btn--sm" onClick={() => confirmRow(r)}>Confirm</button>}</span>}</td></tr>))}</tbody></table>
  </>);
}

import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { fmtDate, fmtMoney, useFlash, StatusChip } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';

/* =============================================================================
 * HAVING YOUR SAY AND DEALING WITH THE COUNCIL, STAFF SCREENS (build 21c).
 * Each lives in the module it belongs to:
 *
 *   PublicSpeakers        (Governance) registrations to address a meeting,
 *                         confirmed or declined, and who spoke
 *   CouncilClaims         (Organisation, beside the Risk Register) claims for
 *                         damage, loss or injury, investigated and decided
 *   VolunteerApplications (Community Engagement) applications for the
 *                         programs switched on; accepting adds the person to
 *                         the volunteer register
 *   PlaqueNominations     (Community Engagement) assessed, decided, installed
 *   ImpoundedGoods        (Orders & Notices) articles and vehicles held, the
 *                         owner named, claimed, released on payment
 *   VehicleSurrenders     (Orders & Notices) unwanted vehicles signed over
 * ===========================================================================*/
export const tone = (map: Record<string, [string, string]>, s: string) => <StatusChip label={(map[s] || [s])[0]} color={(map[s] || ['', 'var(--lg-grey-550)'])[1]} />;
const W = 'var(--lg-warning)', G = 'var(--lg-success)', N = 'var(--lg-grey-550)', R = 'var(--lg-red-550)';
const SP: Record<string, [string, string]> = { registered: ['New', W], confirmed: ['Confirmed', G], declined: ['Declined', R], withdrawn: ['Withdrawn', N], spoke: ['Spoke', G], did_not_attend: ['Did not attend', N] };
const CL: Record<string, [string, string]> = { lodged: ['New', W], investigating: ['Investigating', W], with_insurer: ['With the insurer', W], accepted: ['Accepted', G], part_accepted: ['Accepted in part', G], denied: ['Denied', R], withdrawn: ['Withdrawn', N] };
const VA: Record<string, [string, string]> = { lodged: ['New', W], accepted: ['Accepted', G], declined: ['Declined', R], withdrawn: ['Withdrawn', N] };
const PN: Record<string, [string, string]> = { lodged: ['New', W], assessing: ['Assessing', W], approved: ['Approved', G], declined: ['Declined', R], installed: ['Installed', G], withdrawn: ['Withdrawn', N] };
const IM: Record<string, [string, string]> = { held: ['Held', W], claimed: ['Claimed', W], awaiting_payment: ['Release approved', W], released: ['Released', G], disposed: ['Disposed of', N], sold: ['Sold', N] };
const VS: Record<string, [string, string]> = { lodged: ['New', W], accepted: ['Collection booked', W], collected: ['Collected', G], declined: ['Declined', R], withdrawn: ['Withdrawn', N] };
const CLAIM_KIND: Record<string, string> = { property_damage: 'Damage to property', vehicle_damage: 'Damage to a vehicle', personal_injury: 'Personal injury', other: 'Other loss' };
const IMP_KIND: Record<string, string> = { article: 'Article', vehicle: 'Vehicle', shopping_trolley: 'Shopping trolley', sign: 'Sign', other: 'Other' };
const POS: Record<string, string> = { for: 'For', against: 'Against', neutral: 'Neither' };
const err = (e: any) => String(e?.message || e);

/** The council's settings for one of these services; nothing is used until confirmed. */
export function Settings({ load, save, confirmRule, canConfig, heading }: { load: () => Promise<any[]>; save: (c: string, b: any) => Promise<any>; confirmRule: (c: string) => Promise<any>; canConfig: boolean; heading: string }) {
  const [rows, setRows] = useState<any[]>([]); const [draft, setDraft] = useState<Record<string, string>>({}); const [e, setE] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const reload = () => load().then(setRows).catch((x) => setE(err(x)));
  useEffect(() => { reload(); /* eslint-disable-next-line */ }, []);
  const act = async (fn: () => Promise<any>, msg: string, k: string) => { try { await fn(); setFlash(msg); setE(null); setDraft((d) => { const n = { ...d }; delete n[k]; return n; }); reload(); } catch (x) { setE(err(x)); } };
  return (<div className="lg-mb-4">
    {flashRegion}{e && <div className="lg-err lg-mb-3" role="alert">{e}</div>}
    <table className="lg-table lg-table--plain"><thead><tr><th>{heading}</th><th>Amount</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{rows.map((r) => (<tr key={r.code}><td>{r.label}</td>
        <td>{canConfig ? <input type="number" min={0} className="lg-input lg-m-0" aria-label={r.label} value={draft[r.code] ?? (r.amount ?? '')} onChange={(ev) => setDraft((d) => ({ ...d, [r.code]: ev.target.value }))} /> : (r.amount == null ? 'Not set' : r.isCount ? r.amount : fmtMoney(r.amount))}</td>
        <td>{r.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[r.code] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => act(() => save(r.code, { amount: draft[r.code] }), 'Saved. Confirm it before it is used.', r.code)}>Save</button>}{!r.confirmed && r.amount != null && draft[r.code] == null && <button className="lg-btn lg-btn--sm" onClick={() => act(() => confirmRule(r.code), 'Confirmed.', r.code)}>Confirm</button>}</span>}</td></tr>))}</tbody></table>
  </div>);
}

/** A drawer with a details table and a set of named actions, each a small form. */
export function ActionDrawer({ title, rows, actions, onClose }: { title: string; rows: Array<[string, any]>; actions: Array<{ key: string; label: string; button: string; primary?: boolean; body: (f: any, set: (k: string, v: any) => void, form: any) => any; run: (f: any) => Promise<any> }>; onClose: () => void }) {
  const form = useDialogForm();
  const [act, setAct] = useState(''); const [f, setF] = useState<Record<string, any>>({}); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const a = actions.find((x) => x.key === act);
  const go = async () => { setBusy(true); try { await a!.run(f); onClose(); } catch (x) { form.fail(err(x)); } finally { setBusy(false); } };
  return (
    <Drawer title={title} width={680} onClose={onClose}
      footer={!a ? <><button className="lg-btn--ghost" onClick={onClose}>Close</button>{actions.map((x) => <button key={x.key} className={x.primary ? 'lg-btn' : 'lg-btn--ghost'} onClick={() => { setF({}); setAct(x.key); }}>{x.label}</button>)}</>
        : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(go, { busy })} className="lg-btn">{a.button}</button></>}>
      {form.banner}
      {!a && <table className="lg-table lg-table--plain"><tbody>{rows.filter(([, v]) => v != null && v !== '').map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody></table>}
      {a && a.body(f, set, form)}
    </Drawer>
  );
}
export const note = (label: string, required = true) => (f: any, set: any, form: any) => (<><label className="lg-label" htmlFor={form.id('n')}>{label}{required && <RequiredMark />}</label>
  {required ? <textarea {...form.require('n', label, f.note || '')} className="lg-input" rows={4} value={f.note || ''} onChange={(e) => set('note', e.target.value)} /> : <textarea id={form.id('n')} className="lg-input" rows={3} value={f.note || ''} onChange={(e) => set('note', e.target.value)} />}</>);

export function useList(fetcher: () => Promise<any[]>) {
  const [rows, setRows] = useState<any[]>([]); const [e, setE] = useState<string | null>(null);
  const load = () => fetcher().then((r) => { setE(null); setRows(r); }).catch((x) => { setE(err(x)); setRows([]); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);
  return { rows, e, load };
}

// ---- Governance: public speakers ------------------------------------------------------
export function PublicSpeakers({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const { rows, e, load } = useList(() => api.spkList());
  const [open, setOpen] = useState<any>(null);
  const cols: GridCol[] = [
    { key: 'speakerNumber', label: 'Reference' }, { key: 'meetingTitle', label: 'Meeting' }, { key: 'meetingDate', label: 'Date', render: (r) => fmtDate(r.meetingDate), value: (r) => r.meetingDate },
    { key: 'item', label: 'Item' }, { key: 'speakerName', label: 'Speaker' }, { key: 'position', label: 'Position', render: (r) => POS[r.position], value: (r) => r.position },
    { key: 'status', label: 'Status', render: (r) => tone(SP, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">People registered to address a public meeting on an agenda item, or in the public forum. Residents register in the app once the agenda is published, until the cut-off below. Confirm or decline each registration; the speaker is told. Only items the public can see are offered.</p>
    <Settings heading="Speaking at meetings" canConfig={canConfig} load={() => api.spkRules()} save={api.spkSaveRule} confirmRule={api.spkConfirmRule} />
    <DataGrid gridId="gov-speakers" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No one has registered to speak.</div>} />
    {open && <ActionDrawer title={`Speaker ${open.speakerNumber} · ${open.speakerName}`} onClose={() => { setOpen(null); load(); }}
      rows={[['Meeting', `${open.meetingType}: ${open.meetingTitle}, ${fmtDate(open.meetingDate)} ${open.startTime}`], ['Item', open.item], ['Position', POS[open.position]], ['Organisation', open.organisation],
        ['What they will say', open.summary], ['Attending', open.attendOnline ? 'Online' : 'In person'], ['Registered', open.registeredInApp ? 'In the resident app' : 'By the council'], ['Status', `${(SP[open.status] || [open.status])[0]}${open.decisionNote ? `: ${open.decisionNote}` : ''}`]]}
      actions={!canEdit ? [] : open.status === 'registered' ? [
        { key: 'decline', label: 'Decline…', button: 'Decline', body: note('Reason (the speaker is told)'), run: (f) => api.spkDecide(open.id, { status: 'declined', note: f.note }) },
        { key: 'confirm', label: 'Confirm…', button: 'Confirm', primary: true, body: note('Note to the speaker (time allowed, where to go)', false), run: (f) => api.spkDecide(open.id, { status: 'confirmed', note: f.note }) },
      ] : open.status === 'confirmed' ? [
        { key: 'dna', label: 'Did not attend', button: 'Record', body: () => <p>Record that the speaker did not attend.</p>, run: () => api.spkDecide(open.id, { status: 'did_not_attend' }) },
        { key: 'spoke', label: 'Spoke', button: 'Record', primary: true, body: () => <p>Record that the speaker addressed the meeting.</p>, run: () => api.spkDecide(open.id, { status: 'spoke' }) },
      ] : []} />}
  </>);
}

// ---- Organisation: claims against the council -----------------------------------------
export function CouncilClaims({ canEdit }: { canEdit: boolean }) {
  const { rows, e, load } = useList(() => api.clmList());
  const [open, setOpen] = useState<any>(null);
  const cols: GridCol[] = [
    { key: 'claimNumber', label: 'Reference' }, { key: 'kind', label: 'Kind', render: (r) => CLAIM_KIND[r.kind], value: (r) => r.kind }, { key: 'claimantName', label: 'Claimant' },
    { key: 'incidentOn', label: 'Happened', render: (r) => fmtDate(r.incidentOn), value: (r) => r.incidentOn }, { key: 'location', label: 'Where' },
    { key: 'amountClaimed', label: 'Claimed', align: 'right', render: (r) => (r.amountClaimed == null ? 'Not stated' : fmtMoney(r.amountClaimed)) },
    { key: 'status', label: 'Status', render: (r) => tone(CL, r.status), value: (r) => r.status },
  ];
  const openNow = (k: any) => ['lodged', 'investigating', 'with_insurer'].includes(k.status);
  return (<div>
    <ScreenTitleBar {...moduleHeader('Organisation', 'Claims Against Council')} />
    <div className="lg-certificates__body">
      <p className="lg-fs-md lg-mt-0">Claims for damage, loss or injury said to have been caused by the council, from the resident app or recorded here. Investigate, refer to the insurer with its reference, link the risk it relates to, and record the outcome with reasons; the claimant is told at each step.</p>
      <DataGrid gridId="council-claims" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No claims.</div>} />
      {open && <ActionDrawer title={`Claim ${open.claimNumber} · ${open.claimantName}`} onClose={() => { setOpen(null); load(); }}
        rows={[['Kind', CLAIM_KIND[open.kind]], ['Happened', fmtDate(open.incidentOn)], ['Where', open.location], ['What happened', open.description], ['Amount claimed', open.amountClaimed == null ? 'Not stated' : fmtMoney(open.amountClaimed)],
          ['Lodged', open.lodgedInApp ? 'In the resident app' : 'By the council'], ['Insurer reference', open.insurerReference], ['Risk', open.riskTitle],
          ['Status', `${(CL[open.status] || [open.status])[0]}${open.amountAccepted != null ? `, ${fmtMoney(open.amountAccepted)} accepted` : ''}${open.decisionNote ? `: ${open.decisionNote}` : ''}`]]}
        actions={!canEdit || !openNow(open) ? [] : [
          ...(open.status === 'lodged' ? [{ key: 'inv', label: 'Investigating', button: 'Record', body: () => <p>Record that the council is investigating; the claimant is told.</p>, run: () => api.clmProgress(open.id, { status: 'investigating' }) }] : []),
          ...(open.status !== 'with_insurer' ? [{ key: 'ins', label: 'Refer to insurer…', button: 'Refer', body: (f: any, set: any, form: any) => <><label className="lg-label" htmlFor={form.id('r')}>Insurer’s reference<RequiredMark /></label><input {...form.require('r', 'Insurer’s reference', f.ref || '')} className="lg-input" value={f.ref || ''} onChange={(ev) => set('ref', ev.target.value)} /></>, run: (f: any) => api.clmProgress(open.id, { status: 'with_insurer', insurerReference: f.ref }) }] : []),
          { key: 'decide', label: 'Decide…', button: 'Record the decision', primary: true, body: (f: any, set: any, form: any) => <>
            <label className="lg-label" htmlFor={form.id('s')}>Outcome<RequiredMark /></label><select {...form.require('s', 'Outcome', f.status || '')} className="lg-input" value={f.status || ''} onChange={(ev) => set('status', ev.target.value)}><option value="">Choose…</option><option value="accepted">Accepted</option><option value="part_accepted">Accepted in part</option><option value="denied">Denied</option></select>
            {f.status && f.status !== 'denied' && <><label className="lg-label" htmlFor={form.id('a')}>Amount accepted<RequiredMark /></label><input {...form.require('a', 'Amount accepted', f.amount || '')} type="number" min={0} className="lg-input" value={f.amount || ''} onChange={(ev) => set('amount', ev.target.value)} /></>}
            {note('Decision and reasons (the claimant is told)')(f, set, form)}</>, run: (f: any) => api.clmDecide(open.id, { status: f.status, amountAccepted: f.amount, note: f.note }) },
        ]} />}
    </div>
  </div>);
}

// ---- Community Engagement: volunteers and plaques -----------------------------------------
export function VolunteerApplications({ canEdit }: { canEdit: boolean }) {
  const { rows, e, load } = useList(() => api.volApps());
  const [programs, setPrograms] = useState<any[]>([]); const [open, setOpen] = useState<any>(null); const [pe, setPe] = useState<string | null>(null);
  const loadP = () => api.volPrograms().then(setPrograms).catch((x) => setPe(err(x)));
  useEffect(() => { loadP(); }, []);
  const toggle = (p: any) => api.volSaveProgram({ ...p, isActive: !p.isActive }).then((r: any[]) => { setPe(null); setPrograms(r); }).catch((x) => setPe(err(x)));
  const cols: GridCol[] = [
    { key: 'applicationNumber', label: 'Reference' }, { key: 'program', label: 'Program' }, { key: 'name', label: 'Applicant', render: (r) => `${r.firstName} ${r.lastName}`, value: (r) => `${r.lastName} ${r.firstName}` },
    { key: 'lodgedAt', label: 'Applied', render: (r) => fmtDate(r.lodgedAt), value: (r) => r.lodgedAt }, { key: 'status', label: 'Status', render: (r) => tone(VA, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">Applications to volunteer with the council. Only the programs switched on here are offered in the app. Accepting adds the person to the volunteer register (Orders &amp; Notices, Volunteers) with the program as their group.</p>
    {pe && <div className="lg-err lg-mb-3" role="alert">{pe}</div>}
    <table className="lg-table lg-table--plain lg-mb-4"><thead><tr><th>Program</th><th>Checks needed</th><th>Offered in the app</th></tr></thead>
      <tbody>{programs.map((p) => <tr key={p.id}><td>{p.name}<div className="lg-fs-xs lg-text-muted">{p.description}</div></td><td>{p.checksNeeded || 'None'}</td><td><input type="checkbox" aria-label={`${p.name} offered in the app`} disabled={!canEdit} checked={!!p.isActive} onChange={() => toggle(p)} /></td></tr>)}</tbody></table>
    <DataGrid gridId="volunteer-applications" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No volunteer applications.</div>} />
    {open && <ActionDrawer title={`Volunteer application ${open.applicationNumber}`} onClose={() => { setOpen(null); load(); }}
      rows={[['Program', open.program], ['Applicant', `${open.firstName} ${open.lastName}`], ['Email', open.email], ['Phone', open.phone], ['Available', open.availability], ['Experience', open.experience],
        ['Checks needed', open.checksNeeded], ['Checks held', open.checksHeld], ['Status', `${(VA[open.status] || [open.status])[0]}${open.memberNumber ? `, volunteer ${open.memberNumber}` : ''}${open.decisionNote ? `: ${open.decisionNote}` : ''}`]]}
      actions={!canEdit || open.status !== 'lodged' ? [] : [
        { key: 'decline', label: 'Decline…', button: 'Decline', body: note('Reason (the applicant is told)'), run: (f) => api.volDecide(open.id, { decision: 'decline', note: f.note }) },
        { key: 'accept', label: 'Accept…', button: 'Accept', primary: true, body: note('Welcome note (optional)', false), run: (f) => api.volDecide(open.id, { decision: 'accept', note: f.note }) },
      ]} />}
  </>);
}

export function PlaqueNominations({ canEdit }: { canEdit: boolean }) {
  const { rows, e, load } = useList(() => api.plqList());
  const [open, setOpen] = useState<any>(null);
  const KIND: Record<string, string> = { person: 'A person', place: 'A place', event: 'An event' };
  const cols: GridCol[] = [
    { key: 'nominationNumber', label: 'Reference' }, { key: 'honouring', label: 'Honouring' }, { key: 'kind', label: 'Kind', render: (r) => KIND[r.kind], value: (r) => r.kind },
    { key: 'nominatorName', label: 'Nominated by' }, { key: 'lodgedAt', label: 'Nominated', render: (r) => fmtDate(r.lodgedAt), value: (r) => r.lodgedAt },
    { key: 'status', label: 'Status', render: (r) => tone(PN, r.status), value: (r) => r.status },
  ];
  const step = (to: string, label: string, primary = false, reason = false) => ({ key: to, label: `${label}…`, button: label, primary, body: to === 'installed' ? (f: any, set: any, form: any) => <><label className="lg-label" htmlFor={form.id('d')}>Installed on</label><DateInput id={form.id('d')} type="date" className="lg-input" value={f.on || ''} onChange={(ev) => set('on', ev.target.value)} /></> : note(reason ? 'Reasons (the nominator is told)' : 'Note to the nominator', reason), run: (f: any) => api.plqDecide(open.id, { status: to, note: f.note, installedOn: f.on }) });
  return (<>
    <p className="lg-fs-md lg-mt-0">Nominations for a commemorative plaque for a person, place or event. Assess against the council's policy, decide with reasons, and record the installation; the nominator is told.</p>
    <DataGrid gridId="plaque-nominations" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No plaque nominations.</div>} />
    {open && <ActionDrawer title={`Plaque nomination ${open.nominationNumber}`} onClose={() => { setOpen(null); load(); }}
      rows={[['Honouring', `${open.honouring} (${KIND[open.kind]})`], ['Proposed location', open.proposedLocation], ['Why', open.citation], ['Nominator\'s connection', open.connection], ['Nominated by', open.nominatorName],
        ['Status', `${(PN[open.status] || [open.status])[0]}${open.installedOn ? `, installed ${fmtDate(open.installedOn)}` : ''}${open.decisionNote ? `: ${open.decisionNote}` : ''}`]]}
      actions={!canEdit ? [] : open.status === 'lodged' ? [step('assessing', 'Assessing'), step('declined', 'Decline', false, true), step('approved', 'Approve', true)]
        : open.status === 'assessing' ? [step('declined', 'Decline', false, true), step('approved', 'Approve', true)] : open.status === 'approved' ? [step('installed', 'Installed', true)] : []} />}
  </>);
}

// ---- Orders & Notices: impounded goods and vehicle surrenders ------------------------------
export function ImpoundedGoods({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const { rows, e, load } = useList(() => api.impList());
  const [open, setOpen] = useState<any>(null); const [recording, setRecording] = useState(false);
  const cols: GridCol[] = [
    { key: 'impoundNumber', label: 'Reference' }, { key: 'kind', label: 'Kind', render: (r) => IMP_KIND[r.kind], value: (r) => r.kind }, { key: 'description', label: 'Description', render: (r) => `${r.description}${r.registration ? ` (${r.registration})` : ''}` },
    { key: 'impoundedOn', label: 'Impounded', render: (r) => fmtDate(r.impoundedOn), value: (r) => r.impoundedOn }, { key: 'ownerName', label: 'Owner', render: (r) => r.ownerName || 'Not known' },
    { key: 'status', label: 'Status', render: (r) => tone(IM, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">Articles and vehicles the council has impounded. Name the owner once known and they see it in the app and can claim it. Approving the release invoices the release fee and storage after the first day (or waive it with a reason); record the release once paid.</p>
    <Settings heading="Impounding" canConfig={canConfig} load={() => api.impRules()} save={api.impSaveRule} confirmRule={api.impConfirmRule} />
    {canEdit && <div className="lg-mb-3"><button className="lg-btn" onClick={() => setRecording(true)}>Record an impounded item</button></div>}
    <DataGrid gridId="impounded-goods" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">Nothing impounded.</div>} />
    {recording && <ImpoundRecord onClose={() => { setRecording(false); load(); }} />}
    {open && <ActionDrawer title={`Impounded ${open.impoundNumber} · ${open.description}`} onClose={() => { setOpen(null); load(); }}
      rows={[['Kind', IMP_KIND[open.kind]], ['Registration', open.registration], ['Found at', open.foundLocation], ['Impounded', fmtDate(open.impoundedOn)], ['Held at', open.heldAt], ['Owner', open.ownerName || 'Not known'],
        ['Held until', open.disposeAfter ? fmtDate(open.disposeAfter) : null], ['Claim', open.claimDetail], ['Fee', open.invoiceNumber ? `Invoice ${open.invoiceNumber}, ${fmtMoney(open.invoiceTotal)} (${open.paid ? 'paid' : `${fmtMoney(open.invoiceBalance)} owing`})` : null],
        ['Status', `${(IM[open.status] || [open.status])[0]}${open.outcomeNote ? `: ${open.outcomeNote}` : ''}`]]}
      actions={!canEdit ? [] : [
        ...(['held', 'claimed'].includes(open.status) ? [{ key: 'owner', label: 'Name the owner…', button: 'Name the owner', body: (f: any, set: any, form: any) => <><label className="lg-label" htmlFor={form.id('c')}>Owner<RequiredMark /></label><CustomerPick value={f.customerId} onChange={(id) => set('customerId', id)} /></>, run: (f: any) => api.impOwner(open.id, { customerId: f.customerId }) }] : []),
        ...(open.status === 'held' ? [{ key: 'claim', label: 'Claimed at the counter…', button: 'Record the claim', body: note('How the owner showed it is theirs'), run: (f: any) => api.impClaim(open.id, { detail: f.note }) },
          { key: 'dispose', label: 'Dispose of…', button: 'Record', body: (f: any, set: any, form: any) => <><label className="lg-label" htmlFor={form.id('o')}>Outcome</label><select id={form.id('o')} className="lg-input" value={f.outcome || 'disposed'} onChange={(ev) => set('outcome', ev.target.value)}><option value="disposed">Disposed of</option><option value="sold">Sold</option></select>{note('How, and any proceeds')(f, set, form)}</>, run: (f: any) => api.impDispose(open.id, { outcome: f.outcome || 'disposed', note: f.note }) }] : []),
        ...(open.status === 'claimed' ? [{ key: 'approve', label: 'Approve release…', button: 'Approve', primary: true, body: (f: any, set: any, form: any) => <><p>The release fee and any storage after the first day are invoiced to the owner, who is told to pay and collect.</p><label className="lg-flex lg-gap-2 lg-items-center"><input type="checkbox" checked={!!f.waive} onChange={(ev) => set('waive', ev.target.checked)} /> Waive the fee</label>{f.waive && note('Why the fee is waived')(f, set, form)}</>, run: (f: any) => api.impApprove(open.id, { waive: !!f.waive, note: f.note }) }] : []),
        ...(open.status === 'awaiting_payment' ? [{ key: 'released', label: 'Released…', button: 'Record the release', primary: true, body: note('Who collected it and the proof seen', false), run: (f: any) => api.impReleased(open.id, { note: f.note }) }] : []),
      ]} />}
  </>);
}

function CustomerPick({ value, onChange }: { value?: string; onChange: (id: string) => void }) {
  const [q, setQ] = useState(''); const [hits, setHits] = useState<any[]>([]);
  const find = async () => { if (q.trim().length < 2) return; try { setHits(await api.searchCustomers(q.trim())); } catch { setHits([]); } };
  return (<div>
    <div className="lg-flex lg-gap-2"><input className="lg-input lg-m-0" aria-label="Find the owner" placeholder="Name, email or customer number" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } }} /><button type="button" className="lg-btn--ghost" onClick={find}>Find</button></div>
    {hits.slice(0, 8).map((h: any) => <label key={h.id} className="lg-flex lg-gap-2 lg-items-center lg-mt-2"><input type="radio" name="owner" checked={value === h.id} onChange={() => onChange(h.id)} /> {h.name} {h.customerNumber ? `(${h.customerNumber})` : ''}</label>)}
  </div>);
}

function ImpoundRecord({ onClose }: { onClose: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<Record<string, any>>({ kind: 'article' }); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  const save = async () => { setBusy(true); try { await api.impRecord(f); onClose(); } catch (x) { form.fail(err(x)); } finally { setBusy(false); } };
  return (
    <Drawer title="Record an impounded item" width={600} onClose={onClose} footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Record</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('k')}>Kind<RequiredMark /></label><select id={form.id('k')} className="lg-input" value={f.kind} onChange={(e) => set('kind', e.target.value)}>{Object.entries(IMP_KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <label className="lg-label" htmlFor={form.id('d')}>Description<RequiredMark /></label><input {...form.require('d', 'Description', f.description || '')} className="lg-input" value={f.description || ''} onChange={(e) => set('description', e.target.value)} />
      {f.kind === 'vehicle' && <><label className="lg-label" htmlFor={form.id('r')}>Registration</label><input id={form.id('r')} className="lg-input" value={f.registration || ''} onChange={(e) => set('registration', e.target.value)} /></>}
      <label className="lg-label" htmlFor={form.id('f')}>Found at<RequiredMark /></label><input {...form.require('f', 'Found at', f.foundLocation || '')} className="lg-input" value={f.foundLocation || ''} onChange={(e) => set('foundLocation', e.target.value)} />
      <label className="lg-label" htmlFor={form.id('h')}>Held at</label><input id={form.id('h')} className="lg-input" value={f.heldAt || ''} onChange={(e) => set('heldAt', e.target.value)} />
      <label className="lg-label" htmlFor={form.id('u')}>Held until (if not claimed)</label><DateInput id={form.id('u')} type="date" className="lg-input" value={f.disposeAfter || ''} onChange={(e) => set('disposeAfter', e.target.value)} />
    </Drawer>
  );
}

export function VehicleSurrenders({ canEdit }: { canEdit: boolean }) {
  const { rows, e, load } = useList(() => api.vsList());
  const [open, setOpen] = useState<any>(null);
  const cols: GridCol[] = [
    { key: 'surrenderNumber', label: 'Reference' }, { key: 'makeModel', label: 'Vehicle', render: (r) => `${r.makeModel}${r.registration ? ` (${r.registration})` : ''}` }, { key: 'ownerName', label: 'Owner' },
    { key: 'location', label: 'Where' }, { key: 'collectionOn', label: 'Collection', render: (r) => fmtDate(r.collectionOn), value: (r) => r.collectionOn || '' },
    { key: 'status', label: 'Status', render: (r) => tone(VS, r.status), value: (r) => r.status },
  ];
  return (<>
    <p className="lg-fs-md lg-mt-0">Unwanted vehicles their registered owner has signed over to the council. Book the collection (the owner is told the date), record it collected, or decline with the reason.</p>
    <DataGrid gridId="vehicle-surrenders" columns={cols} rows={rows} error={e} actions={[{ label: 'Open', onClick: (r) => setOpen(r) }]} onRowClick={(r) => setOpen(r)} empty={<div className="lg-text-muted">No vehicle surrenders.</div>} />
    {open && <ActionDrawer title={`Vehicle surrender ${open.surrenderNumber}`} onClose={() => { setOpen(null); load(); }}
      rows={[['Vehicle', open.makeModel], ['Registration', open.registration], ['VIN', open.vin], ['Where', open.location], ['Owner', `${open.ownerName}, confirmed as the registered owner`], ['Notes', open.notes],
        ['Status', `${(VS[open.status] || [open.status])[0]}${open.collectionOn ? `, ${fmtDate(open.collectionOn)}` : ''}${open.decisionNote ? `: ${open.decisionNote}` : ''}`]]}
      actions={!canEdit ? [] : open.status === 'lodged' ? [
        { key: 'decline', label: 'Decline…', button: 'Decline', body: note('Reason (the owner is told)'), run: (f) => api.vsDecide(open.id, { status: 'declined', note: f.note }) },
        { key: 'accept', label: 'Book collection…', button: 'Book', primary: true, body: (f, set, form) => <><label className="lg-label" htmlFor={form.id('d')}>Collection date<RequiredMark /></label><DateInput {...form.require('d', 'Collection date', f.on || '')} type="date" className="lg-input" value={f.on || ''} onChange={(ev) => set('on', ev.target.value)} />{note('Note to the owner', false)(f, set, form)}</>, run: (f) => api.vsDecide(open.id, { status: 'accepted', collectionOn: f.on, note: f.note }) },
      ] : open.status === 'accepted' ? [{ key: 'collected', label: 'Collected', button: 'Record', primary: true, body: () => <p>Record that the vehicle has been collected.</p>, run: () => api.vsDecide(open.id, { status: 'collected' }) }] : []} />}
  </>);
}

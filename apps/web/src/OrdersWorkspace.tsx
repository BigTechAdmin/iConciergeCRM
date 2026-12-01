import { RangerInspections, ComplianceCases, BrigadeVolunteers } from './RangerServices';
import { RangerField } from './RangerField';
import { ImpoundedGoods, VehicleSurrenders } from './ResidentDealings';
import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { PURPLE, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { Drawer } from './Drawer';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { FileDocuments } from './FileDocuments';
import { KpiTiles, DashCard, DashTwoCol, Worklist, type KpiTile, type WorkItem } from './DashKit';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* =============================================================================
 * REGULATORY ORDERS AND NOTICES — the staff side.
 *
 * Five things about this screen are not cosmetic, and each one is here because
 * an order compels somebody to do something rather than asking them to:
 *
 *   THE PROVISION IS NEVER TYPED ONTO AN ORDER. It comes off the catalogue row,
 *   which somebody at the council has confirmed against the Act, and it is
 *   SNAPSHOT onto the matter when it is opened. A field an officer could type a
 *   section number into is a field somebody types last year's numbering into,
 *   and a wrong citation is an order set aside.
 *
 *   THE NOTICE OF INTENTION AND THE ORDER ARE TWO BUTTONS, days or weeks apart,
 *   because that is what the Act requires: tell them what is coming, give them a
 *   period to answer, consider what they say, and only then give the order. One
 *   combined button is how a council gives an order it cannot defend.
 *
 *   GIVING THE ORDER IS A DIFFERENT PERMISSION FROM WRITING IT UP, and the
 *   screen hides those buttons on `canGive` rather than on `canEdit`. The server
 *   refuses them anyway; the screen agrees with it so an inspector is not shown
 *   a button that will tell them off.
 *
 *   THE REFUSALS ARE THE SERVER'S AND ARE SHOWN AS SENTENCES. This screen does
 *   not try to pre-compute whether an order may be given. It asks, and if the
 *   answer is no it shows why, because the reason is the useful part and a
 *   greyed-out button with no explanation is the thing officers ring about.
 *
 *   THE COUNCIL DOES NOT GET ONTO THE LAND FROM HERE. The work tab records what
 *   was done and how the council got on, and it says in those words that LGERP
 *   does not obtain a court order and does not enter anybody's premises.
 * ===========================================================================*/

export const ORDER_TABS: Array<{ key: string; label: string; perm?: string }> = [
  { key: 'dashboard', label: 'Order Dashboard' },
  { key: 'register', label: 'Orders & Notices' },
  { key: 'worklist', label: 'Needs Attention' },
  { key: 'inspections', label: 'Ranger Inspections' },
  { key: 'cases', label: 'Compliance Cases' },
  { key: 'volunteers', label: 'Volunteers' },
  { key: 'impounded', label: 'Impounded Goods' },
  { key: 'surrenders', label: 'Vehicle Surrenders' },
  { key: 'field', label: 'Ranger in the Field' },
  { key: 'types', label: 'Order Types', perm: 'orders.config' },
  { key: 'settings', label: 'Order Settings', perm: 'orders.config' },
];
const TITLES: Record<string, string> = {
  dashboard: 'Dashboard', register: 'Register', worklist: 'Needs Attention',
  inspections: 'Ranger Inspections', cases: 'Compliance Cases', volunteers: 'Volunteers', impounded: 'Impounded Goods', surrenders: 'Vehicle Surrenders', field: 'Ranger in the Field',
  types: 'Order Types', settings: 'Settings',
};

const ACTS: Array<[string, string]> = [
  ['lg_act', 'Local Government Act 1993'],
  ['epa_act', 'Environmental Planning and Assessment Act 1979'],
  ['other', 'Another Act'],
];
const actLabel = (a?: string | null) => (ACTS.find((x) => x[0] === a) || [, a || '—'])[1];
const ACT_SHORT: Record<string, string> = { lg_act: 'LG Act', epa_act: 'EP&A Act', other: 'Other Act' };

const STAGE_LABEL: Record<string, string> = {
  intention: 'Proposed', given: 'Given', not_given: 'No order given',
  withdrawn: 'Notice withdrawn', revoked: 'Revoked', set_aside: 'Set aside on appeal',
};
/* `statusTone` has no word for these. A proposal is waiting on the recipient; a
   decision not to give one, and a revocation, are neither good news nor bad. */
const STAGE_TONE: Record<string, any> = {
  intention: 'waiting', given: 'progress', not_given: 'neutral',
  withdrawn: 'neutral', revoked: 'neutral', set_aside: 'warn',
};
const Stage = ({ s }: { s?: string | null }) =>
  <StatusChip status={s} tone={STAGE_TONE[String(s || '')]} label={STAGE_LABEL[String(s || '')] || undefined} />;

const COMPLIANCE_LABEL: Record<string, string> = {
  pending: 'Not yet inspected', complied: 'Complied with',
  part_complied: 'Partly complied with', not_complied: 'Not complied with',
};
const FINDINGS: Array<[string, string]> = [
  ['complied', 'Complied with'],
  ['part_complied', 'Partly complied with'],
  ['not_complied', 'Not complied with'],
  ['could_not_inspect', 'Could not inspect'],
];
const ROLES: Array<[string, string]> = [
  ['owner', 'Owner'], ['occupier', 'Occupier'], ['builder', 'Builder'],
  ['certifier', 'Certifier'], ['operator', 'Operator'], ['agent', 'Agent'], ['other', 'Other'],
];
const METHODS: Array<[string, string]> = [
  ['personal', 'Handed to the person'], ['post', 'Posted'], ['affixed', 'Affixed to the premises'],
  ['email', 'Emailed'], ['agent', 'Served on an agent'],
];
const DOCUMENTS: Array<[string, string]> = [
  ['intention', 'The notice of intention'], ['order', 'The order'],
  ['extension', 'The extension'], ['revocation', 'The revocation'],
];
const CHANNELS: Array<[string, string]> = [
  ['counter', 'At the counter'], ['post', 'By post'], ['email', 'By email'],
  ['telephone', 'By telephone'], ['in_person', 'In person'], ['portal', 'In the resident app'],
];
const ENTRY_BASIS: Array<[string, string]> = [
  ['consent', 'With the occupier’s consent'],
  ['court_order', 'Under an order of the Land and Environment Court'],
  ['not_residential', 'The premises are not residential'],
  ['public_land', 'The work was on public land'],
];
const today = () => new Date().toISOString().slice(0, 10);

export function OrdersWorkspace({ tab = 'dashboard', canEdit = true, canGive = false, canWork = false, canConfig = false }: {
  tab?: string; canEdit?: boolean; canGive?: boolean; canWork?: boolean; canConfig?: boolean;
}) {
  const [t, setT] = useState(tab);
  const [regStage, setRegStage] = useState('');
  const [regOverdue, setRegOverdue] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const goRegister = (stage: string, overdue = false) => { setRegStage(stage); setRegOverdue(overdue); setT('register'); };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Orders & Notices', TITLES[t] || 'Register')} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard onRegister={goRegister} onWorklist={() => setT('worklist')} onTypes={() => setT('types')} />}
        {t === 'register' && <Register key={`${regStage}|${regOverdue}`} canEdit={canEdit} canGive={canGive}
          initialStage={regStage} initialOverdue={regOverdue} onOpen={setOpen} />}
        {t === 'worklist' && <WorklistTab onOpen={setOpen} canWork={canWork} />}
        {t === 'inspections' && <RangerInspections canEdit={canEdit} />}
        {t === 'cases' && <ComplianceCases canEdit={canEdit} />}
        {t === 'volunteers' && <BrigadeVolunteers canEdit={canEdit} />}
        {t === 'impounded' && <ImpoundedGoods canEdit={canEdit} canConfig={canConfig} />}
        {t === 'surrenders' && <VehicleSurrenders canEdit={canEdit} />}
        {t === 'field' && <RangerField canEdit={canEdit} />}
        {t === 'types' && <Types canConfig={canConfig} />}
        {t === 'settings' && <Settings canConfig={canConfig} />}
      </div>
      {open && <OrderDrawer id={open} canEdit={canEdit} canGive={canGive} canWork={canWork} onClose={() => setOpen(null)} />}
    </div>
  );
}

// ===========================================================================
// DASHBOARD
// ===========================================================================
function Dashboard({ onRegister, onWorklist, onTypes }: {
  onRegister: (stage: string, overdue?: boolean) => void; onWorklist: () => void; onTypes: () => void;
}) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.ordSummary().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  if (err) return <div className="lg-err" role="alert">The order dashboard could not be loaded, so none of its figures are shown. {err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;

  const tiles: KpiTile[] = [
    { label: 'Proposed', value: d.proposed, onClick: () => onRegister('intention'), context: 'a notice out, or waiting to go out' },
    { label: 'Given', value: d.given, onClick: () => onRegister('given') },
    { label: 'Overdue', value: d.overdue, onClick: () => onRegister('given', true), severity: Number(d.overdue) > 0 ? 'warn' : undefined },
    { label: 'Recovery outstanding', value: fmtMoney(d.outstanding), onClick: onWorklist, context: 'work the council paid for' },
  ];

  const waiting: WorkItem[] = [
    { title: 'Representations to consider', meta: 'the decision is refused until they are', tag: String(d.unconsidered || 0), tagKind: Number(d.unconsidered) > 0 ? 'warn' : 'info', onClick: onWorklist },
    { title: 'Periods still open', meta: 'the recipient has time left to answer', tag: String(d.periodOpen || 0), tagKind: 'info', onClick: () => onRegister('intention') },
    { title: 'Work not yet charged', meta: 'the council has paid and billed nobody', tag: String(d.unbilled || 0), tagKind: Number(d.unbilled) > 0 ? 'warn' : 'info', onClick: onWorklist },
    { title: 'Under appeal', meta: 'in the Land and Environment Court', tag: String(d.underAppeal || 0), tagKind: 'info', onClick: () => onRegister('given') },
  ];

  const total = Math.max(1, Number(d.given || 0) + Number(d.notGiven || 0) + Number(d.withdrawn || 0));
  return (
    <div>
      <KpiTiles items={tiles} />
      <DashTwoCol
        main={
          <DashCard title="How matters have ended" sub="of everything that has reached an outcome">
            {[['Complied with', d.complied, 'var(--lg-success)'], ['No order given', d.notGiven, 'var(--lg-blue-550)'],
              ['Notice withdrawn', d.withdrawn, 'var(--lg-blue-550)'], ['Revoked', d.revoked, 'var(--lg-warning)'],
              ['Set aside on appeal', d.setAside, 'var(--lg-danger)']].map(([label, n, colour]) => (
              <div key={String(label)} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-2">
                <span className="lg-orders-workspace__width-170px lg-orders-workspace__span-i1">{label}</span>
                <div className="lg-flex-1 lg-orders-workspace__dashboard-band">
                  <div className="lg-orders-workspace__height-10px lg-orders-workspace__div-i2" style={cssVars({ '--lg-orders-workspace-i2-width': cssPx(`${(Number(n || 0) / total) * 100}%`), '--lg-orders-workspace-i2-background': cssPx(String(colour)) })} />
                </div>
                <span className="lg-text-right lg-fw-700 lg-orders-workspace__width-44px">{Number(n || 0)}</span>
              </div>
            ))}
            <div className="lg-fs-md lg-text-muted lg-mt-2">
              "No order given" is on this list on purpose. It is the outcome a council is asked about most often and the
              one a product usually has nowhere to record, and a council that can show it considered the representations
              and decided not to proceed is a council that was listening.
            </div>
          </DashCard>
        }
        rail={<>
          <DashCard title="Waiting on the council" pad={false}>
            <Worklist items={waiting} />
          </DashCard>
          {/* THE CONFIRMED-TYPE COUNT IS THE MOST USEFUL NUMBER ON THIS SCREEN
              in a council's first month and useless after it, which is exactly
              the same shape as the priced-offences tile in Infringements. */}
          <DashCard title="Order types ready to give under">
            <div className={`lg-fw-800 lg-orders-workspace__font-size-fs-2xl ${(Number(d.typesConfirmed) < Number(d.types)) ? 'lg-orders-workspace__div-i3--v1a' : 'lg-orders-workspace__div-i3--v1b'}`}>
              {d.typesConfirmed} of {d.types}
            </div>
            <div className="lg-fs-md lg-text-muted lg-mt-1">
              An order cannot be given from a type nobody at the council has confirmed against the Act, because the
              provision is printed on the order and a wrong one can have the order set aside.
              {Number(d.typesUnconfirmed) > 0 && <> <button className="lg-orders-workspace__link-btn" onClick={onTypes}>Confirm the types</button></>}
            </div>
          </DashCard>
          {Number(d.emergency) > 0 && (
            <DashCard title="Given on the emergency path">
              <div className="lg-fw-800 lg-text-brand lg-orders-workspace__font-size-fs-2xl">{d.emergency}</div>
              <div className="lg-fs-md lg-text-muted lg-mt-1">
                Each one skipped the notice of intention and carries written grounds for why. The figure is here so it
                is never a surprise: a council whose emergency orders outnumber its ordinary ones is a council that has
                stopped serving notices.
              </div>
            </DashCard>
          )}
        </>}
      />
    </div>
  );
}

// ===========================================================================
// THE REGISTER
// ===========================================================================
function Register({ canEdit, canGive, initialStage = '', initialOverdue = false, onOpen }: {
  canEdit: boolean; canGive: boolean; initialStage?: string; initialOverdue?: boolean; onOpen: (id: string) => void;
}) {
  const [rows, setRows] = useState<any[]>([]);
  const [stage, setStage] = useState(initialStage);
  const [act, setAct] = useState('');
  const [overdue, setOverdue] = useState(initialOverdue);
  const [search, setSearch] = useState('');
  const [key, setKey] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const confirm = useConfirm();
  useEffect(() => {
    const t = setTimeout(() => api.ordList({
      stage: stage || undefined, act: act || undefined,
      overdue: overdue ? 'true' : undefined, search: search.trim() || undefined,
    }).then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }), 180);
    return () => clearTimeout(t);
  }, [stage, act, overdue, search, key]);
  const reload = (m?: string) => { setKey((k) => k + 1); if (m) setFlash(m); };

  const cols: GridCol[] = [
    { key: 'orderNumber', label: 'Reference', width: 110, render: (r) => <b className="lg-text-brand">{r.orderNumber}</b> },
    { key: 'orderTypeName', label: 'Kind of order' },
    { key: 'act', label: 'Under', width: 95, render: (r) => <span title={actLabel(r.act)}>{ACT_SHORT[r.act] || r.act}{r.provision ? ` ${r.provision}` : ''}</span>, value: (r) => r.act },
    { key: 'recipientName', label: 'Given to', render: (r) => r.recipientName },
    { key: 'locationText', label: 'Where', render: (r) => r.propertyAddress || r.locationText || '—' },
    {
      key: 'effectiveComplyBy', label: 'Comply by', width: 110,
      render: (r) => (r.effectiveComplyBy
        ? <span className={`${(r.stage === 'given' && r.compliance !== 'complied' && String(r.effectiveComplyBy).slice(0, 10) < today()) ? 'lg-orders-workspace__span-i4--v1a' : ''} ${(r.stage === 'given') ? 'lg-orders-workspace__span-i4--v2a' : 'lg-orders-workspace__span-i4--v2b'}`}>
            {fmtDate(r.effectiveComplyBy)}{r.extendedTo ? ' (extended)' : ''}
          </span>
        : r.representationsCloseOn ? <span className="lg-text-muted">answers by {fmtDate(r.representationsCloseOn)}</span> : '—'),
      value: (r) => r.effectiveComplyBy || r.representationsCloseOn || '',
    },
    { key: 'outstanding', label: 'Owing', align: 'right', width: 90, render: (r) => (Number(r.outstanding) > 0 ? fmtMoney(r.outstanding) : '—'), value: (r) => Number(r.outstanding) },
    { key: 'stage', label: 'Stage', width: 150, render: (r) => <><Stage s={r.stage} />{r.isEmergency ? <span className="lg-ml-2 lg-orders-workspace__badge">emergency</span> : null}</>, value: (r) => r.stage },
  ];

  const actions: GridAction[] = [
    { label: 'Open', onClick: (r) => onOpen(r.id) },
    {
      label: 'Withdraw notice',
      onClick: async (r) => {
        const reason = await confirm.ask({
          title: `Withdraw the notice of intention on ${r.orderNumber}?`,
          consequence: 'The matter stays in the register as withdrawn and no order is given. It is not deleted: the council has to be able to say that it proposed an order and then did not proceed.',
          confirmLabel: 'Withdraw it', danger: true,
          reason: { label: 'Why is it being withdrawn?', requiredMessage: 'A reason is required. A matter that stops with nothing said is the one the next person asks about.' },
        });
        if (reason === null) return;
        try { await api.ordWithdraw(r.id, { reason }); reload(`${r.orderNumber} withdrawn.`); } catch (e: any) { setErr(e?.message || String(e)); }
      },
      hide: (r) => !canGive || r.stage !== 'intention',
    },
  ];

  return (
    <div>
      {flashRegion}
      {confirm.node}
      <Lead>
        An order tells somebody to do something, or to stop. Before giving one the council has to say what is coming,
        give the person a period to answer, and <b>consider what they say</b> before it decides, which is why a matter
        here begins as a proposal and becomes an order later. The <b>reasons</b> go on the order at the moment it is
        given, not afterwards. Giving an order, extending it and revoking it are a different permission from writing the
        matter up: an inspector records what they found and does not thereby compel anybody.
      </Lead>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by stage" className="lg-input lg-mb-0 lg-orders-workspace__width-180px" value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="">All stages</option>
          {Object.entries(STAGE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select aria-label="Filter by Act" className="lg-input lg-mb-0 lg-orders-workspace__width-230px" value={act} onChange={(e) => setAct(e.target.value)}>
          <option value="">Every Act</option>
          {ACTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <input aria-label="Find an order by its reference, the person or the place" placeholder="Reference, name or place"
          className="lg-input lg-mb-0 lg-orders-workspace__width-220px" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} />
          Past its compliance date
        </label>
      </div>
      <DataGrid gridId="ord:register" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canEdit ? 'New matter' : undefined} onCreate={canEdit ? () => setCreating(true) : undefined}
        onRowClick={(r) => onOpen(r.id)}
        empty={emptyState('No orders or notices yet.',
          'A matter is opened against one of the order types in the catalogue, which carries the Act and the provision it is given under. It stays a proposal until the notice of intention has run its period and somebody gives the order.')} />
      {creating && <NewMatter onClose={() => setCreating(false)} onSaved={(n) => { setCreating(false); reload(`${n} opened as a proposal.`); }} />}
    </div>
  );
}

// ===========================================================================
// OPENING A MATTER
// ===========================================================================
function NewMatter({ onClose, onSaved }: { onClose: () => void; onSaved: (orderNumber: string) => void }) {
  const [types, setTypes] = useState<any[]>([]);
  const [f, setF] = useState<any>({ recipientKind: 'person', recipientRole: 'owner' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  useEffect(() => { api.ordTypes({ active: 'true' }).then(setTypes).catch((e: any) => setErr(e?.message || String(e))); }, []);
  const type = types.find((x) => x.id === f.orderTypeId);

  async function save() {
    setErr(null);
    try { const r = await api.ordOpen(f); onSaved(r.orderNumber); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Drawer title="New order matter" subtitle="Opened as a proposal" width={640} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Open the matter</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}

      <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('orderTypeId')}>Kind of order<RequiredMark /></label>
      <select {...form.require('orderTypeId', 'Kind of order', f.orderTypeId)} className="lg-input" value={f.orderTypeId || ''}
        onChange={(e) => setF((s: any) => ({ ...s, orderTypeId: e.target.value }))}>
        <option value="">Choose the kind of order…</option>
        {ACTS.map(([a, label]) => {
          const group = types.filter((x) => x.act === a);
          if (!group.length) return null;
          return <optgroup key={a} label={label}>
            {group.map((x) => <option key={x.id} value={x.id}>{x.name}{x.provision ? ` · ${x.provision}` : ''}{x.confirmedAt ? '' : ' (not confirmed)'}</option>)}
          </optgroup>;
        })}
      </select>
      {type && (
        <div className="lg-fs-md lg-text-muted lg-mb-2 lg-orders-workspace__margin-top-neg-6px">
          {actLabel(type.act)}{type.provision ? ` ${type.provision}` : ''}
          {type.requiresWhat ? <> · {type.requiresWhat}</> : null}
          {!type.confirmedAt && (
            <div className="lg-mt-2 lg-orders-workspace__warn-box">
              This type has not been confirmed against the Act, so a matter can be opened under it but <b>no order can
              be given</b> until somebody at the council has checked its provision and confirmed it in Order Types.
              {!type.provision && <> It has no provision on it yet either, and a type cannot be confirmed without one.</>}
            </div>
          )}
          {type.noticeRequired === false && type.noticeExemption && (
            <div className="lg-mt-2"><b>No notice of intention is required</b> for this type: {type.noticeExemption}</div>
          )}
          {type.guidance && <div className="lg-mt-2">{type.guidance}</div>}
        </div>
      )}

      <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('recipientName')}>Given to<RequiredMark /></label>
      <input {...form.require('recipientName', 'Given to', f.recipientName)} className="lg-input" value={f.recipientName || ''}
        placeholder="The name as it will go on the document"
        onChange={(e) => setF((s: any) => ({ ...s, recipientName: e.target.value }))} />
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-orders-workspace__width-180px"><label className="lg-block lg-orders-workspace__lbl">A person or a body</label>
          <select className="lg-input" value={f.recipientKind} onChange={(e) => setF((s: any) => ({ ...s, recipientKind: e.target.value }))}>
            <option value="person">A person</option>
            <option value="organisation">An organisation</option>
          </select></div>
        <div className="lg-orders-workspace__width-180px"><label className="lg-block lg-orders-workspace__lbl">In what capacity</label>
          <select className="lg-input" value={f.recipientRole || ''} onChange={(e) => setF((s: any) => ({ ...s, recipientRole: e.target.value }))}>
            <option value="">Not stated</option>
            {ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
      </div>
      <label className="lg-block lg-orders-workspace__lbl">Address to serve at</label>
      <input className="lg-input" value={f.recipientAddress || ''} placeholder="Often a postal address rather than the premises"
        onChange={(e) => setF((s: any) => ({ ...s, recipientAddress: e.target.value }))} />

      <label className="lg-block lg-orders-workspace__lbl">Where the matter is</label>
      <input className="lg-input" value={f.locationText || ''} placeholder="The premises, the land, or the place"
        onChange={(e) => setF((s: any) => ({ ...s, locationText: e.target.value }))} />

      <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('grounds')}>Circumstances relied on<RequiredMark /></label>
      <textarea {...form.require('grounds', 'Circumstances relied on', f.grounds)} className="lg-input lg-orders-workspace__min-height-80px"
        value={f.grounds || ''} placeholder="What was found, when, and by whom"
        onChange={(e) => setF((s: any) => ({ ...s, grounds: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-orders-workspace__margin-top-neg-4px">
        These are what enlivens the power, what the recipient answers in representations, and what a court asks for
        first. The <b>reasons</b> for giving the order are a separate thing and are asked for when it is given.
      </div>

      <label className="lg-block lg-orders-workspace__lbl">Terms the council proposes</label>
      <textarea className="lg-input lg-orders-workspace__min-height-70px" value={f.proposedTerms || ''}
        placeholder="What the recipient would have to do, or stop doing"
        onChange={(e) => setF((s: any) => ({ ...s, proposedTerms: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
        Can be left until the notice of intention is served, which is where it is required: a notice that does not say
        what is coming is one the person cannot answer.
      </div>

      <label className="lg-block lg-orders-workspace__lbl">File note</label>
      <textarea className="lg-input lg-orders-workspace__min-height-50px" value={f.notes || ''}
        onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
        Internal, and not part of the document. <b>Do not put the name of whoever reported the matter here.</b> Link the
        service request instead: the complaint stays on it, where the recipient cannot read it.
      </div>
    </Drawer>
  );
}

// ===========================================================================
// ONE MATTER
// ===========================================================================
function OrderDrawer({ id, canEdit, canGive, canWork, onClose }: {
  id: string; canEdit: boolean; canGive: boolean; canWork: boolean; onClose: () => void;
}) {
  const [o, setO] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const load = () => api.ordGet(id).then((r) => { setO(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  const done = (m: string) => { setAct(null); setFlash(m); load(); };

  if (!o) {
    return <Drawer title="Order" width={820} onClose={onClose}>
      {err ? <div className="lg-err" role="alert">That order could not be loaded. {err}</div> : <div className="lg-text-muted">Loading…</div>}
    </Drawer>;
  }
  const proposal = o.stage === 'intention';
  const given = o.stage === 'given';
  const unconsidered = (o.representations || []).filter((r: any) => !r.consideredAt);
  const periodOpen = !!o.representationsCloseOn && String(o.representationsCloseOn).slice(0, 10) >= today();
  const overdue = given && o.compliance !== 'complied' && o.effectiveComplyBy
    && String(o.effectiveComplyBy).slice(0, 10) < today();

  return (
    <Drawer title={o.orderNumber} width={820} onClose={onClose}
      subtitle={<span className="lg-ml-3"><Stage s={o.stage} />{o.isEmergency ? <span className="lg-ml-2 lg-orders-workspace__badge">emergency</span> : null}</span>}
      headerActions={<>
        {canEdit && proposal && !o.intentionServedAt && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('intention')}>Serve notice of intention</button>}
        {canEdit && proposal && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('representation')}>Representation received</button>}
        {canGive && proposal && (o.representations || []).length > 0 && !o.representationOutcome && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('decide')}>Decide on them</button>}
        {canGive && proposal && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('give')}>Give the order</button>}
        {canGive && proposal && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('withdraw')}>Withdraw notice</button>}
        {canEdit && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('service')}>Record service</button>}
        {canEdit && given && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('inspect')}>Record an inspection</button>}
        {canGive && given && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('extend')}>Extend</button>}
        {canWork && given && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('work')}>Council carried out the work</button>}
        {canGive && given && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('penalty')}>Penalty notice issued</button>}
        {canGive && given && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('appeal')}>Appeal</button>}
        {canGive && given && <button className="lg-orders-workspace__hdr-btn" onClick={() => setAct('revoke')}>Revoke</button>}
      </>}>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}

      {/* WHAT HAS TO HAPPEN NEXT, said in a sentence at the top. The screen does
          not grey a button out and leave an officer guessing why. */}
      {proposal && (
        <div className="lg-orders-workspace__info-box">
          {!o.intentionServedAt && o.noticeRequired && <>This matter is a <b>proposal</b>. No notice of intention has been served, and this kind of order needs one before it can be given.</>}
          {!o.intentionServedAt && !o.noticeRequired && <>This matter is a <b>proposal</b>. This kind of order is marked as exempt from the notice of intention ({o.noticeExemption}), so it can be given without one.</>}
          {o.intentionServedAt && periodOpen && <>The notice of intention was served and the period for representations is <b>still open until {fmtDate(o.representationsCloseOn)}</b>. Giving the order inside it means telling somebody they may respond and then overtaking them.</>}
          {o.intentionServedAt && !periodOpen && unconsidered.length === 0 && (o.representations || []).length > 0 && !o.representationOutcome && <>The period has closed and every representation has been considered. <b>Record the decision</b> on them, and then give the order or do not.</>}
          {o.intentionServedAt && !periodOpen && unconsidered.length > 0 && <><b>{unconsidered.length} representation{unconsidered.length === 1 ? '' : 's'} not yet considered.</b> The order cannot be given until {unconsidered.length === 1 ? 'it has' : 'they have'} been, and the record has to show it in that order.</>}
          {o.intentionServedAt && !periodOpen && (o.representations || []).length === 0 && <>The period for representations closed on {fmtDate(o.representationsCloseOn)} and nothing was received. The order can be given.</>}
        </div>
      )}
      {overdue && (
        <div className="lg-orders-workspace__warn-box">
          This order had to be complied with by <b>{fmtDate(o.effectiveComplyBy)}</b> and is recorded as
          {' '}{(COMPLIANCE_LABEL[o.compliance] || 'not yet inspected').toLowerCase()}. Inspect it, extend the period, or
          record the work the council carried out.
        </div>
      )}

      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3 lg-mt-3">
        <Stat label="Stage" v={STAGE_LABEL[o.stage] || o.stage} />
        {given && <Stat label="Comply by" v={o.effectiveComplyBy ? fmtDate(o.effectiveComplyBy) : '—'} color={overdue ? 'var(--lg-danger)' : undefined} />}
        {given && <Stat label="Compliance" v={COMPLIANCE_LABEL[o.compliance] || '—'} color={o.compliance === 'complied' ? 'var(--lg-success)' : o.compliance === 'not_complied' ? 'var(--lg-danger)' : undefined} />}
        {proposal && o.representationsCloseOn && <Stat label="Answers by" v={fmtDate(o.representationsCloseOn)} />}
        {(o.work || []).length > 0 && <Stat label="Work cost" v={fmtMoney((o.work || []).reduce((t: number, w: any) => t + Number(w.cost || 0), 0))} />}
      </div>

      <Field label="Kind of order">{o.orderTypeName}</Field>
      <Field label="Given under">{actLabel(o.act)}{o.provision ? ` ${o.provision}` : ' (no provision recorded)'}</Field>
      {o.requiresWhat && <Field label="What this kind requires">{o.requiresWhat}</Field>}
      <Field label="Given to">{o.recipientName}{o.recipientKind === 'organisation' ? ' (an organisation)' : ''}{o.recipientRole ? ` · as ${o.recipientRole}` : ''}</Field>
      {o.recipientAddress && <Field label="Served at">{o.recipientAddress}</Field>}
      {o.customerName && <Field label="On the customer register">{o.customerName}</Field>}
      <Field label="Where">{o.propertyAddress || o.locationText || '—'}</Field>
      <Field label="Circumstances relied on">{o.grounds || '—'}</Field>
      {proposal && o.proposedTerms && <Field label="Terms proposed">{o.proposedTerms}</Field>}
      {o.terms && <Field label="Terms of the order">{o.terms}</Field>}
      {o.reasons && <Field label="Reasons given with it">{o.reasons}</Field>}
      {o.isEmergency && (
        <Field label="Emergency grounds">
          {o.emergencyGrounds} <br />
          <span className="lg-text-muted lg-fs-md">
            This order was given without a notice of intention. The grounds above are the whole of the council’s answer
            to why the recipient was never told, so they are kept on the record in the words they were written in.
          </span>
        </Field>
      )}
      {o.intentionServedAt && <Field label="Notice of intention">served {fmtDateTime(o.intentionServedAt)}{o.representationsCloseOn ? ` · representations closed ${fmtDate(o.representationsCloseOn)}` : ''}</Field>}
      {o.representationOutcome && (
        <Field label="Decision on representations">
          {o.representationOutcome === 'as_proposed' ? 'The order was given in the terms proposed.'
            : o.representationOutcome === 'modified' ? `The order was given in modified terms. ${o.modificationDetail || ''}`
            : 'No order was given.'}
          {o.representationDecidedAt ? ` (${fmtDate(o.representationDecidedAt)})` : ''}
        </Field>
      )}
      {o.givenAt && <Field label="Given">{fmtDateTime(o.givenAt)}{o.givenByName ? ` by ${o.givenByName}` : ''}</Field>}
      {o.extendedTo && <Field label="Extended">to {fmtDate(o.extendedTo)} · {o.extensionReason}</Field>}
      {o.compliedAt && <Field label="Complied with">{fmtDate(o.compliedAt)}{o.complianceDetail ? ` · ${o.complianceDetail}` : ''}</Field>}
      {o.withdrawalReason && <Field label="Notice withdrawn because">{o.withdrawalReason}</Field>}
      {o.revocationReason && <Field label="Revoked because">{o.revocationReason}</Field>}
      {o.notGivenReason && <Field label="No order given because">{o.notGivenReason}</Field>}
      {o.appealLodgedAt && (
        <Field label="Appeal">
          lodged {fmtDate(o.appealLodgedAt)} in the Land and Environment Court
          {o.appealOutcome ? ` · ${o.appealOutcome.replace('_', ' ')}` : ' · no outcome recorded yet'}
          {o.appealDetail ? ` · ${o.appealDetail}` : ''}
        </Field>
      )}
      {o.infringementNumber && (
        <Field label="Penalty notice">
          {o.infringementNumber} was issued for the failure to comply. It is enforced from Penalty Notices, and
          <b> nothing in iConciergeCRM transmits anything to Revenue NSW</b>.
        </Field>
      )}
      {o.serviceRequestId && (
        <Field label="Started from">
          A service request. <span className="lg-text-muted lg-fs-md">
            Kept for the council’s own file. <b>No resident route reads it</b>, because a recipient who can see which
            request produced the order can work out who reported them.
          </span>
        </Field>
      )}

      {/* ---- REPRESENTATIONS ------------------------------------------------ */}
      <Block title={`Representations (${(o.representations || []).length})`}>
        {(o.representations || []).length === 0 && (
          <div className="lg-text-muted lg-fs-md">
            Nothing has been received. A recipient may answer at the counter, by post, by telephone or in the resident
            app, and whatever arrives has to be considered before the council decides.
          </div>
        )}
        {(o.representations || []).map((r: any) => (
          <div key={r.id} className="lg-orders-workspace__panel lg-orders-workspace__div-i5" style={cssVars({ '--lg-orders-workspace-i5-border-left': cssPx(`3px solid ${r.consideredAt ? 'var(--lg-success)' : 'var(--lg-warning)'}`) })}>
            <div className="lg-flex lg-justify-between lg-gap-3 lg-wrap">
              <b>{r.madeByName}</b>
              <span className="lg-text-muted lg-fs-md">
                {fmtDateTime(r.madeAt)} · {(CHANNELS.find((c) => c[0] === r.channel) || [, r.channel])[1]}
                {r.isLate ? ' · after the period closed' : ''}
              </span>
            </div>
            <div className="lg-fs-md lg-mt-1 lg-pre-wrap">{r.detail}</div>
            {r.consideredAt
              ? <div className="lg-fs-md lg-text-success lg-mt-2">
                  Considered {fmtDate(r.consideredAt)} by {r.consideredByName}. {r.considerationNote}
                </div>
              : <div className="lg-mt-2">
                  <span className="lg-fs-md lg-text-warning">Not yet considered. </span>
                  {canEdit && <button className="lg-orders-workspace__link-btn" onClick={() => setAct(`consider:${r.id}`)}>Record what was made of it</button>}
                </div>}
          </div>
        ))}
      </Block>

      {/* ---- SERVICE -------------------------------------------------------- */}
      <Block title={`Service (${(o.service || []).length})`}>
        {(o.service || []).length === 0 && (
          <div className="lg-text-muted lg-fs-md">
            Nothing recorded. The period for compliance runs from service, so a council that cannot show when a document
            was served cannot show when the period began.
          </div>
        )}
        {(o.service || []).length > 0 && (
          <table className="lg-w-full lg-collapse lg-fs-md">
            <thead><tr>{['Document', 'Served on', 'Where', 'When', 'How'].map((h) => (
              <th key={h} className="lg-text-left lg-text-muted lg-fw-600 lg-orders-workspace__order-drawer-head">{h}</th>
            ))}</tr></thead>
            <tbody>
              {(o.service || []).map((s: any) => (
                <tr key={s.id}>
                  <td className="lg-orders-workspace__rtd">{(DOCUMENTS.find((d) => d[0] === s.what) || [, s.what])[1]}</td>
                  <td className="lg-orders-workspace__rtd">{s.servedOnName}{s.servedOnRole ? ` (${s.servedOnRole})` : ''}</td>
                  <td className="lg-orders-workspace__rtd">{s.serviceAddress || '—'}</td>
                  <td className="lg-orders-workspace__rtd">{s.servedDate ? fmtDate(s.servedDate) : 'not recorded'}</td>
                  <td className="lg-orders-workspace__rtd">{s.method ? (METHODS.find((m) => m[0] === s.method) || [, s.method])[1] : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Block>

      {/* ---- INSPECTIONS ---------------------------------------------------- */}
      {given && (
        <Block title={`Inspections (${(o.inspections || []).length})`}>
          {(o.inspections || []).length === 0 && (
            <div className="lg-text-muted lg-fs-md">
              Nobody has been back yet. Whether an order was complied with is a finding somebody made by going and
              looking, and this is where it is recorded.
            </div>
          )}
          {(o.inspections || []).map((i: any) => (
            <div key={i.id} className="lg-orders-workspace__panel">
              <div className="lg-flex lg-justify-between lg-gap-3 lg-wrap">
                <b>{(FINDINGS.find((x) => x[0] === i.found) || [, i.found])[1]}</b>
                <span className="lg-text-muted lg-fs-md">{fmtDate(i.inspectedOn)}{i.officerName ? ` · ${i.officerName}` : ''}</span>
              </div>
              {i.detail && <div className="lg-fs-md lg-mt-1">{i.detail}</div>}
              {i.nextInspectionOn && <div className="lg-fs-md lg-text-muted lg-mt-1">Next look: {fmtDate(i.nextInspectionOn)}</div>}
              {i.found === 'could_not_inspect' && (
                <div className="lg-fs-md lg-text-muted lg-mt-1">
                  This left the order’s own state unchanged, because nothing was found. An inspection that could not
                  happen is not non-compliance.
                </div>
              )}
            </div>
          ))}
        </Block>
      )}

      {/* ---- THE WORK THE COUNCIL DID --------------------------------------- */}
      {(o.work || []).length > 0 && (
        <Block title="Work the council carried out">
          {(o.work || []).map((w: any) => (
            <div key={w.id} className="lg-orders-workspace__panel">
              <div className="lg-flex lg-justify-between lg-gap-3 lg-wrap">
                <b>{fmtMoney(w.cost)}</b>
                <span className="lg-text-muted lg-fs-md">{fmtDate(w.carriedOutOn)}{w.carriedOutBy ? ` · ${w.carriedOutBy}` : ''}</span>
              </div>
              <div className="lg-fs-md lg-mt-1">{w.description}</div>
              <div className="lg-fs-md lg-text-muted lg-mt-1">
                Entry: {(ENTRY_BASIS.find((b) => b[0] === w.entryBasis) || [, w.entryBasis])[1]}
                {w.entryBasis === 'court_order' ? ` · ${w.courtOrderReference}${w.courtOrderDate ? `, ${fmtDate(w.courtOrderDate)}` : ''}` : ''}
                {w.entryBasis === 'consent' ? ` · ${w.consentFromName}${w.consentGivenOn ? `, ${fmtDate(w.consentGivenOn)}` : ''}` : ''}
              </div>
              <div className="lg-fs-md lg-mt-2">
                {w.chargeNumber
                  ? <>Charged as <b>{w.chargeNumber}</b>, {fmtMoney(w.balance)} outstanding ({w.chargeStatus}).</>
                  : w.rateTxnId
                  ? <>On the rates, as a land charge on assessment <b>{w.rateAssessmentNumber}</b>.</>
                  : <>
                      <span className="lg-text-warning">Not charged to anybody yet. </span>
                      {canWork && <button className="lg-orders-workspace__link-btn" onClick={() => setAct(`charge:${w.id}`)}>Raise the charge</button>}
                      {canWork && <> or <button className="lg-orders-workspace__link-btn" onClick={() => setAct(`rates:${w.id}`)}>put it on the rates</button></>}
                    </>}
              </div>
            </div>
          ))}
          <div className="lg-fs-md lg-text-muted lg-mt-2">
            <b>iConciergeCRM does not get onto anybody’s land.</b> It does not go to court and does not obtain an order. What it
            records is the basis the council had, and it refuses to let the file say the premises were not residential
            when the property register says they were.
          </div>
        </Block>
      )}

      {/* ---- DOCUMENTS ------------------------------------------------------ */}
      <FileDocuments register="order" recordId={o.id} title="Documents on this order" />

      {/* ---- HISTORY -------------------------------------------------------- */}
      <Block title="History">
        {(o.events || []).length === 0 && <div className="lg-text-muted lg-fs-md">Nothing yet.</div>}
        {(o.events || []).map((e: any, i: number) => (
          <div key={i} className="lg-flex lg-gap-3 lg-fs-md lg-orders-workspace__order-drawer-box">
            <span className="lg-text-muted lg-shrink-0 lg-orders-workspace__width-130px">{fmtDateTime(e.at)}</span>
            <span className="lg-flex-1">{e.detail || e.kind}{e.officerName ? <span className="lg-text-muted"> · {e.officerName}</span> : null}</span>
          </div>
        ))}
      </Block>

      {o.appealWording && <div className="lg-mt-4 lg-orders-workspace__info-box">{o.appealWording}</div>}

      {act && <ActionForm order={o} act={act} onClose={() => setAct(null)} onDone={done} onError={() => undefined} />}
    </Drawer>
  );
}

// ===========================================================================
// ACTING ON A MATTER
// ===========================================================================
function ActionForm({ order, act, onClose, onDone, onError }: {
  order: any; act: string; onClose: () => void; onDone: (m: string) => void; onError: (m: string) => void;
}) {
  const [f, setF] = useState<any>({
    method: 'post', servedDate: today(), what: order.stage === 'given' ? 'order' : 'intention',
    channel: 'counter', found: 'complied', inspectedOn: today(),
    entryBasis: 'consent', carriedOutOn: today(), outcome: 'as_proposed',
    proposedTerms: order.proposedTerms || '', terms: order.terms || order.proposedTerms || '',
    servedOnName: order.recipientName, serviceAddress: order.recipientAddress,
    servedOnRole: order.recipientRole || '',
  });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const kind = act.split(':')[0];
  const arg = act.split(':')[1];

  const T: Record<string, string> = {
    intention: 'Serve the notice of intention', representation: 'Record a representation',
    consider: 'Record what was made of it', decide: 'Decide on the representations',
    give: 'Give the order', extend: 'Extend the period for compliance',
    withdraw: 'Withdraw the notice of intention', revoke: 'Revoke the order',
    service: 'Record how a document was served', inspect: 'Record an inspection',
    work: 'Record work the council carried out', charge: 'Raise the charge for the work', rates: 'Put the cost of the work on the rates',
    penalty: 'Record the penalty notice that followed', appeal: 'Record an appeal',
  };

  async function run() {
    setErr(null);
    try {
      if (kind === 'intention') {
        const r = await api.ordServeIntention(order.id, {
          proposedTerms: f.proposedTerms, proposedComplyBy: f.proposedComplyBy || undefined,
          representationDays: f.representationDays || undefined,
          servedOnName: f.servedOnName, servedOnRole: f.servedOnRole || undefined,
          serviceAddress: f.serviceAddress, servedDate: f.servedDate, method: f.method,
        });
        onDone(`Notice of intention served. Representations close on ${fmtDate(r.representationsCloseOn)}, and the order cannot be given before then.`);
      } else if (kind === 'representation') {
        const r = await api.ordAddRepresentation(order.id, { madeByName: f.madeByName, channel: f.channel, detail: f.detail });
        onDone(r.isLate
          ? 'Recorded, and marked as made after the period closed. Whether to consider it is the council’s decision, and it is on the record either way.'
          : 'Recorded. It has to be considered before the council decides.');
      } else if (kind === 'consider') {
        await api.ordConsiderRepresentation(arg, { note: f.note });
        onDone('Recorded as considered, with what was made of it.');
      } else if (kind === 'decide') {
        const r = await api.ordDecide(order.id, { outcome: f.outcome, modificationDetail: f.modificationDetail, reason: f.reason });
        onDone(r.stage === 'not_given'
          ? 'Recorded: no order is given. The matter stays in the register with the reason on it.'
          : 'Decision recorded. The order can now be given.');
      } else if (kind === 'give') {
        const r = await api.ordGive(order.id, {
          terms: f.terms, reasons: f.reasons,
          complyBy: f.complyBy || undefined, complyDays: f.complyDays || undefined,
          isEmergency: !!f.isEmergency, emergencyGrounds: f.emergencyGrounds,
        });
        onDone(`Order given, to be complied with by ${fmtDate(r.complyBy)}. Serve it and record the service: the period runs from service.`);
      } else if (kind === 'extend') {
        await api.ordExtend(order.id, { extendedTo: f.extendedTo, reason: f.reason });
        onDone('Period extended, with the reason on the record. Tell the recipient in writing.');
      } else if (kind === 'withdraw') {
        await api.ordWithdraw(order.id, { reason: f.reason }); onDone('Notice withdrawn, with the reason on the record.');
      } else if (kind === 'revoke') {
        await api.ordRevoke(order.id, { reason: f.reason }); onDone('Order revoked. Tell the recipient in writing and record the service of the revocation.');
      } else if (kind === 'service') {
        await api.ordRecordService(order.id, {
          what: f.what, servedOnName: f.servedOnName, servedOnKind: f.servedOnKind || 'person',
          servedOnRole: f.servedOnRole || undefined, serviceAddress: f.serviceAddress,
          servedDate: f.servedDate, servedTime: f.servedTime || undefined, method: f.method, notes: f.notes,
        });
        onDone('Service recorded.');
      } else if (kind === 'inspect') {
        const r = await api.ordAddInspection(order.id, {
          found: f.found, detail: f.detail, inspectedOn: f.inspectedOn,
          nextInspectionOn: f.nextInspectionOn || undefined,
        });
        onDone(r.compliance === 'unchanged'
          ? 'Recorded. The order’s own state is unchanged, because an inspection that could not happen found nothing.'
          : `Recorded. The order now reads as ${(COMPLIANCE_LABEL[r.compliance] || r.compliance).toLowerCase()}.`);
      } else if (kind === 'work') {
        await api.ordRecordWork(order.id, {
          description: f.description, cost: f.cost, carriedOutOn: f.carriedOutOn, carriedOutBy: f.carriedOutBy,
          entryBasis: f.entryBasis, courtOrderReference: f.courtOrderReference, courtOrderDate: f.courtOrderDate,
          consentFromName: f.consentFromName, consentGivenOn: f.consentGivenOn, notes: f.notes,
        });
        onDone('Work recorded. Raise the charge when the invoice is in, and it will be recovered through the ordinary ledger.');
      } else if (kind === 'charge') {
        const r = await api.ordChargeWork(arg, {});
        onDone(`${r.chargeNumber} raised for ${fmtMoney(r.amount)}. It is receipted, part-paid and chased like every other charge.`);
      } else if (kind === 'rates') {
        const r = await api.rgPost(`order-work/${arg}/rates`, f.assessmentId ? { assessmentId: f.assessmentId } : {});
        onDone(`${fmtMoney(r.amount)} put on rate assessment ${r.assessmentNumber} as a land charge. It is collected with the rates and gathers the same interest.`);
      } else if (kind === 'penalty') {
        const r = await api.ordLinkPenaltyNotice(order.id, { noticeNumber: f.noticeNumber });
        onDone(`${r.noticeNumber} recorded against this order. It is enforced from Penalty Notices, and nothing is transmitted from here.`);
      } else if (kind === 'appeal') {
        await api.ordAppeal(order.id, { lodgedAt: f.lodgedAt || undefined, outcome: f.outcome2 || undefined, detail: f.detail });
        onDone('Appeal recorded.');
      }
    } catch (e: any) { setErr(e?.message || String(e)); onError(''); }
  }

  const reasonBox = (label: string, help: string) => (
    <>
      <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('reason')}>{label}<RequiredMark /></label>
      <textarea {...form.require('reason', label, f.reason)} className="lg-input lg-orders-workspace__min-height-70px" value={f.reason || ''}
        onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">{help}</div>
    </>
  );

  const servicePicker = (
    <>
      <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('servedOnName')}>Served on<RequiredMark /></label>
      <input {...form.require('servedOnName', 'Served on', f.servedOnName)} className="lg-input" value={f.servedOnName || ''}
        onChange={(e) => setF((s: any) => ({ ...s, servedOnName: e.target.value }))} />
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-orders-workspace__width-170px"><label className="lg-block lg-orders-workspace__lbl">In what capacity</label>
          <select className="lg-input" value={f.servedOnRole || ''} onChange={(e) => setF((s: any) => ({ ...s, servedOnRole: e.target.value }))}>
            <option value="">Not stated</option>
            {ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-orders-workspace__width-200px"><label className="lg-block lg-orders-workspace__lbl">How</label>
          <select className="lg-input" value={f.method} onChange={(e) => setF((s: any) => ({ ...s, method: e.target.value }))}>
            {METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-orders-workspace__width-160px"><label className="lg-block lg-orders-workspace__lbl">When</label>
          <DateInput type="date" className="lg-input" value={f.servedDate || ''}
            onChange={(e) => setF((s: any) => ({ ...s, servedDate: e.target.value }))} /></div>
      </div>
      <label className="lg-block lg-orders-workspace__lbl">Where it was served</label>
      <input className="lg-input" value={f.serviceAddress || ''}
        onChange={(e) => setF((s: any) => ({ ...s, serviceAddress: e.target.value }))} />
    </>
  );

  return (
    <Drawer title={T[kind] || 'Act on the order'} subtitle={order.orderNumber} width={600} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(run)} className="lg-btn">{kind === 'give' ? 'Give the order' : 'Save'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}

      {kind === 'intention' && <>
        <div className="lg-orders-workspace__info-box">
          The notice has to say what the council proposes to do, how long the person would have to comply, and that they
          may make representations. A notice that does not say what is coming is one they cannot answer.
        </div>
        <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('proposedTerms')}>Terms the council proposes<RequiredMark /></label>
        <textarea {...form.require('proposedTerms', 'Terms the council proposes', f.proposedTerms)} className="lg-input lg-orders-workspace__min-height-80px"
          value={f.proposedTerms || ''} onChange={(e) => setF((s: any) => ({ ...s, proposedTerms: e.target.value }))} />
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-orders-workspace__width-180px"><label className="lg-block lg-orders-workspace__lbl">Days to make representations</label>
            <input type="number" min={1} className="lg-input" value={f.representationDays || ''} placeholder="the council’s default"
              onChange={(e) => setF((s: any) => ({ ...s, representationDays: e.target.value }))} /></div>
          <div className="lg-orders-workspace__width-190px"><label className="lg-block lg-orders-workspace__lbl">Proposed date for compliance</label>
            <DateInput type="date" className="lg-input" value={f.proposedComplyBy || ''}
              onChange={(e) => setF((s: any) => ({ ...s, proposedComplyBy: e.target.value }))} /></div>
        </div>
        <div className="lg-fs-md lg-text-muted">
          A period shorter than the council’s own floor is refused: a period nobody could answer in is the ground the
          order is set aside on.
        </div>
        <Block title="Service of the notice">{servicePicker}</Block>
      </>}

      {kind === 'representation' && <>
        <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('madeByName')}>Who made it<RequiredMark /></label>
        <input {...form.require('madeByName', 'Who made it', f.madeByName)} className="lg-input" value={f.madeByName || ''}
          onChange={(e) => setF((s: any) => ({ ...s, madeByName: e.target.value }))} />
        <label className="lg-block lg-orders-workspace__lbl">How it came in</label>
        <select className="lg-input" value={f.channel} onChange={(e) => setF((s: any) => ({ ...s, channel: e.target.value }))}>
          {CHANNELS.filter(([k]) => k !== 'portal').map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('detail')}>What they said<RequiredMark /></label>
        <textarea {...form.require('detail', 'What they said', f.detail)} className="lg-input lg-orders-workspace__min-height-100px" value={f.detail || ''}
          onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
          In their words as far as possible. "The council did not consider my representations" is the ground an order is
          set aside on, and this is the council’s answer to it.
        </div>
      </>}

      {kind === 'consider' && <>
        <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('note')}>What was made of it<RequiredMark /></label>
        <textarea {...form.require('note', 'What was made of it', f.note)} className="lg-input lg-orders-workspace__min-height-100px" value={f.note || ''}
          onChange={(e) => setF((s: any) => ({ ...s, note: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
          "Considered" with nothing beside it cannot answer the one question an appeal asks, which is what the council
          did with what the person said.
        </div>
      </>}

      {kind === 'decide' && <>
        <div className="lg-orders-workspace__info-box">
          Having considered the representations the council may give the order as proposed, give it in modified terms, or
          not give it at all. All three are recorded here, including the third.
        </div>
        <label className="lg-block lg-orders-workspace__lbl">The decision</label>
        <select className="lg-input" value={f.outcome} onChange={(e) => setF((s: any) => ({ ...s, outcome: e.target.value }))}>
          <option value="as_proposed">Give the order in the terms proposed</option>
          <option value="modified">Give the order in modified terms</option>
          <option value="not_given">Do not give an order</option>
        </select>
        {f.outcome === 'modified' && <>
          <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('modificationDetail')}>What changed<RequiredMark /></label>
          <textarea {...form.require('modificationDetail', 'What changed', f.modificationDetail)} className="lg-input lg-orders-workspace__min-height-80px"
            value={f.modificationDetail || ''} onChange={(e) => setF((s: any) => ({ ...s, modificationDetail: e.target.value }))} />
          <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
            The recipient was shown the terms the council proposed and is entitled to know the order they are getting is
            not that one.
          </div>
        </>}
        {f.outcome === 'not_given' && reasonBox('Why no order is being given',
          'It is the council’s answer to whoever reported the matter, and to the recipient, and it stays in the register.')}
      </>}

      {kind === 'give' && <>
        <div className="lg-orders-workspace__warn-box">
          This is the statutory decision. Once it is given the order compels the recipient, a period starts running, and
          an appeal lies to the Land and Environment Court.
        </div>
        <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('terms')}>Terms of the order<RequiredMark /></label>
        <textarea {...form.require('terms', 'Terms of the order', f.terms)} className="lg-input lg-orders-workspace__min-height-90px" value={f.terms || ''}
          onChange={(e) => setF((s: any) => ({ ...s, terms: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
          The operative words: what the recipient must do or stop doing. Without them the document is a letterhead and a
          date.
        </div>
        <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('reasons')}>Reasons for giving it<RequiredMark /></label>
        <textarea {...form.require('reasons', 'Reasons for giving it', f.reasons)} className="lg-input lg-orders-workspace__min-height-110px" value={f.reasons || ''}
          onChange={(e) => setF((s: any) => ({ ...s, reasons: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
          <b>Say why the council decided to give this order, not only what made it available.</b> The Land and
          Environment Court has held an order lacking sufficient reasons to be unlawful, and reasons that merely recite
          the circumstances enlivening the power are at the edge of sufficient. If representations were made, say what
          was done about them here too.
        </div>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-orders-workspace__width-190px"><label className="lg-block lg-orders-workspace__lbl">Date for compliance</label>
            <DateInput type="date" className="lg-input" value={f.complyBy || ''}
              onChange={(e) => setF((s: any) => ({ ...s, complyBy: e.target.value }))} /></div>
          <div className="lg-orders-workspace__width-170px"><label className="lg-block lg-orders-workspace__lbl">…or days from today</label>
            <input type="number" min={1} className="lg-input" value={f.complyDays || ''} placeholder="the council’s default"
              onChange={(e) => setF((s: any) => ({ ...s, complyDays: e.target.value }))} /></div>
        </div>
        {!order.intentionServedAt && order.noticeRequired && (
          <>
            <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-3">
              <input type="checkbox" checked={!!f.isEmergency} onChange={(e) => setF((s: any) => ({ ...s, isEmergency: e.target.checked }))} />
              This is an emergency, so no notice of intention was served
            </label>
            {f.isEmergency && <>
              <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('emergencyGrounds')}>Emergency grounds<RequiredMark /></label>
              <textarea {...form.require('emergencyGrounds', 'Emergency grounds', f.emergencyGrounds)} className="lg-input lg-orders-workspace__min-height-80px"
                value={f.emergencyGrounds || ''} onChange={(e) => setF((s: any) => ({ ...s, emergencyGrounds: e.target.value }))} />
              <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
                These are the whole of the council’s answer to why the recipient was never told the order was coming, so
                they are kept in the words they are written in.
              </div>
            </>}
          </>
        )}
      </>}

      {kind === 'extend' && <>
        <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('extendedTo')}>New date for compliance<RequiredMark /></label>
        <DateInput {...form.require('extendedTo', 'New date for compliance', f.extendedTo)} type="date" className="lg-input"
          value={f.extendedTo || ''} onChange={(e) => setF((s: any) => ({ ...s, extendedTo: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
          A period is extended and never shortened. The original date stays on the record so the council can show what
          it first required.
        </div>
        {reasonBox('Why it is being extended', 'A decision, and the council is asked about it.')}
      </>}

      {kind === 'withdraw' && reasonBox('Why the notice is being withdrawn',
        'The matter stays in the register as withdrawn and no order is given. The council has to be able to say that it proposed one and then did not proceed.')}

      {kind === 'revoke' && <>
        <div className="lg-orders-workspace__warn-box">
          An order that has been given is <b>revoked</b>, which is not the same act as withdrawing a notice of intention.
          Tell the recipient in writing and record the service of the revocation.
        </div>
        {reasonBox('Why it is being revoked',
          'An order that stops existing with nothing said is what the next person given one asks about, and the pattern is what an auditor looks at first.')}
      </>}

      {kind === 'service' && <>
        <label className="lg-block lg-orders-workspace__lbl">Which document</label>
        <select className="lg-input" value={f.what} onChange={(e) => setF((s: any) => ({ ...s, what: e.target.value }))}>
          {DOCUMENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <div className="lg-fs-md lg-text-muted lg-mb-1 lg-orders-workspace__margin-top-neg-4px">
          One matter produces several documents to serve, and the owner and the occupier of one lot are two parties. Each
          service is its own record.
        </div>
        {servicePicker}
        <label className="lg-block lg-orders-workspace__lbl">Note</label>
        <input className="lg-input" value={f.notes || ''} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
      </>}

      {kind === 'inspect' && <>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-orders-workspace__width-210px"><label className="lg-block lg-orders-workspace__lbl">What was found</label>
            <select className="lg-input" value={f.found} onChange={(e) => setF((s: any) => ({ ...s, found: e.target.value }))}>
              {FINDINGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select></div>
          <div className="lg-orders-workspace__width-160px"><label className="lg-block lg-orders-workspace__lbl">When</label>
            <DateInput type="date" className="lg-input" value={f.inspectedOn || ''}
              onChange={(e) => setF((s: any) => ({ ...s, inspectedOn: e.target.value }))} /></div>
          <div className="lg-orders-workspace__width-160px"><label className="lg-block lg-orders-workspace__lbl">Next look</label>
            <DateInput type="date" className="lg-input" value={f.nextInspectionOn || ''}
              onChange={(e) => setF((s: any) => ({ ...s, nextInspectionOn: e.target.value }))} /></div>
        </div>
        {f.found === 'could_not_inspect' && (
          <div className="lg-orders-workspace__info-box">
            This will leave the order’s own state unchanged, because nothing was found. An officer who could not get to
            the back yard has not found non-compliance, and recording it as such is how a council comes to prosecute on
            an inspection that never happened.
          </div>
        )}
        {f.found !== 'complied' && <>
          <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('detail')}>What was found<RequiredMark /></label>
          <textarea {...form.require('detail', 'What was found', f.detail)} className="lg-input lg-orders-workspace__min-height-90px" value={f.detail || ''}
            onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
          <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
            This is the evidence the next step rests on, and "not complied" on its own cannot be relied on months later.
          </div>
        </>}
        {f.found === 'complied' && <>
          <label className="lg-block lg-orders-workspace__lbl">Note</label>
          <textarea className="lg-input lg-orders-workspace__min-height-60px" value={f.detail || ''}
            onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
        </>}
      </>}

      {kind === 'work' && <>
        <div className="lg-orders-workspace__warn-box">
          <b>iConciergeCRM does not get onto anybody’s land.</b> It does not go to court and does not obtain an order. Section
          200 of the Local Government Act prevents a council entering residential premises, so record the basis the
          council actually had.
        </div>
        <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('description')}>What was done<RequiredMark /></label>
        <textarea {...form.require('description', 'What was done', f.description)} className="lg-input lg-orders-workspace__min-height-80px"
          value={f.description || ''} onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} />
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-orders-workspace__width-150px"><label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('cost')}>What it cost<RequiredMark /></label>
            <input {...form.require('cost', 'What it cost', f.cost)} type="number" step="0.01" min={0} className="lg-input"
              value={f.cost ?? ''} onChange={(e) => setF((s: any) => ({ ...s, cost: e.target.value }))} /></div>
          <div className="lg-orders-workspace__width-160px"><label className="lg-block lg-orders-workspace__lbl">When</label>
            <DateInput type="date" className="lg-input" value={f.carriedOutOn || ''}
              onChange={(e) => setF((s: any) => ({ ...s, carriedOutOn: e.target.value }))} /></div>
          <div className="lg-orders-workspace__width-200px"><label className="lg-block lg-orders-workspace__lbl">Who did it</label>
            <input className="lg-input" value={f.carriedOutBy || ''} placeholder="A contractor, or the council’s own crew"
              onChange={(e) => setF((s: any) => ({ ...s, carriedOutBy: e.target.value }))} /></div>
        </div>
        <label className="lg-block lg-orders-workspace__lbl">How the council got onto the land</label>
        <select className="lg-input" value={f.entryBasis} onChange={(e) => setF((s: any) => ({ ...s, entryBasis: e.target.value }))}>
          {ENTRY_BASIS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {f.entryBasis === 'court_order' && <>
          <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('courtOrderReference')}>Court order reference<RequiredMark /></label>
          <input {...form.require('courtOrderReference', 'Court order reference', f.courtOrderReference)} className="lg-input"
            value={f.courtOrderReference || ''} onChange={(e) => setF((s: any) => ({ ...s, courtOrderReference: e.target.value }))} />
          <label className="lg-block lg-orders-workspace__lbl">Date of the order</label>
          <DateInput type="date" className="lg-input" value={f.courtOrderDate || ''}
            onChange={(e) => setF((s: any) => ({ ...s, courtOrderDate: e.target.value }))} />
        </>}
        {f.entryBasis === 'consent' && <>
          <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('consentFromName')}>Who consented<RequiredMark /></label>
          <input {...form.require('consentFromName', 'Who consented', f.consentFromName)} className="lg-input"
            value={f.consentFromName || ''} onChange={(e) => setF((s: any) => ({ ...s, consentFromName: e.target.value }))} />
          <label className="lg-block lg-orders-workspace__lbl">When they consented</label>
          <DateInput type="date" className="lg-input" value={f.consentGivenOn || ''}
            onChange={(e) => setF((s: any) => ({ ...s, consentGivenOn: e.target.value }))} />
        </>}
        {f.entryBasis === 'not_residential' && (
          <div className="lg-fs-md lg-text-muted lg-mt-2">
            This will be refused if the property register classifies the land as residential. If the classification is
            wrong, correct it on the property record rather than around it.
          </div>
        )}
        <label className="lg-block lg-orders-workspace__lbl">Note</label>
        <input className="lg-input" value={f.notes || ''} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
      </>}

      {kind === 'charge' && (
        <div className="lg-orders-workspace__info-box">
          The charge is raised at what the work actually cost, against the person the order was given to, in the ordinary
          ledger: it is receipted at the counter, payable by card in the resident app, and chased by the debtors run like
          every other charge. It is recovered from the person the order was given to, so they have to be linked to a
          record on the customer register.
        </div>
      )}

      {kind === 'rates' && (
        <div className="lg-orders-workspace__info-box">
          The cost goes on the rate assessment of the property the order is about, as a land charge (Works carried out
          by the council under an order). It is collected with the rates and follows the land, which is how a council
          recovers it when the person cannot be found or will not pay. It is one or the other: work put on the rates
          cannot also be charged to the person.
        </div>
      )}

      {kind === 'penalty' && <>
        <div className="lg-orders-workspace__info-box">
          The notice is <b>issued in Penalty Notices</b>, where the offence catalogue and the amount for the financial
          year of the offence live, and recorded here by its number. Nothing in iConciergeCRM transmits anything to Revenue NSW.
        </div>
        <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('noticeNumber')}>Penalty notice number<RequiredMark /></label>
        <input {...form.require('noticeNumber', 'Penalty notice number', f.noticeNumber)} className="lg-input"
          value={f.noticeNumber || ''} placeholder="PN0000123"
          onChange={(e) => setF((s: any) => ({ ...s, noticeNumber: e.target.value }))} />
      </>}

      {kind === 'appeal' && <>
        <div className="lg-orders-workspace__info-box">
          An appeal against an order is heard in Class 1 of the Land and Environment Court’s jurisdiction. Nothing about
          it happens in this product: what is recorded is that the order is under appeal and what the Court did with it.
        </div>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-orders-workspace__width-170px"><label className="lg-block lg-orders-workspace__lbl">Lodged</label>
            <DateInput type="date" className="lg-input" value={f.lodgedAt || ''}
              onChange={(e) => setF((s: any) => ({ ...s, lodgedAt: e.target.value }))} /></div>
          <div className="lg-orders-workspace__width-190px"><label className="lg-block lg-orders-workspace__lbl">Outcome</label>
            <select className="lg-input" value={f.outcome2 || ''} onChange={(e) => setF((s: any) => ({ ...s, outcome2: e.target.value }))}>
              <option value="">No outcome yet</option>
              <option value="upheld">Upheld</option>
              <option value="set_aside">Set aside</option>
              <option value="varied">Varied</option>
              <option value="withdrawn">Withdrawn</option>
            </select></div>
        </div>
        {f.outcome2 === 'set_aside' && (
          <div className="lg-orders-workspace__warn-box">
            An order set aside stops being an order. The row stays in the register at its new stage, because the council
            has to be able to show that it gave one and that the Court set it aside.
          </div>
        )}
        <label className="lg-block lg-orders-workspace__lbl">Detail</label>
        <textarea className="lg-input lg-orders-workspace__min-height-70px" value={f.detail || ''}
          onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
      </>}
    </Drawer>
  );
}

// ===========================================================================
// NEEDS ATTENTION
// ===========================================================================
function WorklistTab({ onOpen, canWork }: { onOpen: (id: string) => void; canWork: boolean }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => { api.ordWorklist().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, [key]);
  if (err) return <div className="lg-err" role="alert">The worklist could not be loaded. {err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;

  const Group = ({ title, sub, rows, render }: { title: string; sub: string; rows: any[]; render: (r: any) => any }) => (
    <DashCard title={`${title} (${rows.length})`} sub={sub}>
      {rows.length === 0 && <div className="lg-text-muted lg-fs-md">Nothing here, which is the state to be in.</div>}
      {rows.map((r, i) => (
        <div key={r.representationId || r.workId || `${r.id}-${i}`} className="lg-pointer lg-flex lg-orders-workspace__row" onClick={() => onOpen(r.id)}>
          {render(r)}
        </div>
      ))}
    </DashCard>
  );

  return (
    <div>
      {flashRegion}
      <Lead>
        Every matter on this screen will go wrong quietly if nobody looks at it. The last group is the one councils
        actually lose money on: work the council paid a contractor for and then billed nobody for.
      </Lead>
      <Group title="Representations to consider" rows={d.unconsidered}
        sub="the decision on the order is refused until each one has been considered"
        render={(r) => <>
          <b className="lg-text-brand lg-orders-workspace__width-110px">{r.orderNumber}</b>
          <span className="lg-flex-1">{r.madeByName}{r.isLate ? ' · after the period closed' : ''}</span>
          <span className="lg-text-muted lg-fs-md">{fmtDate(r.madeAt)}</span>
        </>} />
      <Group title="Periods closed, no decision recorded" rows={d.periodClosed}
        sub="the recipient has had their say and is waiting to hear"
        render={(r) => <>
          <b className="lg-text-brand lg-orders-workspace__width-110px">{r.orderNumber}</b>
          <span className="lg-flex-1">{r.recipientName} · {r.locationText || '—'}</span>
          <span className="lg-text-muted lg-fs-md">closed {fmtDate(r.closedOn)}</span>
        </>} />
      <Group title="Past the date for compliance" rows={d.overdue}
        sub="inspect, extend, or carry out the work"
        render={(r) => <>
          <b className="lg-text-brand lg-orders-workspace__width-110px">{r.orderNumber}</b>
          <span className="lg-flex-1">{r.recipientName} · {r.locationText || '—'}</span>
          <span className="lg-text-danger lg-fs-md">{r.daysOverdue} day{Number(r.daysOverdue) === 1 ? '' : 's'} over</span>
        </>} />
      <Group title="Due for compliance soon" rows={d.dueSoon}
        sub={`within the council’s own ${d.leadDays}-day lead`}
        render={(r) => <>
          <b className="lg-text-brand lg-orders-workspace__width-110px">{r.orderNumber}</b>
          <span className="lg-flex-1">{r.recipientName} · {r.locationText || '—'}</span>
          <span className="lg-text-muted lg-fs-md">{fmtDate(r.complyBy)}</span>
        </>} />
      <Group title="Inspections booked" rows={d.inspectionsDue}
        sub="somebody said they would go back"
        render={(r) => <>
          <b className="lg-text-brand lg-orders-workspace__width-110px">{r.orderNumber}</b>
          <span className="lg-flex-1">{r.recipientName}</span>
          <span className="lg-text-muted lg-fs-md">{fmtDate(r.nextInspectionOn)}</span>
        </>} />
      <DashCard title={`Work carried out and never charged (${d.unbilled.length})`}
        sub="the council has paid for this and billed nobody">
        {d.unbilled.length === 0 && <div className="lg-text-muted lg-fs-md">Nothing here, which is the state to be in.</div>}
        {d.unbilled.map((w: any) => (
          <div key={w.workId} className="lg-flex lg-orders-workspace__row">
            <b className="lg-text-brand lg-pointer lg-orders-workspace__width-110px" onClick={() => onOpen(w.id)}>{w.orderNumber}</b>
            <span className="lg-flex-1">{w.description}</span>
            <span className="lg-fw-700">{fmtMoney(w.cost)}</span>
            {canWork && (
              <button className="lg-orders-workspace__link-btn" onClick={async () => {
                try {
                  const r = await api.ordChargeWork(w.workId, {});
                  setFlash(`${r.chargeNumber} raised for ${fmtMoney(r.amount)}.`); setKey((k) => k + 1);
                } catch (e: any) { setErr(e?.message || String(e)); }
              }}>Raise the charge</button>
            )}
          </div>
        ))}
      </DashCard>
    </div>
  );
}

// ===========================================================================
// THE CATALOGUE
// ===========================================================================
function Types({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [editing, setEditing] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const confirm = useConfirm();
  useEffect(() => { api.ordTypes({ active: 'all' }).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }); }, [key]);
  const reload = (m?: string) => { setKey((k) => k + 1); if (m) setFlash(m); };

  const cols: GridCol[] = [
    { key: 'name', label: 'Kind of order', render: (r) => <>{r.name}{r.isActive ? '' : <span className="lg-ml-2 lg-orders-workspace__badge">switched off</span>}</> },
    { key: 'act', label: 'Act', width: 240, render: (r) => actLabel(r.act), value: (r) => r.act },
    { key: 'provision', label: 'Provision', width: 150, render: (r) => r.provision || <span className="lg-text-warning">not entered</span> },
    {
      key: 'noticeRequired', label: 'Notice of intention', width: 150,
      render: (r) => (r.noticeRequired ? 'Required' : <span title={r.noticeExemption || ''}>Exempt</span>),
      value: (r) => (r.noticeRequired ? 'Required' : 'Exempt'),
    },
    {
      key: 'confirmedAt', label: 'Confirmed', width: 190,
      render: (r) => (r.confirmedAt
        ? <span className="lg-text-success">{fmtDate(r.confirmedAt)} · {r.confirmedByName}</span>
        : <span className="lg-text-warning lg-fw-600">Not confirmed</span>),
      value: (r) => (r.confirmedAt ? 'Confirmed' : 'Not confirmed'),
    },
    { key: 'orderCount', label: 'Orders', align: 'right', width: 80, render: (r) => r.orderCount, value: (r) => Number(r.orderCount) },
  ];

  const actions: GridAction[] = [
    { label: 'Edit', onClick: (r) => setEditing(r), hide: () => !canConfig },
    {
      label: 'Confirm',
      onClick: async (r) => {
        const ok = await confirm.ask({
          title: `Confirm "${r.name}" against the Act?`,
          consequence: `You are recording that ${actLabel(r.act)} ${r.provision} is the provision this council gives this kind of order under, as the Act stands today. It is printed on every order given under this type, your name is kept against the confirmation, and orders can be given from the moment you confirm it.`,
          confirmLabel: 'I have checked it',
        });
        if (!ok) return;
        try { const res = await api.ordConfirmType(r.id); reload(`"${r.name}" confirmed by ${res.confirmedBy}. Orders can now be given under ${res.provision}.`); }
        catch (e: any) { setErr(e?.message || String(e)); }
      },
      hide: (r) => !canConfig || !!r.confirmedAt,
    },
  ];

  const unconfirmed = rows.filter((r) => r.isActive && !r.confirmedAt).length;
  const noProvision = rows.filter((r) => r.isActive && !r.provision).length;

  return (
    <div>
      {flashRegion}
      {confirm.node}
      <Lead>
        Every order names the provision it is given under, on its face, and an order naming the wrong provision can be
        set aside with the council paying the costs of the appeal. So this catalogue ships <b>unconfirmed</b>, and mostly
        without provisions: they are renumbered by amending Acts, and the only person who can say what the Act now says
        is somebody here reading it. <b>An order cannot be given from a type nobody has confirmed</b>, and a type cannot
        be confirmed without a provision on it. It is one tick each and it is done once.
      </Lead>
      {(unconfirmed > 0 || noProvision > 0) && (
        <div className="lg-mb-3 lg-orders-workspace__warn-box">
          {unconfirmed} of {rows.filter((r) => r.isActive).length} types {unconfirmed === 1 ? 'has' : 'have'} not been
          confirmed, so no order can be given under {unconfirmed === 1 ? 'it' : 'them'}.
          {noProvision > 0 && <> {noProvision} {noProvision === 1 ? 'has' : 'have'} no provision entered yet, which has to be done first.</>}
        </div>
      )}
      <DataGrid gridId="ord:types" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canConfig ? 'New order type' : undefined} onCreate={canConfig ? () => setEditing({}) : undefined}
        onRowClick={canConfig ? (r) => setEditing(r) : undefined}
        empty={emptyState('No order types in the catalogue.',
          'An order type carries the Act and the provision a council gives that kind of order under, and whether a notice of intention is required for it. Nothing can be given until at least one has been entered and confirmed.')} />
      {editing && <TypeEditor row={editing} onClose={() => setEditing(null)}
        onSaved={(m) => { setEditing(null); reload(m); }} />}
    </div>
  );
}

function TypeEditor({ row, onClose, onSaved }: { row: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({
    act: 'lg_act', noticeRequired: true, isActive: true, ...row,
  });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const provisionChanged = !!row.id && !!row.confirmedAt && (f.provision || '') !== (row.provision || '');

  async function save() {
    setErr(null);
    try {
      const r = await api.ordSaveType({
        id: row.id || undefined, code: f.code, name: f.name, act: f.act, provision: f.provision,
        requiresWhat: f.requiresWhat, circumstances: f.circumstances,
        noticeRequired: !!f.noticeRequired, noticeExemption: f.noticeExemption,
        defaultRepresentationDays: f.defaultRepresentationDays || undefined,
        defaultComplyDays: f.defaultComplyDays || undefined,
        delegatedTo: f.delegatedTo, guidance: f.guidance, isActive: !!f.isActive,
      });
      onSaved(r.note || 'Saved.');
    } catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Drawer title={row.id ? f.name : 'New order type'} subtitle={row.id ? 'Order type' : undefined} width={620} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      {provisionChanged && (
        <div className="lg-orders-workspace__warn-box">
          You have changed the provision on a type that was confirmed. <b>Saving will clear the confirmation</b>, because
          what was confirmed was the old citation. Check the new one against the Act and confirm it again before giving
          an order under this type.
        </div>
      )}
      <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''}
        onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} />
      <label className="lg-block lg-orders-workspace__lbl">Act the power comes from</label>
      <select className="lg-input" value={f.act} onChange={(e) => setF((s: any) => ({ ...s, act: e.target.value }))}>
        {ACTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <label className="lg-block lg-orders-workspace__lbl">Provision, as it is written on the order</label>
      <input className="lg-input" value={f.provision || ''} placeholder="s124 order 21, Sch 5 Part 1 cl 2, s661…"
        onChange={(e) => setF((s: any) => ({ ...s, provision: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
        In the council’s own words, from the Act as in force. The shape of a citation differs by Act, and this product
        does not tell a council how to cite its own power.
      </div>
      <label className="lg-block lg-orders-workspace__lbl">What this kind of order requires</label>
      <textarea className="lg-input lg-orders-workspace__min-height-70px" value={f.requiresWhat || ''}
        onChange={(e) => setF((s: any) => ({ ...s, requiresWhat: e.target.value }))} />
      <label className="lg-block lg-orders-workspace__lbl">Circumstances in which it may be given</label>
      <textarea className="lg-input lg-orders-workspace__min-height-70px" value={f.circumstances || ''}
        onChange={(e) => setF((s: any) => ({ ...s, circumstances: e.target.value }))} />
      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-3">
        <input type="checkbox" checked={!!f.noticeRequired} onChange={(e) => setF((s: any) => ({ ...s, noticeRequired: e.target.checked }))} />
        A notice of intention is required before an order of this kind
      </label>
      {!f.noticeRequired && <>
        <label className="lg-block lg-orders-workspace__lbl" htmlFor={form.id('noticeExemption')}>Exempt under what<RequiredMark /></label>
        <textarea {...form.require('noticeExemption', 'Exempt under what', f.noticeExemption)} className="lg-input lg-orders-workspace__min-height-60px"
          value={f.noticeExemption || ''} onChange={(e) => setF((s: any) => ({ ...s, noticeExemption: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
          An exemption nobody can name is an exemption nobody can defend if the order is challenged. The safe answer is
          to leave the notice required: the cost of serving one that was not needed is a fortnight, and the cost of
          skipping one that was is the order.
        </div>
      </>}
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-orders-workspace__width-200px"><label className="lg-block lg-orders-workspace__lbl">Default days to make representations</label>
          <input type="number" min={1} className="lg-input" value={f.defaultRepresentationDays || ''}
            onChange={(e) => setF((s: any) => ({ ...s, defaultRepresentationDays: e.target.value }))} /></div>
        <div className="lg-orders-workspace__width-200px"><label className="lg-block lg-orders-workspace__lbl">Default days to comply</label>
          <input type="number" min={1} className="lg-input" value={f.defaultComplyDays || ''}
            onChange={(e) => setF((s: any) => ({ ...s, defaultComplyDays: e.target.value }))} /></div>
      </div>
      <label className="lg-block lg-orders-workspace__lbl">Delegated to</label>
      <input className="lg-input" value={f.delegatedTo || ''} placeholder="The position the instrument of delegation names"
        onChange={(e) => setF((s: any) => ({ ...s, delegatedTo: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-orders-workspace__margin-top-neg-4px">
        For the council’s own delegation register. It does not gate anything: the permission does that.
      </div>
      <label className="lg-block lg-orders-workspace__lbl">Guidance for the officer</label>
      <textarea className="lg-input lg-orders-workspace__min-height-80px" value={f.guidance || ''}
        onChange={(e) => setF((s: any) => ({ ...s, guidance: e.target.value }))} />
      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-3">
        <input type="checkbox" checked={!!f.isActive} onChange={(e) => setF((s: any) => ({ ...s, isActive: e.target.checked }))} />
        In use
      </label>
    </Drawer>
  );
}

// ===========================================================================
// SETTINGS
// ===========================================================================
function Settings({ canConfig }: { canConfig: boolean }) {
  const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const form = useDialogForm();
  useEffect(() => { api.ordSettings().then(setF).catch((e: any) => setErr(e?.message || String(e))); }, []);
  if (err && !f) return <div className="lg-err" role="alert">The order settings could not be loaded. {err}</div>;
  if (!f) return <div className="lg-text-muted">Loading…</div>;

  async function save() {
    setErr(null);
    try { const r = await api.ordSaveSettings(f); setF(r); setFlash('Saved.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <div className="lg-orders-workspace__max-width-640px">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        The periods here are the council’s own. The <b>floor</b> is the one that is enforced: a notice giving somebody
        less time than the council’s own shortest period is refused, because a period nobody could answer in is the
        ground an order is set aside on.
      </Lead>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-orders-workspace__width-200px"><label className="lg-block lg-orders-workspace__lbl">Default days for representations</label>
          <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.defaultRepresentationDays ?? ''}
            onChange={(e) => setF((s: any) => ({ ...s, defaultRepresentationDays: e.target.value }))} /></div>
        <div className="lg-orders-workspace__width-200px"><label className="lg-block lg-orders-workspace__lbl">Shortest period the council will give</label>
          <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.representationFloorDays ?? ''}
            onChange={(e) => setF((s: any) => ({ ...s, representationFloorDays: e.target.value }))} /></div>
        <div className="lg-orders-workspace__width-200px"><label className="lg-block lg-orders-workspace__lbl">Default days to comply</label>
          <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.defaultComplyDays ?? ''}
            onChange={(e) => setF((s: any) => ({ ...s, defaultComplyDays: e.target.value }))} /></div>
        <div className="lg-orders-workspace__width-200px"><label className="lg-block lg-orders-workspace__lbl">Days of warning on the worklist</label>
          <input type="number" min={0} className="lg-input" disabled={!canConfig} value={f.followupLeadDays ?? ''}
            onChange={(e) => setF((s: any) => ({ ...s, followupLeadDays: e.target.value }))} /></div>
      </div>

      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-4">
        <input type="checkbox" disabled={!canConfig} checked={f.portalRepresentations !== false}
          onChange={(e) => setF((s: any) => ({ ...s, portalRepresentations: e.target.checked }))} />
        Let a recipient make representations in the resident app
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        On by default. A person given a fortnight to respond should not have to spend part of it finding the right
        mailbox, and what they write lands in the register as a representation the council has to consider.
      </div>

      <div className="lg-mt-4 lg-orders-workspace__info-box">
        <b>The appeal period is not ours to decide.</b> An appeal against an order is heard in Class 1 of the Land and
        Environment Court’s jurisdiction and the time to lodge one is in the Act. This field ships empty on purpose: an
        order printed with a period this product invented would be worse than one that says nothing. Enter the figure
        your council states on its own orders.
      </div>
      <div className="lg-orders-workspace__width-200px"><label className="lg-block lg-orders-workspace__lbl">Appeal period stated on an order (days)</label>
        <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.appealWindowDays ?? ''}
          placeholder="from the Act" onChange={(e) => setF((s: any) => ({ ...s, appealWindowDays: e.target.value }))} /></div>
      <label className="lg-block lg-orders-workspace__lbl">Wording printed about appealing</label>
      <textarea className="lg-input lg-orders-workspace__min-height-80px" disabled={!canConfig} value={f.appealWording || ''}
        onChange={(e) => setF((s: any) => ({ ...s, appealWording: e.target.value }))} />
      <label className="lg-block lg-orders-workspace__lbl">Wording printed about the council carrying out the work</label>
      <textarea className="lg-input lg-orders-workspace__min-height-80px" disabled={!canConfig} value={f.recoveryWording || ''}
        onChange={(e) => setF((s: any) => ({ ...s, recoveryWording: e.target.value }))} />

      {canConfig && <div className="lg-mt-4">{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save settings</button></div>}
    </div>
  );
}

// ===========================================================================
function Stat({ label, v, color }: { label: string; v: any; color?: string }) {
  return <div><div className="lg-fs-xl lg-fw-800 lg-orders-workspace__div-i6" style={cssVars({ '--lg-orders-workspace-i6-color': cssPx(color || PURPLE) })}>{v}</div><div className="lg-fs-sm lg-text-muted">{label}</div></div>;
}
function Field({ label, children }: { label: string; children: any }) {
  return (
    <div className="lg-flex lg-gap-3 lg-fs-md lg-orders-workspace__field-box">
      <span className="lg-text-muted lg-shrink-0 lg-orders-workspace__width-170px">{label}</span>
      <span className="lg-flex-1 lg-orders-workspace__span-i1">{children}</span>
    </div>
  );
}
function Block({ title, children }: { title: string; children: any }) {
  return <div className="lg-mt-4">
    <div className="lg-fw-700 lg-text-brand lg-orders-workspace__margin-sp-2-0-sp-1">{title}</div>
    {children}
  </div>;
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as OrdersDashboard };

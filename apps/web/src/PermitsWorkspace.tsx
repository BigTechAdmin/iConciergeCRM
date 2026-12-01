import { useEffect, useId, useState } from 'react';
import { Drawer } from './Drawer';
import { FloatList } from './FloatList';
import { api } from './api';
import { fmtDate, fmtMoney, fmtMoneyRounded, useFlash, StatusChip } from './ui';
import { useDialog, useDialogForm, RequiredMark } from './Dialog';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { useConfirm } from './Dialog';
import { FieldDesigner } from './FieldDesigner';
import { CustomerForm } from './CustomerForm';
import { FileDocuments } from './FileDocuments';
import { useSuggestionKeys } from './a11y';
import { CappedRegisterNotice, RegisterCountLine, countUnavailable, type CountState } from './CappedRegisterNotice';
import { DashHeader, KpiTiles, DashCard, DashTwoCol, SplitMeter, Worklist, SERIES, fmtInt, type KpiTile, type WorkItem } from './DashKit';
import { TypeMappingPanel } from './RecordsMapping';
/* The same card form venue hire uses. It used to live inside VenueWorkspace,
   which was the only staff screen that took a card; permits take one now, so it
   moved into a file of its own rather than being copied. */
import { CardFields, cardPayDto, cardReady, cardExpired } from './CardFields';
import { ScreenTabs, TabBadge } from './ScreenTabs';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';
import { PermitReviewsList } from './PermitReviews';
import { FinalInspections } from './CouncilForms';

/* Permits & Approvals — one register for every permit a council issues (roads &
 * public land, health & food, environment, animals, parking, events, s68
 * approvals, signage, water & plumbing, cemetery, trade). Configurable permit
 * types, a lifecycle, fees receipted through the Payments register, conditions,
 * inspections and custom fields. */


export const PERMIT_TABS: Array<{ key: string; label: string }> = [
  { key: 'dashboard', label: 'Permits Dashboard' },
  { key: 'register', label: 'All Permits' },
  { key: 'reviews', label: 'Reviews of Determination' },
  /* Final inspections asked for in the app, and certificates of compliance (24). */
  { key: 'inspections', label: 'Final Inspections' },
  { key: 'types', label: 'Configure Permit Types' },
];
const TITLES: Record<string, string> = { dashboard: 'Dashboard', register: 'Register', reviews: 'Reviews of Determination', inspections: 'Final Inspections', types: 'Permit Types' };

const CATEGORIES: Array<{ code: string; label: string }> = [
  { code: 'roads', label: 'Roads & Public Land' }, { code: 'health', label: 'Health & Food' },
  { code: 'environment', label: 'Environment' }, { code: 'water', label: 'Water & Plumbing' },
  { code: 'building', label: 'Building Approvals' }, { code: 'animals', label: 'Animals' },
  { code: 'parking', label: 'Parking & Traffic' }, { code: 'events', label: 'Events & Community' },
  { code: 'parks', label: 'Parks & Public Reserves' },
  { code: 'signage', label: 'Signage' }, { code: 'cemetery', label: 'Cemetery' }, { code: 'trade', label: 'Trade & Vending' },
];
const catLabel = (c: string) => CATEGORIES.find((x) => x.code === c)?.label || c;

/* THE COLOUR MAP IS GONE. All nine words are statusTone's own, and each was in
 * the tone this screen had already picked by hand — except that "Expired" and
 * "Refused" were one red here and a different red on four other screens, which
 * is the whole finding. Only the labels are kept, for their wording. */
const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', lodged: 'Lodged', under_review: 'Under review', approved: 'Approved',
  issued: 'Issued', active: 'Active', expired: 'Expired', cancelled: 'Cancelled', refused: 'Refused',
};
function Badge({ status }: { status: string }) {
  return <StatusChip status={status} label={STATUS_LABEL[status] || status} />;
}

export function PermitsWorkspace({ tab = 'dashboard', action, canEdit = true, canConfig = true, onOpenCustomer, onOpenProperty }: { tab?: string; action?: { kind: string; id?: string; nonce: number } | null; canEdit?: boolean; canConfig?: boolean; onOpenCustomer?: (id: string) => void; onOpenProperty?: (id: string) => void }) {
  const [t, setT] = useState(tab);
  const [filter, setFilter] = useState<{ scope?: string; status?: string; category?: string }>({ scope: 'open' });
  const [deepId, setDeepId] = useState<string | null>(null);
  useEffect(() => { setT(tab); }, [tab]);
  // Cross-module deep link: open a specific permit by id (e.g. from a customer).
  useEffect(() => { if (action?.kind === 'open' && action.id) { setT('register'); setDeepId(action.id); } }, [action?.nonce]);
  const goRegister = (f: any) => { setFilter(f); setT('register'); };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Permits & Approvals', TITLES[t] || 'Register')} />
      {t === 'dashboard' && <Dashboard onDrill={goRegister} />}
      {t === 'register' && <Register canEdit={canEdit} filter={filter} setFilter={setFilter} openId={deepId} onOpenHandled={() => setDeepId(null)} onOpenCustomer={onOpenCustomer} onOpenProperty={onOpenProperty} />}
      {/* Permit types and their FIELD definitions are the schema every permit is
          created from — admin.config on the server, same bar as the field designer. */}
      {t === 'types' && <TypesConfig canEdit={canConfig} />}
      {t === 'reviews' && <PermitReviewsList canEdit={canEdit} canConfig={canConfig} />}
      {t === 'inspections' && <FinalInspections canEdit={canEdit} />}
    </div>
  );
}

// ---- Dashboard --------------------------------------------------------------
function Dashboard({ onDrill }: { onDrill: (f: any) => void }) {
  const [s, setS] = useState<any>(null);
  /* Swallowed: a failed read left the tiles absent with nothing said, so a
     dashboard that could not be produced looked like a quiet week. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.permitSummary().then((r) => { setS(r); setErr(null); }).catch((e: any) => setErr(`The permit figures could not be loaded, so none are shown. ${e?.message || String(e)}`.trim())); }, []);

  // KPI tiles: expiring is a warning when present; expired and unpaid fees are
  // critical when present; active/issued is the healthy figure. No fabricated deltas.
  const tiles: KpiTile[] = s ? [
    { label: 'All permits', value: fmtInt(s.total), onClick: () => onDrill({}) },
    { label: 'In progress', value: fmtInt(s.open), onClick: () => onDrill({ scope: 'open' }) },
    { label: 'Active / issued', value: fmtInt(s.active), severity: 'good', onClick: () => onDrill({ scope: 'active' }) },
    { label: 'Expiring ≤30 days', value: fmtInt(s.expiringSoon), severity: s.expiringSoon > 0 ? 'warn' : undefined, onClick: () => onDrill({ scope: 'expiring' }) },
    { label: 'Expired', value: fmtInt(s.expired), severity: s.expired > 0 ? 'crit' : 'good', onClick: () => onDrill({ status: 'expired' }) },
    { label: 'Unpaid fees', value: fmtMoneyRounded(s.unpaidFees), severity: Number(s.unpaidFees) > 0 ? 'crit' : undefined, context: s.unpaidCount ? `${s.unpaidCount} fee${s.unpaidCount === 1 ? '' : 's'} outstanding` : undefined, onClick: () => onDrill({ scope: 'open' }) },
  ] : [];

  // Permits by category — a drill-through breakdown list.
  const catItems: WorkItem[] = ((s?.byCategory || []) as any[]).map((crow) => ({
    id: crow.category, title: catLabel(crow.category), tag: fmtInt(crow.n), tagKind: 'mut' as const,
    onClick: () => onDrill({ category: crow.category }),
  }));

  return (
    <div className="lg-p-5">
      <DashHeader title="Permits Dashboard" />
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!s ? (err ? null : <div className="lg-text-muted">Loading…</div>) : <>
        <KpiTiles items={tiles} />
        <DashTwoCol
          main={
            <DashCard title="Permits by category" sub={catItems.length ? `${catItems.length} categories` : undefined} pad={false}>
              <Worklist items={catItems} empty="No permits yet." />
            </DashCard>
          }
          rail={
            <DashCard title="Permit lifecycle" sub="in progress · active · expired">
              <SplitMeter parts={[
                { label: 'In progress', value: Number(s.open) || 0, color: SERIES.blue, onClick: () => onDrill({ scope: 'open' }) },
                { label: 'Active', value: Number(s.active) || 0, color: SERIES.aqua, onClick: () => onDrill({ scope: 'active' }) },
                { label: 'Expired', value: Number(s.expired) || 0, color: SERIES.orange, onClick: () => onDrill({ status: 'expired' }) },
              ]} />
            </DashCard>
          }
        />
      </>}
    </div>
  );
}

// ---- Register ---------------------------------------------------------------
function Register({ canEdit, filter, setFilter, openId, onOpenHandled, onOpenCustomer, onOpenProperty }: { canEdit: boolean; filter: any; setFilter: (f: any) => void; openId?: string | null; onOpenHandled?: () => void; onOpenCustomer?: (id: string) => void; onOpenProperty?: (id: string) => void }) {
  const confirm = useConfirm();
  const [rows, setRows] = useState<any[]>([]);
  const [key, setKey] = useState(0);
  const [lodge, setLodge] = useState(false);
  const [view, setView] = useState<string | null>(null);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 4-second timer over its own banner state, one of the
     nine different lengths of time the product showed the same kind of sentence
     for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => { if (openId) { setView(openId); onOpenHandled?.(); } /* eslint-disable-next-line */ }, [openId]);
  /* A failed read used to be written as an empty register, so a permission
     refusal, a stopped database or a half-started server all rendered as a
     confident sentence saying there is nothing here - which is a sentence an
     officer acts on by doing nothing. The grid has taken an `error` prop for
     exactly this since it was written; fifteen other screens were fixed and
     this pass was not finished. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => api.permitList(filter).then((r) => { setRows(r); setLoadErr(null); })
    .catch((e: any) => { setRows([]); setLoadErr(`The permits register could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); }), 120); return () => clearTimeout(t); }, [filter, key]);
  /* THE REGISTER SAYS WHEN IT IS NOT SHOWING EVERYTHING.
     A permit register accumulates and is never archived - footpath dining,
     hoardings, skip bins, pool certificates and companion animals all land in
     the same table - so a mid-sized council passes the 500-row cap inside a
     year or two. The grid then filtered and paged THOSE 500 in the browser, so
     an officer checking whether an address already held an approval typed it
     into the column filter and was told there was none. The cost of that
     particular wrong answer is a second permit issued over the top of a live
     one. Counted on its own endpoint, in step with the same filters, so the
     register read itself is unchanged. */
  const [count, setCount] = useState<CountState>(null);
  useEffect(() => { setCount(null); const t = setTimeout(() => api.permitListCount(filter).then(setCount).catch(() => setCount(countUnavailable())), 120); return () => clearTimeout(t); }, [filter, key]);
  const reload = (m?: string) => { setKey((k) => k + 1); if (m) setFlash(m); };

  const cols: GridCol[] = [
    { key: 'permitNumber', label: 'Permit', width: 110, render: (r) => <b className="lg-text-brand">{r.permitNumber}</b> },
    { key: 'typeName', label: 'Type' },
    { key: 'category', label: 'Category', render: (r) => catLabel(r.category), value: (r) => catLabel(r.category) },
    { key: 'applicant', label: 'Applicant', render: (r) => r.applicant || '—' },
    { key: 'location', label: 'Location', render: (r) => r.location || '—' },
    { key: 'expiryDate', label: 'Expires', width: 110, render: (r) => r.expiryDate ? <span className={`${(r.isExpired) ? 'lg-permits-workspace__span-i1--v1a' : 'lg-permits-workspace__span-i1--v1b'}`}>{fmtDate(r.expiryDate)}</span> : '—', value: (r) => r.expiryDate || '' },
    { key: 'status', label: 'Status', render: (r) => <Badge status={r.status} />, value: (r) => r.status },
  ];
  async function cloneRow(r: any) {
    try { const res = await api.permitAction(r.id, 'clone'); reload(`Cloned ${r.permitNumber} → ${res.permitNumber} (draft).`); setView(res.id); }
    catch (e: any) { reload(e.message || 'Could not clone permit.'); }
  }
  // The register action menu mirrors iConciergeCRM: a received/lodged permit can
  // be Approved (issued in one click) or Refused straight from the list; any
  // permit can be Opened/Edited, and Delete removes an un-receipted permit.
  const OPEN_STATES = ['draft', 'lodged', 'under_review', 'approved'];
  async function quickAct(r: any, action: string, msg: string) {
    try { await api.permitAction(r.id, action); reload(msg); }
    catch (e: any) { reload(e.message || `Could not ${action} permit.`); }
  }
  async function refuseRow(r: any) {
    const reason = await confirm.ask({
      title: `Refuse permit ${r.permitNumber}?`,
      /* The reason is optional here and that is deliberate, but it is the one
         thing the applicant will ask about, so the dialog says so rather than
         leaving a blank box that gives no hint either way. */
      consequence: 'The applicant is told the permit was refused. Anything written here goes to them as the reason, so a refusal with nothing beside it is a phone call you will take later.',
      confirmLabel: 'Refuse it', danger: true,
      reason: { label: 'Reason (optional)', required: false, placeholder: 'Does not meet the setback required under the policy' },
    });
    if (reason === null) return;   // cancelled
    try { await api.permitAction(r.id, 'refuse', { reason: reason || undefined }); reload(`Refused ${r.permitNumber}.`); }
    catch (e: any) { reload(e.message || 'Could not refuse permit.'); }
  }
  async function deleteRow(r: any) {
    if (await confirm.ask({
      title: `Delete permit ${r.permitNumber}?`,
      consequence: 'This cannot be undone. If the permit was issued in error, refusing or cancelling it leaves a record of what happened; deleting it does not.',
      confirmLabel: 'Delete it', danger: true,
    }) === null) return;
    try { await api.permitAction(r.id, 'delete'); reload(`Deleted ${r.permitNumber}.`); }
    catch (e: any) { reload(e.message || 'Could not delete permit.'); }
  }
  const actions: GridAction[] = [
    { label: 'Open', onClick: (r) => setView(r.id) },
    ...(canEdit ? [
      { label: 'Approve (issue)', onClick: (r: any) => quickAct(r, 'issue', `Approved & issued ${r.permitNumber}.`), hide: (r: any) => !OPEN_STATES.includes(r.status) },
      { label: 'Refuse', onClick: (r: any) => refuseRow(r), hide: (r: any) => !OPEN_STATES.includes(r.status) },
      { label: 'Edit', onClick: (r: any) => setView(r.id) },
      { label: 'Clone (new draft)', onClick: (r: any) => cloneRow(r) },
      { label: 'Delete', danger: true, onClick: (r: any) => deleteRow(r) },
    ] as GridAction[] : []),
  ];

  return (
    <div className="lg-p-5">
      {flashRegion}
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-3 lg-wrap">
        <button className={`lg-permits-workspace__button-i8 ${((filter.scope === 'open' && !filter.status && !filter.category)) ? 'lg-permits-workspace__button-i8--v1a' : 'lg-permits-workspace__button-i8--v1b'}`} onClick={() => setFilter({ scope: 'open' })}>In progress</button>
        <button className={`lg-permits-workspace__button-i8 ${((filter.scope === 'active')) ? 'lg-permits-workspace__button-i12--v1a' : 'lg-permits-workspace__button-i12--v1b'}`} onClick={() => setFilter({ scope: 'active' })}>Active</button>
        <button className={`lg-permits-workspace__button-i8 ${((filter.scope === 'expiring')) ? 'lg-permits-workspace__button-i13--v1a' : 'lg-permits-workspace__button-i13--v1b'}`} onClick={() => setFilter({ scope: 'expiring' })}>Expiring</button>
        <button className={`lg-permits-workspace__button-i8 ${((!filter.scope && !filter.status && !filter.category)) ? 'lg-permits-workspace__button-i14--v1a' : 'lg-permits-workspace__button-i14--v1b'}`} onClick={() => setFilter({})}>All</button>
        <select aria-label="Filter by permit category" className="lg-input lg-mb-0 lg-permits-workspace__register-w-200" value={filter.category || ''} onChange={(e) => setFilter({ ...filter, category: e.target.value || undefined, scope: undefined })}>
          <option value="">All categories</option>{CATEGORIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
        </select>
        {/* The clear-this-filter control was a `<span onClick>`: no tab stop,
            no role, no Enter or Space, and a name of U+D7 if it had had a role
            at all. It is a flush-styled <button> now, identical on screen, and
            named for the filter it clears. The same control on the planning
            register is already written this way. */}
        {filter.status && <span className="lg-inline-flex lg-gap-2 lg-permits-workspace__span-i15">{STATUS_LABEL[filter.status] || filter.status}<button type="button" aria-label={`Clear the ${STATUS_LABEL[filter.status] || filter.status} filter`} onClick={() => setFilter({ scope: 'open' })} className="lg-p-0 lg-pointer lg-permits-workspace__register-btn"><span aria-hidden="true">×</span></button></span>}
        <span className="lg-ml-auto"><RegisterCountLine shown={rows.length} count={count} noun="permits" /></span>
      </div>
      <CappedRegisterNotice shown={rows.length} count={count} noun="permits"
        advice={<>The chips and the category list above filter on the server and do reach the rest, so narrow the view with those first. An expired or long-closed permit is most easily reached from the property or the customer it belongs to.</>} />
      <DataGrid gridId="permits:register" columns={cols} rows={rows} error={loadErr}
        createLabel={canEdit ? 'Lodge a permit' : undefined} onCreate={canEdit ? () => setLodge(true) : undefined}
        actions={actions} onRowClick={(r) => setView(r.id)} empty={emptyState('No permits match this view.', 'A permit is council permission for something time-limited, such as an outdoor dining area or a footpath crossing. Residents apply through the app, or staff lodge one here.')} />
      {lodge && <LodgeForm onClose={() => setLodge(false)} onSaved={(id) => { setLodge(false); reload('Permit lodged.'); setView(id); }} />}
      {view && <PermitDetail id={view} canEdit={canEdit} onClose={() => setView(null)} onChanged={() => reload()} onOpenCustomer={onOpenCustomer} onOpenProperty={onOpenProperty} />}
      {confirm.node}
    </div>
  );
}

// ---- Lodge form -------------------------------------------------------------
/* What the lodgement form asks BEFORE a permit type has been chosen, which is
   the only moment there is no type to ask on behalf of. Neutral on purpose: the
   officer is looking at an empty form and the words are replaced the instant
   they pick a type. This is not a fallback for a type whose wording is missing —
   the API always resolves that one (see PermitsService.permitWording), so a copy
   of the fallback table here could only ever drift away from it. */
const NO_TYPE_YET = {
  asksLocation: true,
  locationLabel: 'Location',
  locationHint: 'Address or place the permit applies to',
  descriptionLabel: 'Description',
  descriptionHint: 'What the permit is for',
  detailsHeading: 'Application details',
};
function LodgeForm({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const [types, setTypes] = useState<any[]>([]);
  const [f, setF] = useState<any>({});
  const [customer, setCustomer] = useState<{ id: string; label: string }>({ id: '', label: '' });
  const [prop, setProp] = useState<{ id: string; label: string }>({ id: '', label: '' });
  const [custProps, setCustProps] = useState<any[]>([]);
  const [creatingCust, setCreatingCust] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const [typeFields, setTypeFields] = useState<any[]>([]);
  const [customData, setCustomData] = useState<any>({});
  /* Both swallowed on the form that LODGES a permit. No types means no permit
     can be lodged, and no type fields means the questions that type is meant to
     ask silently disappear and the permit is filed without their answers. */
  useEffect(() => { api.permitTypes(true).then((t) => { setTypes(t); setErr(null); }).catch((e: any) => setErr(`The permit types could not be loaded, so nothing can be lodged. ${e?.message || String(e)}`.trim())); }, []);
  const type = types.find((x) => x.id === f.permitTypeId);
  // when the permit type changes, load the fields that type collects
  useEffect(() => {
    if (!f.permitTypeId) { setTypeFields([]); setCustomData({}); return; }
    api.permitTypeFields(f.permitTypeId).then((fs) => { setTypeFields(fs || []); setCustomData({}); }).catch((e: any) => { setTypeFields([]); setErr(`The questions this permit type asks could not be loaded, so they are not on the form below and this permit would be lodged without them. ${e?.message || String(e)}`.trim()); });
  }, [f.permitTypeId]);

  // When a customer is picked, pull their properties and pre-select the current
  // one (the user can change it, or clear it, if the permit is for another place).
  async function pickCustomer(id: string, label: string) {
    setCustomer({ id, label });
    if (!id) { setCustProps([]); return; }
    try {
      const props = await api.customerProperties(id);
      setCustProps(props || []);
      const primary = (props || []).find((p: any) => p.isCurrent) || (props || [])[0];
      if (primary && !prop.id) setProp({ id: primary.propertyId, label: primary.address });
    } catch { /* ignore */ }
  }
  // Picking a property flows through to its owner — filling the applicant if blank.
  async function pickProperty(id: string, label: string) {
    setProp({ id, label });
    if (!id || customer.id) return;
    try { const lk = await api.resolveLinks({ propertyId: id }); if (lk.customer) setCustomer({ id: lk.customer.id, label: lk.customer.name }); } catch { /* best-effort */ }
  }
  /* The two guards that used to open this function — "Choose a permit type" and
     "Please complete: …" — are now the form's, not this function's. They said
     the right thing and then left the officer to find the box themselves; the
     shared contract names the FIRST missing field, marks it invalid and moves
     the cursor into it, and it does the same for the type and for the council's
     own custom fields without this screen listing them twice. */
  async function save() {
    setBusy(true); setErr(null);
    try {
      // A type that asks for no place records none, exactly as the resident app
      // does: the box is not on this form either, so anything left in `location`
      // is what the officer typed before they changed the permit type.
      const loc = (type && type.wording && type.wording.asksLocation === false) ? '' : (f.location || (prop.id ? '' : f.location));
      const r = await api.permitSave({ ...f, applicantCustomerId: customer.id || null, applicantName: f.applicantName || customer.label || null, propertyId: prop.id || null, location: loc, customData });
      onSaved(r.id);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  const grouped = CATEGORIES.map((c) => ({ ...c, types: types.filter((t) => t.category === c.code) })).filter((g) => g.types.length);
  const w = type?.wording || NO_TYPE_YET;
  return (
    <Modal title="Lodge a permit" onClose={onClose} wide
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Lodging…' : 'Lodge permit'}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.requiredLegend}
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label" htmlFor={form.id('permitTypeId')}>Permit type<RequiredMark /></label>
      <select {...form.require('permitTypeId', 'Permit type', f.permitTypeId)} className="lg-input" value={f.permitTypeId || ''} onChange={(e) => setF((s: any) => ({ ...s, permitTypeId: e.target.value }))}>
        <option value="">Choose a permit type…</option>
        {grouped.map((g) => <optgroup key={g.code} label={g.label}>{g.types.map((t) => <option key={t.id} value={t.id}>{t.name}{t.defaultFee > 0 ? ` — ${fmtMoney(t.defaultFee)}` : ''}</option>)}</optgroup>)}
      </select>
      {type && <div className="lg-hint lg-permits-workspace__lodge-form-box">{type.statutoryReference ? `${type.statutoryReference}. ` : ''}{type.termMonths ? `Valid ${type.termMonths} months. ` : 'No fixed term. '}{Number(type.defaultFee) > 0 ? `Fee ${fmtMoney(type.defaultFee)}${type.feeName ? ` (${type.feeName})` : ''}. ` : ''}{type.requiresProperty ? 'A property is expected. ' : ''}{type.requiresInspection ? 'Inspection required.' : ''}</div>}

      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <Typeahead label="Applicant (search customers)" value={customer.id} display={customer.label} placeholder="Search the customer register…"
            onPick={pickCustomer} search={(q) => api.searchCustomers(q).then((r) => r.map((x) => ({ id: x.id, label: `${x.name}${x.customerNumber ? ` · ${x.customerNumber}` : ''}` })))}
            onCreate={(typed) => setCreatingCust(typed)} createLabel="Create new customer" />
        </div>
        <div className="lg-flex-1"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Applicant name (if not a customer)</label><input className="lg-input" value={f.applicantName || ''} onChange={(e) => setF((s: any) => ({ ...s, applicantName: e.target.value }))} placeholder="Person or business" /></div>
      </div>

      <Typeahead label="Property (defaults to the customer's; change if needed)" value={prop.id} display={prop.label} placeholder="Search address or property number…"
        onPick={pickProperty} search={(q) => api.searchPropertiesTool(q).then((r) => r.map((x) => ({ id: x.id, label: `${x.propertyNumber} · ${x.address}` })))} />
      {customer.id && custProps.length > 1 && (
        <div className="lg-hint lg-mt-1" >This customer has {custProps.length} properties — {custProps.map((cp: any, i: number) => <span key={cp.propertyId}>{i > 0 ? ', ' : ''}<button className="lg-permits-workspace__lodge-form-mini-link" onClick={() => setProp({ id: cp.propertyId, label: cp.address })}>{cp.address}</button></span>)}</div>
      )}
      {/* THE COUNTER ASKS WHAT THE APP ASKS. These two questions are the permit
          type's own (`wording`, resolved by the API from the type's category
          where the council has not written its own), and the resident app draws
          exactly the same pair. An officer taking a companion animal
          registration over the counter under "Location / description of works"
          while the app asks the resident about their animal is two different
          questions filed in one column, and the register then means neither.
          Where the type asks for no place at all the box is not drawn here
          either, for the same reason it is not drawn there. */}
      <div className="lg-flex lg-gap-3">
        {(!type || w.asksLocation) && (
          <div className="lg-flex-1"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">{w.locationLabel}</label><input className="lg-input" value={f.location || ''} onChange={(e) => setF((s: any) => ({ ...s, location: e.target.value }))} placeholder={w.locationHint} /></div>
        )}
        <div className="lg-permits-workspace__register-w-200"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Holder / licence reference</label><input className="lg-input" value={f.holderReference || ''} onChange={(e) => setF((s: any) => ({ ...s, holderReference: e.target.value }))} /></div>
      </div>
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label">{w.descriptionLabel}</label>
      <textarea className="lg-input lg-permits-workspace__lodge-form-textarea" value={f.description || ''} onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} placeholder={w.descriptionHint} />
      {typeFields.length > 0 && (
        <div className="lg-mt-3 lg-pt-3 lg-permits-workspace__lodge-form-box-2">
          <div className="lg-fw-700 lg-text-brand lg-fs-base lg-mb-2">{w.detailsHeading}</div>
          {typeFields.map((tf) => (
            <div key={tf.code} className="lg-flex lg-gap-3 lg-items-center lg-mb-2">
              {/* A field the council keeps to itself is still asked HERE: this
                  is the officer's form. Saying so beside it is the difference
                  between an answer the applicant gave and one the office
                  supplied, which matters when the permit is later assessed. */}
              <label className="lg-fs-md lg-permits-workspace__lodge-form-label" htmlFor={tf.required ? form.id(`cf_${tf.code}`) : undefined}>{tf.label}{tf.required && <RequiredMark />}{tf.showPublic === false && <span className="lg-text-muted"> (office only)</span>}</label>
              <FieldInput f={tf} field={tf.required ? form.require(`cf_${tf.code}`, tf.label, customData[tf.code]) : form.field(`cf_${tf.code}`)} value={customData[tf.code]} onChange={(v) => setCustomData((s: any) => ({ ...s, [tf.code]: v }))} />
            </div>
          ))}
        </div>
      )}
      {creatingCust !== null && (
        <CustomerForm customerId={null} initialName={creatingCust}
          onClose={() => setCreatingCust(null)} onSaved={() => setCreatingCust(null)}
          onCreated={(id: string, name: string) => { pickCustomer(id, name); setCreatingCust(null); }} />
      )}
    </Modal>
  );
}

// ---- Permit detail ----------------------------------------------------------
const ACTIONS: Record<string, Array<{ action: string; label: string; confirm?: boolean; reason?: boolean }>> = {
  draft: [{ action: 'lodge', label: 'Lodge' }, { action: 'cancel', label: 'Cancel', reason: true }],
  lodged: [{ action: 'review', label: 'Start review' }, { action: 'approve', label: 'Approve' }, { action: 'refuse', label: 'Refuse', reason: true }, { action: 'cancel', label: 'Cancel', reason: true }],
  under_review: [{ action: 'approve', label: 'Approve' }, { action: 'refuse', label: 'Refuse', reason: true }, { action: 'cancel', label: 'Cancel', reason: true }],
  approved: [{ action: 'issue', label: 'Issue permit' }, { action: 'refuse', label: 'Refuse', reason: true }, { action: 'cancel', label: 'Cancel', reason: true }],
  active: [{ action: 'renew', label: 'Renew' }, { action: 'cancel', label: 'Cancel', reason: true }],
  issued: [{ action: 'renew', label: 'Renew' }, { action: 'cancel', label: 'Cancel', reason: true }],
  expired: [{ action: 'renew', label: 'Renew' }, { action: 'cancel', label: 'Cancel', reason: true }],
};

function PermitDetail({ id, canEdit, onClose, onChanged, onOpenCustomer, onOpenProperty }: { id: string; canEdit: boolean; onClose: () => void; onChanged: () => void; onOpenCustomer?: (id: string) => void; onOpenProperty?: (id: string) => void }) {
  const confirm = useConfirm();
  const [p, setP] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [feeForm, setFeeForm] = useState(false);
  const [condForm, setCondForm] = useState(false);
  const [inspForm, setInspForm] = useState<any | null>(null);
  /* Taking a card. `fin` is the server's own arithmetic — what is outstanding,
     the surcharge and the total that will be charged — so the figure the officer
     reads to a resident over the telephone is the figure the gateway is sent,
     and is the same figure the resident sees in the app. */
  const [fin, setFin] = useState<any>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [pay, setPay] = useState<any>({});
  const [payBusy, setPayBusy] = useState(false);
  const [payErr, setPayErr] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<any>(null);
  /* Whether the council's default gateway is the simulator, so the card form can
     say so. The venue screen reads the same thing: an officer typing a real card
     into a test gateway, or a test card into a live one, is a mistake worth
     preventing with a sentence. */
  const [gwMode, setGwMode] = useState('');
  useEffect(() => { api.paymentGateways().then((gs: any[]) => { const d = (gs || []).find((g: any) => g.isDefault) || (gs || [])[0]; setGwMode(d?.mode || ''); }).catch(() => setGwMode('')); }, []);
  const [history, setHistory] = useState<any[]>([]);
  // Refunding a permit payment.
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundAmt, setRefundAmt] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundErr, setRefundErr] = useState<string | null>(null);
  const [refunded, setRefunded] = useState<string | null>(null);
  const loadFin = () => api.permitFinance(id).then(setFin).catch(() => setFin(null));
  const loadHistory = () => api.permitHistory(id).then((h) => setHistory(Array.isArray(h) ? h : [])).catch(() => setHistory([]));
  const load = () => { loadFin(); loadHistory(); return api.permit(id).then(setP).catch((e) => setErr(e.message || String(e))); };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  async function doRefund() {
    setRefundErr(null); setRefundBusy(true);
    try {
      const r = await api.permitRefund(id, {
        amount: refundAmt === '' ? undefined : Number(refundAmt),
        reason: refundReason.trim() || undefined,
      });
      setRefundOpen(false); setRefundAmt(''); setRefundReason('');
      setReceipt(null);
      await load(); onChanged();
      /* Said out loud rather than left to be inferred from the fee list
         changing, because the consequence differs: a whole refund puts the fee
         back as outstanding and a part refund does not. */
      setRefunded(`${fmtMoney(r?.refunded)} refunded${r?.whole ? ' — the fee is outstanding again, so it can be paid again' : ' — part of the payment, so the fee stays receipted'}.`);
    } catch (e: any) { setRefundErr(e.message || String(e)); }
    finally { setRefundBusy(false); }
  }
  async function takeCard() {
    setPayErr(null);
    if (!cardReady(pay)) { setPayErr('Enter the card number, expiry and CVN.'); return; }
    // Checked here so the officer is told before the card is touched, rather than
    // after the bank has declined it with the resident still on the telephone.
    if (cardExpired(pay.expMonth, pay.expYear)) { setPayErr('That expiry date has passed. Check the month and year, or ask for another card.'); return; }
    setPayBusy(true);
    try {
      const r = await api.permitTakeCard(id, { amount: fin?.outstanding, ...cardPayDto(pay) });
      setPay({}); setCardOpen(false); setReceipt(r);
      await load(); onChanged();
    } catch (e: any) { setPayErr(e.message || String(e)); }
    finally { setPayBusy(false); }
  }
  async function act(a: { action: string; reason?: boolean }) {
    let dto: any = {};
    if (a.reason) {
      const r = await confirm.ask({
        title: `Reason for ${a.action.replace(/_/g, ' ')}?`,
        consequence: 'This is written onto the permit and is what the applicant is told.',
        confirmLabel: `Confirm ${a.action.replace(/_/g, ' ')}`,
        reason: { label: 'Reason', requiredMessage: 'A reason is required. It is written onto the permit and the applicant is told it.' },
      });
      if (r === null) return;
      dto.reason = r;
    }
    try { await api.permitAction(id, a.action, dto); await load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); }
  }
  async function payFee(feeId: string) { try { await api.permitPayFee(feeId); await load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } }
  async function removeFee(feeId: string) { try { await api.permitRemoveFee(feeId); await load(); } catch (e: any) { setErr(e.message || String(e)); } }
  async function removeCond(cid: string) { try { await api.permitRemoveCondition(cid); await load(); } catch (e: any) { setErr(e.message || String(e)); } }
  async function removeInsp(iid: string) { try { await api.permitRemoveInspection(iid); await load(); } catch (e: any) { setErr(e.message || String(e)); } }

  if (!p) return <Modal title="Permit" onClose={onClose}>{err ? <div className="lg-err" role="alert">{err}</div> : <div className="lg-text-muted">Loading…</div>}</Modal>;
  const acts = canEdit ? (ACTIONS[p.status] || []) : [];
  return (
    <Modal title={`${p.permitNumber} · ${p.typeName}`} onClose={onClose} wide>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-justify-between lg-items-start lg-gap-4 lg-mb-3">
        <div>
          <div className="lg-mb-2"><Badge status={p.status} /> <span className="lg-text-muted lg-fs-sm lg-ml-2">{catLabel(p.category)}{p.statutoryReference ? ` · ${p.statutoryReference}` : ''}</span></div>
          <div className="lg-fs-base">{p.description || <span className="lg-text-muted">No description</span>}</div>
          <div className="lg-fs-md lg-mt-1 lg-permits-workspace__permit-detail-tone">
            {(p.customerName || p.applicantName) && <>Applicant: {p.applicantCustomerId && onOpenCustomer
              ? <button className="lg-permits-workspace__lodge-form-mini-link" onClick={() => onOpenCustomer(p.applicantCustomerId)}>{p.customerName || p.applicantName}</button>
              : <b>{p.customerName || p.applicantName}</b>}{p.customerNumber ? ` (${p.customerNumber})` : ''} · </>}
            {(p.propertyAddress || p.location) && <>Location: {p.propertyId && onOpenProperty
              ? <button className="lg-permits-workspace__lodge-form-mini-link" onClick={() => onOpenProperty(p.propertyId)}>{p.propertyAddress}</button>
              : (p.location || p.propertyAddress)}</>}
          </div>
        </div>
        <div className="lg-text-right lg-fs-md lg-permits-workspace__permit-detail-tone lg-permits-workspace__div-i2">
          {p.lodgedDate && <div>Lodged {fmtDate(p.lodgedDate)}</div>}
          {p.issuedDate && <div>Issued {fmtDate(p.issuedDate)}</div>}
          {p.expiryDate && <div>Expires <b className={`${(p.status === 'expired') ? 'lg-permits-workspace__b-i3--v1a' : 'lg-permits-workspace__b-i3--v1b'}`}>{fmtDate(p.expiryDate)}</b></div>}
          {p.refusedReason && <div className="lg-text-danger">Reason: {p.refusedReason}</div>}
        </div>
      </div>
      {acts.length > 0 && <div className="lg-flex lg-gap-2 lg-wrap lg-mb-4">{acts.map((a) => <button key={a.action} className={a.action === 'refuse' || a.action === 'cancel' ? 'lg-btn--ghost' : 'lg-btn'} onClick={() => act(a)}>{a.label}</button>)}</div>}

      <PermitTypeFields permit={p} canEdit={canEdit} onSaved={load} />

      <Section title={`Fees${p.feeTotal ? ` — ${fmtMoney(p.feeTotal)}` : ''}`} action={canEdit && <button className="lg-permits-workspace__lodge-form-mini-link" onClick={() => setFeeForm(true)}>+ Add fee</button>}>
        {(p.fees || []).length === 0 ? <Empty>No fees.</Empty> : (p.fees || []).map((f: any) => (
          <Row key={f.id}>
            <div className="lg-flex-1">{f.description} · <b>{fmtMoney(f.amount)}</b> {f.isPaid ? <span className="lg-fs-sm lg-permits-workspace__permit-detail-tone-2">· Receipted{f.paymentReceipt ? ` (#${f.paymentReceipt})` : ''}</span> : <span className="lg-fs-sm lg-permits-workspace__permit-detail-tone-3">· Unpaid</span>}</div>
            {/* These three crosses had no name AND no title, so Chromium
                computed U+2715 and there was nothing to fall back on. Each name
                says WHICH row it removes: there is one per row. */}
            {canEdit && !f.isPaid && <><button className="lg-permits-workspace__lodge-form-mini-link" onClick={() => payFee(f.id)}>Receipt</button><button className="lg-permits-workspace__permit-detail-mini-x" aria-label={`Remove fee: ${f.description || 'this fee'}`} title="Remove this fee" onClick={() => removeFee(f.id)}><span aria-hidden="true">✕</span></button></>}
          </Row>
        ))}

        {/* ---- TAKING A CARD -------------------------------------------------
            "Receipt" above records a fee as paid without a card: cash at the
            counter, or a payment taken somewhere else. This is the card itself,
            and it is here because the resident can now pay a permit fee in the
            app, and the officer who picks up the telephone to somebody who would
            rather read their card out needs the same door. It goes to the same
            gateway, posts the same journal and writes the same receipt as the
            resident's own payment, which is why the two amounts can never
            disagree.

            The amount is the server's, not the screen's: `fin.outstanding` is
            every unpaid fee on the permit, and a permit fee is paid in full, so
            there is nothing to type and nothing to get wrong. */}
        {!!receipt && (
          <div className="lg-fs-md lg-mt-2 lg-permits-workspace__permit-detail-callout" role="status">
            Card approved. Receipt <b>#{receipt.councilReceipt}</b> for <b>{fmtMoney(receipt.amount)}</b>
            {Number(receipt.surcharge) > 0 ? <> plus {fmtMoney(receipt.surcharge)} surcharge, {fmtMoney(receipt.charged)} charged</> : null}
            {receipt.cardLast4 ? <> · {receipt.cardType || 'Card'} ····{receipt.cardLast4}</> : null}.
          </div>
        )}
        {canEdit && fin?.canPay && !cardOpen && (
          <div className="lg-mt-2">
            <button className="lg-btn" onClick={() => { setReceipt(null); setCardOpen(true); }}>
              Take a card for {fmtMoney(fin.outstanding)}
              {Number(fin.surcharge) > 0 ? ` (${fmtMoney(fin.totalToCharge)} with surcharge)` : ''}
            </button>
          </div>
        )}
        {canEdit && fin?.canPay && cardOpen && (
          <div className="lg-mt-3 lg-p-3 lg-permits-workspace__permit-detail-box">
            <div className="lg-fs-md lg-fw-700 lg-mb-2">Take a card for this permit</div>
            <div className="lg-fs-md lg-text-muted lg-mb-2">
              Outstanding <b>{fmtMoney(fin.outstanding)}</b>
              {Number(fin.surcharge) > 0 ? <> · card surcharge {Number(fin.cardSurchargePct)}% {fmtMoney(fin.surcharge)} · <b>{fmtMoney(fin.totalToCharge)}</b> will be charged</> : <> · no card surcharge at this council</>}
            </div>
            {payErr && <div className="lg-err" role="alert">{payErr}</div>}
            <CardFields v={pay} set={(patch) => setPay((v: any) => ({ ...v, ...patch }))} holderDefault={p.customerName || p.applicantName || ''} testMode={gwMode === 'simulator'} />
            <div className="lg-flex lg-gap-2 lg-mt-3">
              <button className="lg-btn" disabled={payBusy} onClick={takeCard}>{payBusy ? 'Processing…' : `Charge ${fmtMoney(fin.totalToCharge)}`}</button>
              <button className="lg-btn--ghost" disabled={payBusy} onClick={() => { setCardOpen(false); setPay({}); setPayErr(null); }}>Cancel</button>
            </div>
          </div>
        )}
        {canEdit && fin && !fin.canPay && Number(p.feeTotal) > 0 && !receipt && (
          <div className="lg-fs-md lg-text-muted lg-mt-2">
            {p.status === 'cancelled'
              ? 'This permit is cancelled, so its fee is not collected.'
              : 'Nothing outstanding — every fee on this permit has been receipted.'}
          </div>
        )}

        {/* ---- GIVING IT BACK ------------------------------------------------
            A resident can withdraw their own application now, including one they
            have already paid for, so there has to be a way for an officer to
            return the money. There was none: a permit payment could be taken and
            never refunded, which is the half of a money path that only becomes
            visible when somebody asks for their money back.

            The amount offered is what is actually refundable, which is not what
            was paid: a payment already half returned can only give back the
            other half, and PaymentsService holds that row while it decides, so
            two officers refunding the same receipt cannot both succeed.

            A withdrawn permit says so here, because that is the case an officer
            is most often looking at this panel for. */}
        {!!refunded && (
          <div className="lg-fs-md lg-mt-2 lg-permits-workspace__permit-detail-callout" role="status">{refunded}</div>
        )}
        {canEdit && fin?.canRefund && (
          <div className="lg-mt-3 lg-pt-3 lg-permits-workspace__permit-detail-box-2">
            {p.status === 'cancelled' && (
              <div className="lg-fs-md lg-mb-2 lg-permits-workspace__permit-detail-tone-3">
                This application was withdrawn or cancelled with <b>{fmtMoney(fin.refundable)}</b> paid on it, so there is a refund to make.
              </div>
            )}
            {refundErr && <div className="lg-err" role="alert">{refundErr}</div>}
            {!refundOpen ? (
              <button className="lg-btn--ghost" onClick={() => { setRefundErr(null); setRefundOpen(true); setRefundAmt(''); }}>
                Refund {fmtMoney(fin.refundable)}
              </button>
            ) : (
              <div className="lg-p-3 lg-permits-workspace__permit-detail-box">
                <div className="lg-fs-md lg-fw-700 lg-mb-1">Refund a permit payment</div>
                <div className="lg-fs-md lg-text-muted lg-mb-2">
                  <b>{fmtMoney(fin.refundable)}</b> can still be returned. Refunding the whole payment puts the fee back
                  on the permit as outstanding, so it can be paid again. A part refund leaves the fee receipted.
                </div>
                <label className="lg-label" htmlFor="permit-refund-amount">Amount (leave blank to refund it all)</label>
                <input id="permit-refund-amount" className="lg-input lg-permits-workspace__permit-detail-max-w-180" type="number" min={0} step="0.01"
                  placeholder={String(Number(fin.refundable).toFixed(2))} value={refundAmt}
                  onChange={(e) => setRefundAmt(e.target.value)} />
                <label className="lg-label" htmlFor="permit-refund-reason">Reason</label>
                <input id="permit-refund-reason" className="lg-input" placeholder="e.g. application withdrawn by the applicant"
                  value={refundReason} onChange={(e) => setRefundReason(e.target.value)} />
                <div className="lg-flex lg-gap-2 lg-mt-3">
                  <button className="lg-btn" disabled={refundBusy} onClick={doRefund}>{refundBusy ? 'Refunding…' : 'Refund'}</button>
                  <button className="lg-btn--ghost" disabled={refundBusy} onClick={() => { setRefundOpen(false); setRefundErr(null); }}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        )}
      </Section>

      <Section title="Conditions" action={canEdit && <button className="lg-permits-workspace__lodge-form-mini-link" onClick={() => setCondForm(true)}>+ Add condition</button>}>
        {(p.conditions || []).length === 0 ? <Empty>No conditions.</Empty> : (p.conditions || []).map((c: any) => (
          <Row key={c.id}><div className="lg-flex-1"><b>{c.conditionNumber}.</b> {c.text}</div>{canEdit && <button className="lg-permits-workspace__permit-detail-mini-x" aria-label={`Remove condition ${c.conditionNumber}`} title="Remove this condition" onClick={() => removeCond(c.id)}><span aria-hidden="true">✕</span></button>}</Row>
        ))}
      </Section>

      <Section title="Inspections" action={canEdit && <button className="lg-permits-workspace__lodge-form-mini-link" onClick={() => setInspForm({})}>+ Add inspection</button>}>
        {(p.inspections || []).length === 0 ? <Empty>{p.requiresInspection ? 'Inspection required — none recorded yet.' : 'No inspections.'}</Empty> : (p.inspections || []).map((i: any) => (
          <Row key={i.id}>
            <div className="lg-flex-1">{i.inspectionType || 'Inspection'} {i.scheduledDate && `· sched ${fmtDate(i.scheduledDate)}`} {i.completedDate && `· done ${fmtDate(i.completedDate)}`} {i.outcome && <span className={`${(i.outcome === 'fail') ? 'lg-permits-workspace__span-i4--v1a' : 'lg-permits-workspace__span-i4--v1b'}`}>· {i.outcome}</span>}</div>
            {canEdit && <><button className="lg-permits-workspace__lodge-form-mini-link" onClick={() => setInspForm(i)}>Edit</button><button className="lg-permits-workspace__permit-detail-mini-x" aria-label={`Remove inspection: ${i.inspectionType || 'inspection'}`} title="Remove this inspection" onClick={() => removeInsp(i.id)}><span aria-hidden="true">✕</span></button></>}
          </Row>
        ))}
      </Section>

      {/* ---- THE APPLICATION'S OWN HISTORY ---------------------------------
          Permits were the one register in this product with no activity trail.
          That was survivable while only officers could change a permit; it is
          not, now that an applicant can correct their own lodged application
          while the fee is unpaid. An officer assessing it has to be able to see
          that the description or the location in front of them changed after
          they first read it, and who changed it. Hidden when empty rather than
          drawing an empty box: on an untouched permit there is nothing to say. */}
      {(history || []).length > 0 && (
        <Section title="History">
          {history.map((h: any) => (
            <Row key={h.id}>
              <div className="lg-flex-1">
                <b>{h.eventType}</b>{h.detail ? ` · ${h.detail}` : ''}
                <span className="lg-text-muted lg-fs-sm"> · {h.actor || 'the applicant'} · {fmtDate(h.at)}</span>
              </div>
            </Row>
          ))}
        </Section>
      )}

      <PermitCustomFields permit={p} canEdit={canEdit} onSaved={load} />

      {/* THE PERMIT'S FILE — everything on it, including the documents raised on
          its conditions, its inspections and its fees. The same component as the
          development application's Documents tab, from the same containment
          registry: a permit is a file for exactly the reasons a DA is one, and
          two screens with two ideas of what a file contains is how one of them
          ends up short. */}
      <Section title="Documents">
        {/* No title of its own: the Section above is already called Documents,
            and the block used to draw a second heading inside the first. */}
        <FileDocuments register="permit" recordId={id} canEdit={canEdit} title={null} />
      </Section>

      {feeForm && <FeeForm permitId={id} onClose={() => setFeeForm(false)} onSaved={() => { setFeeForm(false); load(); }} />}
      {condForm && <CondForm permitId={id} onClose={() => setCondForm(false)} onSaved={() => { setCondForm(false); load(); }} />}
      {inspForm && <InspForm permitId={id} insp={inspForm.id ? inspForm : null} onClose={() => setInspForm(null)} onSaved={() => { setInspForm(null); load(); }} />}
      {confirm.node}
    </Modal>
  );
}

// The fields defined by this permit's TYPE (e.g. Busking → Performance type),
// editable against the permit's custom_data.
function PermitTypeFields({ permit, canEdit, onSaved }: { permit: any; canEdit: boolean; onSaved: () => void }) {
  const fields: any[] = permit.typeFields || [];
  const [vals, setVals] = useState<any>(permit.customData || {});
  /* One state used to carry both "Saved." and the server's refusal, in the same
     purple note, so a save that did not happen read exactly like one that did.
     Success and failure are separate states and separate regions now. */
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setVals(permit.customData || {}); }, [permit]);
  if (!fields.length) return null;
  async function save() { setBusy(true); setMsg(null); setErr(null); try { await api.permitSaveCustomFields(permit.id, vals); setMsg('Saved.'); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Section title={`${permit.typeName} details`} action={canEdit && <button className="lg-permits-workspace__lodge-form-mini-link" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>}>
      {fields.map((f) => (
        <div key={f.code} className="lg-flex lg-gap-3 lg-items-center lg-mb-2">
          <div className="lg-fs-md lg-permits-workspace__lodge-form-label">{f.label}{f.required && <span className="lg-text-danger"> *</span>}</div>
          <FieldInput f={f} value={vals[f.code]} disabled={!canEdit} onChange={(v) => setVals((s: any) => ({ ...s, [f.code]: v }))} />
        </div>
      ))}
      {msg && <div className="lg-hint lg-text-brand" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mt-2 lg-mb-0" role="alert">{err}</div>}
    </Section>
  );
}

function PermitCustomFields({ permit, canEdit, onSaved }: { permit: any; canEdit: boolean; onSaved: () => void }) {
  const [fields, setFields] = useState<any[]>([]);
  const [vals, setVals] = useState<any>(permit.customData || {});
  /* Same split as above: "Saved." and a refusal shared one purple note. */
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  /* DELIBERATE swallow: these are this council's OWN extra fields on a permit.
     If the definitions do not load there are no inputs, the section renders
     nothing at all, and no value can be typed or saved, so there is no wrong
     answer on screen to mistake for the right one. */
  useEffect(() => { api.fields('permit').then(({ fields }) => setFields(fields.filter((f: any) => f.isCustom && f.visible !== false))).catch(() => {}); }, []);
  useEffect(() => { setVals(permit.customData || {}); }, [permit]);
  if (!fields.length) return null;
  async function save() { setBusy(true); setMsg(null); setErr(null); try { await api.permitSaveCustomFields(permit.id, vals); setMsg('Saved.'); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Section title="Additional information" action={canEdit && <button className="lg-permits-workspace__lodge-form-mini-link" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>}>
      {fields.map((f: any) => (
        <div key={f.code} className="lg-flex lg-gap-3 lg-items-center lg-mb-2">
          <div className="lg-fs-md lg-permits-workspace__lodge-form-label">{f.formLabel}</div>
          {f.dataType === 'boolean'
            /* Same shape and same fix as FieldInput above: the label lives in
               a sibling `<div>`, so it is named from the author's own text. */
            ? <input type="checkbox" aria-label={String(f.formLabel || '').trim() || undefined} disabled={!canEdit} checked={!!vals[f.code]} onChange={(e) => setVals((s: any) => ({ ...s, [f.code]: e.target.checked }))} />
            : <input className="lg-flex-1 lg-permits-workspace__permit-custom-fields-inp-input" aria-label={String(f.formLabel || '').trim() || undefined} disabled={!canEdit} type={['money', 'decimal', 'integer'].includes(f.dataType) ? 'number' : f.dataType === 'date' ? 'date' : 'text'} value={vals[f.code] ?? ''} onChange={(e) => setVals((s: any) => ({ ...s, [f.code]: e.target.value }))} />}
        </div>
      ))}
      {msg && <div className="lg-hint lg-text-brand" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mt-2 lg-mb-0" role="alert">{err}</div>}
    </Section>
  );
}

function FeeForm({ permitId, onClose, onSaved }: { permitId: string; onClose: () => void; onSaved: () => void }) {
  const [fees, setFees] = useState<any[]>([]);
  const [feeId, setFeeId] = useState('');
  const [qty, setQty] = useState('1');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  // Swallowed: an empty fee list reads as a council with no fees to charge, on
  // the form whose only job is to put one on a permit.
  useEffect(() => { api.fees({ activeOnly: '1' }).then(setFees).catch((e: any) => setErr(`The fees could not be loaded, so none can be charged. ${e?.message || String(e)}`.trim())); }, []);
  const fee = fees.find((x) => x.id === feeId);
  const total = fee ? Number(fee.amount || 0) * (Number(qty) || 1) : 0;
  // Group by module so the picker is easy to scan; permit fees sort to the top.
  const groups = Array.from(new Set(fees.map((x) => x.moduleCode))).sort((a, b) => (a === 'permits' ? -1 : b === 'permits' ? 1 : String(a).localeCompare(String(b))));
  const form = useDialogForm();
  async function save() { setBusy(true); setErr(null); try { await api.permitAddFee(permitId, { feeId, quantity: Number(qty) || 1 }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title="Add a fee" onClose={onClose} footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Add {total > 0 ? fmtMoney(total) : ''}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label" htmlFor={form.id('feeId')}>Fee (from the Fees &amp; Charges schedule)<RequiredMark /></label>
      <select {...form.require('feeId', 'Fee', feeId)} className="lg-input" value={feeId} onChange={(e) => setFeeId(e.target.value)}>
        <option value="">Choose a fee…</option>
        {groups.map((m) => <optgroup key={m || 'general'} label={m || 'general'}>{fees.filter((x) => x.moduleCode === m).map((x) => <option key={x.id} value={x.id}>{x.name}{x.amount != null ? ` — ${fmtMoney(x.amount)}` : ''}</option>)}</optgroup>)}
      </select>
      <div className="lg-hint lg-permits-workspace__lodge-form-box">Fees come from the adopted schedule (amount + revenue account), so permit income is consistent and posts to the right GL account. Manage the amounts under Fees &amp; Charges.</div>
      <div className="lg-permits-workspace__fee-form-w-120"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Quantity</label><input type="number" min="1" className="lg-input" value={qty} onChange={(e) => setQty(e.target.value)} /></div>
    </Modal>
  );
}
function CondForm({ permitId, onClose, onSaved }: { permitId: string; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() { setBusy(true); setErr(null); try { await api.permitAddCondition(permitId, { text }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title="Add a condition" onClose={onClose} footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Add</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label" htmlFor={form.id('text')}>Condition text<RequiredMark /></label><textarea {...form.require('text', 'Condition text', text)} className="lg-input lg-permits-workspace__cond-form-textarea" value={text} onChange={(e) => setText(e.target.value)} />
    </Modal>
  );
}
function InspForm({ permitId, insp, onClose, onSaved }: { permitId: string; insp: any | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(insp || {}); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  async function save() { setBusy(true); setErr(null); try { await api.permitSaveInspection(permitId, { ...f, id: insp?.id }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title={insp ? 'Edit inspection' : 'Add inspection'} onClose={onClose} footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Type</label><input className="lg-input" value={f.inspectionType || ''} onChange={(e) => setF((s: any) => ({ ...s, inspectionType: e.target.value }))} placeholder="e.g. Pre-approval / compliance" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Scheduled</label><DateInput type="date" className="lg-input" value={f.scheduledDate ? String(f.scheduledDate).slice(0, 10) : ''} onChange={(e) => setF((s: any) => ({ ...s, scheduledDate: e.target.value }))} /></div>
        <div className="lg-flex-1"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Completed</label><DateInput type="date" className="lg-input" value={f.completedDate ? String(f.completedDate).slice(0, 10) : ''} onChange={(e) => setF((s: any) => ({ ...s, completedDate: e.target.value }))} /></div>
      </div>
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Outcome</label>
      <select className="lg-input" value={f.outcome || ''} onChange={(e) => setF((s: any) => ({ ...s, outcome: e.target.value }))}><option value="">Not set</option>{['pass', 'pass_with_conditions', 'fail', 'not_required'].map((o) => <option key={o} value={o}>{o}</option>)}</select>
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Officer</label><input className="lg-input" value={f.officerName || ''} onChange={(e) => setF((s: any) => ({ ...s, officerName: e.target.value }))} />
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Notes</label><input className="lg-input" value={f.notes || ''} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
    </Modal>
  );
}

// ---- Permit types config ----------------------------------------------------
function TypesConfig({ canEdit }: { canEdit: boolean }) {
  const [types, setTypes] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Swallowed: an empty catalogue reads as a council with no permit types.
  const { ask, node: confirmNode } = useConfirm();
  const load = () => api.permitTypes().then((t) => { setTypes(t); setErr(null); }).catch((e: any) => setErr(`The permit types could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()));
  useEffect(() => { load(); }, []);
  async function delType(t: any) {
    if (await ask({
      title: `Delete permit type "${t.name}"?`,
      consequence: 'The type is removed from the catalogue, so no new permit can be lodged against it in the office or in the resident app, and its fee, term and custom fields go with it. Permits already issued under it are not affected. Setting it up again means re-entering all of that.',
      confirmLabel: 'Delete the permit type',
      danger: true,
    }) === null) return;
    setErr(null);
    try { await api.permitDeleteType(t.id); load(); }
    catch (e: any) { setErr(e.message || 'Could not delete permit type.'); }
  }
  const grouped = CATEGORIES.map((c) => ({ ...c, types: types.filter((t) => t.category === c.code) })).filter((g) => g.types.length);

  /* ========================================================================
   * ONE CATEGORY AT A TIME, BECAUSE THEY ARE NOT READ TOGETHER.
   *
   * Measured across all 245 staff screens, this was the longest in the
   * product: 3.9 screens on a 900px laptop. It is six independent tables
   * stacked, one per permit category, each with its own six-column header, and
   * the last of them opened four screens below the fold.
   *
   * Nothing is lost by putting them side by side, which is the test for
   * whether a stack should become tabs: an officer configuring footpath dining
   * permits is not also reading the busking ones, and the two have never been
   * compared. The count on each tab is what says where to look, and it is the
   * thing the stacked version made somebody scroll to find out.
   *
   * The "+ New permit type" button stays on the strip rather than moving into
   * a tab: it belongs to the screen rather than to a category, and a control
   * that appears and disappears with the tab is the way a tabbed screen loses
   * a feature. The sentence above it goes too, for the same reason — it counts
   * every type, not this tab's.
   * ===================================================================== */
  const tabs = grouped.map((g) => ({
    key: g.code,
    label: g.label,
    badge: <TabBadge n={g.types.length} title={`${g.types.length} permit type${g.types.length === 1 ? '' : 's'} in ${g.label}`} />,
    render: () => (
      <table className="lg-w-full lg-collapse lg-fs-md">
        <caption className="lg-text-left lg-fs-md lg-text-muted lg-pb-2 lg-permits-workspace__types-config-caption">
          {g.types.length} permit type{g.types.length === 1 ? '' : 's'} under {g.label}
        </caption>
        <thead><tr><th className="lg-th--last">Permit</th><th className="lg-th--last">Reference</th><th className="lg-text-right lg-th--last lg-permits-workspace__types-config-th-head-cell">Default fee</th><th className="lg-text-right lg-th--last lg-permits-workspace__types-config-th-head-cell">Term</th><th className="lg-th--last">Flags</th><th className="lg-th--last"></th></tr></thead>
        <tbody>{g.types.map((t) => (
          <tr key={t.id} className={`${(t.isActive) ? 'lg-permits-workspace__tr-i5--v1a' : 'lg-permits-workspace__tr-i5--v1b'}`}>
            <td className="lg-permits-workspace__types-config-td-cell"><b>{t.name}</b><div className="lg-text-muted lg-fs-xs">{t.code}</div></td>
            <td className="lg-permits-workspace__types-config-td-cell">{t.statutoryReference || '—'}</td>
            <td className="lg-text-right lg-permits-workspace__types-config-td-cell">{fmtMoney(t.defaultFee)}</td>
            <td className="lg-text-right lg-permits-workspace__types-config-td-cell">{t.termMonths ? `${t.termMonths} mo` : '—'}</td>
            <td className="lg-fs-xs lg-text-muted lg-permits-workspace__types-config-td-cell">{[t.requiresProperty && 'property', t.requiresInspection && 'inspection', !t.isActive && 'inactive'].filter(Boolean).join(', ') || '—'}</td>
            <td className="lg-text-right lg-nowrap lg-permits-workspace__types-config-td-cell">{canEdit && <><button className="lg-btn--sm" onClick={() => setEdit(t)}>Edit</button> <button className="lg-btn--sm lg-text-danger" onClick={() => delType(t)}>Delete</button></>}</td>
          </tr>
        ))}</tbody>
      </table>
    ),
  }));

  return (
    <div className="lg-p-5">
      {confirmNode}
      <div className="lg-flex lg-justify-between lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-permits-workspace__permit-detail-tone">{types.length} permit types — every permit the council can issue. {canEdit ? 'Click one to edit, or add a new type.' : ''}</div>
        {canEdit && <button className="lg-btn" onClick={() => setEdit({})}>+ New permit type</button>}
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {/* A council with permit types in one category only gets no strip: a tab
          set of one is a label pretending to be a control. */}
      {tabs.length > 1
        ? <ScreenTabs tabs={tabs} remember="permit-types" />
        : tabs.map((t) => <div key={t.key}>{t.render()}</div>)}
      {edit && <TypeForm type={edit.id ? edit : null} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
// Render one type-defined field as an input bound to a value.
/* THE FIELD'S LABEL IS ON THE SCREEN, IN A `<div>` NEXT TO IT.
 * The permit detail drawer lays each of a type's fields out as a flex row: a
 * 200px `<div>` holding the label, then the control. There is no `<label>`
 * element, so the label pass in a11y.ts has nothing to associate, and there is
 * no `<table>` or heading strip either, so neither naming rule reaches these.
 * Chromium therefore computed an EMPTY name and a screen reader announced
 * "edit, blank" on a permit's Public liability expiry and Risk rating.
 *
 * The name written here is the author's own label text, the words the sighted
 * user is already reading beside the box; nothing is invented. Where a field
 * carries no label at all this writes nothing, and the control is left visibly
 * failing an audit rather than quietly given a made-up name. */
/* `field` is how one of the council's own custom fields joins the required-field
   rule in Dialog.tsx: whatever require() returned is spread onto whichever
   control this field's type draws, so a refused press can name the council's own
   wording and put the cursor in the right box. */
function FieldInput({ f, value, onChange, disabled, field }: { f: any; value: any; onChange: (v: any) => void; disabled?: boolean; field?: Record<string, unknown> }) {
  const name = String(f.label || f.formLabel || '').trim() || undefined;
  const p = field || {};
  if (f.fieldType === 'checkbox') return <input {...p} type="checkbox" aria-label={name} checked={!!value} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />;
  if (f.fieldType === 'textarea') return <textarea {...p} className="lg-input lg-flex-1 lg-permits-workspace__field-input-textarea" aria-label={name} disabled={disabled} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
  if (f.fieldType === 'select') return <select {...p} className="lg-input lg-flex-1" aria-label={name} disabled={disabled} value={value ?? ''} onChange={(e) => onChange(e.target.value)}><option value="">— Select —</option>{(f.options || []).map((o: string) => <option key={o} value={o}>{o}</option>)}</select>;
  const t = f.fieldType === 'number' ? 'number' : f.fieldType === 'date' ? 'date' : 'text';
  return <input {...p} type={t} className="lg-input lg-flex-1" aria-label={name} disabled={disabled} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
}

// Manage the custom fields a permit type collects (add / edit / delete).
function TypeFieldsManager({ typeId }: { typeId: string }) {
  const [fields, setFields] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Swallowed: "this permit type collects the standard details only" is an
  // answer, and a failed read must not give it.
  const load = () => api.permitTypeFields(typeId).then((fs) => { setFields(fs); setErr(null); }).catch((e: any) => setErr(`The fields on this permit type could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [typeId]);
  const { ask, node: confirmNode } = useConfirm();
  async function del(f: any) {
    if (await ask({
      title: `Delete the field "${f.label}"?`,
      consequence: 'The question stops being asked on this permit type, in the office and in the resident app. Answers already saved on existing permits stay on those records but are no longer shown. Adding the field back means re-entering its label, type and options.',
      confirmLabel: 'Delete the field',
      danger: true,
    }) === null) return;
    try { await api.permitDeleteTypeField(f.id); load(); } catch (e: any) { setErr(e.message || String(e)); }
  }
  const TYPE_LABEL: Record<string, string> = { text: 'Text', textarea: 'Long text', number: 'Number', date: 'Date', select: 'Dropdown', checkbox: 'Tick box' };
  return (
    <div className="lg-mt-4 lg-pt-3 lg-permits-workspace__lodge-form-box-2">
      {confirmNode}
      <div className="lg-flex lg-justify-between lg-items-center lg-mb-2">
        <div className="lg-fw-700 lg-text-brand lg-fs-base">Fields collected on this permit</div>
        <button className="lg-permits-workspace__lodge-form-mini-link" onClick={() => setEdit({ fieldType: 'text' })}>+ Add field</button>
      </div>
      <div className="lg-hint lg-mb-2 lg-permits-workspace__type-fields-manager-box">These appear on the permit application for this type (e.g. a “Performance type” dropdown for busking). Answers are saved on the permit. A field is asked in the resident app as well unless you clear “Ask in public app” on it.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {fields.length === 0 ? <div className="lg-text-muted lg-fs-md">No extra fields — this permit type collects the standard details only.</div> : (
        <table className="lg-w-full lg-collapse lg-fs-md">
          <tbody>{fields.map((f) => (
            <tr key={f.id}>
              <td className="lg-permits-workspace__types-config-td-cell"><b>{f.label}</b>{f.required && <span className="lg-text-danger"> *</span>}<div className="lg-text-muted lg-fs-xs">{f.code}</div></td>
              <td className="lg-permits-workspace__types-config-td-cell">{TYPE_LABEL[f.fieldType] || f.fieldType}{f.fieldType === 'select' && f.options?.length ? ` (${f.options.length})` : ''}
                {/* Which questions a resident actually gets asked is the thing an
                    officer comes to this list to check, so it is on the list and
                    not only inside each field's editor. */}
                {f.showPublic === false && <div className="lg-text-muted lg-fs-xs">{f.required ? 'asked in the app (required)' : 'office only'}</div>}</td>
              <td className="lg-text-right lg-nowrap lg-permits-workspace__types-config-td-cell"><button className="lg-btn--sm" onClick={() => setEdit(f)}>Edit</button> <button className="lg-btn--sm lg-text-danger" onClick={() => del(f)}>Delete</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {edit && <TypeFieldForm typeId={typeId} field={edit.id ? edit : null} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
function TypeFieldForm({ typeId, field, onClose, onSaved }: { typeId: string; field: any | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(field ? { ...field, options: (field.options || []).join('\n') } : { fieldType: 'text', required: false, options: '' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setBusy(true); setErr(null);
    try { await api.permitSaveTypeField({ ...f, permitTypeId: typeId, options: f.options }); onSaved(); }
    catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <Modal title={field ? `Edit field — ${field.label}` : 'Add field'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Save field</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label" htmlFor={form.id('label')}>Field label<RequiredMark /></label>
      <input {...form.require('label', 'Field label', f.label)} className="lg-input" value={f.label || ''} onChange={(e) => setF((s: any) => ({ ...s, label: e.target.value }))} placeholder="e.g. Performance type" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Field type</label>
          <select className="lg-input" value={f.fieldType} onChange={(e) => setF((s: any) => ({ ...s, fieldType: e.target.value }))}>
            <option value="text">Text</option><option value="textarea">Long text</option><option value="number">Number</option>
            <option value="date">Date</option><option value="select">Dropdown</option><option value="checkbox">Tick box</option>
          </select>
        </div>
        <div className="lg-flex lg-items-end lg-permits-workspace__type-field-form-w-150"><label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!f.required} onChange={(e) => setF((s: any) => ({ ...s, required: e.target.checked }))} /> Required</label></div>
        {/* The same tick, in the same words, as a service request type's
            questions — "Ask in public app" — because it is the same decision and
            an officer who has learned it on one screen has learned it on both.
            Every permit field was asked of residents until now, including the
            ones written for the assessing officer. */}
        <div className="lg-flex lg-items-end lg-permits-workspace__type-field-form-w-170"><label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={f.showPublic !== false} onChange={(e) => setF((s: any) => ({ ...s, showPublic: e.target.checked }))} /> Ask in public app</label></div>
      </div>
      <div className="lg-hint lg-permits-workspace__lodge-form-box">{f.showPublic === false
        ? (f.required ? 'Required fields are asked in the app whatever this says, otherwise nobody could lodge this permit type. Clear “Required” as well to keep this question for the office.' : 'Asked on the counter lodgement form only. The resident never sees this question, and their own application is never held up by it.')
        : 'Asked on the resident app’s application form as well as at the counter. Clear it for a question meant for the assessing officer or the inspector.'}</div>
      {f.fieldType === 'select' && (<><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Dropdown options (one per line)</label>
        <textarea className="lg-input lg-permits-workspace__type-field-form-textarea" value={f.options || ''} onChange={(e) => setF((s: any) => ({ ...s, options: e.target.value }))} placeholder={'Singing\nMusical instrument\nCircus skills'} /></>)}
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Help text (optional)</label>
      <input className="lg-input" value={f.helpText || ''} onChange={(e) => setF((s: any) => ({ ...s, helpText: e.target.value }))} />
    </Modal>
  );
}

function TypeForm({ type, onClose, onSaved }: { type: any | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(type || { category: 'roads', isActive: true, defaultFee: 0 });
  const [fees, setFees] = useState<any[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  // Swallowed: the fee this permit type charges by default is chosen from here.
  useEffect(() => { api.fees({ activeOnly: '1' }).then(setFees).catch((e: any) => setErr(`The fees could not be loaded, so no default fee can be chosen for this type. ${e?.message || String(e)}`.trim())); }, []);
  const linkedFee = fees.find((x) => x.id === f.feeId);
  const form = useDialogForm();
  async function save() { setBusy(true); setErr(null); try { await api.permitSaveType(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title={type ? `Edit ${type.name}` : 'New permit type'} onClose={onClose} wide
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Save</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label" htmlFor={form.id('name')}>Name<RequiredMark /></label><input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Category</label><select className="lg-input" value={f.category} onChange={(e) => setF((s: any) => ({ ...s, category: e.target.value }))}>{CATEGORIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Statutory reference</label><input className="lg-input" value={f.statutoryReference || ''} onChange={(e) => setF((s: any) => ({ ...s, statutoryReference: e.target.value }))} placeholder="e.g. s68 LGA 1993" /></div>
      </div>
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Fee (from the Fees &amp; Charges schedule)</label>
      <select className="lg-input" value={f.feeId || ''} onChange={(e) => setF((s: any) => ({ ...s, feeId: e.target.value || null }))}>
        <option value="">— not linked (use the manual fee below) —</option>
        {fees.map((x) => <option key={x.id} value={x.id}>{x.name}{x.amount != null ? ` — ${fmtMoney(x.amount)}` : ''}{x.moduleCode ? ` · ${x.moduleCode}` : ''}</option>)}
      </select>
      <div className="lg-hint lg-permits-workspace__lodge-form-box">{linkedFee ? `Linked — the amount (${fmtMoney(linkedFee.amount)}) and GL account (${linkedFee.glAccountCode}) come from the fee schedule, so they stay in sync with the adopted fees.` : 'Link a fee so the amount and revenue account come from the one adopted schedule. Otherwise the manual fee below is used (posts to 4400).'}</div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-permits-workspace__type-form-w-130"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Manual fee</label><input type="number" className={`lg-input ${(linkedFee) ? 'lg-permits-workspace__input-i6--v1a' : 'lg-permits-workspace__input-i6--v1b'}`} disabled={!!linkedFee} value={f.defaultFee ?? 0} onChange={(e) => setF((s: any) => ({ ...s, defaultFee: e.target.value }))} /></div>
        <div className="lg-permits-workspace__type-form-w-130"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Term (months)</label><input type="number" className="lg-input" value={f.termMonths ?? ''} onChange={(e) => setF((s: any) => ({ ...s, termMonths: e.target.value }))} placeholder="blank = none" /></div>
      </div>
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Description</label><textarea className="lg-input lg-permits-workspace__type-form-textarea" value={f.description || ''} onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} />
      <div className="lg-flex lg-gap-5 lg-mt-2">
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!f.requiresProperty} onChange={(e) => setF((s: any) => ({ ...s, requiresProperty: e.target.checked }))} /> Requires a property</label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!f.requiresInspection} onChange={(e) => setF((s: any) => ({ ...s, requiresInspection: e.target.checked }))} /> Requires inspection</label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF((s: any) => ({ ...s, isActive: e.target.checked }))} /> Active</label>
      </div>

      {/* WHAT THIS TYPE ASKS FOR, IN THE COUNCIL'S OWN WORDS — here, beside the
          fee, the term and the fields, because that is where this type is
          already being configured and the questions it asks are one more fact
          about it rather than an errand on another screen.

          Every box may be left blank. Blank does NOT mean an unlabelled
          question: the API fills it from the type's category (PermitsService,
          WORDING_BY_CATEGORY), and the placeholder below shows what a resident
          is being asked in the meantime. That is deliberate, so a permit type
          created next year is never born asking about "works" the way every
          type did before this. */}
      <div className="lg-mt-4 lg-pt-3 lg-permits-workspace__lodge-form-box-2">
        <div className="lg-fw-700 lg-text-brand lg-fs-base">What the application form asks</div>
        <div className="lg-hint lg-mt-1" >The words on the resident app's application form AND on the counter lodgement form, so the two collect the same thing. Leave a box empty to use the wording shown in it.</div>
        <label className="lg-mt-2 lg-flex lg-gap-2 lg-items-center lg-fs-md">
          {/* Untouched, this stays unset and the API decides from the category:
              no free-text place question where one of the applicant's own
              properties is already required, and never for animals. Ticking or
              clearing it makes the answer the council's. */}
          <input type="checkbox"
            checked={f.asksLocation == null ? (type?.wording?.asksLocation ?? (f.category !== 'animals' && !f.requiresProperty)) : f.asksLocation === true}
            onChange={(e) => setF((s: any) => ({ ...s, asksLocation: e.target.checked }))} /> Ask where the permit applies (free text)
        </label>
        <div className="lg-hint lg-mt-1" >Clear this for a permit with no second place to ask about, such as a companion animal registration or a mobility parking permit. Separate from “Requires a property” above: that one asks which of the applicant’s properties, this one asks somewhere else entirely.</div>
        {(f.asksLocation == null ? (type?.wording?.asksLocation ?? (f.category !== 'animals' && !f.requiresProperty)) : f.asksLocation === true) && (
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Place question</label><input className="lg-input" value={f.locationLabel || ''} onChange={(e) => setF((s: any) => ({ ...s, locationLabel: e.target.value }))} placeholder={type?.wording?.locationLabel || 'e.g. Where the skip bin will stand'} /></div>
            <div className="lg-permits-workspace__div-i7"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Example under it</label><input className="lg-input" value={f.locationHint || ''} onChange={(e) => setF((s: any) => ({ ...s, locationHint: e.target.value }))} placeholder={type?.wording?.locationHint || 'e.g. Street address, and whether it goes on the road or the footpath'} /></div>
          </div>
        )}
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Description question</label><input className="lg-input" value={f.descriptionLabel || ''} onChange={(e) => setF((s: any) => ({ ...s, descriptionLabel: e.target.value }))} placeholder={type?.wording?.descriptionLabel || 'e.g. What work is being done'} /></div>
          <div className="lg-permits-workspace__div-i7"><label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Example under it</label><input className="lg-input" value={f.descriptionHint || ''} onChange={(e) => setF((s: any) => ({ ...s, descriptionHint: e.target.value }))} placeholder={type?.wording?.descriptionHint || 'e.g. The work, how deep it goes, and how long the surface will be open'} /></div>
        </div>
        <label className="lg-block lg-permits-workspace__lodge-form-lbl-label">Heading over this type’s own questions</label>
        <input className="lg-input" value={f.detailsHeading || ''} onChange={(e) => setF((s: any) => ({ ...s, detailsHeading: e.target.value }))} placeholder={type?.wording?.detailsHeading || 'e.g. About the works'} />
      </div>

      {type?.id
        ? <TypeFieldsManager typeId={type.id} />
        : <div className="lg-hint lg-mt-4 lg-pt-3 lg-permits-workspace__lodge-form-box-2">Save this permit type first, then re-open it to add the fields a permit of this type should collect.</div>}
      {/* WHERE THIS KIND OF PERMIT FILES, decided here beside the fee and the
          term — because that is where the type is already being configured, and
          the classification is one more fact about the type rather than an
          errand on another screen. The SAME panel, with the same picker inside
          it, as the Service Request Type and Application Type forms: a records
          specialist asked for exactly that. Only on a SAVED type: a mapping is
          keyed on a type code that exists. */}
      {type?.id && type.code && <div className="lg-mt-4 lg-pt-3 lg-permits-workspace__lodge-form-box-2">
        <TypeMappingPanel entityCode="permit_type" typeKey={type.code} typeLabel={f.name || 'permit'} />
      </div>}
    </Modal>
  );
}

// ---- Configure Fields entry point (used from the sidebar) -------------------
export function PermitFieldsScreen({ onClose }: { onClose: () => void }) {
  return <FieldDesigner entity="permit" onClose={onClose} onDone={onClose} />;
}

// ---- customer / property typeahead (links to those modules) -----------------
// When `onCreate` is supplied (customer fields), a "+" sits at the end of the
// input and a "Create new customer" row appears in the dropdown, so a permit can
// be lodged for someone not yet in the register without leaving the form.
function Typeahead({ label, value, display, onPick, search, placeholder, onCreate, createLabel }: { label: string; value?: string; display?: string; onPick: (id: string, label: string) => void; search: (q: string) => Promise<Array<{ id: string; label: string }>>; placeholder?: string; onCreate?: (typed: string) => void; createLabel?: string }) {
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<Array<{ id: string; label: string }>>([]);
  const [open, setOpen] = useState(false);
  // DELIBERATE: a typeahead. A failed search offers nothing and the next
  // keystroke asks again; nothing is chosen on anybody's behalf.
  useEffect(() => { if (q.length < 2) { setOpts([]); return; } let live = true; search(q).then((r) => live && setOpts(r)).catch(() => {}); return () => { live = false; }; }, [q]);
  /* The suggestions were a stack of `<div onMouseDown>` in a box that scrolls,
     so a keyboard user could type and reach nothing in the list (WCAG 2.1.1).
     The shared hook in a11y.ts gives it Down / Up / Enter / Escape. */
  const pick = (o: { id: string; label: string }) => { onPick(o.id, o.label); setOpen(false); setQ(''); };
  const keys = useSuggestionKeys(opts, open, pick, () => setOpen(false));
  return (
    <div className="lg-permits-workspace__typeahead-box">
      <label className="lg-block lg-permits-workspace__lodge-form-lbl-label">{label}</label>
      {value && display ? (
        <div className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-permits-workspace__typeahead-panel">
          <span className="lg-flex-1">{display}</span>
          {/* This cross had no name and no title either, so it was announced as
              the codepoint or as nothing at all. */}
          <button className="lg-permits-workspace__permit-detail-mini-x" aria-label={`Clear ${label}`} title={`Clear ${label}`} onClick={() => { onPick('', ''); setQ(''); }}><span aria-hidden="true">✕</span></button>
        </div>
      ) : (
        <>
          <div className="lg-flex lg-gap-2">
            <input className="lg-input lg-flex-1 lg-mb-0" value={q} {...keys.inputProps} placeholder={placeholder || 'Type to search…'} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 160)} />
            {/* A `title` is a DESCRIPTION in Chromium, not a name: this button's
                accessible name was the bare glyph U+FF0B. The words move into
                aria-label and the glyph is marked decorative; the title stays
                for the mouse tooltip. Same defect and same fix as the planning
                typeahead's create button. */}
            {onCreate && <button title={createLabel || 'Create new'} aria-label={createLabel || 'Create new'} className="lg-btn--ghost lg-fs-xl lg-permits-workspace__typeahead-btn" onMouseDown={() => onCreate(q.trim())}><span aria-hidden="true">＋</span></button>}
          </div>
          {open && (opts.length > 0 || (onCreate && q.trim().length >= 2)) && (
            <FloatList className="lg-permits-workspace__floatlist-i16" maxHeight={220}>
              {opts.length > 0 && (
                <div {...keys.listProps} aria-label={`${label} suggestions`}>
                  {opts.map((o, i) => <div key={o.id} {...keys.optionProps(i)} onMouseDown={() => pick(o)}
                    className={`lg-pointer lg-fs-md lg-permits-workspace__typeahead-ruled ${(i === keys.active) ? 'lg-permits-workspace__div-i9--v1a' : ''}`}>{o.label}</div>)}
                </div>
              )}
              {/* Creating a record is an action rather than one of the
                  suggestions, so it is a button below the list. */}
              {onCreate && q.trim().length >= 2 && <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onCreate(q.trim())}
                className="lg-block lg-w-full lg-text-left lg-pointer lg-fs-md lg-text-brand lg-fw-600 lg-permits-workspace__typeahead-btn-2"><span aria-hidden="true">＋ </span>{createLabel || 'Create new'}: “{q.trim()}”</button>}
            </FloatList>
          )}
        </>
      )}
    </div>
  );
}

// ---- small building blocks --------------------------------------------------
function Section({ title, action, children }: { title: string; action?: any; children: any }) {
  return (
    <div className="lg-mt-4 lg-pt-3 lg-permits-workspace__lodge-form-box-2">
      <div className="lg-flex lg-justify-between lg-items-center lg-mb-2">
        <div className="lg-fw-700 lg-text-brand lg-fs-base">{title}</div>{action}
      </div>
      {children}
    </div>
  );
}
function Row({ children }: { children: any }) { return <div className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-permits-workspace__row-ruled">{children}</div>; }
function Empty({ children }: { children: any }) { return <div className="lg-text-muted lg-fs-md lg-permits-workspace__empty-box">{children}</div>; }
/**
 * The module-local modal. Dialog semantics, initial focus, a focus trap, Escape
 * to close and focus restoration all come from `useDialog` — this used to be a
 * bare overlay div with a "×" you could only reach with a mouse.
 */
/* Build 38 (Changes for Claude version 8): one form position across the product. This module's
   forms opened as a centred box; they now open as every other form does, through the shared
   Drawer: a new record as a page where Create Customer opens, an existing one beside the screen. */
function Modal({ title, onClose, children, footer, wide, guided }: { title: string; onClose: () => void; children: any; footer?: any; wide?: boolean; guided?: boolean }) {
  return <Drawer title={title} width={wide ? 900 : 620} onClose={onClose} footer={footer} guided={guided}>{children}</Drawer>;
}
// Configure Permit Types is reached from the left-hand menu, so its list gets
// the canonical register header (lg-th--last) rather than a local style of its own.

// Home landing reuses this module dashboard as a tab.
export { Dashboard as PermitsDashboard };

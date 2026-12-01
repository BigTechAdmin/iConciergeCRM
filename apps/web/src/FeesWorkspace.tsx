import { useEffect, useId, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { MUT, fmtDate, fmtMoney, useFlash, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Drawer } from './Drawer';
import { useConfirm, useDialog, RequiredMark } from './Dialog';
import { DataGrid, GridCol, GridAction, emptyState, EmptyStateLink } from './DataGrid';
import { VenueFeeLinesEditor, VenueFeeWizard } from './VenueWorkspace';
import { CappedRegisterNotice, countUnavailable, type CountState } from './CappedRegisterNotice';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* Fees & Charges — a cross-module fee catalogue with per-financial-year amounts,
 * annual roll-forward (with indexation), flat / per-unit / bond fees, and GST /
 * GL / statutory attributes. Payments (built next) attach to fee charges. */

const MODULES = [
  { code: 'building', label: 'Building & Construction' },
  { code: 'cemeteries', label: 'Cemeteries & Memorials' },
  { code: 'children', label: "Children's & Family Services" },
  { code: 'animals', label: 'Companion Animals' },
  { code: 'planning', label: 'Development & Planning' },
  { code: 'health', label: 'Environmental Health & Food' },
  { code: 'general', label: 'General' },
  { code: 'governance', label: 'Governance & Information (GIPA)' },
  { code: 'library', label: 'Library & Cultural' },
  { code: 'certificates', label: 'Planning Certificates' },
  { code: 'property', label: 'Property' },
  { code: 'rates', label: 'Property & Rates' },
  { code: 'ranger', label: 'Ranger, Parking & Impounding' },
  { code: 'infrastructure', label: 'Roads, Footpaths & Infrastructure' },
  { code: 'requests', label: 'Service Requests' },
  { code: 'tourism', label: 'Tourism, Events & Caravan Parks' },
  { code: 'bookings', label: 'Venue & Facility Hire' },
  { code: 'waste', label: 'Waste & Cleansing' },
  { code: 'water', label: 'Water, Sewer & Trade Waste' },
].sort((a, b) => a.label.localeCompare(b.label));
const moduleLabel = (c: string) => MODULES.find((m) => m.code === c)?.label || c;
const KIND_LABEL: Record<string, string> = { flat: 'Flat', per_unit: 'Per unit', bond: 'Bond (refundable)' };
const GST_LABEL: Record<string, string> = { gst: 'GST (10%)', gst_free: 'GST-free', input_taxed: 'Input-taxed' };
// The private money and date helpers that used to live here are now ui.ts's
// fmtMoney and fmtDate. fmtDate keeps the string arithmetic this screen already
// relied on: dates off the API are date-only columns serialised as ISO
// timestamps, and parsing one to a Date re-reads midnight UTC in the browser's
// zone, which moves a charge raised on the 1st to the 30th west of Greenwich.
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ---- Charges ---------------------------------------------------------------
 * A fee charge is one fee applied to somebody: what was charged, to whom, what
 * it was regarding, and how much of it is still owed. Payments attach to these,
 * and property.fee_charge.status is the register's one source of truth. */
type ChargeStatus = 'outstanding' | 'part_paid' | 'paid' | 'waived' | 'refunded' | 'cancelled';
type FeeCharge = {
  id: string; chargeNumber: string; fee: string; feeCode: string | null; moduleCode: string | null;
  regarding: string | null; customer: string | null; quantity: number | string | null;
  unitAmount: number | string | null; amount: number | string; gstAmount: number | string;
  total: number | string; isBond: boolean; waived: boolean; discountAmount: number | string;
  amountPaid: number | string; balance: number | string | null; status: ChargeStatus; chargedDate: string | null;
};
// Taken from the API's own return type so the two can never drift apart.
type FeeSummary = Awaited<ReturnType<typeof api.feeSummary>>;
const CHARGE_STATUS: Record<ChargeStatus, string> = {
  outstanding: 'Outstanding', part_paid: 'Part paid', paid: 'Paid',
  waived: 'Waived', refunded: 'Refunded', cancelled: 'Cancelled',
};
// Colour REINFORCES the word, it never replaces it: every status cell says what
// it is in plain text, so the register still reads correctly in greyscale, to a
// screen reader, and to the ~8% of male staff with a colour vision deficiency.
const CHARGE_TONE: Record<ChargeStatus, string> = {
  outstanding: 'var(--lg-orange-700-2)', part_paid: 'var(--lg-orange-700-2)', paid: 'var(--lg-green-750)',
  waived: MUT, refunded: MUT, cancelled: 'var(--lg-red-650-2)',
};

/* ---- ONE LIST OF TAB NAMES, READ BY THE HEADING AND BY THE TAB STRIP --------
 * The seven Fees & Charges rows on the menu all open this one component, and it
 * passed no tab to moduleHeader, so the heading on every one of them was the
 * module name, "Fees & Charges". Fees, Charges, Fee Modules, Fee Categories,
 * Fee Structures, the Venue Fee Wizard and Venue Fee Lines all answered the
 * same words to heading navigation and all carried the same document title.
 * WCAG 2.4.6 Headings and Labels (AA), and 2.4.2 Page Titled (A) with it.
 *
 * The names live here rather than only in the tab strip below so the heading
 * and the button a person pressed to get to it cannot say different things.
 * The strip still writes its pairs out by hand, because db/staffnavtest.js
 * reads that literal to prove every tab this workspace declares is reachable
 * from the menu. */
const FEE_TAB_LABEL: Record<string, string> = {
  catalogue: 'Fees', charges: 'Charges', modules: 'Fee Modules', categories: 'Fee Categories',
  structures: 'Fee Structures', venuewizard: 'Venue Fee Wizard', venuelines: 'Venue Fee Lines',
};

export function FeesWorkspace({ canEdit = true, tab = 'catalogue' }: { canEdit?: boolean; tab?: string }) {
  const [years, setYears] = useState<any[]>([]);
  const [fyId, setFyId] = useState('');
  const [moduleFilter, setModuleFilter] = useState('');
  const [rows, setRows] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [modules, setModules] = useState<any[]>([]);
  const [edit, setEdit] = useState<'new' | string | null>(null);
  const [rolling, setRolling] = useState(false);
  const [showCats, setShowCats] = useState(false);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     Four panels on this one screen each timed the same kind of sentence
     differently: 5 seconds, 4 seconds, 4 seconds and 9 seconds. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [reload, setReload] = useState(0);
  const [feeTab, setFeeTab] = useState(tab);
  const [summary, setSummary] = useState<FeeSummary | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  useEffect(() => setFeeTab(tab), [tab]);
  /* Every load on this workspace was swallowed, so a fee catalogue that could
     not be read drew an empty register, an empty year picker and no outstanding
     total, all of which read as a council with no fees rather than a screen
     that failed. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const loadModules = () => api.feeModules().then(setModules).catch((e: any) => setLoadErr(`The fee modules could not be loaded. ${e?.message || String(e)}`.trim()));
  /* Reloaded here rather than inside the Charges tab because the outstanding
   * figure is shown on two tabs, and it returns the reloaded summary so the tab
   * that cancelled a charge can announce the new total in the same breath. */
  const loadSummary = (): Promise<FeeSummary | null> =>
    api.feeSummary().then((s) => { setSummary(s); return s; }).catch((e: any) => { setLoadErr(`The fee totals could not be loaded, so none are shown. ${e?.message || String(e)}`.trim()); return null; });

  useEffect(() => { api.feeYears().then((y) => { setYears(y); const cur = y.find((x) => x.isCurrent) || y[y.length - 1]; if (cur && !fyId) setFyId(cur.id); }).catch((e: any) => setLoadErr(`The financial years could not be loaded, so no year can be chosen. ${e?.message || String(e)}`.trim())); api.feeCategories().then(setCats).catch((e: any) => setLoadErr(`The fee categories could not be loaded. ${e?.message || String(e)}`.trim())); loadModules(); loadSummary(); /* eslint-disable-next-line */ }, []);
  useEffect(() => { if (fyId) api.fees({ financialYearId: fyId, module: moduleFilter || undefined }).then((r) => { setRows(r); setLoadErr(null); }).catch((e: any) => { setRows([]); setLoadErr(`The fees could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); }); }, [fyId, moduleFilter, reload]);
  const flash = (m: string) => setFlash(m);
  const refresh = (m?: string) => { setReload((k) => k + 1); api.feeCategories().then(setCats).catch((e: any) => setLoadErr(`The fee categories could not be refreshed. ${e?.message || String(e)}`.trim())); if (m) flash(m); };
  const curYear = years.find((y) => y.id === fyId);

  const cols: GridCol[] = [
    { key: 'feeCode', label: 'Code', width: 130 },
    { key: 'name', label: 'Fee' },
    { key: 'moduleCode', label: 'Module', render: (r) => moduleLabel(r.moduleCode) },
    { key: 'category', label: 'Category', render: (r) => r.category || '—' },
    { key: 'feeKind', label: 'Type', render: (r) => KIND_LABEL[r.feeKind] + (r.feeKind === 'per_unit' && r.unitLabel ? ` (${r.unitLabel})` : '') },
    { key: 'amount', label: `Amount ${curYear ? curYear.code : ''}`, align: 'right' as const, render: (r) => r.amount == null ? <span className="lg-fees-workspace__tone">not set</span> : fmtMoney(r.amount), value: (r) => r.amount ?? -1 },
    { key: 'gstTreatment', label: 'GST', render: (r) => GST_LABEL[r.gstTreatment] },
    { key: 'isStatutory', label: 'Statutory', render: (r) => r.isStatutory ? '✓' : '', value: (r) => r.isStatutory ? 1 : 0 },
    { key: 'isActive', label: 'Active', render: (r) => r.isActive ? '✓' : <span className="lg-fees-workspace__tone-2">inactive</span>, value: (r) => r.isActive ? 1 : 0 },
  ];
  const actions: GridAction[] = [
    { label: 'Edit', onClick: (r) => setEdit(r.id) },
    /* A REFUSED DELETE IS NOT A FAILED READ. This used to call `setLoadErr`,
       which is the state handed to `DataGrid error=`, so a refused delete could
       take the place of the register's own message — and on an empty register it
       was drawn in the grid's body as though it explained why there were no rows.
       It goes to the failure half of useFlash instead: red, role="alert", and it
       does not clear itself. */
    { label: 'Delete', onClick: async (r) => {
      if (await ask({
        title: `Delete the fee "${r.name}"?`,
        consequence: 'The fee comes off the adopted schedule for every year it was priced in, and it can no longer be charged or picked anywhere in the product. This is only allowed while the fee has never been charged, and it cannot be undone. Make the fee inactive instead if you want to keep its history.',
        confirmLabel: 'Delete the fee',
        danger: true,
      }) === null) return;
      try { await api.deleteFee(r.id); refresh('Fee deleted.'); } catch (e: any) { setFlash(`That fee was not deleted. ${e?.message || String(e)}`.trim(), 'fail'); }
    }, hide: (r) => !canEdit },
  ];

  return (
    <div className="lg-app">
      {confirmNode}
      <ScreenTitleBar {...moduleHeader('Fees & Charges', FEE_TAB_LABEL[feeTab] || FEE_TAB_LABEL.catalogue)} />
      <div className="lg-p-5">
        <div className="lg-inline-flex lg-p-1 lg-mb-5 lg-wrap lg-fees-workspace__box">
          {[['catalogue', FEE_TAB_LABEL.catalogue], ['charges', FEE_TAB_LABEL.charges], ['modules', FEE_TAB_LABEL.modules], ['categories', FEE_TAB_LABEL.categories], ['structures', FEE_TAB_LABEL.structures], ['venuewizard', FEE_TAB_LABEL.venuewizard], ['venuelines', FEE_TAB_LABEL.venuelines]].map(([k, l]) => (
            <button key={k} onClick={() => setFeeTab(k)} className={`lg-pointer lg-fs-md lg-fw-600 lg-fees-workspace__btn ${(feeTab === k) ? 'lg-fees-workspace__button-i1--v1a' : 'lg-fees-workspace__button-i1--v1b'}`}>{l}</button>
          ))}
        </div>
        {feeTab === 'charges' && <FeeChargesTab canEdit={canEdit} modules={modules} summary={summary} onChanged={loadSummary} />}
        {feeTab === 'venuewizard' && <VenueFeeWizard canEdit={canEdit} />}
        {feeTab === 'venuelines' && <VenueFeeLinesEditor canEdit={canEdit} />}
        {feeTab === 'structures' && <FeeStructures canEdit={canEdit} />}
        {/* Both of these empty states end "Add these before the fees", and the
            fees are the Fee Catalogue tab of this same screen, so each is handed
            the tab setter. Same module and same screen, so there is no second
            permission to check. */}
        {feeTab === 'modules' && <FeeModulesTab canEdit={canEdit} modules={modules} onChanged={() => { loadModules(); }} onGoCatalogue={() => setFeeTab('catalogue')} />}
        {feeTab === 'categories' && <FeeCategoriesTab canEdit={canEdit} cats={cats} modules={modules} onChanged={() => refresh()} onGoCatalogue={() => setFeeTab('catalogue')} />}
        {feeTab === 'catalogue' && <>
        {flashRegion}

        {/* What a revenue officer comes here to find out. Fees is the tab this
          * module opens on, so the money still owed is stated here rather than
          * only inside the seventh tab, where nobody would go looking for it.
          * It is hidden while no charge has ever been raised: an outstanding
          * total of nil for a register with nothing in it is not news, it is a
          * line of furniture pointing at an empty screen. */}
        {summary && summary.charges.count > 0 && (
          <div className="lg-flex lg-items-center lg-gap-3 lg-wrap lg-mb-4 lg-fees-workspace__panel">
            <span className="lg-fs-base lg-fees-workspace__tone-3">
              <b className={`lg-fs-lg ${(Number(summary.charges.outstanding) > 0) ? 'lg-fees-workspace__b-i2--v1a' : 'lg-fees-workspace__b-i2--v1b'}`}>{fmtMoney(summary.charges.outstanding)}</b>
              {' '}outstanding across {plural(summary.charges.unpaid, 'unpaid charge')}, from {plural(summary.charges.count, 'charge')} raised.
            </span>
            <button className="lg-btn--sm" onClick={() => setFeeTab('charges')}>Open the charges register</button>
          </div>
        )}

        <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-4">
          <label className="lg-fs-md lg-fees-workspace__tone-3">Fee schedule year</label>
          <select className="lg-input lg-mb-0 lg-fees-workspace__w-150" value={fyId} onChange={(e) => setFyId(e.target.value)}>
            {years.map((y) => <option key={y.id} value={y.id}>{y.code}{y.isCurrent ? ' (current)' : ''}</option>)}
          </select>
          <select aria-label="Filter by module" className="lg-input lg-mb-0 lg-fees-workspace__w-200" value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)}>
            <option value="">All modules</option>
            {(modules.length ? modules.map((m) => ({ code: m.code, label: m.name })) : MODULES).map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}
          </select>
          <div className="lg-flex-1" />
          {canEdit && <button className="lg-btn--ghost" onClick={() => setShowCats(true)}>Categories</button>}
          {canEdit && <button className="lg-btn--ghost" onClick={() => setRolling(true)}>↻ Roll to next year</button>}
        </div>

        {loadErr && <div className="lg-err" role="alert">{loadErr}</div>}
        <DataGrid gridId="fees-register" columns={cols} rows={rows} actions={actions} error={loadErr}
          createLabel={canEdit ? 'New fee' : undefined} onCreate={canEdit ? () => setEdit('new') : undefined}
          onRowClick={(r) => setEdit(r.id)} empty={emptyState('No fees for this year and module yet.', 'A fee is one priced item in the council\'s adopted schedule. Add them here, or copy last year\'s schedule forward when the new one is adopted.')} />
        </>}
      </div>

      {edit && <FeeDrawer id={edit === 'new' ? null : edit} cats={cats} modules={modules} years={years} fyId={fyId} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); refresh(m); }} />}
      {rolling && <RollForwardDrawer years={years} defaultSource={fyId} onClose={() => setRolling(false)} onDone={(m, newFyId) => { setRolling(false); api.feeYears().then(setYears); if (newFyId) setFyId(newFyId); refresh(m); }} />}
      {showCats && <CategoriesDrawer cats={cats} onClose={() => setShowCats(false)} onChanged={() => refresh()} />}
    </div>
  );
}

const emptyLine = () => ({ glCode: '', glNumber: '', startDate: '', endDate: '', amountExGst: '', gstAmount: '', amountIncGst: '', pensionerDiscount: '', pensionerGst: '', bond: '' });
function FeeDrawer({ id, cats, modules, years, fyId, onClose, onSaved }: { id: string | null; cats: any[]; modules: any[]; years: any[]; fyId: string; onClose: () => void; onSaved: (m: string) => void; }) {
  const isEdit = !!id;
  const [f, setF] = useState<any>({ feeKind: 'flat', gstTreatment: 'gst_free', moduleCode: 'general', allowWaiver: true, isActive: true });
  const [line, setLine] = useState<any>(emptyLine());
  const [glOpts, setGlOpts] = useState<any[]>([]);
  const [schedule, setSchedule] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const curYear = years.find((y) => y.id === fyId);
  const modList = modules.length ? modules.map((m) => ({ code: m.code, label: m.name })) : MODULES;

  // Swallowed: the GL numbers fill the account picker on a fee line. An empty
  // list reads as a council with no GL accounts mapped for fees.
  useEffect(() => { api.feeGlNumbers().then(setGlOpts).catch((e: any) => setError(`The GL numbers could not be loaded, so none can be chosen on this fee. ${e?.message || String(e)}`.trim())); }, []);
  useEffect(() => {
    if (id) api.fee(id).then((d) => {
      setF(d); setSchedule(d.schedule || []);
      const cur = (d.schedule || []).find((s: any) => s.financialYearId === fyId);
      if (cur) setLine({
        glCode: cur.glCode || '', glNumber: cur.glNumber || '', startDate: cur.startDate || '', endDate: cur.endDate || '',
        amountExGst: cur.amountExGst ?? cur.amount ?? '', gstAmount: cur.gstAmount ?? '', amountIncGst: cur.amountIncGst ?? '',
        pensionerDiscount: cur.pensionerDiscount ?? '', pensionerGst: cur.pensionerGst ?? '', bond: cur.bond ?? '',
      });
      else setLine(emptyLine());
    }).catch((e) => setError(String(e.message || e)));
  }, [id, fyId]);

  // Keep the GST maths in step: inc = ex + gst; suggest 10% GST when the fee is
  // GST-applicable and no GST has been typed.
  const setLn = (k: string, v: any) => setLine((p: any) => {
    const n = { ...p, [k]: v };
    const ex = parseFloat(n.amountExGst), gst = parseFloat(n.gstAmount);
    if (k === 'amountExGst') {
      if (f.gstTreatment === 'gst' && !isNaN(ex) && (p.gstAmount === '' || p.gstAmount === p.amountIncGst)) n.gstAmount = String(Math.round(ex * 10) / 100);
    }
    const ex2 = parseFloat(n.amountExGst), gst2 = parseFloat(n.gstAmount);
    if ((k === 'amountExGst' || k === 'gstAmount') && !isNaN(ex2)) n.amountIncGst = String(Math.round((ex2 + (isNaN(gst2) ? 0 : gst2)) * 100) / 100);
    return n;
  });

  async function save() {
    setSaving(true); setError(null);
    try {
      const dto = { ...f, moduleId: (modules.find((m) => m.code === f.moduleCode)?.id) || f.moduleId, financialYearId: fyId,
        amount: line.amountExGst === '' ? undefined : Number(line.amountExGst) };
      const r = await api.saveFee(dto);
      // persist the full "Fee For Financial Year" line for this year
      const hasLine = ['amountExGst', 'gstAmount', 'amountIncGst', 'glCode', 'glNumber', 'startDate', 'endDate', 'pensionerDiscount', 'pensionerGst', 'bond'].some((k) => line[k] !== '' && line[k] != null);
      if (hasLine) await api.saveFeeSchedule(r.id, { financialYearId: fyId, ...line });
      onSaved(isEdit ? 'Fee updated.' : 'Fee created.');
    } catch (e: any) { setError(e.message || String(e)); } finally { setSaving(false); }
  }

  return (
    <Drawer width={620} onClose={onClose} title={isEdit ? `Edit fee${f.feeCode ? ` — ${f.feeCode}` : ''}` : 'New fee'}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={saving} onClick={save}>{saving ? 'Saving…' : (isEdit ? 'Save fee' : 'Create fee')}</button></>}>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        <div className="lg-field"><label className="lg-label">Fee name<RequiredMark /></label>
          <input className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Planning Certificate s10.7(2)" /></div>
        {!isEdit && <div className="lg-field"><label className="lg-label">Code (optional)</label>
          <input className="lg-input" value={f.feeCode || ''} onChange={(e) => set('feeCode', e.target.value)} placeholder="auto-generated from the name if blank" /></div>}
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-label">Fee module</label>
            <select className="lg-input" value={f.moduleCode} onChange={(e) => set('moduleCode', e.target.value)}>{modList.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}</select></div>
          <div className="lg-field lg-flex-1" ><label className="lg-label">Category</label>
            <select className="lg-input" value={f.categoryId || ''} onChange={(e) => set('categoryId', e.target.value)}>
              <option value="">— none —</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-label">Fee type</label>
            <select className="lg-input" value={f.feeKind} onChange={(e) => set('feeKind', e.target.value)}>
              <option value="flat">Flat fee</option><option value="per_unit">Per unit (× quantity)</option><option value="bond">Refundable bond</option></select></div>
          {f.feeKind === 'per_unit' && <div className="lg-field lg-flex-1" ><label className="lg-label">Unit label</label>
            <input className="lg-input" value={f.unitLabel || ''} onChange={(e) => set('unitLabel', e.target.value)} placeholder="e.g. per hour / per page" /></div>}
        </div>
        <div className="lg-field lg-flex-1" ><label className="lg-label">GST treatment</label>
          <select className="lg-input" value={f.gstTreatment} onChange={(e) => set('gstTreatment', e.target.value)} disabled={f.feeKind === 'bond'}>
            <option value="gst_free">GST-free</option><option value="gst">GST (10%)</option><option value="input_taxed">Input-taxed</option></select></div>

        {/* ------- Fee For Financial Year (iConcierge-style detailed line) ------- */}
        <div className="lg-p-4 lg-mt-2 lg-fees-workspace__fee-drawer-panel">
          <div className="lg-group-head lg-mt-0" >Fee for financial year — {curYear ? curYear.code : 'current year'}</div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-field lg-flex-1 lg-mb-3" ><label className="lg-label">General Ledger Code</label>
              <input className="lg-input" value={line.glCode} onChange={(e) => setLn('glCode', e.target.value)} placeholder="e.g. GL" /></div>
            <div className="lg-field lg-mb-3 lg-fees-workspace__div-i3"><label className="lg-label">General Ledger Number</label>
              <select className="lg-input" value={line.glNumber} onChange={(e) => setLn('glNumber', e.target.value)}>
                <option value="">— select —</option>
                {glOpts.map((g) => <option key={g.code} value={g.code}>{g.code} — {g.name}</option>)}
              </select></div>
          </div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-field lg-flex-1 lg-mb-3" ><label className="lg-label">Start date</label>
              <DateInput type="date" className="lg-input" value={line.startDate} onChange={(e) => setLn('startDate', e.target.value)} /></div>
            <div className="lg-field lg-flex-1 lg-mb-3" ><label className="lg-label">End date</label>
              <DateInput type="date" className="lg-input" value={line.endDate} onChange={(e) => setLn('endDate', e.target.value)} /></div>
          </div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-field lg-flex-1 lg-mb-3" ><label className="lg-label">Amount ex GST</label>
              <input type="number" step="0.01" className="lg-input" value={line.amountExGst} onChange={(e) => setLn('amountExGst', e.target.value)} placeholder="0.00" /></div>
            <div className="lg-field lg-flex-1 lg-mb-3" ><label className="lg-label">GST</label>
              <input type="number" step="0.01" className="lg-input" value={line.gstAmount} onChange={(e) => setLn('gstAmount', e.target.value)} placeholder="0.00" /></div>
            <div className="lg-field lg-flex-1 lg-mb-3" ><label className="lg-label">Amount inc GST</label>
              <input type="number" step="0.01" className="lg-input" value={line.amountIncGst} onChange={(e) => setLn('amountIncGst', e.target.value)} placeholder="0.00" /></div>
          </div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-field lg-flex-1 lg-mb-3" ><label className="lg-label">Pensioner discount</label>
              <input type="number" step="0.01" className="lg-input" value={line.pensionerDiscount} onChange={(e) => setLn('pensionerDiscount', e.target.value)} placeholder="0.00" /></div>
            <div className="lg-field lg-flex-1 lg-mb-3" ><label className="lg-label">Pensioner GST</label>
              <input type="number" step="0.01" className="lg-input" value={line.pensionerGst} onChange={(e) => setLn('pensionerGst', e.target.value)} placeholder="0.00" /></div>
            <div className="lg-field lg-flex-1 lg-mb-3" ><label className="lg-label">Bond</label>
              <input type="number" step="0.01" className="lg-input" value={line.bond} onChange={(e) => setLn('bond', e.target.value)} placeholder="0.00" /></div>
          </div>
        </div>

        <div className="lg-field lg-mt-3" ><label className="lg-label">Revenue GL account code</label>
          <input className="lg-input" value={f.glAccountCode || ''} onChange={(e) => set('glAccountCode', e.target.value)} placeholder={f.feeKind === 'bond' ? '2500 (bonds held)' : '4400 (user charges & fees)'} /></div>
        <div className="lg-field"><label className="lg-label">Description / notes</label>
          <textarea className="lg-input lg-fees-workspace__fee-drawer-textarea" value={f.description || ''} onChange={(e) => set('description', e.target.value)} /></div>
        <div className="lg-flex lg-gap-5 lg-wrap">
          <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="checkbox" checked={!!f.isStatutory} onChange={(e) => set('isStatutory', e.target.checked)} /> Statutory (set by regulation)</label>
          <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="checkbox" checked={f.allowWaiver !== false} onChange={(e) => set('allowWaiver', e.target.checked)} /> Can be waived / discounted</label>
          <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => set('isActive', e.target.checked)} /> Active</label>
        </div>
        {isEdit && schedule.length > 0 && (
          <div className="lg-mt-4">
            <div className="lg-group-head">Amounts by year</div>
            <table className="lg-w-full lg-collapse lg-fs-md">
              <tbody>{schedule.map((s) => <tr key={s.financialYearId}><td className="lg-fees-workspace__fee-drawer-cell">{s.yearCode}{s.isCurrent ? ' (current)' : ''}</td><td className="lg-text-right lg-fees-workspace__fee-drawer-cell">{fmtMoney(s.amount)}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </div>
    </Drawer>
  );
}

function RollForwardDrawer({ years, defaultSource, onClose, onDone }: { years: any[]; defaultSource: string; onClose: () => void; onDone: (m: string, newFyId?: string) => void; }) {
  const [sourceId, setSourceId] = useState(defaultSource || (years.find((y) => y.isCurrent)?.id ?? ''));
  const [mode, setMode] = useState<'createNext' | 'existing'>('createNext');
  const [targetId, setTargetId] = useState('');
  const [indexPct, setIndexPct] = useState('3.0');
  const [roundTo, setRoundTo] = useState('0.01');
  const [overwrite, setOverwrite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const src = years.find((y) => y.id === sourceId);

  async function run() {
    setBusy(true); setError(null);
    try {
      const r = await api.rollForwardFees({
        sourceFinancialYearId: sourceId,
        createNext: mode === 'createNext', targetFinancialYearId: mode === 'existing' ? targetId : undefined,
        indexationPercent: Number(indexPct) || 0, roundTo: Number(roundTo), overwrite,
      });
      onDone(`Rolled ${r.feesRolled} fee(s) into ${r.targetYear} at +${r.indexationPercent}%${r.skipped ? ` (${r.skipped} already existed)` : ''}.`, r.targetYearId);
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <Drawer width={560} onClose={onClose} title="Roll fees to the next year"
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy || (mode === 'existing' && !targetId)} onClick={run}>{busy ? 'Rolling…' : 'Roll fees forward'}</button></>}>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        <p className="lg-fs-md lg-mt-0 lg-fees-workspace__tone-3">Copy every active fee's amount from one year into the next, applying an indexation %. This builds next year's adopted Fees &amp; Charges schedule in one step — you can fine-tune individual fees afterwards.</p>
        <div className="lg-field"><label className="lg-label">Copy amounts from</label>
          <select className="lg-input" value={sourceId} onChange={(e) => setSourceId(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}{y.isCurrent ? ' (current)' : ''}</option>)}</select></div>
        <div className="lg-field"><label className="lg-label">Into</label>
          <label className="lg-mb-2 lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="radio" checked={mode === 'createNext'} onChange={() => setMode('createNext')} /> Create the next year automatically {src && <span className="lg-text-muted">(after {src.code})</span>}</label>
          <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="radio" checked={mode === 'existing'} onChange={() => setMode('existing')} /> An existing year:</label>
          {mode === 'existing' && <select aria-label="The existing year to copy the fees into" className="lg-input lg-mt-2" value={targetId} onChange={(e) => setTargetId(e.target.value)}>
            <option value="">— choose a year —</option>{years.filter((y) => y.id !== sourceId).map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select>}
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-label">Indexation %</label>
            <input className="lg-input" type="number" step="0.1" value={indexPct} onChange={(e) => setIndexPct(e.target.value)} />
            <div className="lg-hint">e.g. CPI. Use 0 to copy unchanged.</div></div>
          <div className="lg-field lg-flex-1" ><label className="lg-label">Round to</label>
            <select className="lg-input" value={roundTo} onChange={(e) => setRoundTo(e.target.value)}>
              <option value="0.01">Nearest cent</option><option value="0.05">Nearest 5c</option><option value="0.5">Nearest 50c</option><option value="1">Whole dollar</option></select></div>
        </div>
        <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> Overwrite amounts already set for the target year</label>
      </div>
    </Drawer>
  );
}

function CategoriesDrawer({ cats, onClose, onChanged }: { cats: any[]; onClose: () => void; onChanged: () => void; }) {
  const [rows, setRows] = useState<any[]>(cats);
  const [name, setName] = useState(''); const [mod, setMod] = useState('general');
  const [error, setError] = useState<string | null>(null);
  async function reload() { try { setRows(await api.feeCategories()); onChanged(); } catch (e: any) { setError(e.message || String(e)); } }
  async function add() { if (!name.trim()) return; try { await api.saveFeeCategory({ name: name.trim(), moduleCode: mod }); setName(''); await reload(); } catch (e: any) { setError(e.message || String(e)); } }
  async function del(id: string) { try { await api.deleteFeeCategory(id); await reload(); } catch (e: any) { setError(e.message || String(e)); } }
  return (
    <Drawer width={520} onClose={onClose} title="Fee categories">
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        <div className="lg-flex lg-gap-2 lg-mb-3">
          <input className="lg-input lg-mb-0 lg-flex-1" placeholder="New category name…" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
          <select aria-label="The module the new category belongs to" className="lg-input lg-mb-0 lg-fees-workspace__categories-drawer-w-140" value={mod} onChange={(e) => setMod(e.target.value)}>{MODULES.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}</select>
          <button className="lg-btn" onClick={add}>Add</button>
        </div>
        <table className="lg-w-full lg-collapse lg-fs-md">
          <tbody>{rows.map((c) => (
            <tr key={c.id}><td className="lg-fees-workspace__categories-drawer-cell"><b>{c.name}</b> <span className="lg-text-muted lg-fs-sm">· {moduleLabel(c.moduleCode)}</span></td>
              <td className="lg-text-muted lg-fees-workspace__categories-drawer-cell">{c.feeCount} fees</td>
              <td className="lg-text-right lg-fees-workspace__categories-drawer-cell"><button className="lg-btn--sm" onClick={() => del(c.id)} disabled={c.feeCount > 0}>Delete</button></td></tr>
          ))}</tbody>
        </table>
      </div>
    </Drawer>
  );
}


// ---- Fee Modules tab (maintainable register) -------------------------------
function FeeModulesTab({ canEdit, modules, onChanged, onGoCatalogue }: { canEdit: boolean; modules: any[]; onChanged: () => void; onGoCatalogue: () => void }) {
  const [rows, setRows] = useState<any[]>(modules);
  const [edit, setEdit] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => setRows(modules), [modules]);
  /* Swallowed: the refresh after a save left the register showing what it held
     before the change, with the green banner claiming the change was made. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const reload = (m?: string) => api.feeModules().then((r) => { setRows(r); setErr(null); onChanged(); if (m) setFlash(m); }).catch((e: any) => { setFlash(null); setErr(`The modules could not be re-read, so the list below is from before the change. ${e?.message || String(e)}`.trim()); });
  const cols: GridCol[] = [
    { key: 'name', label: 'Description' },
    { key: 'code', label: 'Code', width: 160, render: (r) => <span className="lg-text-muted lg-fs-sm lg-fees-workspace__fee-modules-tab-text">{r.code}</span> },
    { key: 'feeCount', label: 'Fees', width: 90, align: 'right' as const },
    { key: 'isActive', label: 'Active', width: 90, render: (r) => r.isActive ? '✓' : <span className="lg-fees-workspace__tone-2">inactive</span>, value: (r) => r.isActive ? 1 : 0 },
  ];
  const actions: GridAction[] = [
    { label: 'Edit', onClick: (r) => setEdit(r), hide: () => !canEdit },
    /* A refused delete goes to the failure banner, not to `err`: `err` is the
       state this tab hands to `DataGrid error=`, and a delete that was refused is
       not a statement about whether the register could be read. */
    { label: 'Delete', onClick: async (r) => {
      if (await ask({
        title: `Delete the fee module "${r.name}"?`,
        consequence: `The module goes from the schedule, so no fee can be grouped under "${r.name}" and officers lose that heading when they pick a fee. It cannot be brought back, and a module that still has fees against it will be refused.`,
        confirmLabel: 'Delete the module',
        danger: true,
      }) === null) return;
      try { await api.deleteFeeModule(r.id); reload('Fee module deleted.'); } catch (e: any) { setFlash(`That fee module was not deleted. ${e?.message || String(e)}`.trim(), 'fail'); }
    }, hide: () => !canEdit },
  ];
  return (
    <div>
      {confirmNode}
      {flashRegion}
      {/* ---- SAID ONCE, AND ON AN EMPTY REGISTER SAID BY THE EMPTY STATE ----
          This sentence and the empty state below it explain the same thing, and
          on a council's first day — the only day the register IS empty, and the
          day this screen is read most carefully — both were on screen, one
          above the other, in two weights. A reader comparing two statements of
          one thing looks for the difference between them, and the only
          difference here is that the empty state's version points at the next
          step and this one does not. So on an empty register the empty state is
          the one that survives. Same rule as the documents block. */}
      {rows.length > 0 && <p className="lg-fs-md lg-mt-0 lg-fees-workspace__tone-3">Fee modules group the fee schedule by the area of council that charges it (Service Requests, Venue Bookings, Waste, and so on). Add, rename or remove them here.</p>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <DataGrid gridId="fee-modules" columns={cols} rows={rows} actions={actions} error={err}
        createLabel={canEdit ? 'Add fee module' : undefined} onCreate={canEdit ? () => setEdit({ name: '', sortOrder: 100, isActive: true }) : undefined}
        onRowClick={(r) => canEdit && setEdit(r)} empty={emptyState('No fee modules yet.', <>A module groups the fees that belong to one part of the council, such as Planning or Waste, so an officer sees only their own schedule. Add these before <EmptyStateLink onGo={onGoCatalogue} label="Open the Fee Catalogue">the fees</EmptyStateLink>.</>)} />
      {edit && <ModuleDrawer module={edit} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); reload(m); }} />}
    </div>
  );
}
function ModuleDrawer({ module, onClose, onSaved }: { module: any; onClose: () => void; onSaved: (m: string) => void }) {
  const isEdit = !!module.id;
  const [f, setF] = useState<any>({ ...module });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() {
    setSaving(true); setError(null);
    try { await api.saveFeeModule(f); onSaved(isEdit ? 'Fee module updated.' : 'Fee module created.'); }
    catch (e: any) { setError(e.message || String(e)); } finally { setSaving(false); }
  }
  return (
    <Drawer width={480} onClose={onClose} title={isEdit ? 'Edit fee module' : 'Add fee module'}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={saving} onClick={save}>{saving ? 'Saving…' : (isEdit ? 'Save' : 'Create')}</button></>}>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        <div className="lg-field"><label className="lg-label">Description<RequiredMark /></label>
          <input className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Service Requests" /></div>
        {isEdit && <div className="lg-field"><label className="lg-label">Code</label><input className="lg-input" value={f.code || ''} disabled /></div>}
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-label">Sort order</label>
            <input type="number" className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => set('sortOrder', e.target.value)} /></div>
          <label className="lg-items-end lg-pb-3 lg-flex lg-fees-workspace__module-drawer-chk"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => set('isActive', e.target.checked)} /> Active</label>
        </div>
      </div>
    </Drawer>
  );
}

// ---- Fee Categories tab ----------------------------------------------------
function FeeCategoriesTab({ canEdit, cats, modules, onChanged, onGoCatalogue }: { canEdit: boolean; cats: any[]; modules: any[]; onChanged: () => void; onGoCatalogue: () => void }) {
  const [rows, setRows] = useState<any[]>(cats);
  const [edit, setEdit] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => setRows(cats), [cats]);
  const modList = modules.length ? modules.map((m) => ({ code: m.code, label: m.name })) : MODULES;
  /* Swallowed, same shape as the modules tab above. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const reload = (m?: string) => api.feeCategories().then((r) => { setRows(r); setErr(null); onChanged(); if (m) setFlash(m); }).catch((e: any) => { setFlash(null); setErr(`The categories could not be re-read, so the list below is from before the change. ${e?.message || String(e)}`.trim()); });
  const cols: GridCol[] = [
    { key: 'name', label: 'Category' },
    { key: 'moduleCode', label: 'Fee module', render: (r) => moduleLabel(r.moduleCode) },
    { key: 'feeCount', label: 'Fees', width: 90, align: 'right' as const },
    { key: 'isActive', label: 'Active', width: 90, render: (r) => r.isActive ? '✓' : <span className="lg-fees-workspace__tone-2">inactive</span>, value: (r) => r.isActive ? 1 : 0 },
  ];
  const actions: GridAction[] = [
    { label: 'Edit', onClick: (r) => setEdit(r), hide: () => !canEdit },
    /* Same as the modules tab above: a refused delete is not a failed read. */
    { label: 'Delete', onClick: async (r) => {
      if (await ask({
        title: `Delete the fee category "${r.name}"?`,
        consequence: `The category goes from the schedule, so "${r.name}" is no longer a heading fees can sit under and it disappears from the published schedule. It cannot be brought back, and a category that still has fees against it will be refused.`,
        confirmLabel: 'Delete the category',
        danger: true,
      }) === null) return;
      try { await api.deleteFeeCategory(r.id); reload('Fee category deleted.'); } catch (e: any) { setFlash(`That fee category was not deleted. ${e?.message || String(e)}`.trim(), 'fail'); }
    }, hide: () => !canEdit },
  ];
  return (
    <div>
      {confirmNode}
      {flashRegion}
      {/* Same as the modules tab above: on an empty register the empty state
          says this better, because it also points at the next step. */}
      {rows.length > 0 && <p className="lg-fs-md lg-mt-0 lg-fees-workspace__tone-3">Fee categories group fees within a module (e.g. Casual Hire, Office) and can be used to price by hirer type. Add, rename or remove them here.</p>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <DataGrid gridId="fee-categories" columns={cols} rows={rows} actions={actions} error={err}
        createLabel={canEdit ? 'Add fee category' : undefined} onCreate={canEdit ? () => setEdit({ name: '', moduleCode: 'general', sortOrder: 100, isActive: true }) : undefined}
        onRowClick={(r) => canEdit && setEdit(r)} empty={emptyState('No fee categories yet.', <>A category is the heading a fee sits under in the published schedule, which is how residents and auditors find it. Add these before <EmptyStateLink onGo={onGoCatalogue} label="Open the Fee Catalogue">the fees</EmptyStateLink>.</>)} />
      {edit && <CategoryDrawer2 cat={edit} modList={modList} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); reload(m); }} />}
    </div>
  );
}
function CategoryDrawer2({ cat, modList, onClose, onSaved }: { cat: any; modList: any[]; onClose: () => void; onSaved: (m: string) => void }) {
  const isEdit = !!cat.id;
  const [f, setF] = useState<any>({ ...cat });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() {
    setSaving(true); setError(null);
    try { await api.saveFeeCategory(f); onSaved(isEdit ? 'Fee category updated.' : 'Fee category created.'); }
    catch (e: any) { setError(e.message || String(e)); } finally { setSaving(false); }
  }
  return (
    <Drawer width={480} onClose={onClose} title={isEdit ? 'Edit fee category' : 'Add fee category'}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={saving} onClick={save}>{saving ? 'Saving…' : (isEdit ? 'Save' : 'Create')}</button></>}>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        <div className="lg-field"><label className="lg-label">Category name<RequiredMark /></label>
          <input className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Casual Hire - Venue" /></div>
        <div className="lg-field"><label className="lg-label">Fee module</label>
          <select className="lg-input" value={f.moduleCode || 'general'} onChange={(e) => set('moduleCode', e.target.value)}>{modList.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}</select></div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-label">Sort order</label>
            <input type="number" className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => set('sortOrder', e.target.value)} /></div>
          <label className="lg-items-end lg-pb-3 lg-flex lg-fees-workspace__module-drawer-chk"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => set('isActive', e.target.checked)} /> Active</label>
        </div>
      </div>
    </Drawer>
  );
}

// ---- Charges tab (the register payments attach to) -------------------------
/* WHY THIS TAB HAS NO "RAISE A CHARGE" BUTTON.
 *
 * POST /api/fees/charges exists, and this screen deliberately does not call it.
 * A charge raised outside the payment path is a debt this product cannot then
 * pursue or account for, for three reasons that are in the schema rather than in
 * anybody's opinion:
 *
 *   • property.fee_charge has no due date. Nothing ages it, nothing falls
 *     overdue, and no reminder or notice can ever be produced from it, so the
 *     payer is never told they owe it.
 *   • Raising a charge posts nothing to the general ledger. The journal is
 *     written when a payment is taken, so a charge left outstanding is revenue
 *     this register reports and the ledger has never heard of.
 *   • customer_id is optional on the route, so the one field that makes a debt
 *     chaseable can be left empty and the charge belongs to nobody.
 *
 * Billing somebody who will pay later is already solved in LGERP, and the answer
 * is an accounts receivable invoice: it has a debtor, a due date, an invoice to
 * send, and it posts Dr Debtors / Cr Revenue the moment it is raised. Offering a
 * second, weaker way to do the same thing would mostly produce charges nobody
 * can collect. The empty state below says all of this on the screen, because a
 * register with no create button has to explain where its records come from.
 */

/* Which charges the API will really let go, read off FeesService.cancelCharge
 * and the payment paths that move a charge's status. The UI tests the same
 * things BEFORE offering the action, so an officer is never walked through a
 * confirmation and then handed a rejection by the server. */
function cancelRefusal(c: FeeCharge): string | null {
  if (c.status === 'cancelled') {
    return 'This charge was cancelled already. Cancelling it again would change nothing, and it would read on the register as a second correction of a charge that has already gone.';
  }
  if (Number(c.amountPaid) > 0) {
    return `${fmtMoney(c.amountPaid)} has been receipted against this charge. A charge with money on it cannot be cancelled, because the receipt and its general ledger entry would be left pointing at a charge that no longer exists. Refund the payment in Payment Transactions first, then cancel what is left.`;
  }
  if (c.status === 'refunded') {
    return 'This charge was paid and then refunded in full. The receipt and the refund both stay on the payment register, so the charge has to stay as Refunded to explain them. Cancelling it would remove the only thing here that says money once moved.';
  }
  return null;
}

function FeeChargesTab({ canEdit, modules, summary, onChanged }: {
  canEdit: boolean;
  modules: Array<{ code: string; name: string }>;
  summary: FeeSummary | null;
  onChanged: () => Promise<FeeSummary | null>;
}) {
  const [rows, setRows] = useState<FeeCharge[]>([]);
  const [status, setStatus] = useState('');
  const [mod, setMod] = useState('');
  const [loading, setLoading] = useState(true);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ title: string; body: string } | null>(null);
  const confirm = useConfirm();
  const modList = modules.length ? modules.map((m) => ({ code: m.code, label: m.name })) : MODULES;

  // Status and module narrow what is FETCHED (the route caps at 500 rows), so
  // they are scope controls above the grid. The register's own search stays the
  // column filter row inside it: one search affordance per screen.
  const load = () => {
    setLoading(true);
    return api.feeCharges({ status: status || undefined, module: mod || undefined })
      .then((r) => { setRows(r as FeeCharge[]); setError(null); })
      .catch((e: any) => { setRows([]); setError(e.message || String(e)); })
      .finally(() => setLoading(false));
  };
  /* How many charges the same status and module really match, and what is
     outstanding across all of them rather than across the visible five hundred.
     Its own endpoint, so the register read is untouched, and it follows the two
     scope controls because a count that describes a different set from the rows
     beneath it is worse than no count. A failed count is still not raised as an
     error here — the charges themselves loaded — but it used to be DROPPED into
     `null`, and the screen then fell back to saying nothing about completeness,
     which is the original defect restored by a second request failing.
     `countUnavailable()` keeps the notice and leaves out only the total. See
     CappedRegisterNotice.tsx. */
  const [count, setCount] = useState<CountState<{ totalOutstanding: number }>>(null);
  const loadCount = () => api.feeChargesCount({ status: status || undefined, module: mod || undefined })
    .then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => { load(); setCount(null); loadCount(); /* eslint-disable-next-line */ }, [status, mod]);
  const flash = (m: string) => setFlash(m);

  async function cancel(c: FeeCharge) {
    const refusal = cancelRefusal(c);
    if (refusal) { setNotice({ title: `Charge ${c.chargeNumber} cannot be cancelled`, body: refusal }); return; }
    const payer = c.customer ? `charged to ${c.customer}` : 'with no payer recorded';
    const answer = await confirm.ask({
      title: `Cancel charge ${c.chargeNumber}?`,
      /* The charge is NAMED, with its payer and amount: this is a financial
       * correction, and "are you sure?" over a row somebody may have opened the
       * cog on by mistake is not enough to authorise one. */
      consequence: `${c.fee}, ${payer}, raised ${fmtDate(c.chargedDate)} for ${fmtMoney(c.total)}.`
        + (c.regarding ? ` Regarding: ${c.regarding}.` : '')
        + '\n\nThe charge stops being payable and leaves the outstanding total. It stays on the register as Cancelled so the audit trail is unbroken, and there is no way to reinstate it: if the money turns out to be owed, charge it again.'
        + (c.status === 'waived' ? '\n\nThis charge is currently Waived. Cancelling replaces that, so the register will no longer show that somebody decided to waive it.' : '')
        /* Said out loud because it is a real gap, not a detail: PATCH
         * /api/fees/charges/:id/cancel takes no body, so the API stores who
         * cancelled and when, and nothing at all about why. Asking for a reason
         * here and then dropping it would be worse than not asking. */
        + '\n\nOnly who cancelled it and when are recorded, not why, so write the reason on the record this charge is regarding.',
      confirmLabel: 'Cancel the charge',
      cancelLabel: 'Keep the charge',
      danger: true,
    });
    if (answer === null) return;
    try {
      await api.cancelFeeCharge(c.id);
      await load(); await loadCount();
      const s = await onChanged();
      flash(s
        ? `Charge ${c.chargeNumber} cancelled. ${fmtMoney(s.charges.outstanding)} now outstanding across ${plural(s.charges.unpaid, 'unpaid charge')}.`
        : `Charge ${c.chargeNumber} cancelled.`);
    } catch (e: any) { setError(e.message || String(e)); }
  }

  /* A cancelled charge must never read as money. Both amount columns strike it
   * through and say so off-screen, so the row cannot be skimmed, copied into a
   * revenue figure, or heard as a live charge with a nil balance. */
  const amountCell = (c: FeeCharge, v: any) => c.status === 'cancelled'
    ? <span className="lg-text-muted lg-fees-workspace__fee-charges-tab-text">{fmtMoney(v)}<span className="lg-fees-workspace__fee-charges-tab-sr-only"> (cancelled, not payable)</span></span>
    : fmtMoney(v);

  const cols: GridCol[] = [
    { key: 'chargeNumber', label: 'Charge', width: 120 },
    { key: 'chargedDate', label: 'Raised', width: 105, render: (c: FeeCharge) => fmtDate(c.chargedDate), value: (c: FeeCharge) => c.chargedDate || '' },
    { key: 'fee', label: 'Fee' },
    { key: 'moduleCode', label: 'Module', render: (c: FeeCharge) => c.moduleCode ? moduleLabel(c.moduleCode) : '', value: (c: FeeCharge) => c.moduleCode ? moduleLabel(c.moduleCode) : '' },
    { key: 'regarding', label: 'Regarding', render: (c: FeeCharge) => c.regarding || '' },
    // A charge with no payer can never be chased, so the gap is stated rather
    // than left as an empty cell that reads like a rendering fault.
    { key: 'customer', label: 'Payer', render: (c: FeeCharge) => c.customer || <span className="lg-text-muted lg-italic">not recorded</span>, value: (c: FeeCharge) => c.customer || '' },
    { key: 'total', label: 'Total', align: 'right' as const, width: 110, render: (c: FeeCharge) => amountCell(c, c.total), value: (c: FeeCharge) => Number(c.total) },
    { key: 'amountPaid', label: 'Paid', align: 'right' as const, width: 105, render: (c: FeeCharge) => fmtMoney(c.amountPaid), value: (c: FeeCharge) => Number(c.amountPaid) },
    { key: 'balance', label: 'Outstanding', align: 'right' as const, width: 115, render: (c: FeeCharge) => amountCell(c, c.balance), value: (c: FeeCharge) => Number(c.balance ?? 0) },
    // `value` returns the words on screen, so typing "part paid" into the column
    // filter finds the rows that say Part paid rather than nothing at all.
    {
      key: 'status', label: 'Status', width: 120,
      render: (c: FeeCharge) => <span className="lg-fw-600 lg-fees-workspace__span-i4" style={cssVars({ '--lg-fees-workspace-i4-color': cssPx(CHARGE_TONE[c.status] || MUT) })}>{CHARGE_STATUS[c.status] || c.status}</span>,
      value: (c: FeeCharge) => CHARGE_STATUS[c.status] || c.status,
    },
    { key: 'feeCode', label: 'Fee code', width: 120, defaultHidden: true },
    { key: 'quantity', label: 'Qty', align: 'right' as const, width: 70, defaultHidden: true },
    { key: 'unitAmount', label: 'Unit amount', align: 'right' as const, width: 110, defaultHidden: true, render: (c: FeeCharge) => fmtMoney(c.unitAmount), value: (c: FeeCharge) => Number(c.unitAmount ?? 0) },
    { key: 'gstAmount', label: 'GST', align: 'right' as const, width: 100, defaultHidden: true, render: (c: FeeCharge) => fmtMoney(c.gstAmount), value: (c: FeeCharge) => Number(c.gstAmount) },
    { key: 'discountAmount', label: 'Discount', align: 'right' as const, width: 100, defaultHidden: true, render: (c: FeeCharge) => fmtMoney(c.discountAmount), value: (c: FeeCharge) => Number(c.discountAmount) },
    { key: 'isBond', label: 'Bond', width: 80, defaultHidden: true, render: (c: FeeCharge) => c.isBond ? 'Bond' : '', value: (c: FeeCharge) => c.isBond ? 1 : 0 },
  ];
  /* The action is offered on every charge, including the ones that cannot be
   * cancelled, and those are refused by name with the reason. Hiding it instead
   * would leave an officer looking for a Cancel that is not there and no way to
   * find out why it is missing. */
  const actions: GridAction[] = [
    { label: 'Cancel charge', danger: true, onClick: (c: FeeCharge) => { cancel(c); }, hide: () => !canEdit },
  ];

  const unscoped = !status && !mod;
  const neverUsed = !loading && !rows.length && unscoped;

  return (
    <div>
      {/* The live region is mounted for the life of the tab, empty until there
        * is something to say. A region that appears at the same moment as its
        * text is frequently missed by a screen reader, which is exactly the
        * announcement that matters here: the totals above have just changed. */}
      <div role="status" aria-live="polite">
        {flashRegion}
      </div>
      {error && <div className="lg-err" role="alert">{error}</div>}

      <p className="lg-fs-md lg-mt-0 lg-fees-workspace__tone-3">
        Every fee charged to somebody: what was charged, who owes it, what it was regarding, and how much of it is still
        outstanding. Payments and refunds attach to these charges. Cancel is the correction for a charge raised in error.
      </p>

      {summary && <ChargeTotals charges={summary.charges} />}

      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-4">
        <label className="lg-fs-md lg-fees-workspace__tone-3">Status</label>
        <select className="lg-input lg-mb-0 lg-fees-workspace__fee-charges-tab-w-170" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {(Object.keys(CHARGE_STATUS) as ChargeStatus[]).map((k) => <option key={k} value={k}>{CHARGE_STATUS[k]}</option>)}
        </select>
        <label className="lg-fs-md lg-fees-workspace__tone-3">Module</label>
        <select className="lg-input lg-mb-0 lg-fees-workspace__w-200" value={mod} onChange={(e) => setMod(e.target.value)}>
          <option value="">All modules</option>
          {modList.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}
        </select>
        <div className="lg-flex-1" />
        <button className="lg-btn--ghost" onClick={() => load()} disabled={loading}>{loading ? 'Loading…' : '↻ Refresh'}</button>
      </div>

      {/* This was one of only three screens in the product that admitted its
        * register was capped, and it was still saying it two ways short.
        *
        * It tested `rows.length >= 500`, which INFERS truncation from the row
        * count landing exactly on the cap - true almost always and wrong on the
        * council that happens to hold exactly five hundred charges, where the
        * screen apologises for hiding nothing. And it named the cap without ever
        * naming the total, so an officer learned that something was missing but
        * not whether that something was ten charges or forty thousand, which is
        * the difference between "scroll on" and "this screen cannot answer my
        * question". It also said nothing about the part that actually costs an
        * officer their afternoon: the column filter row inside the grid searches
        * only these five hundred, so typing a charge number into it and getting
        * nothing back means nothing at all.
        *
        * The count now comes from the server, scoped to the same status and
        * module, so the number is true and it moves with the filters rather than
        * standing still while the rows change under it. */}
      <CappedRegisterNotice shown={rows.length} count={count} noun="charges"
        advice={<>Narrow by status or module above: those two reach the whole register. To chase one charge, open the customer or the record it was raised against and work from there.</>} />

      {/* The empty state has to carry the argument: this is the one screen that
        * explains what the register is for and where its records come from, and
        * on a new council it is all there is to read. */}
      {neverUsed && (
        <Lead>
          <b className="lg-fs-base">No charges have been raised yet.</b>
          <p className="lg-fees-workspace__fee-charges-tab-para">
            A charge is one fee applied to one payer, and it is what a receipt is receipted against. Charges appear here as
            soon as staff start taking payments against the fee schedule in Payment Transactions, and as the modules that
            price their work through these fees begin charging for it. The register then answers the question the fee
            catalogue cannot: not what a fee costs, but who has been charged it and who still owes it.
          </p>
          <p className="lg-fees-workspace__fee-charges-tab-para">
            There is no button here to raise one by hand. To bill somebody who will pay later, raise an accounts receivable
            invoice instead: an invoice has a debtor, a due date, a document you can send, and it posts to the general
            ledger when it is raised. A fee charge has none of those, so one entered here would be a debt nobody could be
            told about and no ledger would know about.
          </p>
        </Lead>
      )}

      {/* ============ WHY THERE IS NO "RAISE A CHARGE" BUTTON ===============
          The reasoning is in the empty state above, and until now that was the
          ONLY place it appeared — so it was on the screen on the one day nobody
          needed it, and gone for ever from the first charge onwards. Every
          officer after that met a register with rows, a cog offering Cancel,
          and no way to add one, which is indistinguishable from a feature
          somebody forgot to build. The decision is a good one; it just has to
          keep being visible, because the question does.

          Kept to one line here rather than repeating the whole argument: the
          empty state makes the case, this is the reminder that a case was
          made. */}
      {!neverUsed && canEdit && (
        <Lead>
          Charges are raised by the modules that price their work and by Payment Transactions, not by hand on this
          register. To bill somebody who will pay later, raise an <b>accounts receivable invoice</b>: that has a debtor,
          a due date, a document you can send, and it posts to the general ledger. A charge typed in here would have
          none of those.
        </Lead>
      )}

      <DataGrid gridId="fee-charges" columns={cols} rows={rows} actions={actions} error={error}
        empty={loading ? 'Loading charges…' : unscoped ? 'No charges to list.' : 'No charges match this status and module.'} />

      {confirm.node}
      {notice && <NoticeDialog title={notice.title} body={notice.body} onClose={() => setNotice(null)} />}
    </div>
  );
}

/* The figure a revenue officer looks for first, stated before the rows. Plain
 * text, no tile is clickable: a div that filters on click is invisible to the
 * keyboard, and the status scope control below already does that job properly. */
function ChargeTotals({ charges }: { charges: FeeSummary['charges'] }) {
  const owed = Number(charges.outstanding) > 0;
  const tiles = [
    { label: 'Outstanding', value: fmtMoney(charges.outstanding), tone: owed ? 'var(--lg-orange-700-2)' : 'var(--lg-green-750)', sub: owed ? 'still to be collected' : 'nothing owing' },
    { label: 'Unpaid charges', value: String(charges.unpaid), tone: 'var(--lg-ink)', sub: 'outstanding or part paid' },
    { label: 'Charges raised', value: String(charges.count), tone: 'var(--lg-ink)', sub: 'all time, every status' },
  ];
  return (
    <div role="group" aria-label="Charge totals" className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
      {tiles.map((t) => (
        <div key={t.label} className="lg-fees-workspace__charge-totals-panel lg-fees-workspace__div-i5">
          <div className="lg-fs-xs lg-text-muted lg-uppercase lg-fees-workspace__charge-totals-box">{t.label}</div>
          <div className="lg-fs-2xl lg-fw-700 lg-tabular lg-fees-workspace__div-i6" style={cssVars({ '--lg-fees-workspace-i6-color': cssPx(t.tone) })}>{t.value}</div>
          <div className="lg-fs-sm lg-text-muted">{t.sub}</div>
        </div>
      ))}
    </div>
  );
}

/* Refusing something, with the reason, in the product's own dialog. ConfirmDialog
 * is the wrong shape for this: there is no decision left to take, so offering a
 * confirm button would invite somebody to press it. `useDialog` gives the same
 * focus handling either way (focus in, trapped, Escape closes, focus restored to
 * the row the officer came from). */
function NoticeDialog({ title, body, onClose }: { title: string; body: string; onClose: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const bodyId = useId();
  return (
    <div className="lg-overlay lg-justify-center lg-items-center lg-fees-workspace__notice-dialog-box">
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="alertdialog" aria-modal="true"
        aria-labelledby={titleId} aria-describedby={bodyId} tabIndex={-1}
        className="lg-flex lg-col lg-fees-workspace__notice-dialog-box-2">
        <div className="lg-fees-workspace__notice-dialog-box-3">
          <h2 id={titleId} className="lg-m-0 lg-fs-lg lg-fw-800 lg-fees-workspace__notice-dialog-heading">{title}</h2>
        </div>
        <div id={bodyId} className="lg-fs-base lg-fees-workspace__notice-dialog-box-4">
          <p className="lg-m-0">{body}</p>
        </div>
        <div className="lg-drawer-foot lg-mt-4 lg-fees-workspace__notice-dialog-box-5">
          <button className="lg-btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// ---- Composable fee structures (builder + live preview) --------------------
const CHARGE_TYPES = [['per_unit', 'Per unit × driver'], ['flat', 'Flat charge'], ['banded', 'Banded (tiered)'], ['percentage', 'Percentage'], ['bond', 'Bond (refundable)']];

function FeeStructures({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  /* Swallowed: an empty table reads as a council with no fee structures. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.feeStructures().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(`The fee structures could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); });
  useEffect(() => { load(); }, []);
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <p className="lg-fs-md lg-mt-0 lg-fees-workspace__tone-3">Build complex, quantity-driven charges (e.g. Special Event Bins: bins × hire + collections × admin + delivery + bond) from typed components — no code. Consuming modules collect the drivers and price through this engine.</p>
      {canEdit && <button className="lg-btn--ghost lg-mb-3" onClick={() => setEdit({ name: '', moduleCode: 'waste', isActive: true, drivers: [], components: [] })}>+ New fee structure</button>}
      <table className="lg-w-full lg-collapse lg-fs-md">
        <thead><tr className="lg-text-muted lg-text-left"><th className="lg-fees-workspace__categories-drawer-cell">Name</th><th>Module</th><th>Drivers</th><th>Components</th><th /></tr></thead>
        <tbody>{rows.map((s) => (
          <tr key={s.id} className="lg-fees-workspace__fee-structures-row">
            <td className="lg-fees-workspace__categories-drawer-cell"><b>{s.name}</b> {!s.isActive && <span className="lg-fs-xs lg-fees-workspace__tone-2">· inactive</span>}<div className="lg-text-muted lg-fs-sm">{s.code}</div></td>
            <td>{s.moduleCode || '—'}</td><td>{s.driverCount}</td><td>{s.componentCount}</td>
            <td className="lg-text-right"><button className="lg-btn--sm" onClick={() => api.feeStructure(s.id).then(setEdit)}>{canEdit ? 'Edit' : 'View'}</button></td>
          </tr>
        ))}{!rows.length && <tr><td colSpan={5} className="lg-p-4 lg-text-muted">No fee structures yet.</td></tr>}</tbody>
      </table>
      {edit && <FeeStructureDrawer initial={edit} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

function FeeStructureDrawer({ initial, canEdit, onClose, onSaved }: { initial: any; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const [s, setS] = useState<any>({ ...initial, drivers: initial.drivers || [], components: initial.components || [] });
  const [fees, setFees] = useState<any[]>([]);
  const [preview, setPreview] = useState<any>(null);
  const [drv, setDrv] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [newFee, setNewFee] = useState<Record<number, any>>({});   // inline "create a fee" per component
  // Swallowed: these fees are what each component of the structure is priced
  // from, so an empty list reads as a council with no fees to point at.
  const reloadFees = () => api.fees({ activeOnly: '1' }).then(setFees).catch((e: any) => setErr(`The fees could not be loaded, so no component can be priced. ${e?.message || String(e)}`.trim()));
  useEffect(() => { reloadFees(); }, []);
  const set = (patch: any) => setS((p: any) => ({ ...p, ...patch }));
  const setDriver = (i: number, patch: any) => setS((p: any) => ({ ...p, drivers: p.drivers.map((d: any, j: number) => j === i ? { ...d, ...patch } : d) }));
  const setComp = (i: number, patch: any) => setS((p: any) => ({ ...p, components: p.components.map((c: any, j: number) => j === i ? { ...c, ...patch } : c) }));
  // Only the right kind of fee for the charge type, and — when the structure has a
  // module — prefer that module's fees so the list stays short and relevant.
  const feeFor = (t: string) => {
    const kindOk = (f: any) => t === 'bond' ? f.feeKind === 'bond' : (t === 'per_unit' || t === 'banded') ? f.feeKind === 'per_unit' : f.feeKind !== 'bond';
    const all = fees.filter(kindOk);
    const inModule = s.moduleCode ? all.filter((f: any) => f.moduleCode === s.moduleCode) : all;
    return inModule.length ? inModule : all;
  };
  const kindForType = (t: string) => (t === 'per_unit' || t === 'banded') ? 'per_unit' : t === 'bond' ? 'bond' : 'flat';
  async function createInlineFee(i: number, chargeType: string) {
    const nf = newFee[i] || {};
    if (!nf.name || !(Number(nf.amount) > 0)) { setErr('Enter a fee name and amount to create it.'); return; }
    try {
      const created: any = await api.saveFee({ name: nf.name, moduleCode: s.moduleCode || 'general', feeKind: kindForType(chargeType), unitLabel: nf.unitLabel || null, gstTreatment: nf.gst || (chargeType === 'bond' ? 'gst_free' : 'gst'), amount: Number(nf.amount) });
      await reloadFees();
      setComp(i, { feeId: created.id });
      setNewFee((p) => ({ ...p, [i]: undefined }));
      setErr(null);
    } catch (e: any) { setErr(e.message || 'Could not create the fee'); }
  }

  async function save() {
    setBusy(true); setErr(null);
    try { const saved = await api.saveFeeStructure(s); setS(saved); onSaved(); }
    catch (e: any) { setErr(e.message || 'Could not save'); } finally { setBusy(false); }
  }
  async function runPreview() {
    if (!s.id) { setErr('Save the structure first, then preview.'); return; }
    try { setPreview(await api.previewFeeStructure(s.id, drv)); setErr(null); } catch (e: any) { setErr(e.message || 'Preview failed'); }
  }

  return (
    <Drawer width={720} onClose={onClose} title={s.id ? `Fee structure — ${s.name}` : 'New fee structure'}
      footer={canEdit ? <><button className="lg-btn--ghost" onClick={onClose}>Close</button><button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save structure'}</button></> : <button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      <div className="lg-drawer-body">
        {err && <div className="lg-err" role="alert">{err}</div>}
        <Lead tone="plain" className="lg-fees-workspace__lead-i7">
          <b>How it works:</b> add the <b>drivers</b> (the quantities the form asks for, e.g. bins, collections), then add a <b>component</b> line for each charge and pick or create the fee it uses. Save, then use <b>Preview</b> to price it. Tip: open the seeded <b>Special Event Bins</b> structure to see a finished example.
        </Lead>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-2"><label className="lg-label">Name</label><input className="lg-input" value={s.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Special Event Bins" /></div>
          <div className="lg-flex-1"><label className="lg-label">Module</label>
            <select className="lg-input" value={s.moduleCode || ''} onChange={(e) => set({ moduleCode: e.target.value })}><option value="">— choose —</option>{MODULES.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}</select></div>
        </div>
        <label className="lg-label">Description</label><input className="lg-input" value={s.description || ''} onChange={(e) => set({ description: e.target.value })} />

        {/* Drivers */}
        <div className="lg-fees-workspace__fee-structure-drawer-group-head">Drivers <span className="lg-text-muted lg-fw-400">— the quantities the form collects</span></div>
        {s.drivers.map((d: any, i: number) => (
          <div key={i} className="lg-flex lg-gap-2 lg-items-center lg-mb-2">
            <input className="lg-input lg-mb-0 lg-flex-1" placeholder="key (e.g. bins)" value={d.key || ''} onChange={(e) => setDriver(i, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })} />
            <input className="lg-input lg-mb-0 lg-flex-2" placeholder="Label shown on the form (e.g. Number of bins)" value={d.label || ''} onChange={(e) => setDriver(i, { label: e.target.value })} />
            <select aria-label={`What kind of answer driver ${i + 1}${d.label ? `, ${d.label},` : ''} takes`} className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-110" value={d.inputType || 'number'} onChange={(e) => setDriver(i, { inputType: e.target.value })}><option value="number">Number</option><option value="dates">Dates (count)</option><option value="boolean">Yes/No</option></select>
            <input className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-70" type="number" placeholder="min" value={d.minValue ?? ''} onChange={(e) => setDriver(i, { minValue: e.target.value })} />
            <button className="lg-btn--sm" aria-label={`Remove driver ${i + 1}${d.label ? `, ${d.label}` : ''}`} onClick={() => set({ drivers: s.drivers.filter((_: any, j: number) => j !== i) })}><span aria-hidden="true">✕</span></button>
          </div>
        ))}
        <button className="lg-btn--sm" onClick={() => set({ drivers: [...s.drivers, { key: '', label: '', inputType: 'number' }] })}>+ Add driver</button>

        {/* Components */}
        <div className="lg-fees-workspace__fee-structure-drawer-group-head">Components <span className="lg-text-muted lg-fw-400">— the charge lines</span></div>
        {s.components.map((c: any, i: number) => (
          <div key={i} className="lg-p-3 lg-mb-2 lg-fees-workspace__fee-structure-drawer-panel">
            <div className="lg-flex lg-gap-2">
              <input className="lg-input lg-mb-0 lg-flex-2" placeholder="Line label (e.g. Bin hire)" value={c.name || ''} onChange={(e) => setComp(i, { name: e.target.value })} />
              <select aria-label={`How charge line ${i + 1}${c.name ? `, ${c.name},` : ''} is charged`} className="lg-input lg-mb-0 lg-flex-1" value={c.chargeType || 'per_unit'} onChange={(e) => setComp(i, { chargeType: e.target.value })}>{CHARGE_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              <button className="lg-btn--sm" aria-label={`Remove charge line ${i + 1}${c.name ? `, ${c.name}` : ''}`} onClick={() => set({ components: s.components.filter((_: any, j: number) => j !== i) })}><span aria-hidden="true">✕</span></button>
            </div>
            <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap">
              {(c.chargeType === 'per_unit' || c.chargeType === 'banded' || c.chargeType === 'percentage') && (
                <div><label className="lg-label">{c.chargeType === 'percentage' ? 'Base' : 'Driver'}</label>
                  <select className="lg-input lg-mb-0 lg-fees-workspace__w-150" value={c.driverKey || ''} onChange={(e) => setComp(i, { driverKey: e.target.value })}>
                    <option value="">Not set</option>{c.chargeType === 'percentage' && <option value="subtotal">Running subtotal</option>}{s.drivers.map((d: any) => <option key={d.key} value={d.key}>{d.label || d.key}</option>)}
                  </select></div>
              )}
              {(c.chargeType === 'per_unit' || c.chargeType === 'flat' || c.chargeType === 'bond') && (
                <div><label className="lg-label">Fee item (rate)</label>
                  <select className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-250" value={newFee[i] ? '__new__' : (c.feeId || '')} onChange={(e) => { if (e.target.value === '__new__') { setNewFee((p) => ({ ...p, [i]: { name: c.name || '', gst: c.chargeType === 'bond' ? 'gst_free' : 'gst' } })); } else { setNewFee((p) => ({ ...p, [i]: undefined })); setComp(i, { feeId: e.target.value }); } }}>
                    <option value="">— pick a fee —</option>{feeFor(c.chargeType).map((f) => <option key={f.id} value={f.id}>{f.name} ({fmtMoney(f.amount)})</option>)}
                    <option value="__new__">Create a new fee…</option>
                  </select></div>
              )}
              {c.chargeType === 'percentage' && <div><label className="lg-label">Percent %</label><input className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-90" type="number" value={c.percent ?? ''} onChange={(e) => setComp(i, { percent: e.target.value })} /></div>}
              {(c.chargeType === 'per_unit' || c.chargeType === 'banded') && <div><label className="lg-label">Free allowance</label><input className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-90" type="number" value={c.freeAllowance ?? ''} onChange={(e) => setComp(i, { freeAllowance: e.target.value })} /></div>}
              <div><label className="lg-label">Min $</label><input className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-80" type="number" value={c.minAmount ?? ''} onChange={(e) => setComp(i, { minAmount: e.target.value })} /></div>
              <div><label className="lg-label">Max $</label><input className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-80" type="number" value={c.maxAmount ?? ''} onChange={(e) => setComp(i, { maxAmount: e.target.value })} /></div>
            </div>
            {newFee[i] && (c.chargeType === 'per_unit' || c.chargeType === 'flat' || c.chargeType === 'bond') && (
              <div className="lg-mt-2 lg-p-3 lg-fees-workspace__fee-structure-drawer-panel-2">
                <div className="lg-fw-700 lg-fs-md lg-mb-2 lg-fees-workspace__fee-structure-drawer-tone">Create a new fee (saved to the Fees catalogue)</div>
                <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
                  <div className="lg-flex-2"><label className="lg-label">Fee name</label><input className="lg-input lg-mb-0" value={newFee[i].name || ''} onChange={(e) => setNewFee((p) => ({ ...p, [i]: { ...p[i], name: e.target.value } }))} placeholder="e.g. Special Event Bin hire" /></div>
                  <div><label className="lg-label">Amount $</label><input className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-100" type="number" step="0.01" value={newFee[i].amount || ''} onChange={(e) => setNewFee((p) => ({ ...p, [i]: { ...p[i], amount: e.target.value } }))} /></div>
                  {c.chargeType !== 'bond' && <div><label className="lg-label">GST</label><select className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-110" value={newFee[i].gst || 'gst'} onChange={(e) => setNewFee((p) => ({ ...p, [i]: { ...p[i], gst: e.target.value } }))}><option value="gst">GST (10%)</option><option value="gst_free">GST-free</option></select></div>}
                  <button className="lg-btn" onClick={() => createInlineFee(i, c.chargeType)}>Create & use</button>
                  <button className="lg-btn--ghost" onClick={() => setNewFee((p) => ({ ...p, [i]: undefined }))}>Cancel</button>
                </div>
                <div className="lg-hint">This adds a real fee item to the Fees module (module: <b>{s.moduleCode || 'general'}</b>), so all rates stay in one place.</div>
              </div>
            )}
            {c.chargeType === 'banded' && (
              <div className="lg-mt-2">
                <label className="lg-label">Bands (from qty → to qty @ rate)</label>
                {(c.bands || []).map((b: any, bi: number) => (
                  <div key={bi} className="lg-flex lg-gap-2 lg-items-center lg-mb-1">
                    <input className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-80" type="number" placeholder="from" value={b.fromQty ?? ''} onChange={(e) => setComp(i, { bands: c.bands.map((x: any, j: number) => j === bi ? { ...x, fromQty: e.target.value } : x) })} />
                    <span>→</span>
                    <input className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-80" type="number" placeholder="to (∞)" value={b.toQty ?? ''} onChange={(e) => setComp(i, { bands: c.bands.map((x: any, j: number) => j === bi ? { ...x, toQty: e.target.value } : x) })} />
                    <span>@ $</span>
                    <input className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-80" type="number" placeholder="rate" value={b.rate ?? ''} onChange={(e) => setComp(i, { bands: c.bands.map((x: any, j: number) => j === bi ? { ...x, rate: e.target.value } : x) })} />
                    <button className="lg-btn--sm" aria-label={`Remove band ${bi + 1}`} onClick={() => setComp(i, { bands: c.bands.filter((_: any, j: number) => j !== bi) })}><span aria-hidden="true">✕</span></button>
                  </div>
                ))}
                <button className="lg-btn--sm" onClick={() => setComp(i, { bands: [...(c.bands || []), { fromQty: 0, toQty: '', rate: '' }] })}>+ Add band</button>
              </div>
            )}
          </div>
        ))}
        <button className="lg-btn--sm" onClick={() => set({ components: [...s.components, { name: '', chargeType: 'per_unit' }] })}>+ Add component</button>

        {/* Live preview */}
        <div className="lg-fees-workspace__fee-structure-drawer-group-head">Preview</div>
        {!s.id ? <div className="lg-hint">Save the structure, then enter driver values to see the priced breakdown.</div> : (
          <div className="lg-p-3 lg-fees-workspace__fee-structure-drawer-panel-3">
            <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
              {(s.drivers || []).map((d: any) => (
                <div key={d.key}><label className="lg-label">{d.label || d.key}</label><input className="lg-input lg-mb-0 lg-fees-workspace__fee-structure-drawer-w-120" type="number" value={drv[d.key] ?? ''} onChange={(e) => setDrv((p) => ({ ...p, [d.key]: e.target.value }))} /></div>
              ))}
              <button className="lg-btn" onClick={runPreview}>Preview price</button>
            </div>
            {preview && (
              <table className="lg-w-full lg-collapse lg-fs-md lg-mt-3">
                <thead><tr className="lg-text-muted lg-text-left"><th className="lg-fees-workspace__fee-structure-drawer-head-cell">Line</th><th className="lg-text-right">Qty</th><th className="lg-text-right">Unit</th><th className="lg-text-right">Amount</th><th className="lg-text-right">GST</th></tr></thead>
                <tbody>
                  {preview.lines.map((l: any, i: number) => (<tr key={i}><td className="lg-fees-workspace__fee-structure-drawer-head-cell">{l.label}{l.isBond ? ' (bond)' : ''}</td><td className="lg-text-right">{l.chargeType === 'flat' || l.chargeType === 'bond' || l.chargeType === 'percentage' ? '—' : l.qty}</td><td className="lg-text-right">{l.chargeType === 'per_unit' || l.chargeType === 'banded' ? fmtMoney(l.unitAmount) : '—'}</td><td className="lg-text-right">{fmtMoney(l.amount)}</td><td className="lg-text-right">{l.gstApplies ? fmtMoney(l.gst) : '—'}</td></tr>))}
                  <tr className="lg-fw-700 lg-fees-workspace__fee-structure-drawer-row"><td className="lg-p-1">Fee total</td><td /><td /><td className="lg-text-right">{fmtMoney(preview.feeTotal)}</td><td className="lg-text-right">{fmtMoney(preview.feeGst)}</td></tr>
                  {preview.bondTotal > 0 && <tr className="lg-fw-600 lg-text-muted"><td className="lg-p-1">Bond (refundable)</td><td /><td /><td className="lg-text-right">{fmtMoney(preview.bondTotal)}</td><td /></tr>}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </Drawer>
  );
}


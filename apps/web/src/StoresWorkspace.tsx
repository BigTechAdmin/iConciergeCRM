import { IntegrationPointer } from './IntegrationPointer';
import { Drawer } from './Drawer';
import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { useDialog, useDialogForm, useConfirm, RequiredMark } from './Dialog';
import { MUT, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Panel } from './RatesFunctions';
import { DataGrid, emptyState, type GridCol } from './DataGrid';
import { KpiTiles, DashCard } from './DashKit';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
/* The shared decoder, NOT file.text(). Almost no council fuel export is UTF-8:
   a file out of a fleet system is routinely Windows-1252, and reading it as
   UTF-8 turns every apostrophe and accent in a docket reference into a
   replacement character. See csv-encoding.mjs. */
import { readCsvFile, encodingNotice } from './csv-encoding.mjs';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';

/* =============================================================================
 * STORES AND INVENTORY — the staff screens.
 *
 * The module is built around one idea every screen here has to carry through:
 * STOCK ON HAND IS A LEDGER OF MOVEMENTS, NOT A FIELD. Every receipt, issue,
 * return, count adjustment, transfer and revaluation is a row in the movement
 * ledger, and the quantity and value shown against an item at a location are a
 * CACHE of that ledger, recoverable from it. So "how much have we got" and "what
 * is it worth" are answers with a trail behind them rather than numbers somebody
 * typed, and the Valuation screen shows all three figures that have to agree.
 *
 * FIVE THINGS ARE DELIBERATE AND WORTH SAYING ONCE.
 *
 * 1. AN ISSUE BATCH IS SAVED LINE BY LINE AS IT IS TYPED. A storeman at a
 *    counter serves eleven people in an hour, and a screen that held forty lines
 *    in a browser and lost them to a timeout is the thing this shape exists to
 *    prevent. Posting is a separate act from entering.
 *
 * 2. THE REFUSAL COMES BEFORE THE PRESS. Each line carries what is on hand at
 *    that location, so a line that would take the store negative is named while
 *    the officer is still standing there, not after they press Post on a batch
 *    of forty.
 *
 * 3. A RETURN IS PRICED AT WHAT THE JOB WAS CHARGED. Crediting a job at today's
 *    average for stock it paid last quarter's price for leaves the job wrong by
 *    the difference, so a return that names the movement it reverses takes that
 *    movement's price.
 *
 * 4. NOTHING IN A FUEL FILE IS GUESSED. A plant reference the council does not
 *    recognise is NAMED and the import cannot be posted until a person has
 *    mapped it, corrected it or excluded it. No row is silently dropped.
 *
 * 5. A STOCKTAKE VARIANCE HAS SOMEBODY'S NAME ON IT. Posting one writes a
 *    write-off to the general ledger, and the count it is computed from records
 *    who counted, what they counted and in which unit they counted it.
 * ===========================================================================*/

export const STORES_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'catalogue', label: 'Catalogue' },
  { key: 'issues', label: 'Issues and Returns' },
  { key: 'receipts', label: 'Receipts' },
  { key: 'stocktakes', label: 'Stocktakes' },
  { key: 'transfers', label: 'Transfers' },
  { key: 'fuel', label: 'Fuel Imports' },
  { key: 'movements', label: 'Stock Movements' },
  { key: 'valuation', label: 'Stock Valuation' },
  { key: 'trialbalance', label: 'Stock Trial Balance' },
  { key: 'costfile', label: 'Stock Cost File' },
  { key: 'reorder', label: 'Reorder Report' },
  { key: 'config', label: 'Units, Categories and Locations' },
  { key: 'settings', label: 'Stores and Inventory Settings' },
];


const DOC_STATE: Record<string, { c: string; l: string }> = {
  open: { c: 'var(--lg-warning)', l: 'Open' },
  posted: { c: 'var(--lg-success)', l: 'Posted' },
  cancelled: { c: 'var(--lg-red-550)', l: 'Cancelled' },
  counted: { c: 'var(--lg-warning)', l: 'Counted' },
  reversed: { c: MUT, l: 'Reversed' },
};
const ROW_STATE: Record<string, { c: string; l: string }> = {
  matched: { c: 'var(--lg-success)', l: 'Matched' },
  unmatched: { c: 'var(--lg-red-550)', l: 'Not recognised' },
  mapped: { c: 'var(--lg-success)', l: 'Mapped' },
  excluded: { c: MUT, l: 'Excluded' },
  posted: { c: 'var(--lg-success)', l: 'Posted' },
  failed: { c: 'var(--lg-red-550)', l: 'Failed' },
};
const COST_STATE: Record<string, { c: string; l: string }> = {
  awaiting_invoice: { c: MUT, l: 'No invoice yet' },
  agreed: { c: 'var(--lg-success)', l: 'Agrees' },
  variance: { c: 'var(--lg-warning)', l: 'Variance' },
};
const MOVEMENT_KINDS: Array<[string, string]> = [
  /* 'Opening balance at go-live' is first because it is the oldest row in every
     store's history and the one a storeman asking "where did this come from"
     eventually reaches. It is a kind of its own rather than an adjustment so
     that it cannot be mistaken for a stocktake somebody did in year three. */
  ['opening', 'Opening balance at go-live'],
  ['receipt', 'Receipt'], ['issue', 'Issue'], ['return', 'Return'], ['adjustment', 'Stocktake adjustment'],
  ['transfer_out', 'Transfer out'], ['transfer_in', 'Transfer in'], ['revalue', 'Revaluation'], ['write_off', 'Write-off'],
];
const LOCATION_KINDS: Array<[string, string]> = [['store', 'Store'], ['tank', 'Bulk tank'], ['mobile', 'Mobile, on a machine']];
const VALUATION_METHODS: Array<[string, string]> = [
  ['rolling', 'Rolling average'], ['last', 'Last cost paid'], ['fixed', 'Fixed standard cost'],
];

function chip(map: Record<string, { c: string; l: string }>, v: string) {
  const s = map[v] || { c: MUT, l: String(v || '').replace(/_/g, ' ') };
  return <StatusChip label={s.l} color={s.c} />;
}
const q3 = (v: any) => (v == null ? '' : Number(v).toLocaleString('en-AU', { maximumFractionDigits: 3 }));
const kindLabel = (k: string) => (MOVEMENT_KINDS.find((x) => x[0] === k) || [k, String(k || '').replace(/_/g, ' ')])[1];
const today = () => new Date().toISOString().slice(0, 10);

export function StoresWorkspace({ tab = 'dashboard', canEdit = true, canIssue = true, canReceipt = true, canAdjust = true, canConfig = true, onNavTab }:
{ tab?: string; canEdit?: boolean; canIssue?: boolean; canReceipt?: boolean; canAdjust?: boolean; canConfig?: boolean; onNavTab?: (k: string) => void }) {
  const [t, setT] = useState(tab);
  useEffect(() => setT(tab), [tab]);
  const go = (k: string) => { setT(k); onNavTab?.(k); };
  const label = STORES_TABS.find((x) => x.key === t)?.label || 'Stores and Inventory';
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Stores and Inventory', label)} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard go={go} />}
        {t === 'catalogue' && <Catalogue canEdit={canEdit} canConfig={canConfig} canAdjust={canAdjust} />}
        {t === 'issues' && <Issues canIssue={canIssue} canAdjust={canAdjust} />}
        {t === 'receipts' && <Receipts canReceipt={canReceipt} />}
        {t === 'stocktakes' && <Stocktakes canEdit={canEdit} canAdjust={canAdjust} />}
        {t === 'transfers' && <Transfers canEdit={canEdit} />}
        {t === 'fuel' && <FuelImports canEdit={canEdit} canIssue={canIssue} />}
        {t === 'fuel' && <IntegrationPointer integration="fuel" name="The fuel feed" note="What it brings in is listed above." />}
        {t === 'movements' && <Movements />}
        {t === 'valuation' && <Valuation canAdjust={canAdjust} />}
        {t === 'costfile' && <CostFile canReceipt={canReceipt} />}
        {t === 'reorder' && <Reorder go={go} />}
        {t === 'config' && <Config canConfig={canConfig} />}
        {t === 'settings' && <Settings canConfig={canConfig} />}
        {t === 'trialbalance' && <StockTrialBalance canConfig={canConfig} />}
      </div>
    </div>
  );
}

/* ---- Dashboard ----------------------------------------------------------- */
function Dashboard({ go }: { go: (t: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.stkDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  return (
    <Panel title="Stores and Inventory" blurb="What the council holds, what it is worth, and what has gone out to which job. Every figure here comes off the movement ledger rather than a running total somebody keeps, so what the store says it has and what the general ledger carries it at are the same question asked twice.">
      {err && <div className="lg-err" role="alert">The stores summary could not be loaded, so no figures are shown. {err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <div className="lg-flex lg-col lg-gap-4">
          {/* THE THING THAT MEANS THE BALANCE SHEET IS WRONG, FIRST. */}
          {d.reconciled === false && (
            <div className="lg-err" role="alert">
              <strong>The store does not balance to the general ledger.</strong>{' '}
              {Math.abs(Number(d.cacheVersusMovements || 0)) >= 0.01
                ? `The quantities on hand are out from their own movement ledger by ${fmtMoney(d.cacheVersusMovements)}, which is a fault in this module rather than anything a council has done. `
                : ''}
              {Math.abs(Number(d.movementsVersusLedger || 0)) >= 0.01
                ? `The movement ledger and the inventory account differ by ${fmtMoney(d.movementsVersusLedger)}, which means a journal was posted or reversed against that account from outside stores. `
                : ''}
              <button className="lg-btn--sm lg-ml-2" onClick={() => go('valuation')}>Open the valuation</button>
            </div>
          )}
          {d.unmatchedFuelRows > 0 && (
            <div className="lg-err lg-stores-workspace__dashboard-box" role="alert">
              {d.unmatchedFuelRows} fuel row{d.unmatchedFuelRows === 1 ? '' : 's'} name a plant reference this council does not
              recognise. Nothing is guessed and nothing is dropped, so the import cannot be posted until each one is dealt with.{' '}
              <button className="lg-btn--sm lg-ml-2" onClick={() => go('fuel')}>Open the imports</button>
            </div>
          )}
          <KpiTiles items={[
            { label: 'Stock on hand', value: fmtMoney(d.stockValue), context: `${d.items} item${d.items === 1 ? '' : 's'} in ${d.locations} location${d.locations === 1 ? '' : 's'}`, onClick: () => go('valuation') },
            { label: 'Issued this year', value: fmtMoney(d.issuedYearToDate), context: 'net of returns, at what the jobs were charged', onClick: () => go('issues') },
            { label: 'Below minimum', value: d.belowMinimum, severity: d.belowMinimum > 0 ? 'crit' : 'good', context: `${d.belowSafe} more below the safe level`, onClick: () => go('reorder') },
            { label: 'Issue batches open', value: d.openIssues, severity: d.openIssues > 0 ? 'warn' : 'good', context: 'entered at the counter, not yet posted', onClick: () => go('issues') },
            { label: 'Issues held', value: d.heldIssues, severity: d.heldIssues > 0 ? 'warn' : 'good', context: 'taken on a provisional cost, waiting on the invoice', onClick: () => go('issues') },
            { label: 'Receipts open', value: d.openReceipts, severity: d.openReceipts > 0 ? 'warn' : 'good', onClick: () => go('receipts') },
            { label: 'Stocktakes in progress', value: d.openStocktakes, severity: d.openStocktakes > 0 ? 'info' : 'good', onClick: () => go('stocktakes') },
            { label: 'Fuel files not posted', value: d.openImports, severity: d.unmatchedFuelRows > 0 ? 'crit' : (d.openImports > 0 ? 'warn' : 'good'), onClick: () => go('fuel') },
          ]} />
          <DashCard title="Below the minimum level" sub="what a storeman orders before anything else">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Item</th><th className="lg-th--last">Category</th>
                <th className="lg-text-right lg-th--last">On hand</th><th className="lg-text-right lg-th--last">Minimum</th>
                <th className="lg-text-right lg-th--last">Short by</th><th className="lg-text-right lg-th--last">Order</th>
                <th className="lg-th--last">Supplier</th>
              </tr></thead>
              <tbody>
                {(d.lowItems || []).map((r: any) => (
                  <tr key={r.id}>
                    <td className="lg-stores-workspace__td">{r.itemNumber} {r.name}</td>
                    <td className="lg-stores-workspace__td">{r.categoryCode || ''}</td>
                    <td className="lg-stores-workspace__td-r">{q3(r.onHand)} {r.unitCode}</td>
                    <td className="lg-stores-workspace__td-r">{q3(r.minLevel)}</td>
                    <td className="lg-stores-workspace__td-r">{q3(r.shortfall)}</td>
                    <td className="lg-stores-workspace__td-r">{q3(r.suggestedOrder)}</td>
                    <td className="lg-stores-workspace__td">{r.supplier || <span className="lg-empty">none named</span>}</td>
                  </tr>
                ))}
                {!(d.lowItems || []).length && <tr><td colSpan={7} className="lg-empty">Nothing is below its minimum level. An item only appears here once a minimum has been set on it, which is done on the item in the catalogue.</td></tr>}
              </tbody>
            </table>
          </DashCard>
          <DashCard title="The last twelve movements" sub="everything the store has written, newest first">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Date</th><th className="lg-th--last">What</th><th className="lg-th--last">Item</th><th className="lg-th--last">Location</th>
                <th className="lg-th--last">Job</th><th className="lg-text-right lg-th--last">Quantity</th>
                <th className="lg-text-right lg-th--last">Value</th>
              </tr></thead>
              <tbody>
                {(d.recent || []).map((r: any, i: number) => (
                  <tr key={i}>
                    <td className="lg-stores-workspace__td">{fmtDate(r.movementDate)}</td>
                    <td className="lg-stores-workspace__td">{kindLabel(r.kind)}</td>
                    <td className="lg-stores-workspace__td">{r.itemNumber} {r.itemName}</td>
                    <td className="lg-stores-workspace__td">{r.locationCode}</td>
                    <td className="lg-stores-workspace__td">{r.jobNumber || ''}</td>
                    <td className="lg-stores-workspace__td-r">{q3(r.quantity)}</td>
                    <td className="lg-stores-workspace__td-r">{fmtMoney(r.value)}</td>
                  </tr>
                ))}
                {!(d.recent || []).length && <tr><td colSpan={7} className="lg-empty">Nothing has moved yet. The first movement is the opening stock, which goes in as a receipt so the value lands in the inventory account at the same moment the quantity does.</td></tr>}
              </tbody>
            </table>
          </DashCard>
        </div>
      )}
    </Panel>
  );
}

/* ---- Shared chrome ------------------------------------------------------- */
function Section({ title, children }: { title: string; children: any }) {
  return (
    <div className="lg-mb-5">
      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-stores-workspace__section-box">{title}</div>
      {children}
    </div>
  );
}

/* Build 38 (Changes for Claude version 8): one form position across the product. This module's
   forms opened as a centred box; they now open as every other form does, through the shared
   Drawer: a new record as a page where Create Customer opens, an existing one beside the screen. */
function Modal({ title, width = 560, onClose, children, foot, guided }: { title: string; width?: number; onClose: () => void; children: any; foot: any; guided?: boolean }) {
  return <Drawer title={title} width={Math.max(width, 560)} onClose={onClose} footer={foot} guided={guided}>{children}</Drawer>;
}

/* ---- The catalogue ------------------------------------------------------- */
function Catalogue({ canEdit, canConfig, canAdjust }: { canEdit: boolean; canConfig: boolean; canAdjust: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [locs, setLocs] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [count, setCount] = useState<CountState<{ archived: number; totalValue: number; totalUnits: number }>>(null);
  const load = () => {
    api.stkItems({ q, categoryId, locationId, lowOnly, includeArchived })
      .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
    api.stkItemsCount({ categoryId, includeArchived }).then(setCount).catch(() => setCount(countUnavailable()));
  };
  useEffect(() => { load(); }, [q, categoryId, locationId, lowOnly, includeArchived]);
  useEffect(() => {
    api.stkCategories().then(setCats).catch(() => setCats([]));
    api.stkLocations().then(setLocs).catch(() => setLocs([]));
  }, []);
  const read = countRead(count);
  const cols: GridCol[] = [
    { key: 'itemNumber', label: 'Reference' },
    { key: 'code', label: 'Council code', defaultHidden: true },
    { key: 'name', label: 'What it is' },
    { key: 'categoryCode', label: 'Category' },
    { key: 'unitCode', label: 'Unit' },
    { key: 'onHand', label: 'On hand', align: 'right', render: (r) => q3(r.onHand) },
    { key: 'valueOnHand', label: 'Value', align: 'right', render: (r) => fmtMoney(r.valueOnHand) },
    { key: 'averageCost', label: 'Average cost', align: 'right', render: (r) => (r.averageCost == null ? '' : fmtMoney(r.averageCost)) },
    { key: 'minLevel', label: 'Minimum', align: 'right', defaultHidden: true, render: (r) => q3(r.minLevel) },
    { key: 'safeLevel', label: 'Safe level', align: 'right', defaultHidden: true, render: (r) => q3(r.safeLevel) },
    { key: 'supplier', label: 'Supplier', defaultHidden: true },
    { key: 'level', label: 'Level', render: (r) => (r.belowMinimum
      ? <StatusChip label="Below minimum" color="var(--lg-red-550)" />
      : (r.belowSafe ? <StatusChip label="Below safe level" color="var(--lg-warning)" /> : <StatusChip label="Enough" color="var(--lg-success)" />)) },
    { key: 'archivedAt', label: 'Archived', render: (r) => (r.archivedAt ? fmtDate(r.archivedAt) : '') },
  ];
  return (
    <Panel title="The stock catalogue" blurb="Everything the council holds in a store, a tank or on a machine. An item carries its unit, how it is valued, the levels it is reordered at and where its cost lands when it is issued. Nothing is deleted from here: an item that is no longer held is archived, because its movements are the history of what the council bought and used.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-stores-workspace__div-i2"><label className="lg-label">Search</label><input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Item number, name, council code or supplier code" /></div>
        <div><label className="lg-label">Category</label><select className="lg-input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">Every category</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></div>
        <div><label className="lg-label">Held at</label><select className="lg-input" value={locationId} onChange={(e) => setLocationId(e.target.value)}><option value="">Anywhere</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}</select></div>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2">
          <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Below minimum only
        </label>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2">
          <input type="checkbox" checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} /> Include archived
        </label>
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-stores-workspace__catalogue-box">
          <span>Matching: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Archived: <b>{read ? read.archived : COUNT_UNREAD}</b></span>
          <span>Whole store: <b>{read ? fmtMoney(read.totalValue) : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="stock items"
        advice={<>To find one item, search by its item number, the council's own code or the supplier's code — the search runs over the whole catalogue rather than over the rows below.</>} />
      <DataGrid gridId="stores-catalogue" rows={rows} error={err} columns={cols}
        onRowClick={(r) => api.stkItem(r.id).then(setOpen).catch((e: any) => setErr(e.message))}
        onCreate={canEdit ? () => setEdit({ valuationMethod: 'rolling', isActive: true }) : undefined}
        createLabel="New stock item"
        actions={[{ label: 'Open', onClick: (r) => api.stkItem(r.id).then(setOpen).catch((e: any) => setErr(e.message)) }]}
        empty={emptyState('Nothing in the catalogue.', 'An item needs a name, a unit and a category before anything can be receipted in or issued out. The quantity it already has on hand goes in as its first receipt, so the value lands in the inventory account at the same moment the quantity does.')} />
      {open && <ItemDrawer item={open} canEdit={canEdit} canConfig={canConfig} canAdjust={canAdjust}
        onClose={() => setOpen(null)}
        onChanged={() => { api.stkItem(open.id).then(setOpen).catch(() => setOpen(null)); load(); }}
        onEdit={() => { setEdit(open); setOpen(null); }} />}
      {edit && <ItemEditor item={edit} categories={cats} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </Panel>
  );
}

function ItemDrawer({ item, canEdit, canConfig, canAdjust, onClose, onChanged, onEdit }:
{ item: any; canEdit: boolean; canConfig: boolean; canAdjust: boolean; onClose: () => void; onChanged: () => void; onEdit: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const { setFlash, flashRegion } = useFlash();
  const confirm = useConfirm();
  const [err, setErr] = useState<string | null>(null);
  const [bin, setBin] = useState<any | null>(null);
  const [conv, setConv] = useState<any | null>(null);
  const [copy, setCopy] = useState(false);
  const [reval, setReval] = useState<any | null>(null);
  const archive = async () => {
    const restoring = !!item.archivedAt;
    const r = await confirm.ask({
      title: restoring ? `Bring ${item.itemNumber} back into the catalogue?` : `Archive ${item.itemNumber} ${item.name}?`,
      consequence: restoring
        ? 'It can be receipted and issued again. Nothing about its history changes: the movements were always there.'
        : 'It stops being offered on a receipt, an issue or a stocktake sheet. Nothing is deleted, and every movement against it stays exactly where it is, because those movements are the record of what the council bought and used. An item still holding stock cannot be archived: issue it, transfer it or write it off first.',
      confirmLabel: restoring ? 'Bring it back' : 'Archive it', danger: !restoring,
    });
    if (r === null) return;
    try { await api.stkArchiveItem(item.id, { restore: restoring }); setFlash(restoring ? 'Back in the catalogue.' : 'Archived.'); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-stores-workspace__item-drawer-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{item.itemNumber} {item.name}</div>
            <div className="lg-fs-sm lg-fw-400 lg-stores-workspace__item-drawer-box-2">
              {item.categoryName || 'no category'} · issued in {item.unitName.toLowerCase()}
              {item.code ? ` · council code ${item.code}` : ''}
              {item.archivedAt ? ' · ARCHIVED' : ''}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          <div className="lg-flex lg-gap-5 lg-wrap lg-mb-4 lg-items-baseline">
            <div>{item.belowMinimum ? <StatusChip label="Below minimum" color="var(--lg-red-550)" />
              : (item.belowSafe ? <StatusChip label="Below safe level" color="var(--lg-warning)" /> : <StatusChip label="Enough on hand" color="var(--lg-success)" />)}</div>
            <div><div className="lg-hint">On hand</div><div className="lg-fs-xl lg-fw-700">{q3(item.onHand)} {item.unitCode}</div></div>
            <div><div className="lg-hint">Value</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(item.valueOnHand)}</div></div>
            <div><div className="lg-hint">Valued</div><div>{(VALUATION_METHODS.find((v) => v[0] === item.valuationMethod) || ['', item.valuationMethod])[1]}{item.valuationMethod === 'fixed' ? ` at ${fmtMoney(item.fixedCost)}` : ''}</div></div>
            <div><div className="lg-hint">Charged to</div><div>{item.expenseAccountCode ? `${item.expenseAccountCode} ${item.expenseAccountName}` : <span className="lg-empty">the job decides</span>}</div></div>
          </div>
          <div className="lg-flex lg-gap-2 lg-wrap lg-mb-4">
            {canEdit && <button className="lg-btn" onClick={onEdit}>Edit the item</button>}
            {canEdit && !item.archivedAt && <button className="lg-btn--ghost" onClick={() => setCopy(true)}>Copy to a new item</button>}
            {canConfig && <button className="lg-btn--ghost" onClick={() => setBin({ stockItemId: item.id })}>Add a location or bin</button>}
            {canConfig && <button className="lg-btn--ghost" onClick={() => setConv({ stockItemId: item.id })}>Add a unit conversion</button>}
            {canEdit && <button className="lg-btn--ghost" onClick={archive}>{item.archivedAt ? 'Bring back into the catalogue' : 'Archive'}</button>}
          </div>
          {item.allowNegative && (
            <div className="lg-hint lg-mb-3">
              This item is allowed to go negative. That is how a BULK TANK behaves: it is dipped rather than counted, so a
              litre of apparent overdraw is its ordinary state. On anything that is counted, a negative balance is a mistake
              somebody has to find, and this is left off so the store refuses it at the counter instead.
            </div>
          )}

          <Section title="Where it is held">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Location</th><th className="lg-th--last">Bin</th>
                <th className="lg-text-right lg-th--last">On hand</th>
                <th className="lg-text-right lg-th--last">Average cost</th>
                <th className="lg-text-right lg-th--last">Last cost</th>
                <th className="lg-text-right lg-th--last">Value</th>
                <th className="lg-th--last">Last counted</th>
                <th className="lg-text-right lg-th--last">&nbsp;</th>
              </tr></thead>
              <tbody>
                {(item.balances || []).map((b: any) => (
                  <tr key={b.id}>
                    <td className="lg-stores-workspace__td">{b.locationCode} {b.locationName}</td>
                    <td className="lg-stores-workspace__td">{b.bin || <span className="lg-empty">no bin</span>}</td>
                    <td className="lg-stores-workspace__td-r">{q3(b.onHand)}</td>
                    <td className="lg-stores-workspace__td-r">{b.averageCost == null ? '' : fmtMoney(b.averageCost)}</td>
                    <td className="lg-stores-workspace__td-r">{b.lastCost == null ? '' : fmtMoney(b.lastCost)}</td>
                    <td className="lg-stores-workspace__td-r">{fmtMoney(b.valueOnHand)}</td>
                    <td className="lg-stores-workspace__td">{b.lastCountedAt ? fmtDate(b.lastCountedAt) : <span className="lg-empty">never</span>}</td>
                    <td className="lg-text-right lg-stores-workspace__td">
                      {canConfig && <button className="lg-btn--sm" onClick={() => setBin({ ...b, stockItemId: item.id })}>Edit</button>}
                      {canAdjust && <button className="lg-btn--sm lg-ml-2" onClick={() => setReval({ stockItemId: item.id, locationId: b.locationId, locationCode: b.locationCode, onHand: b.onHand, value: b.valueOnHand })}>Adjust value</button>}
                    </td>
                  </tr>
                ))}
                {!(item.balances || []).length && <tr><td colSpan={8} className="lg-empty">Not held anywhere yet. A location appears the moment stock arrives there, or can be set up in advance with a bin so the item is on the stocktake sheet.</td></tr>}
              </tbody>
            </table>
          </Section>

          {!!(item.conversions || []).length && (
            <Section title="Units it can be counted in">
              <div className="lg-hint lg-mb-2">
                A counter who weighs a bin of bolts instead of counting them records the weight, and the count sheet keeps
                BOTH figures: the kilograms they wrote down and the each-count it converts to. A variance nobody can check
                against the sheet in the counter's hand is a variance nobody will accept.
              </div>
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">Counted in</th><th className="lg-text-right lg-th--last">One of those is</th><th className="lg-th--last">Note</th><th className="lg-text-right lg-th--last">&nbsp;</th></tr></thead>
                <tbody>
                  {item.conversions.map((c: any) => (
                    <tr key={c.id}>
                      <td className="lg-stores-workspace__td">{c.fromUnitCode} {c.fromUnitName}</td>
                      <td className="lg-stores-workspace__td-r">{q3(c.factor)} {item.unitCode}</td>
                      <td className="lg-stores-workspace__td">{c.note || ''}</td>
                      <td className="lg-text-right lg-stores-workspace__td">{canConfig && <button className="lg-btn--sm" onClick={() => setConv({ ...c, stockItemId: item.id })}>Edit</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          <Section title="Movements">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Date</th><th className="lg-th--last">What</th><th className="lg-th--last">Location</th><th className="lg-th--last">Job</th>
                <th className="lg-th--last">Taken by</th><th className="lg-text-right lg-th--last">Quantity</th>
                <th className="lg-text-right lg-th--last">Unit cost</th><th className="lg-text-right lg-th--last">Value</th>
                <th className="lg-th--last">Journal</th>
              </tr></thead>
              <tbody>
                {(item.movements || []).map((m: any) => (
                  <tr key={m.id}>
                    <td className="lg-stores-workspace__td">{fmtDate(m.movementDate)}</td>
                    <td className="lg-stores-workspace__td">{kindLabel(m.kind)}</td>
                    <td className="lg-stores-workspace__td">{m.locationCode}</td>
                    <td className="lg-stores-workspace__td">{m.jobNumber ? `${m.jobNumber} ${m.jobName}` : (m.plantNumber || '')}</td>
                    <td className="lg-stores-workspace__td">{m.takenBy || ''}</td>
                    <td className="lg-stores-workspace__td-r">{q3(m.quantity)}</td>
                    <td className="lg-stores-workspace__td-r">{fmtMoney(m.unitCost)}</td>
                    <td className="lg-stores-workspace__td-r">{fmtMoney(m.value)}</td>
                    <td className="lg-stores-workspace__td">{m.journalNumber || <span className="lg-empty">none</span>}</td>
                  </tr>
                ))}
                {!(item.movements || []).length && <tr><td colSpan={9} className="lg-empty">Nothing has moved. The sum of this table is what the item is worth, which is why nothing here is ever edited or removed.</td></tr>}
              </tbody>
            </table>
          </Section>
        </div>
      </div>
      {bin && <BinEditor bin={bin} onClose={() => setBin(null)} onSaved={() => { setBin(null); setFlash('Saved.'); onChanged(); }} />}
      {conv && <ConversionEditor conv={conv} itemUnit={item.unitCode} onClose={() => setConv(null)} onSaved={() => { setConv(null); setFlash('Saved.'); onChanged(); }} />}
      {copy && <CopyItemDialog item={item} onClose={() => setCopy(false)} onSaved={(n) => { setCopy(false); setFlash(`Created ${n}. Its bins and unit conversions came across; no quantities did.`); onChanged(); }} />}
      {reval && <RevalueDialog target={reval} itemNumber={item.itemNumber} itemName={item.name} unit={item.unitCode}
        onClose={() => setReval(null)} onSaved={(msg) => { setReval(null); setFlash(msg); onChanged(); }} />}
      {confirm.node}
    </div>
  );
}

function ItemEditor({ item, categories, onClose, onSaved }: { item: any; categories: any[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...item });
  const [units, setUnits] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [creditors, setCreditors] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.stkUnits().then(setUnits).catch(() => setUnits([]));
    api.stkAccounts().then(setAccounts).catch(() => setAccounts([]));
    api.stkCreditors().then(setCreditors).catch(() => setCreditors([]));
  }, []);
  async function save() { try { await api.stkSaveItem(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  const cat = categories.find((c) => c.id === f.categoryId);
  return (
    <Modal title={item.id ? `${item.itemNumber} ${item.name}` : 'New stock item'} width={720} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>What it is<RequiredMark /></label>
          <input {...form.require('name', 'What it is', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })}
            placeholder="Bolt, M16 x 100 galvanised" />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Council code</label>
          <input className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} />
          <div className="lg-hint">The council's own code, where it keeps one. The item number above it is issued by this system.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('unitId')}>Issued in<RequiredMark /></label>
          <select {...form.require('unitId', 'Issued in', f.unitId)} className="lg-input" value={f.unitId || ''} onChange={(e) => setF({ ...f, unitId: e.target.value })}>
            <option value="">Choose a unit</option>
            {units.filter((u) => u.isActive !== false).map((u) => <option key={u.id} value={u.id}>{u.code} {u.name}</option>)}
          </select>
          <div className="lg-hint">Every quantity against this item is in this unit. A counter who uses another one records a conversion instead, which keeps both figures.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Category</label>
          <select className="lg-input" value={f.categoryId || ''} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
            <option value="">No category</option>
            {categories.filter((c) => c.isActive !== false).map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
          </select>
          {cat && <div className="lg-hint">Reports as {cat.elementCode ? `cost element ${cat.elementCode}` : 'materials'} on a job.</div>}
        </div>
      </div>
      <label className="lg-label">Description</label>
      <textarea className="lg-input lg-stores-workspace__item-editor-textarea" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Valued at</label>
          <select className="lg-input" value={f.valuationMethod || 'rolling'} onChange={(e) => setF({ ...f, valuationMethod: e.target.value })}>
            {VALUATION_METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <div className="lg-hint">
            A rolling average is recomputed every time stock arrives and is left alone when stock goes out, because issuing
            something cannot make the rest of it worth more.
          </div>
        </div>
        {f.valuationMethod === 'fixed' && (
          <div className="lg-flex-1">
            <label className="lg-label" htmlFor={form.id('fixedCost')}>Standard cost<RequiredMark /></label>
            <input {...form.require('fixedCost', 'Standard cost', f.fixedCost)} type="number" step="0.0001" className="lg-input"
              value={f.fixedCost ?? ''} onChange={(e) => setF({ ...f, fixedCost: e.target.value })} />
            <div className="lg-hint">Every receipt and issue is valued at this, whatever was paid. Without it the store would carry this item at nothing.</div>
          </div>
        )}
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Minimum level</label>
          <input type="number" step="0.001" className="lg-input" value={f.minLevel ?? ''} onChange={(e) => setF({ ...f, minLevel: e.target.value })} />
          <div className="lg-hint">Below this it is on the reorder report as urgent.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Safe level</label>
          <input type="number" step="0.001" className="lg-input" value={f.safeLevel ?? ''} onChange={(e) => setF({ ...f, safeLevel: e.target.value })} />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Reorder quantity</label>
          <input type="number" step="0.001" className="lg-input" value={f.reorderQuantity ?? ''} onChange={(e) => setF({ ...f, reorderQuantity: e.target.value })} />
          <div className="lg-hint">What a council orders at a time, where that is a fixed quantity rather than the shortfall.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Usual supplier</label>
          <select className="lg-input" value={f.creditorId || ''} onChange={(e) => setF({ ...f, creditorId: e.target.value })}>
            <option value="">None</option>
            {creditors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Supplier's code</label>
          <input className="lg-input" value={f.supplierCode || ''} onChange={(e) => setF({ ...f, supplierCode: e.target.value })} />
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Charge issues to</label>
          <select className="lg-input" value={f.expenseAccountId || ''} onChange={(e) => setF({ ...f, expenseAccountId: e.target.value })}>
            <option value="">Let the job decide</option>
            {accounts.filter((a) => a.accountType === 'expense').map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
          </select>
          <div className="lg-hint">
            Left empty on purpose for most items: the JOB an issue goes to carries the account its costs belong in, and it
            wins over this. This is the fallback for an issue to nothing in particular.
          </div>
        </div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-stores-workspace__item-editor-label">
        <input type="checkbox" checked={f.allowNegative === true} onChange={(e) => setF({ ...f, allowNegative: e.target.checked })} />
        This item may go negative
      </label>
      <div className="lg-hint">
        For a bulk tank, which is dipped rather than counted. On anything counted, leave it off: stock that goes negative is
        a store nobody can trust, and it is better refused at the counter than found at the next stocktake.
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-stores-workspace__item-editor-label">
        <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} />
        Offered on a receipt and an issue
      </label>
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-stores-workspace__item-editor-textarea-2" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
    </Modal>
  );
}

function CopyItemDialog({ item, onClose, onSaved }: { item: any; onClose: () => void; onSaved: (n: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ name: `${item.name} (copy)`, code: '' });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { const r = await api.stkCopyItem(item.id, f); onSaved(r.itemNumber || 'the new item'); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Copy ${item.itemNumber} to a new item`} width={560} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Create it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3">
        F252: most new items in a store are the item beside them in a different size. Everything about this one comes
        across except the quantities: the unit, the category, the valuation method, the levels, the supplier, the accounts,
        the bins it is held in and its unit conversions. The new item starts with nothing on hand, because nothing has
        arrived.
      </div>
      <label className="lg-label" htmlFor={form.id('name')}>What the new one is<RequiredMark /></label>
      <input {...form.require('name', 'What the new one is', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <label className="lg-label">Council code</label>
      <input className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} />
    </Modal>
  );
}

function BinEditor({ bin, onClose, onSaved }: { bin: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...bin });
  const [locs, setLocs] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.stkLocations().then(setLocs).catch(() => setLocs([])); }, []);
  async function save() { try { await api.stkSaveItemLocation(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={bin.id ? `${bin.locationCode} ${bin.bin || ''}`.trim() : 'Hold this item at a location'} width={520} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('locationId')}>Location<RequiredMark /></label>
      <select {...form.require('locationId', 'Location', f.locationId)} className="lg-input" value={f.locationId || ''}
        onChange={(e) => setF({ ...f, locationId: e.target.value })} disabled={!!bin.id}>
        <option value="">Choose a location</option>
        {locs.filter((l) => l.isActive !== false).map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}
      </select>
      <label className="lg-label">Bin</label>
      <input className="lg-input" value={f.bin || ''} onChange={(e) => setF({ ...f, bin: e.target.value })} placeholder="A-14" />
      <div className="lg-hint">Where in the store it sits. The stocktake sheet is ordered by it, which is what lets a count be done in one walk of the aisles.</div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Minimum here</label>
          <input type="number" step="0.001" className="lg-input" value={f.minLevel ?? ''} onChange={(e) => setF({ ...f, minLevel: e.target.value })} />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Safe level here</label>
          <input type="number" step="0.001" className="lg-input" value={f.safeLevel ?? ''} onChange={(e) => setF({ ...f, safeLevel: e.target.value })} />
        </div>
      </div>
      <div className="lg-hint">A level set here is for this location only. The reorder report works off the item's own levels across every location.</div>
    </Modal>
  );
}

function ConversionEditor({ conv, itemUnit, onClose, onSaved }: { conv: any; itemUnit: string; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...conv });
  const [units, setUnits] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.stkUnits().then(setUnits).catch(() => setUnits([])); }, []);
  async function save() { try { await api.stkSaveConversion(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title="A unit this item can be counted in" width={520} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3">
        F262: a counter weighs a bin of bolts rather than counting them. Recording the conversion lets them enter the
        kilograms they actually read off the scales, and the sheet keeps both that figure and the each-count it works out to.
      </div>
      <label className="lg-label" htmlFor={form.id('fromUnitId')}>Counted in<RequiredMark /></label>
      <select {...form.require('fromUnitId', 'Counted in', f.fromUnitId)} className="lg-input" value={f.fromUnitId || ''} onChange={(e) => setF({ ...f, fromUnitId: e.target.value })}>
        <option value="">Choose a unit</option>
        {units.filter((u) => u.isActive !== false).map((u) => <option key={u.id} value={u.id}>{u.code} {u.name}</option>)}
      </select>
      <label className="lg-label" htmlFor={form.id('factor')}>One of those is how many {itemUnit}?<RequiredMark /></label>
      <input {...form.require('factor', 'The conversion factor', f.factor)} type="number" step="0.000001" className="lg-input"
        value={f.factor ?? ''} onChange={(e) => setF({ ...f, factor: e.target.value })} />
      <div className="lg-hint">One kilogram of M16 bolts being 6.7 bolts is written as 6.7 here.</div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Weighed, 149 g a bolt" />
    </Modal>
  );
}

function RevalueDialog({ target, itemNumber, itemName, unit, onClose, onSaved }:
{ target: any; itemNumber: string; itemName: string; unit: string; onClose: () => void; onSaved: (msg: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...target, date: today() });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try {
      const r = await api.stkRevalue(f);
      onSaved(`Value adjusted by ${fmtMoney(r.amount)}, journal ${r.journalNumber}. The quantity on hand did not change.`);
    } catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Adjust what ${itemNumber} is carried at`} width={560} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Post the adjustment</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3">
        F265: the quantity is right and the VALUE is wrong. {itemName} at {target.locationCode} is {q3(target.onHand)} {unit}
        {' '}carried at {fmtMoney(target.value)}. Nothing moves on the shelf; the balance sheet changes, which is why this
        needs a reason and is a separate permission from issuing stock. To correct a QUANTITY, count it on a stocktake.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('amount')}>Out by how much<RequiredMark /></label>
          <input {...form.require('amount', 'The amount', f.amount)} type="number" step="0.01" className="lg-input"
            value={f.amount ?? ''} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          <div className="lg-hint">Positive writes the value up, negative writes it down.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Date</label>
          <DateInput type="date" className="lg-input" value={f.date || ''} onChange={(e) => setF({ ...f, date: e.target.value })} />
        </div>
      </div>
      <label className="lg-label" htmlFor={form.id('reason')}>Why<RequiredMark /></label>
      <textarea {...form.require('reason', 'The reason', f.reason)} className="lg-input lg-stores-workspace__revalue-dialog-textarea"
        value={f.reason || ''} onChange={(e) => setF({ ...f, reason: e.target.value })}
        placeholder="Emulsion in the drum has gone off and is worth scrap value" />
    </Modal>
  );
}

/* ---- Issues and returns -------------------------------------------------- */
function Issues({ canIssue, canAdjust }: { canIssue: boolean; canAdjust: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [locs, setLocs] = useState<any[]>([]);
  const [state, setState] = useState('open');
  const [locationId, setLocationId] = useState('');
  const [heldOnly, setHeldOnly] = useState(false);
  const [held, setHeld] = useState<any>(null);
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => {
    api.stkIssues({ state: state || undefined, locationId, heldOnly })
      .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
    api.stkHeldIssues().then(setHeld).catch(() => setHeld(null));
  };
  useEffect(() => { load(); }, [state, locationId, heldOnly]);
  useEffect(() => { api.stkLocations().then(setLocs).catch(() => setLocs([])); }, []);
  const openDrawer = (id: string) => api.stkIssue(id).then(setOpen).catch((e: any) => setErr(e.message));
  const cols: GridCol[] = [
    { key: 'issueNumber', label: 'Reference' },
    { key: 'issueDate', label: 'Date', render: (r) => fmtDate(r.issueDate) },
    { key: 'locationCode', label: 'Out of' },
    { key: 'jobNumber', label: 'Job', render: (r) => (r.jobNumber ? `${r.jobNumber} ${r.jobName}` : <span className="lg-empty">per line</span>) },
    { key: 'plantNumber', label: 'Machine', defaultHidden: true },
    { key: 'takenBy', label: 'Taken by' },
    { key: 'lineCount', label: 'Lines', align: 'right' },
    { key: 'totalValue', label: 'Value', align: 'right', render: (r) => fmtMoney(r.totalValue) },
    { key: 'isHeld', label: 'Held', render: (r) => (r.isHeld ? <StatusChip label="Held" color="var(--lg-warning)" /> : '') },
    { key: 'journalNumber', label: 'Journal' },
    { key: 'state', label: 'State', render: (r) => chip(DOC_STATE, r.state) },
  ];
  return (
    <Panel title="Issues and returns" blurb="What has gone out over the counter and what has come back. A batch is written line by line as it is typed, so a storeman serving a queue never loses a docket to a timeout, and posting it is a separate act that charges the jobs and takes the value out of the inventory account. A return is a negative line on an ordinary batch, priced at what the job was charged rather than at today's average.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {held && held.overdue?.length > 0 && (
        <div className="lg-err lg-stores-workspace__dashboard-box" role="alert">
          <strong>{held.overdue.length} issue{held.overdue.length === 1 ? '' : 's'} held for more than {held.afterDays} days.</strong>{' '}
          Stock released on a provisional cost before the supplier's invoice arrived (F259). The job carries the provisional
          figure until somebody releases the hold, so the longer it sits the longer the works cost is a guess.
        </div>
      )}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div>
          <label className="lg-label">State</label>
          <select className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Everything</option><option value="open">Open at the counter</option>
            <option value="posted">Posted</option><option value="cancelled">Cancelled</option>
          </select>
        </div>
        <div><label className="lg-label">Out of</label><select className="lg-input" value={locationId} onChange={(e) => setLocationId(e.target.value)}><option value="">Any location</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}</select></div>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2">
          <input type="checkbox" checked={heldOnly} onChange={(e) => setHeldOnly(e.target.checked)} /> Held only
        </label>
      </div>
      <DataGrid gridId="stores-issues" rows={rows} error={err} columns={cols}
        onRowClick={(r) => openDrawer(r.id)}
        onCreate={canIssue ? () => setEdit({ issueDate: today() }) : undefined}
        createLabel="Start an issue batch"
        actions={[{ label: 'Open', onClick: (r) => openDrawer(r.id) }]}
        empty={emptyState('Nothing has been issued.', 'An issue batch is one trip to the counter: the job, who is taking it, and a line for each thing they take. Start one, add the lines, then post it — the lines are saved as they are entered, so an interrupted batch is still there when the storeman comes back to it.')} />
      {open && <IssueDrawer issue={open} canIssue={canIssue} canAdjust={canAdjust}
        onClose={() => setOpen(null)}
        onChanged={() => { api.stkIssue(open.id).then(setOpen).catch(() => setOpen(null)); load(); }}
        onDone={(msg) => { setOpen(null); setFlash(msg); load(); }}
        onEdit={() => { setEdit(open); }} />}
      {edit && <IssueEditor issue={edit} onClose={() => setEdit(null)}
        onSaved={(id) => { setEdit(null); load(); openDrawer(id); }} />}
    </Panel>
  );
}

function IssueDrawer({ issue, canIssue, canAdjust, onClose, onChanged, onDone, onEdit }:
{ issue: any; canIssue: boolean; canAdjust: boolean; onClose: () => void; onChanged: () => void; onDone: (msg: string) => void; onEdit: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const { setFlash, flashRegion } = useFlash();
  const confirm = useConfirm();
  const [err, setErr] = useState<string | null>(null);
  const [line, setLine] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const isOpen = issue.state === 'open';
  const post = async () => {
    const r = await confirm.ask({
      title: `Post ${issue.issueNumber}?`,
      consequence: `One journal is written: each job debited with what it took, and the inventory account credited with ${fmtMoney(issue.total)}. The stock leaves the store at that moment and the batch stops being editable. Anything that would take the store negative is refused before the journal exists, so nothing is half posted.`,
      confirmLabel: 'Post the batch',
    });
    if (r === null) return;
    setBusy(true);
    try {
      const res = await api.stkPostIssue(issue.id, {});
      onDone(`${issue.issueNumber} posted: ${res.lines} line(s), ${fmtMoney(res.totalValue)}, journal ${res.journalNumber}.`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const cancel = async () => {
    const r = await confirm.ask({
      title: `Cancel ${issue.issueNumber}?`,
      consequence: 'The batch is marked cancelled with the reason on it. Nothing has been posted, so no stock has moved and there is nothing to reverse. The lines stay on the record.',
      confirmLabel: 'Cancel the batch', danger: true,
      reason: { label: 'Why', required: true },
    });
    if (r === null) return;
    try { await api.stkCancelIssue(issue.id, { reason: r }); onDone(`${issue.issueNumber} cancelled.`); }
    catch (e: any) { setErr(e.message); }
  };
  const reverse = async () => {
    const r = await confirm.ask({
      title: `Reverse ${issue.issueNumber}?`,
      consequence: 'Every line goes back on the shelf at the price it left at, and the journal is REVERSED rather than deleted, which brings the job\'s cost back down the way the ledger takes anything back. Use a RETURN instead where the stock is physically coming back from a job: a reversal says the issue should never have been made.',
      confirmLabel: 'Reverse it', danger: true,
      reason: { label: 'Why', required: true },
    });
    if (r === null) return;
    try { const res = await api.stkReverseIssue(issue.id, { reason: r }); onDone(`Reversed by journal ${res.reversalJournal}: ${res.movements} movement(s) put back at the price they left at.`); }
    catch (e: any) { setErr(e.message); }
  };
  const release = async () => {
    const r = await confirm.ask({
      title: `Release the hold on ${issue.issueNumber}?`,
      consequence: 'The batch stops being chased. The cost already on the job stays as it is; where the invoice came in at a different price, record that on the stock cost file so the difference is visible rather than buried.',
      confirmLabel: 'Release the hold',
      reason: { label: 'Note', required: false },
    });
    if (r === null) return;
    try { await api.stkReleaseHold(issue.id, { note: r || undefined }); setFlash('Hold released.'); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  const del = async (l: any) => {
    const r = await confirm.ask({
      title: `Remove line ${l.lineNo}?`,
      consequence: 'The line is removed from the batch. Nothing has been posted, so no stock has moved.',
      confirmLabel: 'Remove it', danger: true,
    });
    if (r === null) return;
    try { await api.stkDeleteIssueLine(l.id); onChanged(); } catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-stores-workspace__issue-drawer-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{issue.issueNumber}</div>
            <div className="lg-fs-sm lg-fw-400 lg-stores-workspace__item-drawer-box-2">
              {fmtDate(issue.issueDate)} · out of {issue.locationCode} {issue.locationName}
              {issue.jobNumber ? ` · ${issue.jobNumber} ${issue.jobName}` : ''}
              {issue.takenBy ? ` · taken by ${issue.takenBy}` : ''}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          {/* THE REFUSAL, BEFORE THE PRESS. */}
          {!!(issue.refusals || []).length && (
            <div className="lg-err" role="alert">
              <strong>This batch cannot be posted as it stands.</strong>
              <ul className="lg-stores-workspace__issue-drawer-list">{issue.refusals.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
              Count what is there and adjust it, issue from a location that has it, or reduce the line. Stock that goes
              negative is a store nobody can trust, so it is refused here rather than found at the next stocktake.
            </div>
          )}
          <div className="lg-flex lg-gap-5 lg-wrap lg-mb-4 lg-items-baseline">
            <div>{chip(DOC_STATE, issue.state)}</div>
            {issue.isHeld && <div><StatusChip label="Held" color="var(--lg-warning)" /></div>}
            <div><div className="lg-hint">Lines</div><div>{(issue.lines || []).length}</div></div>
            <div><div className="lg-hint">Value</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(issue.total)}</div></div>
            {issue.journalNumber && <div><div className="lg-hint">Journal</div><div>{issue.journalNumber}</div></div>}
            {issue.postedAt && <div><div className="lg-hint">Posted</div><div>{fmtDateTime(issue.postedAt)}</div></div>}
          </div>
          {issue.heldReason && <div className="lg-hint lg-mb-3">Held: {issue.heldReason}</div>}
          <div className="lg-flex lg-gap-2 lg-wrap lg-mb-4">
            {isOpen && canIssue && <button className="lg-btn" onClick={() => setLine({ issueId: issue.id })}>Add a line</button>}
            {/* The Post button is NOT drawn dead when the batch cannot be
                posted. A grey button is an officer with no way to find out what
                it is waiting for, and the refusal banner above already names
                every line that is short, so the button is simply absent until
                there is something postable. */}
            {isOpen && canIssue && !!(issue.lines || []).length && !(issue.refusals || []).length
              && <button className="lg-btn" disabled={busy} onClick={post}>Post the batch</button>}
            {isOpen && canIssue && <button className="lg-btn--ghost" onClick={onEdit}>Edit the header</button>}
            {isOpen && canIssue && <button className="lg-btn--ghost" onClick={cancel}>Cancel the batch</button>}
            {issue.state === 'posted' && issue.isHeld && canIssue && <button className="lg-btn--ghost" onClick={release}>Release the hold</button>}
            {issue.state === 'posted' && canAdjust && <button className="lg-btn--ghost" onClick={reverse}>Reverse it</button>}
          </div>
          <Section title="Lines">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Line</th><th className="lg-th--last">Item</th><th className="lg-th--last">Job</th><th className="lg-th--last">Taken by</th>
                <th className="lg-text-right lg-th--last">Quantity</th>
                <th className="lg-text-right lg-th--last">On hand</th>
                <th className="lg-text-right lg-th--last">Unit cost</th>
                <th className="lg-text-right lg-th--last">Value</th>
                <th className="lg-text-right lg-th--last">&nbsp;</th>
              </tr></thead>
              <tbody>
                {(issue.lines || []).map((l: any) => {
                  const short = Number(l.quantity) < 0 && !l.allowNegative && Number(l.onHand) + Number(l.quantity) < -0.0001;
                  return (
                    <tr key={l.id} className={`${((short)) ? 'lg-stores-workspace__tr-i10--v1a' : ''}`}>
                      <td className="lg-stores-workspace__td">{l.lineNo}</td>
                      <td className="lg-stores-workspace__td">{l.itemNumber} {l.itemName}{l.returnsMovementId ? ' (return)' : ''}</td>
                      <td className="lg-stores-workspace__td">{l.lineJobNumber || (issue.jobNumber || <span className="lg-empty">batch job</span>)}</td>
                      <td className="lg-stores-workspace__td">{l.takenBy || ''}</td>
                      <td className="lg-stores-workspace__td-r">{q3(l.quantity)} {l.unitCode}</td>
                      <td className="lg-stores-workspace__td-r">{q3(l.onHand)}</td>
                      <td className="lg-stores-workspace__td-r">{fmtMoney(l.effectiveUnitCost)}</td>
                      <td className="lg-stores-workspace__td-r">{fmtMoney(l.value)}</td>
                      <td className="lg-text-right lg-stores-workspace__td">
                        {isOpen && canIssue && <button className="lg-btn--sm" onClick={() => setLine({ ...l, issueId: issue.id })}>Edit</button>}
                        {isOpen && canIssue && <button className="lg-btn--sm lg-ml-2" onClick={() => del(l)}>Remove</button>}
                      </td>
                    </tr>
                  );
                })}
                {!(issue.lines || []).length && <tr><td colSpan={9} className="lg-empty">No lines yet. Each one is written to the database the moment it is entered, which is what stops a long batch being lost.</td></tr>}
              </tbody>
            </table>
          </Section>
          <div className="lg-hint">
            A RETURN is a negative quantity on an ordinary line. Where the line names the movement it is returning, the
            original issue's price is used rather than today's average, because crediting a job at a different price than it
            was charged leaves the job wrong by the difference.
          </div>
        </div>
      </div>
      {line && <IssueLineEditor line={line} locationId={issue.locationId} onClose={() => setLine(null)}
        onSaved={() => { setLine(null); onChanged(); }} />}
      {confirm.node}
    </div>
  );
}

function IssueEditor({ issue, onClose, onSaved }: { issue: any; onClose: () => void; onSaved: (id: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...issue });
  const [locs, setLocs] = useState<any[]>([]);
  const [jobs, setJobs] = useState<any[]>([]);
  const [plant, setPlant] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.stkLocations().then(setLocs).catch(() => setLocs([]));
    api.stkJobs().then(setJobs).catch(() => setJobs([]));
    api.stkPlant().then(setPlant).catch(() => setPlant([]));
  }, []);
  async function save() {
    try { const r = await api.stkSaveIssue(f); onSaved(r.id || issue.id); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={issue.id ? `${issue.issueNumber}` : 'Start an issue batch'} width={640} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">{issue.id ? 'Save' : 'Start the batch'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      {!issue.id && (
        <div className="lg-hint lg-mb-3">
          The job and the taker here are the DEFAULT for every line, which is what makes a counter fast: one person takes
          eleven things for one job. A line can name its own job where somebody takes two things for two.
        </div>
      )}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('locationId')}>Out of<RequiredMark /></label>
          <select {...form.require('locationId', 'The location', f.locationId)} className="lg-input" value={f.locationId || ''} onChange={(e) => setF({ ...f, locationId: e.target.value })}>
            <option value="">Choose a location</option>
            {locs.filter((l) => l.isActive !== false).map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Date</label>
          <DateInput type="date" className="lg-input" value={(f.issueDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, issueDate: e.target.value })} />
        </div>
      </div>
      <label className="lg-label">Job</label>
      <select className="lg-input" value={f.jobId || ''} onChange={(e) => setF({ ...f, jobId: e.target.value })}>
        <option value="">No batch job, each line names its own</option>
        {jobs.map((j) => <option key={j.id} value={j.id}>{j.jobNumber} {j.name}</option>)}
      </select>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Taken by</label>
          <input className="lg-input" value={f.takenBy || ''} onChange={(e) => setF({ ...f, takenBy: e.target.value })} placeholder="Name or employee number" />
          <div className="lg-hint">Free text on purpose: a storeman at a counter writes a name on a docket and does not stop to pick from a list.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">For a machine</label>
          <select className="lg-input" value={f.plantId || ''} onChange={(e) => setF({ ...f, plantId: e.target.value })}>
            <option value="">None</option>
            {plant.map((p) => <option key={p.id} value={p.id}>{p.plantNumber} {p.name}</option>)}
          </select>
          <div className="lg-hint">Parts or fuel for a machine. Its maintenance job is where the cost belongs.</div>
        </div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-stores-workspace__item-editor-label">
        <input type="checkbox" checked={f.isHeld === true} onChange={(e) => setF({ ...f, isHeld: e.target.checked })} />
        Released before the supplier's invoice arrived
      </label>
      {f.isHeld && (
        <>
          <label className="lg-label">Why it is held</label>
          <input className="lg-input" value={f.heldReason || ''} onChange={(e) => setF({ ...f, heldReason: e.target.value })} placeholder="Taken off the truck before the delivery was invoiced" />
          <div className="lg-hint">F259: the job carries a provisional cost until the hold is released, and the issue stays on the held list so it gets chased.</div>
        </>
      )}
      <label className="lg-label">Note</label>
      <textarea className="lg-input lg-stores-workspace__item-editor-textarea-2" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

function IssueLineEditor({ line, locationId, onClose, onSaved }: { line: any; locationId: string; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...line });
  const [items, setItems] = useState<any[]>([]);
  const [jobs, setJobs] = useState<any[]>([]);
  const [moves, setMoves] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [isReturn, setIsReturn] = useState<boolean>(Number(line.quantity || 0) < 0);
  useEffect(() => {
    api.stkItems({ locationId }).then(setItems).catch(() => setItems([]));
    api.stkJobs().then(setJobs).catch(() => setJobs([]));
  }, [locationId]);
  /* The movements this line could be a return OF, read as soon as an item is
     chosen (F258): returning stock at today's average rather than at what the
     job was charged leaves the job wrong by the difference. */
  useEffect(() => {
    if (!f.stockItemId) { setMoves([]); return; }
    api.stkMovements({ itemId: f.stockItemId, locationId, kind: 'issue' }).then((r) => setMoves(r.slice(0, 40))).catch(() => setMoves([]));
  }, [f.stockItemId, locationId]);
  const chosen = items.find((i) => i.id === f.stockItemId);
  async function save() {
    const qty = Math.abs(Number(f.quantity || 0)) * (isReturn ? -1 : 1);
    try { await api.stkSaveIssueLine({ ...f, quantity: qty }); onSaved(); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={line.id ? `Line ${line.lineNo}` : 'Add a line'} width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save the line</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('stockItemId')}>Item<RequiredMark /></label>
      <select {...form.require('stockItemId', 'The item', f.stockItemId)} className="lg-input" value={f.stockItemId || ''}
        onChange={(e) => setF({ ...f, stockItemId: e.target.value, returnsMovementId: '' })}>
        <option value="">Choose an item</option>
        {items.map((i) => <option key={i.id} value={i.id}>{i.itemNumber} {i.name} ({q3(i.onHand)} {i.unitCode} on hand)</option>)}
      </select>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-stores-workspace__item-editor-label">
        <input type="checkbox" checked={isReturn} onChange={(e) => { setIsReturn(e.target.checked); setF({ ...f, returnsMovementId: '' }); }} />
        This is stock coming BACK
      </label>
      {isReturn && (
        <>
          <label className="lg-label">Returning which issue</label>
          <select className="lg-input" value={f.returnsMovementId || ''} onChange={(e) => setF({ ...f, returnsMovementId: e.target.value, unitCost: '' })}>
            <option value="">Not known, price it at the current average</option>
            {moves.map((m) => <option key={m.id} value={m.id}>{fmtDate(m.movementDate)} · {q3(m.quantity)} at {fmtMoney(m.unitCost)}{m.jobNumber ? ` · ${m.jobNumber}` : ''}</option>)}
          </select>
          <div className="lg-hint">
            Naming the issue is what makes the credit right: the job gets back exactly what it was charged, which is not
            the same number as today's average once a later delivery has come in at a different price.
          </div>
        </>
      )}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('quantity')}>How many{chosen ? ` (${chosen.unitCode})` : ''}<RequiredMark /></label>
          <input {...form.require('quantity', 'The quantity', f.quantity)} type="number" step="0.001" className="lg-input"
            value={f.quantity == null ? '' : Math.abs(Number(f.quantity))} onChange={(e) => setF({ ...f, quantity: e.target.value })} />
          {chosen && <div className="lg-hint">{q3(chosen.onHand)} {chosen.unitCode} on hand{chosen.averageCost != null ? ` at ${fmtMoney(chosen.averageCost)}` : ''}.</div>}
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Price it at</label>
          <input type="number" step="0.0001" className="lg-input" value={f.unitCost ?? ''} onChange={(e) => setF({ ...f, unitCost: e.target.value })}
            disabled={isReturn && !!f.returnsMovementId} />
          <div className="lg-hint">{isReturn && f.returnsMovementId ? 'Taken from the issue being returned.' : 'Left empty, the item\'s own valuation method decides.'}</div>
        </div>
      </div>
      <label className="lg-label">Job for this line</label>
      <select className="lg-input" value={f.jobId || ''} onChange={(e) => setF({ ...f, jobId: e.target.value })}>
        <option value="">The batch's job</option>
        {jobs.map((j) => <option key={j.id} value={j.id}>{j.jobNumber} {j.name}</option>)}
      </select>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Taken by</label>
          <input className="lg-input" value={f.takenBy || ''} onChange={(e) => setF({ ...f, takenBy: e.target.value })} placeholder="The batch's taker" />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label">Note</label>
          <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </div>
      </div>
    </Modal>
  );
}

/* ---- Receipts ------------------------------------------------------------ */
function Receipts({ canReceipt }: { canReceipt: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [locs, setLocs] = useState<any[]>([]);
  const [state, setState] = useState('open');
  const [locationId, setLocationId] = useState('');
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.stkReceipts({ state: state || undefined, locationId })
    .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, [state, locationId]);
  useEffect(() => { api.stkLocations().then(setLocs).catch(() => setLocs([])); }, []);
  const openDrawer = (id: string) => api.stkReceipt(id).then(setOpen).catch((e: any) => setErr(e.message));
  const cols: GridCol[] = [
    { key: 'receiptNumber', label: 'Reference' },
    { key: 'receiptDate', label: 'Date', render: (r) => fmtDate(r.receiptDate) },
    { key: 'locationCode', label: 'Into' },
    { key: 'supplier', label: 'Supplier', render: (r) => (r.supplier || <span className="lg-empty">not named</span>) },
    { key: 'poNumber', label: 'Purchase order' },
    { key: 'docketRef', label: 'Delivery docket' },
    { key: 'lineCount', label: 'Lines', align: 'right' },
    { key: 'totalValue', label: 'Value', align: 'right', render: (r) => fmtMoney(r.totalValue) },
    { key: 'journalNumber', label: 'Journal' },
    { key: 'state', label: 'State', render: (r) => chip(DOC_STATE, r.state) },
  ];
  return (
    <Panel title="Receipts" blurb="Stock arriving: what came in, at what it cost, and into which location. Posting a receipt puts the value into the inventory account and takes it out of the accrual, or out of the account the purchase order named. Lines are saved as they are entered, so a long delivery can be typed in over a break.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div>
          <label className="lg-label">State</label>
          <select className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Everything</option><option value="open">Open</option><option value="posted">Posted</option>
          </select>
        </div>
        <div><label className="lg-label">Into</label><select className="lg-input" value={locationId} onChange={(e) => setLocationId(e.target.value)}><option value="">Any location</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}</select></div>
      </div>
      <DataGrid gridId="stores-receipts" rows={rows} error={err} columns={cols}
        onRowClick={(r) => openDrawer(r.id)}
        onCreate={canReceipt ? () => setEdit({ receiptDate: today() }) : undefined}
        createLabel="New receipt"
        actions={[{ label: 'Open', onClick: (r) => openDrawer(r.id) }]}
        empty={emptyState('Nothing has been received.', 'A receipt is one delivery. It needs the location it arrived at and a line for each item with the cost it arrived at, which is what sets the value the store carries it at.')} />
      {open && <ReceiptDrawer receipt={open} canReceipt={canReceipt}
        onClose={() => setOpen(null)}
        onChanged={() => { api.stkReceipt(open.id).then(setOpen).catch(() => setOpen(null)); load(); }}
        onDone={(msg) => { setOpen(null); setFlash(msg); load(); }}
        onEdit={() => setEdit(open)} />}
      {edit && <ReceiptEditor receipt={edit} onClose={() => setEdit(null)}
        onSaved={(id) => { setEdit(null); load(); openDrawer(id); }} />}
    </Panel>
  );
}

function ReceiptDrawer({ receipt, canReceipt, onClose, onChanged, onDone, onEdit }:
{ receipt: any; canReceipt: boolean; onClose: () => void; onChanged: () => void; onDone: (msg: string) => void; onEdit: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const confirm = useConfirm();
  const { flashRegion } = useFlash();
  const [err, setErr] = useState<string | null>(null);
  const [line, setLine] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const isOpen = receipt.state === 'open';
  const total = (receipt.lines || []).reduce((t: number, l: any) => t + Number(l.value || 0), 0);
  const post = async () => {
    const r = await confirm.ask({
      title: `Post ${receipt.receiptNumber}?`,
      consequence: `One journal is written: the inventory account debited with ${fmtMoney(total)}, and the credit going to the account each line's purchase order names, or to the accrual account where there is no order behind it. The stock is on hand from that moment and the receipt stops being editable.`,
      confirmLabel: 'Post the receipt',
    });
    if (r === null) return;
    setBusy(true);
    try {
      const res = await api.stkPostReceipt(receipt.id, {});
      onDone(`${receipt.receiptNumber} posted: ${res.lines} line(s), ${fmtMoney(res.totalValue)}, journal ${res.journalNumber}.`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const del = async (l: any) => {
    const r = await confirm.ask({
      title: `Remove line ${l.lineNo}?`, consequence: 'Nothing has been posted, so no stock has arrived yet.',
      confirmLabel: 'Remove it', danger: true,
    });
    if (r === null) return;
    try { await api.stkDeleteReceiptLine(l.id); onChanged(); } catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-stores-workspace__receipt-drawer-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{receipt.receiptNumber}</div>
            <div className="lg-fs-sm lg-fw-400 lg-stores-workspace__item-drawer-box-2">
              {fmtDate(receipt.receiptDate)} · into {receipt.locationCode} {receipt.locationName}
              {receipt.supplier ? ` · ${receipt.supplier}` : ''}
              {receipt.poNumber ? ` · order ${receipt.poNumber}` : ''}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          <div className="lg-flex lg-gap-5 lg-wrap lg-mb-4 lg-items-baseline">
            <div>{chip(DOC_STATE, receipt.state)}</div>
            <div><div className="lg-hint">Lines</div><div>{(receipt.lines || []).length}</div></div>
            <div><div className="lg-hint">Value</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(receipt.state === 'posted' ? receipt.totalValue : total)}</div></div>
            {receipt.docketRef && <div><div className="lg-hint">Docket</div><div>{receipt.docketRef}</div></div>}
            {receipt.journalNumber && <div><div className="lg-hint">Journal</div><div>{receipt.journalNumber}</div></div>}
            {receipt.postedAt && <div><div className="lg-hint">Posted</div><div>{fmtDateTime(receipt.postedAt)}</div></div>}
          </div>
          <div className="lg-flex lg-gap-2 lg-wrap lg-mb-4">
            {isOpen && canReceipt && <button className="lg-btn" onClick={() => setLine({ receiptId: receipt.id })}>Add a line</button>}
            {isOpen && canReceipt && !!(receipt.lines || []).length && <button className="lg-btn" disabled={busy} onClick={post}>Post the receipt</button>}
            {isOpen && canReceipt && <button className="lg-btn--ghost" onClick={onEdit}>Edit the header</button>}
          </div>
          <Section title="Lines">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Line</th><th className="lg-th--last">Item</th>
                <th className="lg-text-right lg-th--last">Quantity</th>
                <th className="lg-text-right lg-th--last">Unit cost</th>
                <th className="lg-text-right lg-th--last">Value</th>
                <th className="lg-text-right lg-th--last">Invoiced at</th>
                <th className="lg-th--last">Note</th><th className="lg-text-right lg-th--last">&nbsp;</th>
              </tr></thead>
              <tbody>
                {(receipt.lines || []).map((l: any) => (
                  <tr key={l.id}>
                    <td className="lg-stores-workspace__td">{l.lineNo}</td>
                    <td className="lg-stores-workspace__td">{l.itemNumber} {l.itemName}</td>
                    <td className="lg-stores-workspace__td-r">{q3(l.quantity)} {l.unitCode}</td>
                    <td className="lg-stores-workspace__td-r">{fmtMoney(l.unitCost)}</td>
                    <td className="lg-stores-workspace__td-r">{fmtMoney(l.value)}</td>
                    <td className="lg-stores-workspace__td-r">{l.invoicedUnitCost == null ? <span className="lg-empty">no invoice yet</span> : fmtMoney(l.invoicedUnitCost)}</td>
                    <td className="lg-stores-workspace__td">{l.note || ''}</td>
                    <td className="lg-text-right lg-stores-workspace__td">
                      {isOpen && canReceipt && <button className="lg-btn--sm" onClick={() => setLine({ ...l, receiptId: receipt.id })}>Edit</button>}
                      {isOpen && canReceipt && <button className="lg-btn--sm lg-ml-2" onClick={() => del(l)}>Remove</button>}
                    </td>
                  </tr>
                ))}
                {!(receipt.lines || []).length && <tr><td colSpan={8} className="lg-empty">No lines yet.</td></tr>}
              </tbody>
            </table>
          </Section>
          {receipt.state === 'posted' && (
            <div className="lg-hint">
              What the supplier's invoice actually charged goes on the Stock Cost File screen. Until it is recorded, the
              difference between the docket price and the invoice price is sitting in the accrual account where nobody can
              see it.
            </div>
          )}
        </div>
      </div>
      {line && <ReceiptLineEditor line={line} onClose={() => setLine(null)} onSaved={() => { setLine(null); onChanged(); }} />}
      {confirm.node}
    </div>
  );
}

function ReceiptEditor({ receipt, onClose, onSaved }: { receipt: any; onClose: () => void; onSaved: (id: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...receipt });
  const [locs, setLocs] = useState<any[]>([]);
  const [creditors, setCreditors] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.stkLocations().then(setLocs).catch(() => setLocs([]));
    api.stkCreditors().then(setCreditors).catch(() => setCreditors([]));
  }, []);
  async function save() {
    try { const r = await api.stkSaveReceipt(f); onSaved(r.id || receipt.id); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={receipt.id ? `${receipt.receiptNumber}` : 'New receipt'} width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">{receipt.id ? 'Save' : 'Start the receipt'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('locationId')}>Into<RequiredMark /></label>
          <select {...form.require('locationId', 'The location', f.locationId)} className="lg-input" value={f.locationId || ''} onChange={(e) => setF({ ...f, locationId: e.target.value })}>
            <option value="">Choose a location</option>
            {locs.filter((l) => l.isActive !== false).map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Date</label>
          <DateInput type="date" className="lg-input" value={(f.receiptDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, receiptDate: e.target.value })} />
        </div>
      </div>
      <label className="lg-label">Supplier</label>
      <select className="lg-input" value={f.creditorId || ''} onChange={(e) => setF({ ...f, creditorId: e.target.value })}>
        <option value="">Not named</option>
        {creditors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <label className="lg-label">Delivery docket</label>
      <input className="lg-input" value={f.docketRef || ''} onChange={(e) => setF({ ...f, docketRef: e.target.value })} />
      <div className="lg-hint">The number on the paper that came with the load, which is what an auditor asks to see beside the receipt.</div>
      <label className="lg-label">Note</label>
      <textarea className="lg-input lg-stores-workspace__item-editor-textarea-2" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

function ReceiptLineEditor({ line, onClose, onSaved }: { line: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...line });
  const [items, setItems] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.stkItems().then(setItems).catch(() => setItems([])); }, []);
  const chosen = items.find((i) => i.id === f.stockItemId);
  async function save() { try { await api.stkSaveReceiptLine(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={line.id ? `Line ${line.lineNo}` : 'Add a line'} width={580} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save the line</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('stockItemId')}>Item<RequiredMark /></label>
      <select {...form.require('stockItemId', 'The item', f.stockItemId)} className="lg-input" value={f.stockItemId || ''} onChange={(e) => setF({ ...f, stockItemId: e.target.value })}>
        <option value="">Choose an item</option>
        {items.map((i) => <option key={i.id} value={i.id}>{i.itemNumber} {i.name}</option>)}
      </select>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('quantity')}>How many{chosen ? ` (${chosen.unitCode})` : ''}<RequiredMark /></label>
          <input {...form.require('quantity', 'The quantity', f.quantity)} type="number" step="0.001" className="lg-input"
            value={f.quantity ?? ''} onChange={(e) => setF({ ...f, quantity: e.target.value })} />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('unitCost')}>Cost each<RequiredMark /></label>
          <input {...form.require('unitCost', 'The unit cost', f.unitCost)} type="number" step="0.0001" className="lg-input"
            value={f.unitCost ?? ''} onChange={(e) => setF({ ...f, unitCost: e.target.value })} />
          <div className="lg-hint">What the docket says. This is what the store carries the stock at until the invoice says otherwise.</div>
        </div>
      </div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

/* ---- Stocktakes ---------------------------------------------------------- */
function Stocktakes({ canEdit, canAdjust }: { canEdit: boolean; canAdjust: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [state, setState] = useState('');
  const [open, setOpen] = useState<any | null>(null);
  const [create, setCreate] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.stkStocktakes(state || undefined)
    .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, [state]);
  const openDrawer = (id: string) => api.stkStocktake(id).then(setOpen).catch((e: any) => setErr(e.message));
  const cols: GridCol[] = [
    { key: 'stocktakeNumber', label: 'Reference' },
    { key: 'name', label: 'What it covers' },
    { key: 'countDate', label: 'Counted', render: (r) => fmtDate(r.countDate) },
    { key: 'locationCode', label: 'Location', render: (r) => (r.locationCode || <span className="lg-empty">everywhere</span>) },
    { key: 'categoryCode', label: 'Category', render: (r) => (r.categoryCode || <span className="lg-empty">all</span>) },
    { key: 'binFilter', label: 'Bins', defaultHidden: true },
    { key: 'lineCount', label: 'Lines', align: 'right' },
    { key: 'countedLines', label: 'Counted', align: 'right' },
    { key: 'varianceValue', label: 'Variance', align: 'right', render: (r) => (r.varianceValue == null ? '' : fmtMoney(r.varianceValue)) },
    { key: 'journalNumber', label: 'Journal' },
    { key: 'state', label: 'State', render: (r) => chip(DOC_STATE, r.state) },
  ];
  return (
    <Panel title="Stocktakes" blurb="A count of what is actually on the shelf, against what the system says. The sheet captures the quantity as it stands the moment it is generated, because comparing a count taken on Tuesday with the quantity on Thursday measures the week's issues rather than the discrepancy. An uncounted line is left alone rather than written off, which is what stops a half-finished sheet emptying the store.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div>
          <label className="lg-label">State</label>
          <select className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Everything</option><option value="open">Being counted</option>
            <option value="counted">Counted</option><option value="posted">Posted</option>
          </select>
        </div>
      </div>
      <DataGrid gridId="stores-stocktakes" rows={rows} error={err} columns={cols}
        onRowClick={(r) => openDrawer(r.id)}
        onCreate={canEdit ? () => setCreate(true) : undefined}
        createLabel="Generate a count sheet"
        actions={[{ label: 'Open', onClick: (r) => openDrawer(r.id) }]}
        empty={emptyState('No stocktakes.', 'Generate a sheet for a location, a category or a run of bins. Every matching item is put on it with the quantity as it stands at that moment, so the count can be done in the aisles and typed in afterwards.')} />
      {open && <StocktakeDrawer stocktake={open} canEdit={canEdit} canAdjust={canAdjust}
        onClose={() => setOpen(null)}
        onChanged={() => { api.stkStocktake(open.id).then(setOpen).catch(() => setOpen(null)); load(); }}
        onDone={(msg) => { setOpen(null); setFlash(msg); load(); }} />}
      {create && <StocktakeCreator onClose={() => setCreate(false)}
        onCreated={(id, n, lines) => { setCreate(false); setFlash(`${n} generated with ${lines} line(s).`); load(); openDrawer(id); }} />}
    </Panel>
  );
}

function StocktakeCreator({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string, n: string, lines: number) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ countDate: today() });
  const [locs, setLocs] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.stkLocations().then(setLocs).catch(() => setLocs([]));
    api.stkCategories().then(setCats).catch(() => setCats([]));
  }, []);
  async function save() {
    try { const r = await api.stkCreateStocktake(f); onCreated(r.id, r.stocktakeNumber, r.lines); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title="Generate a count sheet" width={600} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Generate it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3">
        The quantity on each line is captured NOW and does not move afterwards. That is the whole point: a sheet that
        compared the count against the quantity on the day it was typed in would find a variance of exactly the issues in
        between, and a store loses confidence in its own figures the first time that happens.
      </div>
      <label className="lg-label">What it covers</label>
      <input className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Main store, aisles A to C" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Location</label>
          <select className="lg-input" value={f.locationId || ''} onChange={(e) => setF({ ...f, locationId: e.target.value })}>
            <option value="">Every location</option>
            {locs.filter((l) => l.isActive !== false).map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Category</label>
          <select className="lg-input" value={f.categoryId || ''} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
            <option value="">Every category</option>
            {cats.filter((c) => c.isActive !== false).map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Bins containing</label>
          <input className="lg-input" value={f.binFilter || ''} onChange={(e) => setF({ ...f, binFilter: e.target.value })} placeholder="A-" />
          <div className="lg-hint">A partial bin, so a store can be counted a few aisles at a time.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Count date</label>
          <DateInput type="date" className="lg-input" value={f.countDate || ''} onChange={(e) => setF({ ...f, countDate: e.target.value })} />
        </div>
      </div>
      <label className="lg-label">Note</label>
      <textarea className="lg-input lg-stores-workspace__item-editor-textarea-2" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

function StocktakeDrawer({ stocktake, canEdit, canAdjust, onClose, onChanged, onDone }:
{ stocktake: any; canEdit: boolean; canAdjust: boolean; onClose: () => void; onChanged: () => void; onDone: (msg: string) => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [err, setErr] = useState<string | null>(null);
  const [count, setCount] = useState<any | null>(null);
  const [varianceOnly, setVarianceOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const isOpen = stocktake.state === 'open' || stocktake.state === 'counted';
  const lines = (stocktake.lines || []).filter((l: any) => !varianceOnly || Number(l.varianceQuantity || 0) !== 0);
  const post = async () => {
    const r = await confirm.ask({
      title: `Post the variance on ${stocktake.stocktakeNumber}?`,
      consequence: `One journal is written for the net variance of ${fmtMoney(stocktake.varianceTotal)}: the inventory account moved to what was counted, and the difference taken to the stores write-off account so a council can see what its discrepancy was for the year. ${stocktake.uncounted} line(s) have not been counted and are LEFT ALONE rather than written off. Each counted line becomes a stock movement with the counter's name on it.`,
      confirmLabel: 'Post the variance',
    });
    if (r === null) return;
    setBusy(true);
    try {
      const res = await api.stkPostStocktake(stocktake.id, {});
      onDone(`${stocktake.stocktakeNumber} posted: ${res.adjusted} line(s) adjusted, net ${fmtMoney(res.varianceValue)}, journal ${res.journalNumber}. ${res.uncounted} line(s) were never counted and were left alone.`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-stores-workspace__stocktake-drawer-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{stocktake.stocktakeNumber}{stocktake.name ? ` · ${stocktake.name}` : ''}</div>
            <div className="lg-fs-sm lg-fw-400 lg-stores-workspace__item-drawer-box-2">
              counted {fmtDate(stocktake.countDate)}
              {stocktake.locationCode ? ` · ${stocktake.locationCode}` : ' · every location'}
              {stocktake.categoryCode ? ` · ${stocktake.categoryCode}` : ''}
              {stocktake.binFilter ? ` · bins containing "${stocktake.binFilter}"` : ''}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          <div className="lg-flex lg-gap-5 lg-wrap lg-mb-4 lg-items-baseline">
            <div>{chip(DOC_STATE, stocktake.state)}</div>
            <div><div className="lg-hint">Lines</div><div>{(stocktake.lines || []).length}</div></div>
            <div><div className="lg-hint">Counted</div><div>{stocktake.counted}</div></div>
            <div><div className="lg-hint">Not counted</div><div className={`${(stocktake.uncounted) ? 'lg-stores-workspace__div-i3--v1a' : ''}`}>{stocktake.uncounted}</div></div>
            <div><div className="lg-hint">Variance</div><div className={`lg-fs-xl lg-fw-700 ${(Number(stocktake.varianceTotal) < 0) ? 'lg-stores-workspace__div-i4--v1a' : ''}`}>{fmtMoney(stocktake.varianceTotal)}</div></div>
            {stocktake.journalNumber && <div><div className="lg-hint">Journal</div><div>{stocktake.journalNumber}</div></div>}
          </div>
          {isOpen && stocktake.uncounted > 0 && (
            <div className="lg-hint lg-mb-3">
              {stocktake.uncounted} line(s) have not been counted. They are left exactly as they are when the variance is
              posted: an uncounted line is not a line counted at zero, and treating it as one would write off the part of
              the store nobody got to.
            </div>
          )}
          <div className="lg-flex lg-gap-2 lg-wrap lg-mb-4 lg-items-center">
            <a className="lg-btn--ghost lg-stores-workspace__stocktake-drawer-link" href={api.stkStocktakeCsvUrl(stocktake.id)}>Download the sheet</a>
            {isOpen && canAdjust && <button className="lg-btn" disabled={busy} onClick={post}>Post the variance</button>}
            <label className="lg-hint lg-flex lg-items-center lg-gap-2">
              <input type="checkbox" checked={varianceOnly} onChange={(e) => setVarianceOnly(e.target.checked)} /> Only lines that disagree
            </label>
          </div>
          <Section title="The sheet">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Item</th><th className="lg-th--last">Location</th><th className="lg-th--last">Bin</th>
                <th className="lg-text-right lg-th--last">Expected</th>
                <th className="lg-text-right lg-th--last">Counted</th>
                <th className="lg-th--last">As counted</th><th className="lg-th--last">Counted by</th>
                <th className="lg-text-right lg-th--last">Variance</th>
                <th className="lg-text-right lg-th--last">Value</th>
                <th className="lg-text-right lg-th--last">&nbsp;</th>
              </tr></thead>
              <tbody>
                {lines.map((l: any) => (
                  <tr key={l.id} className={`${((Number(l.varianceQuantity || 0) !== 0)) ? 'lg-stores-workspace__tr-i11--v1a' : ''}`}>
                    <td className="lg-stores-workspace__td">{l.itemNumber} {l.itemName}</td>
                    <td className="lg-stores-workspace__td">{l.locationCode}</td>
                    <td className="lg-stores-workspace__td">{l.bin || ''}</td>
                    <td className="lg-stores-workspace__td-r">{q3(l.expectedQuantity)} {l.unitCode}</td>
                    <td className="lg-stores-workspace__td-r">{l.countedQuantity == null ? <span className="lg-empty">not counted</span> : q3(l.countedQuantity)}</td>
                    <td className="lg-stores-workspace__td">{l.countedInUnitCode && l.countedRaw != null ? `${q3(l.countedRaw)} ${l.countedInUnitCode}` : ''}</td>
                    <td className="lg-stores-workspace__td">{l.countedBy || ''}</td>
                    <td className="lg-stores-workspace__td-r">{l.varianceQuantity == null ? '' : q3(l.varianceQuantity)}</td>
                    <td className="lg-stores-workspace__td-r">{l.varianceValue == null ? '' : fmtMoney(l.varianceValue)}</td>
                    <td className="lg-text-right lg-stores-workspace__td">
                      {isOpen && canEdit && <button className="lg-btn--sm" onClick={() => setCount(l)}>{l.countedQuantity == null ? 'Record a count' : 'Change it'}</button>}
                    </td>
                  </tr>
                ))}
                {!lines.length && <tr><td colSpan={10} className="lg-empty">Nothing on the sheet matches that filter.</td></tr>}
              </tbody>
            </table>
          </Section>
        </div>
      </div>
      {count && <CountEditor line={count} onClose={() => setCount(null)} onSaved={() => { setCount(null); setFlash('Count recorded.'); onChanged(); }} />}
      {confirm.node}
    </div>
  );
}

function CountEditor({ line, onClose, onSaved }: { line: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({
    id: line.id,
    countedQuantity: line.countedRaw ?? line.countedQuantity ?? '',
    countedInUnitId: line.countedInUnitId || '',
    countedBy: line.countedBy || '',
    note: line.note || '',
  });
  const [err, setErr] = useState<string | null>(null);
  const convs: any[] = line.conversions || [];
  const inUnit = convs.find((c) => c.unitId === f.countedInUnitId);
  const asItemUnit = inUnit && f.countedQuantity !== '' ? Number(f.countedQuantity) * Number(inUnit.factor) : null;
  async function save() { try { await api.stkCountLine(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={`${line.itemNumber} ${line.itemName}`} width={560} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Record the count</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3">
        The sheet expects {q3(line.expectedQuantity)} {line.unitCode} at {line.locationCode}{line.bin ? `, bin ${line.bin}` : ''},
        carried at {fmtMoney(line.unitCost)} each.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('countedQuantity')}>What was counted<RequiredMark /></label>
          <input {...form.require('countedQuantity', 'The count', f.countedQuantity)} type="number" step="0.001" className="lg-input"
            value={f.countedQuantity} onChange={(e) => setF({ ...f, countedQuantity: e.target.value })} />
        </div>
        {!!convs.length && (
          <div className="lg-flex-1">
            <label className="lg-label">Counted in</label>
            <select className="lg-input" value={f.countedInUnitId} onChange={(e) => setF({ ...f, countedInUnitId: e.target.value })}>
              <option value="">{line.unitCode}, the item's own unit</option>
              {convs.map((c) => <option key={c.unitId} value={c.unitId}>{c.unitCode}</option>)}
            </select>
            {asItemUnit != null && <div className="lg-hint">That is {q3(asItemUnit)} {line.unitCode}. Both figures are kept.</div>}
          </div>
        )}
      </div>
      <label className="lg-label" htmlFor={form.id('countedBy')}>Who counted it<RequiredMark /></label>
      <input {...form.require('countedBy', 'Who counted it', f.countedBy)} className="lg-input" value={f.countedBy} onChange={(e) => setF({ ...f, countedBy: e.target.value })} />
      <div className="lg-hint">
        Posting a variance writes a write-off to the general ledger, and one with nobody's name on it is not an adjustment
        anybody can stand behind.
      </div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Two boxes water damaged, in the skip" />
    </Modal>
  );
}

/* ---- Transfers between locations ----------------------------------------- */
function Transfers({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [add, setAdd] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.stkTransfers().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'transferNumber', label: 'Reference' },
    { key: 'transferDate', label: 'Date', render: (r) => fmtDate(r.transferDate) },
    { key: 'itemNumber', label: 'Item', render: (r) => `${r.itemNumber} ${r.itemName}` },
    { key: 'fromCode', label: 'Out of', render: (r) => `${r.fromCode} ${r.fromName}` },
    { key: 'toCode', label: 'Into', render: (r) => `${r.toCode} ${r.toName}` },
    { key: 'quantity', label: 'Quantity', align: 'right', render: (r) => `${q3(r.quantity)} ${r.unitCode}` },
    { key: 'unitCost', label: 'Unit cost', align: 'right', render: (r) => fmtMoney(r.unitCost) },
    { key: 'value', label: 'Value', align: 'right', render: (r) => fmtMoney(r.value) },
    { key: 'movedBy', label: 'Moved by' },
    { key: 'note', label: 'Note' },
  ];
  return (
    <Panel title="Transfers" blurb="Stock moving from one location to another: a pallet going out to a depot, or diesel going from the depot tank onto a tanker trailer. This happens immediately rather than being a document somebody approves, because it is a thing that has happened. No journal is written: the same council owns the same diesel, valued the same way, so there is nothing for the ledger to say.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <DataGrid gridId="stores-transfers" rows={rows} error={err} columns={cols}
        onCreate={canEdit ? () => setAdd(true) : undefined}
        createLabel="Move stock"
        empty={emptyState('Nothing has been transferred.', 'A transfer takes stock out of one location at that location\'s own average cost and puts it into another at the same cost, because the diesel on the trailer is the diesel that was in the tank. It is refused outright if the sending location does not hold enough.')} />
      {add && <TransferEditor onClose={() => setAdd(false)}
        onSaved={(msg) => { setAdd(false); setFlash(msg); load(); }} />}
    </Panel>
  );
}

function TransferEditor({ onClose, onSaved }: { onClose: () => void; onSaved: (msg: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ transferDate: today() });
  const [items, setItems] = useState<any[]>([]);
  const [locs, setLocs] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.stkItems().then(setItems).catch(() => setItems([]));
    api.stkLocations().then(setLocs).catch(() => setLocs([]));
  }, []);
  async function save() {
    try {
      const r = await api.stkTransfer(f);
      onSaved(`${r.transferNumber}: ${q3(r.quantity)} moved at ${fmtMoney(r.unitCost)} each. ${q3(r.fromOnHand)} left where it came from, ${q3(r.toOnHand)} where it went.`);
    } catch (e: any) { setErr(e.message); }
  }
  const chosen = items.find((i) => i.id === f.stockItemId);
  return (
    <Modal title="Move stock between locations" width={580} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Move it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('stockItemId')}>Item<RequiredMark /></label>
      <select {...form.require('stockItemId', 'The item', f.stockItemId)} className="lg-input" value={f.stockItemId || ''} onChange={(e) => setF({ ...f, stockItemId: e.target.value })}>
        <option value="">Choose an item</option>
        {items.map((i) => <option key={i.id} value={i.id}>{i.itemNumber} {i.name} ({q3(i.onHand)} {i.unitCode} in total)</option>)}
      </select>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('fromLocationId')}>Out of<RequiredMark /></label>
          <select {...form.require('fromLocationId', 'The sending location', f.fromLocationId)} className="lg-input" value={f.fromLocationId || ''} onChange={(e) => setF({ ...f, fromLocationId: e.target.value })}>
            <option value="">Choose a location</option>
            {locs.filter((l) => l.isActive !== false).map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('toLocationId')}>Into<RequiredMark /></label>
          <select {...form.require('toLocationId', 'The receiving location', f.toLocationId)} className="lg-input" value={f.toLocationId || ''} onChange={(e) => setF({ ...f, toLocationId: e.target.value })}>
            <option value="">Choose a location</option>
            {locs.filter((l) => l.isActive !== false).map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('quantity')}>How much{chosen ? ` (${chosen.unitCode})` : ''}<RequiredMark /></label>
          <input {...form.require('quantity', 'The quantity', f.quantity)} type="number" step="0.001" className="lg-input"
            value={f.quantity ?? ''} onChange={(e) => setF({ ...f, quantity: e.target.value })} />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Date</label>
          <DateInput type="date" className="lg-input" value={f.transferDate || ''} onChange={(e) => setF({ ...f, transferDate: e.target.value })} />
        </div>
      </div>
      <label className="lg-label">Moved by</label>
      <input className="lg-input" value={f.movedBy || ''} onChange={(e) => setF({ ...f, movedBy: e.target.value })} />
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
      <div className="lg-hint">
        The cost comes from the SENDING location's average, which is the only honest answer. Nothing is posted to the
        ledger, so a council is not left reconciling a pair of entries that cancel each other out.
      </div>
    </Modal>
  );
}

/* ---- The fuel import ----------------------------------------------------- */
function FuelImports({ canEdit, canIssue }: { canEdit: boolean; canIssue: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [open, setOpen] = useState<any | null>(null);
  const [load1, setLoad1] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.stkFuelImports().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, []);
  const openDrawer = (id: string) => api.stkFuelImport(id).then(setOpen).catch((e: any) => setErr(e.message));
  const cols: GridCol[] = [
    { key: 'importNumber', label: 'Reference' },
    { key: 'fileName', label: 'File' },
    { key: 'sourceSystem', label: 'From' },
    { key: 'locationCode', label: 'Out of' },
    { key: 'itemNumber', label: 'Item', render: (r) => `${r.itemNumber} ${r.itemName}` },
    { key: 'rowCount', label: 'Rows', align: 'right' },
    { key: 'matchedCount', label: 'Matched', align: 'right' },
    { key: 'unmatchedCount', label: 'Not recognised', align: 'right', render: (r) => (r.unmatchedCount > 0 ? <b className="lg-stores-workspace__fuel-imports-strong">{r.unmatchedCount}</b> : 0) },
    { key: 'excludedCount', label: 'Excluded', align: 'right', defaultHidden: true },
    { key: 'totalLitres', label: 'Litres', align: 'right', render: (r) => q3(r.totalLitres) },
    { key: 'totalValue', label: 'Value', align: 'right', render: (r) => fmtMoney(r.totalValue) },
    { key: 'journalNumber', label: 'Journal' },
    { key: 'state', label: 'State', render: (r) => chip(DOC_STATE, r.state === 'ready' || r.state === 'validating' ? 'open' : r.state) },
  ];
  return (
    <Panel title="Fuel imports" blurb="A file from the council's fuel system, turned into stock issued out of the tank and fuel recorded against each machine. Every row in the file is kept exactly as it arrived. A plant reference this council does not recognise is NAMED and the file cannot be posted until somebody maps it, corrects it or excludes it, because a litre of diesel guessed onto the wrong grader is a works cost on the wrong road and a fuel tax credit claim that cannot be substantiated.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <DataGrid gridId="stores-fuel-imports" rows={rows} error={err} columns={cols}
        onRowClick={(r) => openDrawer(r.id)}
        onCreate={canEdit ? () => setLoad1(true) : undefined}
        createLabel="Load a fuel file"
        actions={[{ label: 'Open', onClick: (r) => openDrawer(r.id) }]}
        empty={emptyState('No fuel files have been loaded.', 'The columns are found by name rather than by position, so a council does not have to rearrange an export to load it: anything called Plant, Vehicle, Unit or Asset is the machine, and Date, Litres, Odometer and Docket are read the same way.')} />
      {open && <FuelImportDrawer imp={open} canEdit={canEdit} canIssue={canIssue}
        onClose={() => setOpen(null)}
        onChanged={() => { api.stkFuelImport(open.id).then(setOpen).catch(() => setOpen(null)); load(); }}
        onDone={(msg) => { setOpen(null); setFlash(msg); load(); }} />}
      {load1 && <FuelLoader onClose={() => setLoad1(false)}
        onLoaded={(id, msg) => { setLoad1(false); setFlash(msg); load(); openDrawer(id); }} />}
    </Panel>
  );
}

/* WP10.13: the bowser feed. The council's fob-based bowser writes its transaction
   file to a folder on the server; LGERP reads it every fifteen minutes into the
   same kind of batch as a file loaded by hand. */
export function FuelFeed({ canConfig }: { canConfig: boolean }) {
  const [st, setSt] = useState<any | null>(null);
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.stkFuelFeed().then((r) => { setSt(r); setErr(null); }).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); }, []);
  async function pickUp() {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.stkFuelFeedPickUp();
      const files = r.files || [];
      setFlash(files.length
        ? files.map((x: any) => x.status === 'read' ? `${x.file}: ${x.importNumber}, ${x.matched} matched, ${x.unmatched} not recognised${x.posted ? ', posted' : ''}`
          : x.status === 'already_read' ? `${x.file}: already read, not loaded again` : `${x.file}: refused. ${x.reason}`).join(' | ')
        : 'There was nothing waiting in the folder.');
      load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="lg-mt-5">
      <Panel title="Bowser feed" blurb="Once the council's fob-based bowser is operational, it writes its transaction file to a folder on the server and iConciergeCRM reads it every fifteen minutes, each file once. A fob already mapped to a machine is recognised in every later file; one nobody has mapped is held on the batch for an officer, and a batch with anything held is never posted by the feed.">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {st && (
          <div className="lg-grid lg-fs-md lg-mb-3 lg-stores-workspace__fuel-feed-box lg-stores-workspace__div-i5">
            <div className="lg-text-muted">Folder on the server</div><div>{st.folderConfigured ? `Set, ${st.waiting} file(s) waiting` : 'Not set. The administrator sets FUEL_PICKUP_DIR in the environment file and restarts the API.'}</div>
            <div className="lg-text-muted">Feed</div><div>{st.enabled ? 'On' : 'Off'}</div>
            <div className="lg-text-muted">Bowser system</div><div>{st.sourceSystem || 'Not named'}</div>
            <div className="lg-text-muted">Fuel comes out of</div><div>{st.locationName || 'Not set'}</div>
            <div className="lg-text-muted">Item dispensed</div><div>{st.stockItemName || 'Not set'}</div>
            <div className="lg-text-muted">When every row resolves</div><div>{st.autoPost ? 'Posted by the feed' : 'Left for an officer to post'}</div>
          </div>
        )}
        {canConfig && (
          <div className="lg-flex lg-gap-2 lg-mb-3">
            <button className="lg-btn--ghost" onClick={() => setEdit(true)}>Change the feed settings</button>
            <button className="lg-btn" onClick={pickUp} aria-busy={busy}>{busy ? 'Reading the folder' : 'Read the folder now'}</button>
          </div>
        )}
        {st && (st.recent || []).length > 0 && (
          <table className="lg-w-full lg-collapse lg-fs-md">
            <thead><tr>{['Reference', 'File', 'Rows', 'Matched', 'Not recognised', 'Litres', 'State'].map((h) => <th key={h} className="lg-text-left lg-stores-workspace__fuel-feed-head-cell">{h}</th>)}</tr></thead>
            <tbody>{st.recent.map((r: any) => (
              <tr key={r.id}><td className="lg-stores-workspace__fuel-feed-cell">{r.importNumber}</td><td className="lg-stores-workspace__fuel-feed-cell">{r.fileName}</td><td className="lg-stores-workspace__fuel-feed-cell">{r.rows}</td>
                <td className="lg-stores-workspace__fuel-feed-cell">{r.matched}</td><td className="lg-stores-workspace__fuel-feed-cell">{r.unmatched}</td><td className="lg-stores-workspace__fuel-feed-cell">{q3(r.totalLitres)}</td><td className="lg-stores-workspace__fuel-feed-cell">{r.state}</td></tr>
            ))}</tbody>
          </table>
        )}
        {edit && st && <FuelFeedEditor current={st} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); setFlash('The feed settings are saved.'); load(); }} />}
      </Panel>
    </div>
  );
}

function FuelFeedEditor({ current, onClose, onSaved }: { current: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ enabled: current.enabled, autoPost: current.autoPost, sourceSystem: current.sourceSystem || '', locationId: current.locationId || '', stockItemId: current.stockItemId || '' });
  const [locs, setLocs] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.stkLocations().then(setLocs).catch(() => setLocs([]));
    api.stkItems().then(setItems).catch(() => setItems([]));
  }, []);
  async function save() {
    if (f.enabled && (!f.locationId || !f.stockItemId)) { setErr('Before the feed is switched on, say which tank the bowser draws from and which item it dispenses.'); return; }
    try { await api.stkSaveFuelFeed(f); onSaved(); } catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title="Bowser feed settings" width={560} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" onClick={save}>Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-3">
        <input type="checkbox" checked={!!f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Read the folder every fifteen minutes
      </label>
      <label className="lg-label">Bowser system</label>
      <input className="lg-input" value={f.sourceSystem} onChange={(e) => setF({ ...f, sourceSystem: e.target.value })} placeholder="The name of the fob system" />
      <label className="lg-label">Fuel comes out of</label>
      <select className="lg-input" value={f.locationId} onChange={(e) => setF({ ...f, locationId: e.target.value })}>
        <option value="">Choose a location</option>
        {locs.filter((l) => l.isActive !== false).map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}{l.kind === 'tank' ? ' (tank)' : ''}</option>)}
      </select>
      <label className="lg-label">Item dispensed</label>
      <select className="lg-input" value={f.stockItemId} onChange={(e) => setF({ ...f, stockItemId: e.target.value })}>
        <option value="">Choose an item</option>
        {items.map((i) => <option key={i.id} value={i.id}>{i.itemNumber} {i.name}</option>)}
      </select>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-3">
        <input type="checkbox" checked={!!f.autoPost} onChange={(e) => setF({ ...f, autoPost: e.target.checked })} /> Post a file straight away when every row in it resolved
      </label>
      <div className="lg-hint">A file with any row the council does not recognise is always left for an officer, whatever this says.</div>
    </Modal>
  );
}

function FuelLoader({ onClose, onLoaded }: { onClose: () => void; onLoaded: (id: string, msg: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ sourceSystem: '' });
  const [locs, setLocs] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [encodingNote, setEncodingNote] = useState<string | null>(null);
  useEffect(() => {
    api.stkLocations().then(setLocs).catch(() => setLocs([]));
    api.stkItems().then(setItems).catch(() => setItems([]));
  }, []);
  async function save() {
    try {
      const r = await api.stkValidateFuelImport(f);
      onLoaded(r.id, `${r.importNumber}: ${r.rows} row(s) read, ${r.matched} matched, ${r.unmatched} not recognised, ${q3(r.totalLitres)} litres.`);
    } catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title="Load a fuel file" width={660} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Read the file</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      {encodingNote && (
        <div role="status" className="lg-fs-md lg-mb-3 lg-stores-workspace__fuel-loader-box">
          {encodingNote}
        </div>
      )}
      <div className="lg-hint lg-mb-3">
        Reading the file writes nothing but the batch itself: no stock moves and no journal is written until it is posted,
        so a council can look at what a file would do before deciding.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('locationId')}>Fuel comes out of<RequiredMark /></label>
          <select {...form.require('locationId', 'The location', f.locationId)} className="lg-input" value={f.locationId || ''} onChange={(e) => setF({ ...f, locationId: e.target.value })}>
            <option value="">Choose a location</option>
            {locs.filter((l) => l.isActive !== false).map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}{l.kind === 'tank' ? ' (tank)' : ''}</option>)}
          </select>
          <div className="lg-hint">Usually the depot tank.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('stockItemId')}>Which item<RequiredMark /></label>
          <select {...form.require('stockItemId', 'The item', f.stockItemId)} className="lg-input" value={f.stockItemId || ''} onChange={(e) => setF({ ...f, stockItemId: e.target.value })}>
            <option value="">Choose an item</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.itemNumber} {i.name}</option>)}
          </select>
          <div className="lg-hint">Usually bulk diesel.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Which system it came from</label>
          <input className="lg-input" value={f.sourceSystem || ''} onChange={(e) => setF({ ...f, sourceSystem: e.target.value })} placeholder="AusFleet" />
          <div className="lg-hint">A mapping is remembered against the system it came from, so the same odd reference is only ever mapped once.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Choose the file</label>
          <input type="file" accept=".csv,.txt,.tsv" className="lg-input"
            onChange={async (e) => {
              const file = e.target.files && e.target.files[0];
              if (!file) return;
              /* readCsvFile, not file.text(): the decoder decides the character
                 set and SAYS what it decided, because a fuel export is almost
                 never UTF-8 and a silently mangled docket reference is a row
                 nobody can match back to the paper. */
              try {
                const read = await readCsvFile(file);
                setEncodingNote(encodingNotice(read));
                setF((p: any) => ({ ...p, text: read.text, fileName: file.name }));
                setErr(null);
              } catch (ex: any) { setErr(`That file could not be read. ${ex?.message || ex}`); }
            }} />
        </div>
      </div>
      <label className="lg-label" htmlFor={form.id('text')}>The file<RequiredMark /></label>
      <textarea {...form.require('text', 'The file', f.text)} className="lg-input lg-fs-sm lg-stores-workspace__fuel-loader-textarea"
        value={f.text || ''} onChange={(e) => setF({ ...f, text: e.target.value, fileName: f.fileName || 'pasted' })}
        placeholder={'Plant,Date,Litres,Odometer,Docket\nP00003,2026-10-02,142.0,1318.0,CO-100022'} />
      <div className="lg-hint">Pasted or chosen above, whichever is easier. A comma, a semicolon or a tab between the columns all read.</div>
    </Modal>
  );
}

function FuelImportDrawer({ imp, canEdit, canIssue, onClose, onChanged, onDone }:
{ imp: any; canEdit: boolean; canIssue: boolean; onClose: () => void; onChanged: () => void; onDone: (msg: string) => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [err, setErr] = useState<string | null>(null);
  const [resolve, setResolve] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const posted = imp.state === 'posted';
  const post = async () => {
    const r = await confirm.ask({
      title: `Post ${imp.importNumber}?`,
      consequence: `${imp.matchedCount} row(s) become an issue of fuel out of ${imp.locationCode} against the machine each one names, and a fuel record on that machine so the fuel tax credit can be worked out. One journal is written for the batch. Excluded rows are left alone. Nothing can be posted while any row is unrecognised.`,
      confirmLabel: 'Post the import',
    });
    if (r === null) return;
    setBusy(true);
    try {
      const res = await api.stkPostFuelImport(imp.id, {});
      onDone(`${imp.importNumber} posted: ${res.posted} issue(s) at ${fmtMoney(res.unitCost)} a litre, ${fmtMoney(res.totalValue)}, journal ${res.journalNumber}.${(res.skipped || []).length ? ` ${res.skipped.length} row(s) left: ${res.skipped.map((x: any) => `${x.what} (${x.why})`).join('; ')}.` : ''}`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-stores-workspace__fuel-import-drawer-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{imp.importNumber}{imp.fileName ? ` · ${imp.fileName}` : ''}</div>
            <div className="lg-fs-sm lg-fw-400 lg-stores-workspace__item-drawer-box-2">
              {imp.sourceSystem ? `${imp.sourceSystem} · ` : ''}{imp.itemNumber} {imp.itemName} out of {imp.locationCode}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          {!!(imp.blockers || []).length && (
            <div className="lg-err" role="alert">
              <strong>This file cannot be posted as it stands.</strong>
              <ul className="lg-stores-workspace__issue-drawer-list">{imp.blockers.map((b: string, i: number) => <li key={i}>{b}</li>)}</ul>
            </div>
          )}
          <div className="lg-flex lg-gap-5 lg-wrap lg-mb-4 lg-items-baseline">
            <div>{chip(DOC_STATE, posted ? 'posted' : 'open')}</div>
            <div><div className="lg-hint">Rows</div><div>{imp.rowCount}</div></div>
            <div><div className="lg-hint">Matched</div><div>{imp.matchedCount}</div></div>
            <div><div className="lg-hint">Not recognised</div><div className={`${(imp.unmatchedCount) ? 'lg-stores-workspace__div-i6--v1a' : ''}`}>{imp.unmatchedCount}</div></div>
            <div><div className="lg-hint">Excluded</div><div>{imp.excludedCount}</div></div>
            <div><div className="lg-hint">Litres</div><div className="lg-fs-xl lg-fw-700">{q3(imp.totalLitres)}</div></div>
            {posted && <div><div className="lg-hint">Value</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(imp.totalValue)}</div></div>}
            {imp.journalNumber && <div><div className="lg-hint">Journal</div><div>{imp.journalNumber}</div></div>}
          </div>
          {!posted && canIssue && (
            <div className="lg-mb-4">
              {/* Not drawn dead, for the reason given on the issue batch: the
                  blocker list above names what has to be dealt with first. */}
              {(imp.blockers || []).length || !imp.matchedCount
                ? <div className="lg-hint">{(imp.blockers || []).length
                    ? 'Deal with each unrecognised row above and the file can be posted.'
                    : 'Nothing in this file resolves to a machine yet, so there is nothing to post.'}</div>
                : <button className="lg-btn" disabled={busy} onClick={post}>Post the import</button>}
            </div>
          )}
          <Section title="The rows, exactly as they arrived">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Row</th><th className="lg-th--last">Reference in the file</th><th className="lg-th--last">Machine</th>
                <th className="lg-th--last">Date</th><th className="lg-text-right lg-th--last">Litres</th>
                <th className="lg-text-right lg-th--last">Odometer</th><th className="lg-th--last">Docket</th>
                <th className="lg-th--last">State</th><th className="lg-th--last">Why not</th>
                <th className="lg-text-right lg-th--last">&nbsp;</th>
              </tr></thead>
              <tbody>
                {(imp.rows || []).map((r: any) => (
                  <tr key={r.id} className={`${((r.state === 'unmatched')) ? 'lg-stores-workspace__tr-i12--v1a' : ''}`}>
                    <td className="lg-stores-workspace__td">{r.rowNo}</td>
                    <td className="lg-stores-workspace__td">{r.rawPlantRef || <span className="lg-empty">blank</span>}</td>
                    <td className="lg-stores-workspace__td">{r.plantNumber ? `${r.plantNumber} ${r.plantName}` : <span className="lg-empty">not resolved</span>}</td>
                    <td className="lg-stores-workspace__td">{r.issueDate ? fmtDate(r.issueDate) : (r.rawDate || '')}</td>
                    <td className="lg-stores-workspace__td-r">{r.litres == null ? (r.rawLitres || '') : q3(r.litres)}</td>
                    <td className="lg-stores-workspace__td-r">{r.odometer == null ? (r.rawOdometer || '') : q3(r.odometer)}</td>
                    <td className="lg-stores-workspace__td">{r.rawDocket || ''}</td>
                    <td className="lg-stores-workspace__td">{chip(ROW_STATE, r.state)}</td>
                    <td className="lg-stores-workspace__td lg-stores-workspace__fuel-imports-strong">{r.refusal || ''}</td>
                    <td className="lg-text-right lg-stores-workspace__td">
                      {!posted && canEdit && r.state !== 'posted' && <button className="lg-btn--sm" onClick={() => setResolve(r)}>Deal with it</button>}
                    </td>
                  </tr>
                ))}
                {!(imp.rows || []).length && <tr><td colSpan={10} className="lg-empty">No rows.</td></tr>}
              </tbody>
            </table>
          </Section>
        </div>
      </div>
      {resolve && <FuelRowResolver row={resolve} onClose={() => setResolve(null)}
        onSaved={() => { setResolve(null); setFlash('Row dealt with.'); onChanged(); }} />}
      {confirm.node}
    </div>
  );
}

function FuelRowResolver({ row, onClose, onSaved }: { row: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [action, setAction] = useState<string>(row.state === 'excluded' ? 'include' : 'map');
  const [f, setF] = useState<any>({
    plantId: row.plantId || '', remember: true,
    issueDate: (row.issueDate || '').slice(0, 10) || '', litres: row.litres ?? '', odometer: row.odometer ?? '',
  });
  const [plant, setPlant] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.stkPlant().then(setPlant).catch(() => setPlant([])); }, []);
  async function save() { try { await api.stkResolveFuelRow(row.id, { ...f, action }); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={`Row ${row.rowNo}: ${row.rawPlantRef || 'no reference'}`} width={600} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3">
        The file said: {row.rawPlantRef || 'no plant reference'} · {row.rawDate || 'no date'} · {row.rawLitres || 'no litres'} litres
        {row.rawOdometer ? ` · ${row.rawOdometer}` : ''}{row.rawDocket ? ` · docket ${row.rawDocket}` : ''}.
        {row.refusal ? ` Refused because: ${row.refusal}` : ''}
      </div>
      <label className="lg-label">What to do with it</label>
      <select className="lg-input" value={action} onChange={(e) => setAction(e.target.value)}>
        <option value="map">Map the reference to a machine</option>
        <option value="correct">Correct the date, the litres or the meter</option>
        <option value="exclude">Exclude it from this import</option>
        <option value="include">Put it back in</option>
      </select>
      {action === 'map' && (
        <>
          <label className="lg-label" htmlFor={form.id('plantId')}>The machine<RequiredMark /></label>
          <select {...form.require('plantId', 'The machine', f.plantId)} className="lg-input" value={f.plantId} onChange={(e) => setF({ ...f, plantId: e.target.value })}>
            <option value="">Choose a machine</option>
            {plant.map((p) => <option key={p.id} value={p.id}>{p.plantNumber} {p.name}{p.registration ? ` (${p.registration})` : ''}</option>)}
          </select>
          <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-stores-workspace__item-editor-label">
            <input type="checkbox" checked={f.remember !== false} onChange={(e) => setF({ ...f, remember: e.target.checked })} />
            Remember this, so the same reference maps itself next month
          </label>
          <div className="lg-hint">Mapping the same old fleet number every month is the thing that makes an import feel broken even when it works.</div>
        </>
      )}
      {action === 'correct' && (
        <>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1">
              <label className="lg-label" htmlFor={form.id('issueDate')}>Date<RequiredMark /></label>
              <DateInput {...form.require('issueDate', 'The date', f.issueDate)} type="date" className="lg-input" value={f.issueDate} onChange={(e) => setF({ ...f, issueDate: e.target.value })} />
            </div>
            <div className="lg-flex-1">
              <label className="lg-label" htmlFor={form.id('litres')}>Litres<RequiredMark /></label>
              <input {...form.require('litres', 'The litres', f.litres)} type="number" step="0.001" className="lg-input" value={f.litres} onChange={(e) => setF({ ...f, litres: e.target.value })} />
            </div>
            <div className="lg-flex-1">
              <label className="lg-label">Meter</label>
              <input type="number" step="0.001" className="lg-input" value={f.odometer} onChange={(e) => setF({ ...f, odometer: e.target.value })} />
            </div>
          </div>
          <div className="lg-hint">The raw columns stay on the row exactly as they arrived, so what was corrected is always visible beside what the file said.</div>
        </>
      )}
      {action === 'exclude' && (
        <div className="lg-hint">
          The row stays on the import and is not posted. Use this for a row that belongs to somebody else's machine, or a
          duplicate the fuel system sent twice. It is excluded rather than deleted so the import still accounts for every
          row in the file.
        </div>
      )}
      {action === 'include' && <div className="lg-hint">The row goes back into the import. It still has to resolve to a machine before the file can be posted.</div>}
    </Modal>
  );
}

/* ---- The movement ledger ------------------------------------------------- */
function Movements() {
  const [rows, setRows] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [locs, setLocs] = useState<any[]>([]);
  const [f, setF] = useState<any>({ itemId: '', locationId: '', kind: '', from: '', to: '' });
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.stkItems().then(setItems).catch(() => setItems([]));
    api.stkLocations().then(setLocs).catch(() => setLocs([]));
  }, []);
  useEffect(() => {
    api.stkMovements({ itemId: f.itemId, locationId: f.locationId, kind: f.kind, from: f.from, to: f.to })
      .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  }, [f.itemId, f.locationId, f.kind, f.from, f.to]);
  const cols: GridCol[] = [
    { key: 'movementDate', label: 'Date', render: (r) => fmtDate(r.movementDate) },
    { key: 'kind', label: 'What', render: (r) => kindLabel(r.kind) },
    { key: 'itemNumber', label: 'Item', render: (r) => `${r.itemNumber} ${r.itemName}` },
    { key: 'locationCode', label: 'Location' },
    { key: 'jobNumber', label: 'Job', render: (r) => (r.jobNumber ? `${r.jobNumber} ${r.jobName}` : '') },
    { key: 'plantNumber', label: 'Machine' },
    { key: 'takenBy', label: 'Taken by' },
    { key: 'quantity', label: 'Quantity', align: 'right', render: (r) => `${q3(r.quantity)} ${r.unitCode}` },
    { key: 'unitCost', label: 'Unit cost', align: 'right', render: (r) => fmtMoney(r.unitCost) },
    { key: 'value', label: 'Value', align: 'right', render: (r) => fmtMoney(r.value) },
    { key: 'accountCode', label: 'Account' },
    { key: 'journalNumber', label: 'Journal' },
    { key: 'source', label: 'Source', defaultHidden: true },
    { key: 'enteredBy', label: 'Entered by', defaultHidden: true },
    { key: 'note', label: 'Note', defaultHidden: true },
  ];
  const total = rows.reduce((t, r) => t + Number(r.value || 0), 0);
  return (
    <Panel title="Stock movements" blurb="Everything the store has ever written. This is the only table this module writes to: the quantity and value on hand against an item are a cache of these rows and can be rebuilt from them, which is why nothing here is ever edited or deleted. A figure a council cannot explain is answered on this screen.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-stores-workspace__div-i7">
          <label className="lg-label">Item</label>
          <select className="lg-input" value={f.itemId} onChange={(e) => setF({ ...f, itemId: e.target.value })}>
            <option value="">Every item</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.itemNumber} {i.name}</option>)}
          </select>
        </div>
        <div><label className="lg-label">Location</label><select className="lg-input" value={f.locationId} onChange={(e) => setF({ ...f, locationId: e.target.value })}><option value="">Anywhere</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}</select></div>
        <div><label className="lg-label">What</label><select className="lg-input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="">Everything</option>{MOVEMENT_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div><label className="lg-label">From</label><DateInput type="date" className="lg-input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
        <div><label className="lg-label">To</label><DateInput type="date" className="lg-input" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-stores-workspace__catalogue-box">
        <span>Movements shown: <b>{rows.length.toLocaleString('en-AU')}</b></span>
        <span>Net value: <b>{fmtMoney(total)}</b></span>
      </div>
      <DataGrid gridId="stores-movements" rows={rows} error={err} columns={cols}
        empty={emptyState('No movements match that.', 'Widen the dates or clear the filters. With no filters at all this is the whole ledger, newest first.')} />
    </Panel>
  );
}

/* ---- The valuation and its reconciliation -------------------------------- */
function Valuation({ canAdjust }: { canAdjust: boolean }) {
  const [v, setV] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.stkValuation().then((r) => { setV(r); setErr(null); }).catch((e: any) => { setV(null); setErr(e.message); }); }, []);
  return (
    <Panel title="Stock valuation" blurb="What the store is worth, and the proof that the figure is right. Three numbers have to agree: the quantities on hand at their own cost, the sum of every movement ever written, and the balance of the inventory account in the general ledger. Where they do not, BOTH differences are named, because they mean different things.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!v ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <>
          <div className="lg-flex lg-gap-3 lg-mb-4 lg-wrap lg-items-center">
            <a className="lg-btn--ghost lg-stores-workspace__stocktake-drawer-link" href={api.stkValuationCsvUrl()}>Download the valuation</a>
          </div>
          {v.reconciled ? (
            <div className="lg-err lg-stores-workspace__valuation-box" role="status">
              <strong>The store balances.</strong> The quantities on hand, the movement ledger and the inventory account in
              the general ledger all come to {fmtMoney(v.cacheValue)}. That is what makes the valuation a fact rather than a
              monthly reconciliation.
            </div>
          ) : (
            <div className="lg-err" role="alert">
              <strong>These three figures should be the same and are not.</strong>
              <ul className="lg-stores-workspace__issue-drawer-list">
                {Math.abs(Number(v.cacheVersusMovements)) >= 0.01 && (
                  <li>
                    The quantities on hand are out from their own movement ledger by {fmtMoney(v.cacheVersusMovements)}. That
                    is a fault in this module rather than anything a council has done, because the on-hand figures are
                    nothing but a running total of the movements.
                  </li>
                )}
                {Math.abs(Number(v.movementsVersusLedger)) >= 0.01 && (
                  <li>
                    The movement ledger and the inventory account differ by {fmtMoney(v.movementsVersusLedger)}. Something
                    was posted to, or reversed out of, that account from outside the store: a manual journal, or an accounts
                    payable invoice coded straight to inventory.
                  </li>
                )}
              </ul>
            </div>
          )}
          <div className="lg-flex lg-gap-7 lg-wrap lg-stores-workspace__valuation-box-2">
            <div><div className="lg-hint">Quantities on hand, at cost</div><div className="lg-fs-2xl lg-fw-700">{fmtMoney(v.cacheValue)}</div></div>
            <div><div className="lg-hint">Sum of the movement ledger</div><div className="lg-fs-2xl lg-fw-700">{fmtMoney(v.movementValue)}</div></div>
            <div><div className="lg-hint">Inventory account in the ledger</div><div className="lg-fs-2xl lg-fw-700">{fmtMoney(v.glValue)}</div></div>
          </div>
          <Section title="By location">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Location</th><th className="lg-th--last">Kind</th>
                <th className="lg-text-right lg-th--last">Items held</th>
                <th className="lg-text-right lg-th--last">Units</th>
                <th className="lg-text-right lg-th--last">Value</th>
              </tr></thead>
              <tbody>
                {(v.byLocation || []).map((l: any) => (
                  <tr key={l.id}>
                    <td className="lg-stores-workspace__td">{l.code} {l.name}</td>
                    <td className="lg-stores-workspace__td">{(LOCATION_KINDS.find((k) => k[0] === l.kind) || ['', l.kind])[1]}</td>
                    <td className="lg-stores-workspace__td-r">{l.items}</td>
                    <td className="lg-stores-workspace__td-r">{q3(l.units)}</td>
                    <td className="lg-stores-workspace__td-r">{fmtMoney(l.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
          <Section title="By category">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Category</th>
                <th className="lg-text-right lg-th--last">Items</th>
                <th className="lg-text-right lg-th--last">Value</th>
              </tr></thead>
              <tbody>
                {(v.byCategory || []).map((c: any) => (
                  <tr key={c.code}>
                    <td className="lg-stores-workspace__td">{c.code} {c.name}</td>
                    <td className="lg-stores-workspace__td-r">{c.items}</td>
                    <td className="lg-stores-workspace__td-r">{fmtMoney(c.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
          {canAdjust && (
            <div className="lg-hint">
              Where a QUANTITY is wrong, count it on a stocktake. Where the quantity is right and the VALUE is wrong, the
              adjustment is made on the item, against the location holding it, and needs a reason: it changes the balance
              sheet without anything physically moving.
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

/* ---- The stock cost file (F264) ------------------------------------------ */
function CostFile({ canReceipt }: { canReceipt: boolean }) {
  const [d, setD] = useState<any>(null);
  const [f, setF] = useState<any>({ from: '', to: '' });
  const [only, setOnly] = useState('');
  const [invoice, setInvoice] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.stkCostFile({ from: f.from, to: f.to })
    .then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e.message); });
  useEffect(() => { load(); }, [f.from, f.to]);
  const rows = !d ? [] : (only ? d.lines.filter((l: any) => l.state === only) : d.lines);
  const cols: GridCol[] = [
    { key: 'receiptNumber', label: 'Reference' },
    { key: 'receiptDate', label: 'Received', render: (r) => fmtDate(r.receiptDate) },
    { key: 'itemNumber', label: 'Item', render: (r) => `${r.itemNumber} ${r.itemName}` },
    { key: 'quantity', label: 'Quantity', align: 'right', render: (r) => `${q3(r.quantity)} ${r.unitCode}` },
    { key: 'receiptedUnitCost', label: 'On the docket', align: 'right', render: (r) => fmtMoney(r.receiptedUnitCost) },
    { key: 'invoicedUnitCost', label: 'On the invoice', align: 'right', render: (r) => (r.invoicedUnitCost == null ? <span className="lg-empty">not yet</span> : fmtMoney(r.invoicedUnitCost)) },
    { key: 'receiptedValue', label: 'Receipted', align: 'right', render: (r) => fmtMoney(r.receiptedValue) },
    { key: 'invoicedValue', label: 'Invoiced', align: 'right', render: (r) => (r.invoicedValue == null ? '' : fmtMoney(r.invoicedValue)) },
    { key: 'variance', label: 'Difference', align: 'right', render: (r) => (r.variance == null ? '' : fmtMoney(r.variance)) },
    { key: 'variancePercent', label: 'Difference %', align: 'right', render: (r) => (r.variancePercent == null ? '' : `${Number(r.variancePercent).toFixed(1)}%`) },
    { key: 'state', label: 'State', render: (r) => <>{chip(COST_STATE, r.state)}{r.material ? <StatusChip label="Material" color="var(--lg-red-550)" /> : null}</> },
  ];
  return (
    <Panel title="Stock cost file" blurb="Where what was receipted and what was invoiced disagree. A receipt puts a value on the balance sheet at the price on the delivery docket; the invoice arrives at a different price, and until somebody records it the difference is sitting in the accrual account where nobody can see it. This is the screen that makes an end of month reconciliation possible.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div><label className="lg-label">Received from</label><DateInput type="date" className="lg-input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
        <div><label className="lg-label">Received to</label><DateInput type="date" className="lg-input" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
        <div>
          <label className="lg-label">Show</label>
          <select className="lg-input" value={only} onChange={(e) => setOnly(e.target.value)}>
            <option value="">Everything</option>
            <option value="variance">Only the differences</option>
            <option value="awaiting_invoice">Only what has no invoice yet</option>
            <option value="agreed">Only what agrees</option>
          </select>
        </div>
      </div>
      {d && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-stores-workspace__catalogue-box">
          <span>Receipted: <b>{fmtMoney(d.totalReceipted)}</b></span>
          <span>Invoiced: <b>{fmtMoney(d.totalInvoiced)}</b></span>
          <span>Difference: <b>{fmtMoney(d.totalVariance)}</b></span>
          <span>No invoice yet: <b>{d.awaitingInvoice.length}</b></span>
          <span>Differences: <b>{d.variances.length}</b></span>
          <span>Over {Number(d.warnAtPercent).toFixed(0)}%: <b className={`${(d.material.length) ? 'lg-stores-workspace__b-i8--v1a' : ''}`}>{d.material.length}</b></span>
        </div>
      )}
      <DataGrid gridId="stores-cost-file" rows={rows} error={err} columns={cols}
        actions={canReceipt ? [{ label: 'Record the invoice price', onClick: (r) => setInvoice(r) }] : []}
        empty={emptyState('Nothing has been receipted in that period.', 'A line appears here once a receipt has been posted. Recording what the invoice charged is what turns a difference nobody can see into a figure somebody can clear.')} />
      {invoice && <InvoiceCostDialog line={invoice} onClose={() => setInvoice(null)}
        onSaved={() => { setInvoice(null); setFlash('Invoice price recorded.'); load(); }} />}
    </Panel>
  );
}

function InvoiceCostDialog({ line, onClose, onSaved }: { line: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ receiptLineId: line.id, invoicedUnitCost: line.invoicedUnitCost ?? '' });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.stkRecordInvoicedCost(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  const diff = f.invoicedUnitCost === '' ? null
    : (Number(f.invoicedUnitCost) - Number(line.receiptedUnitCost)) * Number(line.quantity);
  return (
    <Modal title={`${line.itemNumber} on ${line.receiptNumber}`} width={540} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Record it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3">
        {q3(line.quantity)} {line.unitCode} was receipted at {fmtMoney(line.receiptedUnitCost)} each, which is what the store
        carries it at. Recording what the invoice charged does not change that value: it makes the difference visible so it
        can be cleared out of the accrual account, which is what the requirement means by supporting a clear end of month
        reconciliation.
      </div>
      <label className="lg-label" htmlFor={form.id('invoicedUnitCost')}>What the invoice charged each<RequiredMark /></label>
      <input {...form.require('invoicedUnitCost', 'The invoiced unit cost', f.invoicedUnitCost)} type="number" step="0.0001" className="lg-input"
        value={f.invoicedUnitCost} onChange={(e) => setF({ ...f, invoicedUnitCost: e.target.value })} />
      {diff != null && Number.isFinite(diff) && (
        <div className="lg-hint">That is a difference of {fmtMoney(diff)} on this line.</div>
      )}
    </Modal>
  );
}

/* ---- The reorder report (F255) ------------------------------------------- */
function Reorder({ go }: { go: (t: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.stkReorder().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e.message); }); }, []);
  const table = (rows: any[], emptyText: string) => (
    <table className="lg-w-full lg-collapse">
      <thead><tr>
        <th className="lg-th--last">Item</th><th className="lg-th--last">Category</th>
        <th className="lg-text-right lg-th--last">On hand</th>
        <th className="lg-text-right lg-th--last">Minimum</th>
        <th className="lg-text-right lg-th--last">Safe level</th>
        <th className="lg-text-right lg-th--last">Short by</th>
        <th className="lg-text-right lg-th--last">Suggested order</th>
        <th className="lg-th--last">Supplier</th><th className="lg-th--last">Their code</th>
      </tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className="lg-stores-workspace__td">{r.itemNumber} {r.name}</td>
            <td className="lg-stores-workspace__td">{r.categoryCode || ''}</td>
            <td className="lg-stores-workspace__td-r">{q3(r.onHand)} {r.unitCode}</td>
            <td className="lg-stores-workspace__td-r">{q3(r.minLevel)}</td>
            <td className="lg-stores-workspace__td-r">{q3(r.safeLevel)}</td>
            <td className="lg-stores-workspace__td-r">{q3(r.shortfall)}</td>
            <td className="lg-stores-workspace__td-r">{q3(r.suggestedOrder)}</td>
            <td className="lg-stores-workspace__td">{r.supplier || <span className="lg-empty">none named</span>}</td>
            <td className="lg-stores-workspace__td">{r.supplierCode || ''}</td>
          </tr>
        ))}
        {!rows.length && <tr><td colSpan={9} className="lg-empty">{emptyText}</td></tr>}
      </tbody>
    </table>
  );
  return (
    <Panel title="Reorder report" blurb="What is below a level somebody set, and how much of it to order. An item only appears here once it has a minimum or a safe level on it, because an item with neither has not been given a level to be below and guessing one would fill this screen with noise.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <>
          <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-stores-workspace__catalogue-box">
            <span>Items with a level set: <b>{d.watched}</b></span>
            <span>Below minimum: <b className={`${(d.belowMinimum.length) ? 'lg-stores-workspace__b-i9--v1a' : ''}`}>{d.belowMinimum.length}</b></span>
            <span>Below the safe level: <b>{d.belowSafe.length}</b></span>
          </div>
          <Section title="Below minimum">{table(d.belowMinimum, 'Nothing is below its minimum level.')}</Section>
          <Section title="Below the safe level but above the minimum">{table(d.belowSafe, 'Nothing is in that band.')}</Section>
          {!d.watched && (
            <div className="lg-hint">
              No item has a minimum or a safe level on it yet, so this report has nothing to measure.{' '}
              <button className="lg-btn--sm" onClick={() => go('catalogue')}>Open the catalogue</button>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

/* ---- Units, categories and locations ------------------------------------- */
function Config({ canConfig }: { canConfig: boolean }) {
  const [units, setUnits] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [locs, setLocs] = useState<any[]>([]);
  const [unit, setUnit] = useState<any | null>(null);
  const [cat, setCat] = useState<any | null>(null);
  const [loc, setLoc] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => {
    api.stkUnits().then(setUnits).catch((e: any) => setErr(e.message));
    api.stkCategories().then(setCats).catch((e: any) => setErr(e.message));
    api.stkLocations().then(setLocs).catch((e: any) => setErr(e.message));
  };
  useEffect(() => { load(); }, []);
  return (
    <Panel title="Units, categories and locations" blurb="The three lists a store cannot open without. A unit is what every quantity is counted in; a category is how the stores report is grouped and what decides whether an issue reports as plant or as materials on a job; a location is a store, a bulk tank, or a tanker trailer that is itself a machine.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Section title="Units">
        <table className="lg-w-full lg-collapse">
          <thead><tr>
            <th className="lg-th--last">Code</th><th className="lg-th--last">Name</th>
            <th className="lg-text-right lg-th--last">Decimal places</th>
            <th className="lg-text-right lg-th--last">Items</th>
            <th className="lg-th--last">Offered</th><th className="lg-text-right lg-th--last">&nbsp;</th>
          </tr></thead>
          <tbody>
            {units.map((u) => (
              <tr key={u.id}>
                <td className="lg-stores-workspace__td">{u.code}</td><td className="lg-stores-workspace__td">{u.name}</td>
                <td className="lg-stores-workspace__td-r">{u.decimals}</td><td className="lg-stores-workspace__td-r">{u.items}</td>
                <td className="lg-stores-workspace__td">{u.isActive ? <StatusChip label="Offered" color="var(--lg-success)" /> : <StatusChip label="Retired" color={MUT} />}</td>
                <td className="lg-text-right lg-stores-workspace__td">{canConfig && <button className="lg-btn--sm" onClick={() => setUnit(u)}>Edit</button>}</td>
              </tr>
            ))}
            {!units.length && <tr><td colSpan={6} className="lg-empty">No units. An item cannot be created without one, because a quantity with no unit means nothing.</td></tr>}
          </tbody>
        </table>
        <div className="lg-hint">
          Decimal places is not decoration: a store issues 2.5 metres of pipe and never 2.5 traffic cones, and a screen
          offering three places on everything invites a count of 11.333 signs.
        </div>
        {canConfig && <button className="lg-btn--ghost lg-mt-2" onClick={() => setUnit({ decimals: 2, isActive: true, sortOrder: 100 })}>Add a unit</button>}
      </Section>

      <Section title="Categories">
        <table className="lg-w-full lg-collapse">
          <thead><tr>
            <th className="lg-th--last">Code</th><th className="lg-th--last">Name</th><th className="lg-th--last">Reports as</th>
            <th className="lg-th--last">Default account</th>
            <th className="lg-text-right lg-th--last">Items</th>
            <th className="lg-th--last">Offered</th><th className="lg-text-right lg-th--last">&nbsp;</th>
          </tr></thead>
          <tbody>
            {cats.map((c) => (
              <tr key={c.id}>
                <td className="lg-stores-workspace__td">{c.code}</td><td className="lg-stores-workspace__td">{c.name}</td>
                <td className="lg-stores-workspace__td">{c.elementCode || <span className="lg-empty">materials</span>}</td>
                <td className="lg-stores-workspace__td">{c.expenseAccountCode || <span className="lg-empty">the job decides</span>}</td>
                <td className="lg-stores-workspace__td-r">{c.items}</td>
                <td className="lg-stores-workspace__td">{c.isActive ? <StatusChip label="Offered" color="var(--lg-success)" /> : <StatusChip label="Retired" color={MUT} />}</td>
                <td className="lg-text-right lg-stores-workspace__td">{canConfig && <button className="lg-btn--sm" onClick={() => setCat(c)}>Edit</button>}</td>
              </tr>
            ))}
            {!cats.length && <tr><td colSpan={7} className="lg-empty">No categories.</td></tr>}
          </tbody>
        </table>
        <div className="lg-hint">
          The default account is deliberately left empty on most categories: the JOB an issue goes to names the account its
          costs belong in and wins over this, and a guess sends real money somewhere a council has to find and move.
        </div>
        {canConfig && <button className="lg-btn--ghost lg-mt-2" onClick={() => setCat({ isActive: true, sortOrder: 100 })}>Add a category</button>}
      </Section>

      <Section title="Locations">
        <table className="lg-w-full lg-collapse">
          <thead><tr>
            <th className="lg-th--last">Code</th><th className="lg-th--last">Name</th><th className="lg-th--last">Kind</th><th className="lg-th--last">On which machine</th>
            <th className="lg-text-right lg-th--last">Items held</th>
            <th className="lg-text-right lg-th--last">Value held</th>
            <th className="lg-th--last">Offered</th><th className="lg-text-right lg-th--last">&nbsp;</th>
          </tr></thead>
          <tbody>
            {locs.map((l) => (
              <tr key={l.id}>
                <td className="lg-stores-workspace__td">{l.code}</td><td className="lg-stores-workspace__td">{l.name}</td>
                <td className="lg-stores-workspace__td">{(LOCATION_KINDS.find((k) => k[0] === l.kind) || ['', l.kind])[1]}</td>
                <td className="lg-stores-workspace__td">{l.plantNumber ? `${l.plantNumber} ${l.plantName}` : ''}</td>
                <td className="lg-stores-workspace__td-r">{l.itemsHeld}</td>
                <td className="lg-stores-workspace__td-r">{fmtMoney(l.valueHeld)}</td>
                <td className="lg-stores-workspace__td">{l.isActive ? <StatusChip label="Offered" color="var(--lg-success)" /> : <StatusChip label="Closed" color={MUT} />}</td>
                <td className="lg-text-right lg-stores-workspace__td">{canConfig && <button className="lg-btn--sm" onClick={() => setLoc(l)}>Edit</button>}</td>
              </tr>
            ))}
            {!locs.length && <tr><td colSpan={8} className="lg-empty">No locations.</td></tr>}
          </tbody>
        </table>
        <div className="lg-hint">
          A tanker trailer is linked to the plant record it is, which is what lets a council see that the trailer it is
          about to service is holding four thousand litres of diesel. A location still holding stock cannot be closed.
        </div>
        {canConfig && <button className="lg-btn--ghost lg-mt-2" onClick={() => setLoc({ kind: 'store', isActive: true, sortOrder: 100 })}>Add a location</button>}
      </Section>

      {unit && <UnitEditor unit={unit} onClose={() => setUnit(null)} onSaved={() => { setUnit(null); setFlash('Saved.'); load(); }} />}
      {cat && <CategoryEditor cat={cat} onClose={() => setCat(null)} onSaved={() => { setCat(null); setFlash('Saved.'); load(); }} />}
      {loc && <LocationEditor loc={loc} onClose={() => setLoc(null)} onSaved={() => { setLoc(null); setFlash('Saved.'); load(); }} />}
    </Panel>
  );
}

function UnitEditor({ unit, onClose, onSaved }: { unit: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...unit });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.stkSaveUnit(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={unit.id ? `${unit.code} ${unit.name}` : 'Add a unit'} width={520} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'The code', f.code)} className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="M3" />
          <div className="lg-hint">What appears beside every quantity.</div>
        </div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'The name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Cubic metre" />
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Decimal places</label>
          <input type="number" min={0} max={4} className="lg-input" value={f.decimals ?? 2} onChange={(e) => setF({ ...f, decimals: e.target.value })} />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Order in the list</label>
          <input type="number" className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} />
        </div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-stores-workspace__item-editor-label">
        <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} />
        Offered when an item is created
      </label>
    </Modal>
  );
}

function CategoryEditor({ cat, onClose, onSaved }: { cat: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...cat });
  const [accounts, setAccounts] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.stkAccounts().then(setAccounts).catch(() => setAccounts([])); }, []);
  async function save() { try { await api.stkSaveCategory(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={cat.id ? `${cat.code} ${cat.name}` : 'Add a category'} width={600} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'The code', f.code)} className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="ROADMAT" />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'The name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Road materials" />
        </div>
      </div>
      <label className="lg-label">Description</label>
      <textarea className="lg-input lg-stores-workspace__item-editor-textarea-2" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <label className="lg-label">Default account for issues</label>
      <select className="lg-input" value={f.expenseAccountId || ''} onChange={(e) => setF({ ...f, expenseAccountId: e.target.value })}>
        <option value="">Let the job decide</option>
        {accounts.filter((a) => a.accountType === 'expense').map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
      </select>
      <div className="lg-hint">The fallback for an issue to nothing in particular. The job wins where there is one.</div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Order in the list</label>
          <input type="number" className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} />
        </div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-stores-workspace__item-editor-label">
        <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} />
        Offered when an item is created
      </label>
    </Modal>
  );
}

function LocationEditor({ loc, onClose, onSaved }: { loc: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...loc });
  const [plant, setPlant] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.stkPlant().then(setPlant).catch(() => setPlant([])); }, []);
  async function save() { try { await api.stkSaveLocation(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={loc.id ? `${loc.code} ${loc.name}` : 'Add a location'} width={600} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'The code', f.code)} className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="DEPOT" />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'The name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Northern depot store" />
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Kind</label>
          <select className="lg-input" value={f.kind || 'store'} onChange={(e) => setF({ ...f, kind: e.target.value, plantId: e.target.value === 'mobile' ? f.plantId : '' })}>
            {LOCATION_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        {f.kind === 'mobile' && (
          <div className="lg-flex-1">
            <label className="lg-label" htmlFor={form.id('plantId')}>Which machine<RequiredMark /></label>
            <select {...form.require('plantId', 'The machine', f.plantId)} className="lg-input" value={f.plantId || ''} onChange={(e) => setF({ ...f, plantId: e.target.value })}>
              <option value="">Choose a machine</option>
              {plant.map((p) => <option key={p.id} value={p.id}>{p.plantNumber} {p.name}</option>)}
            </select>
          </div>
        )}
      </div>
      <label className="lg-label">Address</label>
      <input className="lg-input" value={f.address || ''} onChange={(e) => setF({ ...f, address: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Order in the list</label>
          <input type="number" className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} />
        </div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-stores-workspace__item-editor-label">
        <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} />
        Open, and offered on a receipt or an issue
      </label>
      {loc.itemsHeld > 0 && f.isActive === false && (
        <div className="lg-hint">
          This location is holding {loc.itemsHeld} item(s) worth {fmtMoney(loc.valueHeld)}. Closing it is refused until the
          stock has been issued or transferred out, because a closed location holding stock leaves value on the balance
          sheet with no screen pointing at it.
        </div>
      )}
    </Modal>
  );
}

/* ---- Settings ------------------------------------------------------------ */
function Settings({ canConfig }: { canConfig: boolean }) {
  const [s, setS] = useState<any>(null);
  const [f, setF] = useState<any>({});
  const [accounts, setAccounts] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.stkSettings().then((r) => { setS(r); setF(r); setErr(null); }).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); api.stkAccounts().then(setAccounts).catch(() => setAccounts([])); }, []);
  async function save() {
    try { const r = await api.stkSaveSettings(f); setS(r); setF(r); setFlash('Saved.'); }
    catch (e: any) { setErr(e.message); }
  }
  const asset = accounts.filter((a) => a.accountType === 'asset');
  const expense = accounts.filter((a) => a.accountType === 'expense');
  const liability = accounts.filter((a) => a.accountType === 'liability');
  return (
    <Panel title="Stores and Inventory settings" blurb="Where the value of the store sits, where a stocktake variance goes, and the two thresholds the screens use. These three accounts decide where every receipt and every issue in the council posts, which is why they are a separate permission from running the counter.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!s ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <>
          {(!s.inventoryAccountId || !s.writeOffAccountId) && (
            <div className="lg-err" role="alert">
              Until the inventory account and the write-off account are both named, a receipt, an issue and a stocktake
              variance all refuse to post and say so. A standard install points them at 1500 Stores Inventory and 5420
              Stores Write-offs and Adjustments.
            </div>
          )}
          <div className="lg-stores-workspace__settings-box">
            <label className="lg-label">Stock on hand sits in</label>
            <select className="lg-input" value={f.inventoryAccountId || ''} disabled={!canConfig}
              onChange={(e) => setF({ ...f, inventoryAccountId: e.target.value })}>
              <option value="">Not set</option>
              {asset.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
            <div className="lg-hint">
              The balance sheet account every receipt puts value into and every issue takes it out of. The whole valuation
              reconciles to it, which is what makes the store balancing to the ledger a fact rather than a monthly exercise.
            </div>
            <label className="lg-label">A stocktake variance goes to</label>
            <select className="lg-input" value={f.writeOffAccountId || ''} disabled={!canConfig}
              onChange={(e) => setF({ ...f, writeOffAccountId: e.target.value })}>
              <option value="">Not set</option>
              {expense.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
            <div className="lg-hint">
              Its own account rather than a line in materials, because an auditor asks what the stores discrepancy was for
              the year and "it is in with the materials" is not an answer.
            </div>
            <label className="lg-label">Goods received with no order behind them are credited to</label>
            <select className="lg-input" value={f.accrualAccountId || ''} disabled={!canConfig}
              onChange={(e) => setF({ ...f, accrualAccountId: e.target.value })}>
              <option value="">Not set</option>
              {[...liability, ...expense].map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
            <div className="lg-hint">
              Where a receipt line is against a purchase order, that order's account is used instead. This is the fallback,
              and a receipt with neither is refused rather than posted somewhere plausible.
            </div>
            <div className="lg-flex lg-gap-3">
              <div className="lg-flex-1">
                <label className="lg-label">Chase a held issue after</label>
                <input type="number" min={0} className="lg-input" value={f.heldIssueDays ?? ''} disabled={!canConfig}
                  onChange={(e) => setF({ ...f, heldIssueDays: e.target.value })} />
                <div className="lg-hint">Days. A held issue is stock that left on a provisional cost before the invoice arrived.</div>
              </div>
              <div className="lg-flex-1">
                <label className="lg-label">Flag a cost difference over</label>
                <input type="number" min={0} step="0.1" className="lg-input" value={f.varianceWarnPercent ?? ''} disabled={!canConfig}
                  onChange={(e) => setF({ ...f, varianceWarnPercent: e.target.value })} />
                <div className="lg-hint">Per cent between what was receipted and what was invoiced, on the stock cost file.</div>
              </div>
            </div>
            {s.updatedAt && <div className="lg-hint lg-mt-3">Last changed {fmtDateTime(s.updatedAt)}.</div>}
            {canConfig && <div className="lg-mt-4"><button className="lg-btn" onClick={save}>Save the settings</button></div>}
          </div>
        </>
      )}
    </Panel>
  );
}

/* M15 WP11.02 and WP11.01: the stock trial balance as at a date, from the
   movement ledger and beside the inventory account; and the ledger accounts
   whose supplier bill lines become stock receipts. */
function StockTrialBalance({ canConfig }: { canConfig: boolean }) {
  const [asAt, setAsAt] = useState(new Date().toISOString().slice(0, 10));
  const [tb, setTb] = useState<any>(null);
  const [rules, setRules] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [locs, setLocs] = useState<any[]>([]);
  const [f, setF] = useState<any>({ accountCode: '', stockItemId: '', locationId: '' });
  const [err, setErr] = useState<string | null>(null);
  const load = async () => { setTb(await api.storesTrialBalance(asAt)); setRules(await api.storesAccountRules()); };
  useEffect(() => { load().catch((e: any) => setErr(e.message)); api.stkItems({}).then((r: any) => setItems(r.rows || r || [])).catch(() => undefined); api.stkLocations().then((r: any) => setLocs(r || [])).catch(() => undefined); }, []);
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end">
        <label className="lg-label">As at<DateInput type="date" className="lg-input" value={asAt} onChange={(e) => setAsAt(e.target.value)} /></label>
        <button type="button" className="lg-btn" onClick={() => load().catch((e: any) => setErr(e.message))}>Run</button>
      </div>
      {tb && <><table className="lg-table lg-mt-3"><thead><tr>{['Item', 'Location', 'Quantity', 'Average cost', 'Value'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{tb.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.itemNumber} {r.name}</td><td className="lg-td">{r.location}</td><td className="lg-td">{r.quantity}</td><td className="lg-td">{r.averageCost ?? ''}</td><td className="lg-td">{fmtMoney(r.value)}</td></tr>)}
          <tr><td className="lg-td"><strong>Total</strong></td><td className="lg-td"></td><td className="lg-td"></td><td className="lg-td"></td><td className="lg-td"><strong>{fmtMoney(tb.total)}</strong></td></tr></tbody></table>
        <div className="lg-fs-md lg-mt-2">{tb.inventoryAccountBalance == null ? 'The inventory account is not set.' : `Inventory account ${fmtMoney(tb.inventoryAccountBalance)}; difference ${fmtMoney(tb.difference)}.`}</div></>}
      <h3 className="lg-fs-lg lg-mt-4">Stock accounts</h3>
      <p className="lg-fs-md">A supplier bill line coded to one of these accounts is received into stock: the quantity on the line, at the line's cost, into the item and location named here.</p>
      <table className="lg-table"><thead><tr>{['Account', 'Item', 'Location'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{rules.map((r) => <tr key={r.id}><td className="lg-td">{r.accountCode} {r.accountName}</td><td className="lg-td">{r.itemNumber} {r.itemName}</td><td className="lg-td">{r.locationCode} {r.locationName}</td></tr>)}</tbody></table>
      {canConfig && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
        <label className="lg-label">Account code<input className="lg-input lg-stores-workspace__stock-trial-balance-input" value={f.accountCode} onChange={(e) => setF({ ...f, accountCode: e.target.value })} /></label>
        <label className="lg-label">Item<select className="lg-input" value={f.stockItemId} onChange={(e) => setF({ ...f, stockItemId: e.target.value })}><option value="">Choose…</option>{items.map((i: any) => <option key={i.id} value={i.id}>{i.itemNumber} {i.name}</option>)}</select></label>
        <label className="lg-label">Location<select className="lg-input" value={f.locationId} onChange={(e) => setF({ ...f, locationId: e.target.value })}><option value="">Choose…</option>{locs.map((l: any) => <option key={l.id} value={l.id}>{l.code} {l.name}</option>)}</select></label>
        <button type="button" className="lg-btn--ghost" onClick={async () => { setErr(null); try { await api.storesSaveAccountRule(f); await load(); } catch (e: any) { setErr(e.message); } }}>Designate</button>
      </div>}
    </div>
  );
}

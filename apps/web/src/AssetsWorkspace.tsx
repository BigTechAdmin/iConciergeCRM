import { AttractiveItemsPanel } from './PlantRecords';
import { CapitalWipPanel } from './Build46';
import { Drawer } from './Drawer';
import { AssetReportsPanel } from './AssetReports';
import { useEffect, useId, useState, useContext } from 'react';
import { api } from './api';
import { PURPLE, MUT, ReconBadge, StatusChip, cssVars, cssPx } from './ui';
import { useDialog, useDialogForm, RequiredMark, useDiscardGuard, useConfirm } from './Dialog';
/* THE ASSET'S FILE. `GET /api/records/file/asset/:id` has always answered, and
 * this screen had nothing that rendered it — the valuation certificates,
 * condition reports and disposal approvals filed against an asset were held,
 * classified and sentenced, and unreachable from the asset itself. One component
 * draws every register's file; see FileDocuments.tsx. */
import { FileDocuments } from './FileDocuments';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { screenName, screenNav } from './Modules';
import { ScreenTitleBar, moduleHeader, ScreenNav } from './ScreenChrome';
import { Panel, money } from './RatesFunctions';
import { DataGrid, emptyState, EmptyStateLink } from './DataGrid';
import { MapView } from './MapView';
import { AssetsMap, AssetVisionPanel, AssetExternalRef } from './AssetVision';
import { DashHeader, KpiTiles, DashCard, DashTwoCol, SplitMeter, SERIES, fmtInt, type KpiTile } from './DashKit';
import { DateInput } from './DateInput';
import { LinearAssetPanel, RevaluationSheetPanel } from './LinearAssets';
import './styles/screens/batch4.css';

export const ASSET_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'register', label: 'Asset Register' },
  { key: 'renewal', label: 'Renewal Forecast' },
  { key: 'deterioration', label: 'Deterioration Modelling' },
  { key: 'workorders', label: 'Work Orders' },
  { key: 'works', label: 'Works Program' },
  { key: 'wip', label: 'Work in Progress' },
  { key: 'wipjobs', label: 'Capital Job Costs to WIP' },
  { key: 'service', label: 'Levels of Service' },
  { key: 'depreciation', label: 'Depreciation Run' },
  { key: 'ss7', label: 'Special Schedule 7' },
  { key: 'plans', label: 'Asset Management Plans' },
  { key: 'classes', label: 'Asset Classes' },
  { key: 'reports', label: 'Asset Reports' },
  { key: 'attractive', label: 'Attractive Items' },
];
const CRIT: any = { 1: 'Low', 2: 'Minor', 3: 'Moderate', 4: 'High', 5: 'Critical' };
const CRIT_COLOR: any = { 1: 'var(--lg-grey-550)', 2: 'var(--lg-olive-750)', 3: 'var(--lg-orange-700-4)', 4: 'var(--lg-red-550)', 5: 'var(--lg-red-650-6)' };
const COND_COLOR: any = { 1: 'var(--lg-success)', 2: 'var(--lg-olive-750)', 3: 'var(--lg-orange-700-4)', 4: 'var(--lg-red-550)', 5: 'var(--lg-red-650-6)' };
const fmtDate = (d: any) => d ? String(d).slice(0, 10).split('-').reverse().join('/') : '';
const CONDITION: any = { 1: 'Excellent', 2: 'Good', 3: 'Fair', 4: 'Poor', 5: 'Very poor' };

/** Fixed Assets — renders the function selected from the left-hand menu. */
export function AssetsWorkspace({ tab = 'dashboard', canEdit = true }: { tab?: string; canEdit?: boolean }) {
  const [t, setT] = useState(tab);
  const label = ASSET_TABS.find((x) => x.key === t)?.label || 'Fixed Assets';
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Assets', label)} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard go={setT} />}
        {t === 'register' && <Register canEdit={canEdit} />}
        {t === 'renewal' && <RenewalForecast go={setT} canEdit={canEdit} />}
        {t === 'deterioration' && <Deterioration canEdit={canEdit} />}
        {t === 'workorders' && <WorkOrders canEdit={canEdit} />}
        {t === 'works' && <WorksProgram canEdit={canEdit} />}
        {t === 'wip' && <WorkInProgress canEdit={canEdit} />}
        {t === 'wipjobs' && <CapitalWipPanel canEdit={canEdit} />}
        {t === 'service' && <ServiceLevels canEdit={canEdit} />}
        {t === 'depreciation' && <Depreciation canEdit={canEdit} />}
        {t === 'ss7' && <SpecialSchedule7 canEdit={canEdit} />}
        {t === 'plans' && <AssetPlans canEdit={canEdit} />}
        {/* "Add these before the assets" names the Asset Register, a tab of this
            same screen, so it is handed the tab setter rather than leaving the
            officer to find it. Same module, so nothing further to gate on. */}
        {t === 'reports' && <AssetReportsPanel canEdit={canEdit} />}
        {t === 'attractive' && <AttractiveItemsPanel canEdit={canEdit} />}
        {t === 'classes' && <Classes canEdit={canEdit} onGoRegister={() => setT('register')} />}
      </div>
    </div>
  );
}

function Dashboard({ go }: { go: (t: string) => void }) {
  const [s, setS] = useState<any>(null);
  /* Swallowed, this drew the dashboard with every tile and the ledger
     reconciliation simply absent, which on a screen whose job is to say whether
     the register balances to the general ledger reads as "nothing to report". */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.astSummary().then((r) => { setS(r); setErr(null); }).catch((e: any) => { setS(null); setErr(e?.message || String(e)); }); }, []);

  // KPI tiles from the register summary (financial position — no fabricated deltas).
  const tiles: KpiTile[] = s ? [
    { label: 'Assets', value: fmtInt(s.assets), onClick: () => go('register') },
    { label: 'Gross cost', value: money(s.grossCost), onClick: () => go('register'), drill: { measure: 'assets.carrying', params: { show: 'cost' } } },
    { label: 'Accumulated depreciation', value: money(s.accumulatedDepreciation), onClick: () => go('depreciation'), drill: { measure: 'assets.carrying', params: { show: 'accumulated' } } },
    { label: 'Carrying amount', value: money(s.carrying), onClick: () => go('register'), drill: { measure: 'assets.carrying' } },
  ] : [];

  return (
    <div>
      <DashHeader title="Fixed Assets Dashboard" />
      <div className="lg-fs-md lg-text-muted lg-assets-workspace__dashboard-box">
        The council's non-current assets — land, buildings, roads, plant and equipment — depreciated straight-line over their useful life. Depreciation posts to the ledger by function, and the register always reconciles to the general ledger.
      </div>
      {err && <div className="lg-err" role="alert">The asset position could not be loaded, so no figures are shown. {err}</div>}
      {!s ? (err ? null : <div className="lg-text-muted">Loading…</div>) : <>
        <KpiTiles items={tiles} />
        <DashTwoCol
          main={
            <DashCard title="Asset value" sub="gross cost consumed vs. carrying amount">
              <SplitMeter parts={[
                { label: 'Carrying', value: Number(s.carrying) || 0, color: SERIES.aqua, onClick: () => go('register') },
                { label: 'Depreciated', value: Number(s.accumulatedDepreciation) || 0, color: SERIES.orange, onClick: () => go('depreciation') },
              ]} />
            </DashCard>
          }
          rail={
            <DashCard title="Ledger reconciliation">
              <div className="lg-mb-3"><ReconBadge ok={s.reconciled} /></div>
              <div className="lg-flex lg-justify-between lg-fs-md lg-text-muted lg-mb-2">
                <span>Register carrying</span><b className="lg-text-ink">{money(s.carrying)}</b>
              </div>
              <div className="lg-flex lg-justify-between lg-fs-md lg-text-muted">
                <span>General ledger</span><b className="lg-text-ink">{money(s.glCarrying)}</b>
              </div>
            </DashCard>
          }
        />
      </>}
    </div>
  );
}

// ---- Register ---------------------------------------------------------------
function Register({ canEdit }: { canEdit: boolean }) {
  /* "Administration, Set Up Your Council" is now a control, on the three empty
     states that name it. The name comes from the module table (so this is not a
     fourth place a screen name is written down) and the navigation from
     ScreenNav.openScreen, which hands back null where this officer does not hold
     `migration.run` — and EmptyStateLink then draws the words with no button,
     because a button that 403s is worse than a true sentence. */
  const nav = useContext(ScreenNav);
  const setupLabel = screenName('Administration', 'Set Up Your Council');
  const goSetup = nav.openScreen(screenNav('Administration', setupLabel) || 'setup');
  const [rows, setRows] = useState<any[]>([]);
  const [classes, setClasses] = useState<any[]>([]);
  const [view, setView] = useState<any | null>(null);
  const [create, setCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [classesErr, setClassesErr] = useState<string | null>(null);
  const [showMap, setShowMap] = useState(false);
  const load = () => api.astList().then((r) => { setRows(r); setError(null); }).catch((e) => { setRows([]); setError(e.message); });
  /* THE REGISTER SAYS WHEN IT IS NOT SHOWING EVERYTHING.
     This is the table in the product most certain to pass the 500-row cap. NSW
     councils hold every road segment, culvert, footpath slab, park bench and
     streetlight here, component by component, because the asset accounting
     standards require it: tens of thousands of rows is ordinary. The register
     returned 500 in asset-number order and the grid filtered THOSE in the
     browser, so an officer searching for a pump station by name was told the
     council does not own one.
     The carrying total comes back summed over the WHOLE register rather than
     over these rows. This screen's whole purpose is that it reconciles to the
     general ledger, and a carrying amount covering the first five hundred
     assets by number reconciles to nothing - a wrong number, not a missing
     row, and the kind that reaches a financial statement. */
  const [count, setCount] = useState<CountState<{ totalCarrying: number }>>(null);
  const loadCount = () => api.astListCount().then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => {
    load();
    loadCount();
    // The class list only fills a picker on the new-asset form; the register
    // itself reads without it, so its failure is a note rather than the screen.
    api.astClasses().then(setClasses).catch((e: any) => setClassesErr(e?.message || String(e)));
  }, []);
  const openAsset = (id: string) => api.astAsset(id).then(setView).catch((e) => setError(e.message));
  const read = countRead(count);
  const cols = [
    { key: 'assetNumber', label: 'Reference' },
    { key: 'name', label: 'Name' },
    { key: 'class', label: 'Class' },
    { key: 'location', label: 'Location' },
    { key: 'cost', label: 'Cost', align: 'right' as const, render: (r: any) => money(r.cost) },
    { key: 'carrying', label: 'Carrying', align: 'right' as const, render: (r: any) => money(r.carrying) },
    { key: 'status', label: 'Status', render: (r: any) => r.status === 'disposed' ? <span className="lg-text-danger">Disposed</span> : <span className="lg-capitalize">{String(r.status).replace('_', ' ')}</span> },
  ];
  return (
    <Panel title="Asset register" blurb="Every asset with its cost, accumulated depreciation and carrying amount. Open an asset to see its components, revalue it, or dispose of it.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {classesErr && <div className="lg-err" role="alert">The asset classes could not be loaded, so the class picker on a new asset will be empty. {classesErr}</div>}
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-assets-workspace__register-box">
          {/* Both ride on the count. A carrying amount is a financial-statement
              figure, so it says it could not be read rather than vanishing. */}
          <span>Assets on the register: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Total carrying amount: <b>{read ? money(read.totalCarrying) : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="assets"
        advice={<>{read ? 'The two figures above are for the whole register. ' : ''}Open a class from the Classes tab to work through its assets, or reach an asset from the works order or property it belongs to.</>} />
      <DataGrid gridId="assets-register" columns={cols} rows={rows} error={error} onRowClick={(r) => openAsset(r.id)}
        onCreate={canEdit ? () => setCreate(true) : undefined} createLabel="New asset"
        actions={[{ label: 'Open', onClick: (r) => openAsset(r.id) }]} empty={emptyState('No assets on the register yet.', <>An asset is something the council owns and depreciates: a road, a building, a plant item. Add them here, or load them in bulk under Administration, <EmptyStateLink onGo={goSetup} label={`Open ${setupLabel}`}>{setupLabel}</EmptyStateLink>.</>)} />
      <div className="lg-mt-3">
        <button type="button" className="lg-btn--ghost" aria-expanded={showMap} onClick={() => setShowMap(!showMap)}>{showMap ? 'Hide the map' : 'Show the register on a map'}</button>
      </div>
      {showMap && <AssetsMap classes={classes} onOpen={openAsset} />}
      {view && <AssetView asset={view} canEdit={canEdit} onClose={() => setView(null)} onReload={() => openAsset(view.id)} onChanged={() => { openAsset(view.id); load(); loadCount(); }} onError={setError} />}
      {create && <AssetForm classes={classes} onClose={() => setCreate(false)} onSaved={() => { setCreate(false); load(); loadCount(); }} onError={setError} />}
    </Panel>
  );
}

function AssetView({ asset, canEdit, onClose, onReload, onChanged, onError }: any) {
  const [modal, setModal] = useState<string | null>(null);
  const [comp, setComp] = useState<any>({ name: '', cost: '', residualValue: '', usefulLifeYears: '' });
  const compForm = useDialogForm();
  const [samEdit, setSamEdit] = useState(false);
  const [sam, setSam] = useState<any>({});
  const [assess, setAssess] = useState<any | null>(null);
  const assessForm = useDialogForm();
  const [mapCfg, setMapCfg] = useState<any>(null);
  const { ask, node: confirmNode } = useConfirm();
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  // DELIBERATE: the map config only decides whether the asset's location can be
  // drawn on a map. Without it the panel has no map and every figure on this
  // screen is unaffected.
  useEffect(() => { api.config().then((c) => setMapCfg(c.maps)).catch(() => {}); }, []);
  const startSam = () => { setSam({ criticality: asset.criticality || '', targetCondition: asset.targetCondition || '', requiredAnnualMaintenance: asset.requiredAnnualMaintenance ?? '', actualAnnualMaintenance: asset.actualAnnualMaintenance ?? '' }); setSamEdit(true); };
  async function saveSam() { try { await api.astUpdateStrategic(asset.id, sam); setSamEdit(false); onReload(); } catch (e: any) { onError(e.message); } }
  async function saveAssessment() { try { await api.astAddAssessment(asset.id, { ...assess, condition: Number(assess.condition), costToSatisfactory: Number(assess.costToSatisfactory || 0), remainingLifeYears: assess.remainingLifeYears ? Number(assess.remainingLifeYears) : null }); setAssess(null); onReload(); } catch (e: any) { onError(e.message); } }
  // Removing an assessment recomputes the asset's condition, backlog, remaining
  // life and last assessed date from whatever history is left, so the consequence
  // has to be in the words of the confirmation, not left for the officer to
  // discover on the Special Schedule 7 afterwards. Spelled out in text rather
  // than signalled by the red of the button, so it survives being read aloud.
  async function removeAssessment(a: any) {
    const consequence = (asset.assessments || []).length === 1
      ? 'This is the only assessment on this asset, so the asset will read as never assessed: no condition, no backlog, no remaining life and no last assessed date.'
      : 'The asset’s condition, backlog, remaining life and last assessed date are recalculated from the assessments that remain.';
    if (await ask({
      title: `Remove the condition assessment of ${fmtDate(a.assessmentDate)}?`,
      consequence: `${consequence}\n\nThe assessment is taken out of the asset's history, the register's Condition column changes with it, and the figures flow through to Special Schedule 7. There is no way to get the assessment back, so it would have to be entered again from the original inspection record.`,
      confirmLabel: 'Remove the assessment',
      danger: true,
    }) === null) return;
    // onChanged rather than onReload: the removal moves the asset's condition, and
    // the register behind this panel has a Condition column that would otherwise
    // keep showing the old one.
    try { await api.astRemoveAssessment(a.id); onChanged(); } catch (e: any) { onError(e.message); }
  }
  // The same gate as the "+ Record assessment" button: a disposed asset's history
  // is closed, and nothing is added to or taken from it.
  const canAssess = canEdit && asset.status !== 'disposed';
  async function addComponent() { try { await api.astSaveComponent(asset.id, { ...comp, cost: Number(comp.cost), residualValue: Number(comp.residualValue), usefulLifeYears: Number(comp.usefulLifeYears) || null }); setComp({ name: '', cost: '', residualValue: '', usefulLifeYears: '' }); onReload(); } catch (e: any) { onError(e.message); } }
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-p-6 lg-assets-workspace__asset-view-scroll" onClick={(e) => e.stopPropagation()}>
        {/* The product's own confirmation dialog. See Dialog.tsx. It sits INSIDE
            the panel rather than beside it: the panel's wrapper closes this
            screen on a click, and a click meant for the question must not
            close the asset underneath it as well. */}
        {confirmNode}
        <div className="lg-flex lg-justify-between lg-items-baseline">
          <div><h2 id={titleId} className="lg-fw-700 lg-text-brand lg-fs-xl lg-m-0">{asset.name}</h2><div className="lg-hint">{asset.assetNumber} · {asset.class} · {asset.location || ''}{asset.function ? ` · ${asset.function}` : ''}</div></div>
          <div className="lg-text-right"><div className="lg-hint">Carrying amount</div><div className="lg-fs-2xl lg-fw-800 lg-text-brand">{money(asset.carrying)}</div></div>
        </div>
        <div className="lg-grid lg-gap-3 lg-assets-workspace__asset-view-box lg-assets-workspace__div-i1">
          {[['Cost', money(asset.cost)], ['Accum. depreciation', money(asset.accumulatedDepreciation)], ['Useful life', asset.usefulLifeYears ? `${asset.usefulLifeYears} yrs` : '—'], ['Condition', asset.condition ? `${asset.condition} · ${CONDITION[asset.condition]}` : '—'],
            ['Acquired', asset.acquisitionDate ? String(asset.acquisitionDate).slice(0, 10) : '—'], ['Fair value', asset.fairValue != null ? money(asset.fairValue) : '—'], ['Replacement cost', asset.replacementCost != null ? money(asset.replacementCost) : '—'], ['Status', String(asset.status).replace('_', ' ')]].map(([l, v]: any) => (
            <div key={l} className="lg-assets-workspace__asset-view-card"><div className="lg-fs-xs lg-text-muted lg-uppercase">{l}</div><div className="lg-fw-600 lg-capitalize">{v}</div></div>
          ))}
        </div>

        {/* Strategic asset management */}
        <div className="lg-flex lg-justify-between lg-items-center lg-assets-workspace__asset-view-box-2">
          <div className="lg-fw-700 lg-text-brand lg-fs-md">Strategic asset management</div>
          {canEdit && !samEdit && <button className="lg-btn--sm" onClick={startSam}>Edit</button>}
        </div>
        {!samEdit ? (
          <div className="lg-grid lg-gap-3 lg-mb-2 lg-assets-workspace__div-i2">
            {[['Criticality', asset.criticality ? <span className="lg-assets-workspace__span-i3" style={cssVars({ '--lg-assets-workspace-i3-color': cssPx(CRIT_COLOR[asset.criticality]) })}>{CRIT[asset.criticality]}</span> : '—'],
              ['Target condition', asset.targetCondition ? `${asset.targetCondition} · ${CONDITION[asset.targetCondition]}` : '—'],
              ['Remaining life', asset.assessedRemainingLife != null ? `${asset.assessedRemainingLife} yrs` : '—'],
              ['Backlog (to satisfactory)', asset.costToSatisfactory ? money(asset.costToSatisfactory) : '—'],
              ['Required maintenance', money(asset.requiredAnnualMaintenance || 0) + ' /yr'],
              ['Actual maintenance', money(asset.actualAnnualMaintenance || 0) + ' /yr'],
              ['Last assessed', asset.lastAssessedDate ? fmtDate(asset.lastAssessedDate) : '—']].map(([l, v]: any) => (
              <div key={l} className="lg-assets-workspace__asset-view-card"><div className="lg-fs-xs lg-text-muted lg-uppercase">{l}</div><div className="lg-fw-600">{v}</div></div>
            ))}
          </div>
        ) : (
          <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-p-3 lg-mb-2 lg-assets-workspace__asset-view-panel">
            <div><label className="lg-label">Criticality</label><select className="lg-input lg-assets-workspace__w120" value={sam.criticality} onChange={(e) => setSam((s: any) => ({ ...s, criticality: e.target.value }))}><option value="">Not set</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {CRIT[n]}</option>)}</select></div>
            <div><label className="lg-label">Target condition</label><select className="lg-input lg-assets-workspace__w130" value={sam.targetCondition} onChange={(e) => setSam((s: any) => ({ ...s, targetCondition: e.target.value }))}><option value="">Not set</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {CONDITION[n]}</option>)}</select></div>
            <div><label className="lg-label">Req. maint /yr</label><input className="lg-input lg-assets-workspace__w110" value={sam.requiredAnnualMaintenance} onChange={(e) => setSam((s: any) => ({ ...s, requiredAnnualMaintenance: e.target.value }))} /></div>
            <div><label className="lg-label">Actual maint /yr</label><input className="lg-input lg-assets-workspace__w110" value={sam.actualAnnualMaintenance} onChange={(e) => setSam((s: any) => ({ ...s, actualAnnualMaintenance: e.target.value }))} /></div>
            <button className="lg-btn" onClick={saveSam}>Save</button>
            <button className="lg-btn--ghost" onClick={() => setSamEdit(false)}>Cancel</button>
          </div>
        )}

        {/* Roads and linear assets (the Lockhart demonstration, 12 November). */}
        <div className="lg-fw-700 lg-text-brand lg-fs-md lg-mt-3">Road and linear detail, and unit rate</div>
        <LinearAssetPanel assetId={asset.id} canEdit={canEdit} onSaved={onReload} />

        {/* Custom fields */}
        <AssetCustomFields asset={asset} canEdit={canEdit} onReload={onReload} />

        <AssetExternalRef asset={asset} canEdit={canEdit} onSaved={onReload} />

        {/* Location */}
        {asset.latitude != null && asset.longitude != null && mapCfg && (
          <div className="lg-assets-workspace__asset-view-box-3">
            <div className="lg-fw-700 lg-text-brand lg-fs-md lg-mb-1">Location <span className="lg-text-muted lg-fw-400 lg-fs-sm">({Number(asset.latitude).toFixed(4)}, {Number(asset.longitude).toFixed(4)})</span></div>
            <MapView config={mapCfg} lat={Number(asset.latitude)} lng={Number(asset.longitude)} height={200} />
          </div>
        )}

        {/* Condition assessment history */}
        <div className="lg-flex lg-justify-between lg-items-center lg-assets-workspace__asset-view-box-4">
          <div className="lg-fw-700 lg-text-brand lg-fs-md">Condition assessments</div>
          {canEdit && asset.status !== 'disposed' && !assess && <button className="lg-btn--sm" onClick={() => setAssess({ assessmentDate: new Date().toISOString().slice(0, 10), method: 'visual' })}>+ Record assessment</button>}
        </div>
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Condition</th><th className="lg-th--last">Method</th><th className="lg-th--last">Assessor</th><th className="lg-text-right lg-th--last">Rem. life</th><th className="lg-text-right lg-th--last">Cost to satisfactory</th>{canAssess && <th className="lg-th--last"><span className="lg-p-0 lg-nowrap lg-assets-workspace__asset-view-layer">Remove</span></th>}</tr></thead>
          <tbody>
            {(asset.assessments || []).map((a: any) => (
              <tr key={a.id}><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{fmtDate(a.assessmentDate)}</td><td className="lg-fs-base lg-assets-workspace__asset-view-cell"><span className="lg-fw-600 lg-assets-workspace__span-i4" style={cssVars({ '--lg-assets-workspace-i4-color': cssPx(COND_COLOR[a.condition]) })}>{a.condition} · {CONDITION[a.condition]}</span></td><td className="lg-capitalize lg-fs-base lg-assets-workspace__asset-view-cell">{a.method || '—'}</td><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{a.assessor || '—'}{a.notes ? <div className="lg-fs-sm lg-text-muted">{a.notes}</div> : null}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{a.remainingLifeYears != null ? `${a.remainingLifeYears} yrs` : '—'}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{a.costToSatisfactory ? money(a.costToSatisfactory) : '—'}</td>
                {canAssess && <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><button className="lg-btn--sm" aria-label={`Remove the condition assessment of ${fmtDate(a.assessmentDate)}`} onClick={() => removeAssessment(a)}>✕</button></td>}</tr>
            ))}
            {!(asset.assessments || []).length && <tr><td colSpan={canAssess ? 7 : 6} className="lg-empty">No condition assessments recorded.</td></tr>}
          </tbody>
        </table>
        {assess && (
          <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-p-3 lg-mt-2 lg-assets-workspace__asset-view-panel">
            <div><label className="lg-label">Date</label><DateInput type="date" className="lg-input" wrapClassName="lg-date-input--fill lg-assets-workspace__dateinput-wrap-i19" value={assess.assessmentDate} onChange={(e) => setAssess((s: any) => ({ ...s, assessmentDate: e.target.value }))} /></div>
            <div><label className="lg-label" htmlFor={assessForm.id('condition')}>Condition<RequiredMark /></label><select {...assessForm.require('condition', 'Condition', assess.condition)} className="lg-input lg-assets-workspace__w130" value={assess.condition || ''} onChange={(e) => setAssess((s: any) => ({ ...s, condition: e.target.value }))}><option value="">Not set</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {CONDITION[n]}</option>)}</select></div>
            <div><label className="lg-label">Method</label><select className="lg-input lg-assets-workspace__w110" value={assess.method} onChange={(e) => setAssess((s: any) => ({ ...s, method: e.target.value }))}>{['visual', 'detailed', 'ndt', 'desktop'].map((m) => <option key={m} value={m}>{m}</option>)}</select></div>
            <div><label className="lg-label">Rem. life (yrs)</label><input className="lg-input lg-assets-workspace__w100" value={assess.remainingLifeYears || ''} onChange={(e) => setAssess((s: any) => ({ ...s, remainingLifeYears: e.target.value }))} /></div>
            <div><label className="lg-label">Cost to satisfactory</label><input className="lg-input lg-assets-workspace__w130" value={assess.costToSatisfactory || ''} onChange={(e) => setAssess((s: any) => ({ ...s, costToSatisfactory: e.target.value }))} /></div>
            <div className="lg-assets-workspace__asset-view-box-5"><label className="lg-label">Assessor / notes</label><input className="lg-input" value={assess.assessor || ''} onChange={(e) => setAssess((s: any) => ({ ...s, assessor: e.target.value }))} placeholder="Assessor" /></div>
            <input className="lg-input" value={assess.notes || ''} onChange={(e) => setAssess((s: any) => ({ ...s, notes: e.target.value }))} placeholder="Notes (optional)" />
            <button {...assessForm.saveButton(saveAssessment)} className="lg-btn">Record</button>
            <button className="lg-btn--ghost" onClick={() => setAssess(null)}>Cancel</button>
            {assessForm.whyDisabled}
            {assessForm.banner}
          </div>
        )}

        <div className="lg-fw-700 lg-text-brand lg-fs-md lg-assets-workspace__asset-view-box-6">Components</div>
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Name</th><th className="lg-text-right lg-th--last">Cost</th><th className="lg-text-right lg-th--last">Accum. dep.</th><th className="lg-text-right lg-th--last">Carrying</th><th className="lg-th--last">Life</th>{canEdit && asset.status !== 'disposed' && <th className="lg-th--last"></th>}</tr></thead>
          <tbody>
            {(asset.components || []).map((c: any) => (
              <tr key={c.id}><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{c.name}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(c.cost)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(c.accumulatedDepreciation)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(c.carrying)}</td><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{c.usefulLifeYears ? `${c.usefulLifeYears} yrs` : '—'}</td>{canEdit && asset.status !== 'disposed' && <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><button className="lg-btn--sm" aria-label={`Remove the component ${c.name}`} onClick={() => api.astDeleteComponent(c.id).then(onReload).catch((e) => onError(e.message))}><span aria-hidden="true">✕</span></button></td>}</tr>
            ))}
            {!(asset.components || []).length && <tr><td colSpan={6} className="lg-empty">No components — the asset depreciates as a whole.</td></tr>}
          </tbody>
        </table>
        {canEdit && asset.status !== 'disposed' && (
          <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap lg-items-end">
            <div><label className="lg-label" htmlFor={compForm.id('name')}>Component<RequiredMark /></label><input {...compForm.require('name', 'Component', comp.name)} className="lg-input lg-assets-workspace__w180" value={comp.name} onChange={(e) => setComp({ ...comp, name: e.target.value })} /></div>
            <div><label className="lg-label" htmlFor={compForm.id('cost')}>Cost<RequiredMark /></label><input {...compForm.require('cost', 'Cost', Number(comp.cost) ? comp.cost : '')} className="lg-input lg-assets-workspace__w100" value={comp.cost} onChange={(e) => setComp({ ...comp, cost: e.target.value })} /></div>
            <div><label className="lg-label">Residual</label><input className="lg-input lg-assets-workspace__w90" value={comp.residualValue} onChange={(e) => setComp({ ...comp, residualValue: e.target.value })} /></div>
            <div><label className="lg-label">Life (yrs)</label><input className="lg-input lg-assets-workspace__w80" value={comp.usefulLifeYears} onChange={(e) => setComp({ ...comp, usefulLifeYears: e.target.value })} /></div>
            <button {...compForm.saveButton(addComponent)} className="lg-btn--ghost">+ Add</button>
            {compForm.whyDisabled}
            {compForm.banner}
          </div>
        )}

        <div className="lg-fw-700 lg-text-brand lg-fs-md lg-assets-workspace__asset-view-box-6">History</div>
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Type</th><th className="lg-th--last">Detail</th><th className="lg-text-right lg-th--last">Amount</th></tr></thead>
          <tbody>{(asset.transactions || []).map((t: any, i: number) => <tr key={i}><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{String(t.txnDate).slice(0, 10)}</td><td className="lg-capitalize lg-fs-base lg-assets-workspace__asset-view-cell">{t.txnType}</td><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{t.narration}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(t.amount)}</td></tr>)}
            {!(asset.transactions || []).length && <tr><td colSpan={4} className="lg-empty">No transactions.</td></tr>}</tbody>
        </table>

        {/* ---- THE FILE ----------------------------------------------------
            The server decides whether an upload control is drawn here:
            `file.canFile` comes back on the response from the same permission
            map `POST /api/attachments` enforces. No `canEdit` is passed — a
            screen passing its own guess is what made a rate assessment's file
            read-only for officers who held the edit permission all along. */}
        <div className="lg-mt-5 lg-pt-4 lg-assets-workspace__asset-view-box-7">
          <FileDocuments register="asset" recordId={asset.id} title="Documents on this asset" />
        </div>

        <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4">
          {canEdit && asset.status === 'active' && <button className="lg-btn--ghost" onClick={() => setModal('revalue')}>Revalue</button>}
          {canEdit && asset.status === 'active' && <button className="lg-btn--ghost" onClick={() => setModal('impair')}>Impair</button>}
          {canEdit && asset.status !== 'disposed' && <button className="lg-btn--ghost" onClick={() => setModal('dispose')}>Dispose</button>}
          <button className="lg-btn" onClick={onClose}>Close</button>
        </div>
        {modal === 'revalue' && <RevalueForm asset={asset} onClose={() => setModal(null)} onDone={() => { setModal(null); onChanged(); }} onError={onError} />}
        {modal === 'dispose' && <DisposeForm asset={asset} onClose={() => setModal(null)} onDone={() => { setModal(null); onChanged(); }} onError={onError} />}
        {modal === 'impair' && <ImpairForm asset={asset} onClose={() => setModal(null)} onDone={() => { setModal(null); onChanged(); }} onError={onError} />}
      </div>
    </div>
  );
}

function RevalueForm({ asset, onClose, onDone, onError }: any) {
  const [fairValue, setFairValue] = useState(String(asset.carrying));
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const increment = Number(fairValue) - Number(asset.carrying);
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  const form = useDialogForm();
  async function save() { try { await api.astRevalue(asset.id, { fairValue: Number(fairValue), date }); onDone(); } catch (e: any) { onError(e.message); } }
  return (
    <Drawer title={<>Revalue {asset.name}</>} onClose={onClose}>
        <div className="lg-hint">Current carrying amount {money(asset.carrying)}. Under the net method the increment goes to the asset revaluation reserve.</div>
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('fairValue')}>New fair value<RequiredMark /></label><input {...form.require('fairValue', 'New fair value', Number(fairValue) ? fairValue : '')} className="lg-input" value={fairValue} onChange={(e) => setFairValue(e.target.value)} /></div>
          <div><label className="lg-label">Date</label><DateInput type="date" className="lg-input" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        </div>
        <div className="lg-mt-2 lg-fs-md">Increment <b className={`${(increment >= 0) ? 'lg-assets-workspace__b-i5--v1a' : 'lg-assets-workspace__b-i5--v1b'}`}>{money(increment)}</b></div>
        {form.banner}
        <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4 lg-items-center">{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save)} className="lg-btn">Revalue</button></div>
      </Drawer>
  );
}
function DisposeForm({ asset, onClose, onDone, onError }: any) {
  const [proceeds, setProceeds] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const gain = Number(proceeds || 0) - Number(asset.carrying);
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  async function save() { try { await api.astDispose(asset.id, { proceeds: Number(proceeds || 0), date }); onDone(); } catch (e: any) { onError(e.message); } }
  return (
    <Drawer title={<>Dispose {asset.name}</>} onClose={onClose}>
        <div className="lg-hint">Carrying amount {money(asset.carrying)}. The cost and accumulated depreciation are removed and the gain or loss is booked.</div>
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div className="lg-flex-1"><label className="lg-label">Sale proceeds</label><input className="lg-input" value={proceeds} onChange={(e) => setProceeds(e.target.value)} placeholder="0.00" /></div>
          <div><label className="lg-label">Date</label><DateInput type="date" className="lg-input" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        </div>
        <div className="lg-mt-2 lg-fs-md">{gain >= 0 ? 'Gain' : 'Loss'} on disposal <b className={`${(gain >= 0) ? 'lg-assets-workspace__b-i6--v1a' : 'lg-assets-workspace__b-i6--v1b'}`}>{money(Math.abs(gain))}</b></div>
        <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" onClick={save}>Dispose</button></div>
      </Drawer>
  );
}

function AssetForm({ classes, onClose, onSaved, onError }: any) {
  const [f, setF] = useState<any>({ name: '', classId: '', acquisitionDate: new Date().toISOString().slice(0, 10), acquisitionCost: '', residualValue: '', usefulLifeYears: '', condition: '', replacementCost: '', location: '', description: '' });
  const [busy, setBusy] = useState(false);
  const cls = classes.find((c: any) => c.id === f.classId);
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  const form = useDialogForm();
  async function save() {
    setBusy(true);
    try { await api.astSaveAsset({ ...f, fairValue: f.acquisitionType === 'contributed' ? Number(f.acquisitionCost) : undefined, dvRate: f.dvRate ? Number(f.dvRate) : undefined, acquisitionCost: Number(f.acquisitionCost), residualValue: Number(f.residualValue) || 0, usefulLifeYears: Number(f.usefulLifeYears) || undefined, condition: Number(f.condition) || undefined, replacementCost: f.replacementCost ? Number(f.replacementCost) : undefined }); onSaved(); } catch (e: any) { onError(e.message); setBusy(false); }
  }
  return (
    <Drawer title="New asset" onClose={onClose}>
        {form.banner}
        {form.requiredLegend}
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label><input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="lg-assets-workspace__div-i7"><label className="lg-label" htmlFor={form.id('classId')}>Class<RequiredMark /></label><select {...form.require('classId', 'Class', f.classId)} className="lg-input" value={f.classId} onChange={(e) => setF({ ...f, classId: e.target.value })}><option value="">— choose class —</option>{classes.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        </div>
        <div className="lg-mt-3"><label className="lg-label">Description</label><input className="lg-input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
        <div className="lg-flex lg-gap-3 lg-mt-3 lg-wrap">
          <div><label className="lg-label">Acquisition date</label><DateInput type="date" className="lg-input" value={f.acquisitionDate} onChange={(e) => setF({ ...f, acquisitionDate: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('acquisitionCost')}>Cost<RequiredMark /></label><input {...form.require('acquisitionCost', 'Cost', Number(f.acquisitionCost) ? f.acquisitionCost : '')} className="lg-input lg-assets-workspace__w120" value={f.acquisitionCost} onChange={(e) => setF({ ...f, acquisitionCost: e.target.value })} placeholder="0.00" /></div>
          <div><label className="lg-label">Residual</label><input className="lg-input lg-assets-workspace__w100" value={f.residualValue} onChange={(e) => setF({ ...f, residualValue: e.target.value })} placeholder="0" /></div>
          <div><label className="lg-label">Life (yrs)</label><input className="lg-input lg-assets-workspace__w90" value={f.usefulLifeYears} onChange={(e) => setF({ ...f, usefulLifeYears: e.target.value })} placeholder={cls?.defaultUsefulLife || ''} /></div>
        </div>
        <div className="lg-flex lg-gap-3 lg-mt-3 lg-wrap">
          <div className="lg-flex-1"><label className="lg-label">Location</label><input className="lg-input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></div>
          <div><label className="lg-label">Condition (1–5)</label><select className="lg-input" value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value })}><option value="">Not set</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {CONDITION[n]}</option>)}</select></div>
          <div><label className="lg-label">Replacement cost</label><input className="lg-input lg-assets-workspace__w130" value={f.replacementCost} onChange={(e) => setF({ ...f, replacementCost: e.target.value })} /></div>
        </div>
        <div className="lg-flex lg-gap-3 lg-mt-3 lg-wrap">
          <div><label className="lg-label">How acquired</label><select className="lg-input" value={f.acquisitionType || 'purchase'} onChange={(e) => setF({ ...f, acquisitionType: e.target.value })}><option value="purchase">Purchased</option><option value="contributed">Contributed at no cost (recognised at fair value)</option></select></div>
          {f.acquisitionType === 'contributed' && <div><label className="lg-label">Contributed by</label><input className="lg-input" value={f.contributedBy || ''} onChange={(e) => setF({ ...f, contributedBy: e.target.value })} /></div>}
          <div><label className="lg-label">Depreciation</label><select className="lg-input" value={f.depreciationMethod || 'straight_line'} onChange={(e) => setF({ ...f, depreciationMethod: e.target.value })}><option value="straight_line">Straight line</option><option value="diminishing_value">Diminishing value</option><option value="condition">Condition-based</option></select></div>
          {f.depreciationMethod === 'diminishing_value' && <div><label className="lg-label">Rate a year (e.g. 0.25)</label><input className="lg-input lg-assets-workspace__w100" value={f.dvRate || ''} onChange={(e) => setF({ ...f, dvRate: e.target.value })} /></div>}
        </div>
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div><label className="lg-label">Latitude</label><input className="lg-input lg-assets-workspace__w140" value={f.latitude || ''} onChange={(e) => setF({ ...f, latitude: e.target.value })} placeholder="-30.5122" /></div>
          <div><label className="lg-label">Longitude</label><input className="lg-input lg-assets-workspace__w140" value={f.longitude || ''} onChange={(e) => setF({ ...f, longitude: e.target.value })} placeholder="151.6655" /></div>
        </div>
        {cls && !cls.isDepreciable && <div className="lg-hint lg-mt-2" >{cls.name} is not depreciated.</div>}
        <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4 lg-items-center">{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Posting…' : 'Create & capitalise'}</button></div>
      </Drawer>
  );
}

function ImpairForm({ asset, onClose, onDone, onError }: any) {
  const carrying = Number(asset.carrying);
  const [mode, setMode] = useState<'amount' | 'recoverable'>('amount');
  const [amount, setAmount] = useState('');
  const [recoverable, setRecoverable] = useState('');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const impairment = mode === 'amount' ? Number(amount || 0) : Math.max(0, carrying - Number(recoverable || carrying));
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  async function save() { setBusy(true); try { await api.astImpair(asset.id, mode === 'amount' ? { amount: Number(amount), reason, date } : { recoverableAmount: Number(recoverable), reason, date }); onDone(); } catch (e: any) { onError(e.message); setBusy(false); } }
  return (
    <Drawer title={<>Impair {asset.name}</>} onClose={onClose}>
        <div className="lg-hint lg-mb-3" >Recognises an impairment loss: Dr Asset Impairment Losses (5900) / Cr Accumulated Depreciation & Impairment (1490). Current carrying amount {money(carrying)}.</div>
        <div className="lg-flex lg-gap-4 lg-mb-3">
          <label className="lg-flex lg-gap-2 lg-fs-md"><input type="radio" checked={mode === 'amount'} onChange={() => setMode('amount')} /> Impairment amount</label>
          <label className="lg-flex lg-gap-2 lg-fs-md"><input type="radio" checked={mode === 'recoverable'} onChange={() => setMode('recoverable')} /> Recoverable amount</label>
        </div>
        {mode === 'amount'
          ? <div><label className="lg-label">Impairment amount</label><input className="lg-input lg-assets-workspace__w180" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></div>
          : <div><label className="lg-label">Recoverable amount</label><input className="lg-input lg-assets-workspace__w180" value={recoverable} onChange={(e) => setRecoverable(e.target.value)} placeholder="0.00" /><div className="lg-hint">Impairment = carrying − recoverable = {money(impairment)}</div></div>}
        <div className="lg-mt-3"><label className="lg-label">Date</label><DateInput type="date" className="lg-input" wrapClassName="lg-date-input--fill lg-assets-workspace__dateinput-wrap-i20" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <label className="lg-label">Reason</label>
        <input className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Flood damage / obsolescence" />
        {/* LEFT DEAD DELIBERATELY: its own label is the reason. With nothing
            entered it reads "Recognise $0.00", and on the recoverable-amount
            branch the line under the box shows the subtraction it is doing
            ("Impairment = carrying − recoverable = …"), so an impairment of
            nothing is visible as well as stated. */}
        <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" title="Enter an impairment of more than nothing before it can be recognised." disabled={busy || !(impairment > 0)} onClick={save}>{busy ? 'Posting…' : `Recognise ${money(impairment)}`}</button></div>
      </Drawer>
  );
}
function AssetCustomFields({ asset, canEdit, onReload }: { asset: any; canEdit: boolean; onReload: () => void }) {
  const [fields, setFields] = useState<any[]>([]);
  const [lookups, setLookups] = useState<Record<string, any[]>>({});
  const [edit, setEdit] = useState(false);
  const [vals, setVals] = useState<Record<string, any>>({});
  /* Swallowed, the whole section disappeared, so an asset whose valuation or
     insurance details live in the council's own fields looked like an asset
     with none of them recorded. */
  const [err, setErr] = useState<string | null>(null);
  const cd = asset.customData || {};
  useEffect(() => {
    api.fields('asset').then(async ({ fields }) => {
      const custom = fields.filter((f) => f.isCustom && f.visible !== false);
      setFields(custom);
      const sets = Array.from(new Set(custom.filter((f) => f.lookupSetCode).map((f) => f.lookupSetCode!)));
      const entries = await Promise.all(sets.map(async (s) => [s, await api.lookup(s)] as const));
      setLookups(Object.fromEntries(entries));
      setErr(null);
    }).catch((e: any) => setErr(e?.message || String(e)));
  }, [asset.id]);
  if (err) return <div className="lg-err" role="alert">This council's own fields on an asset could not be loaded, so anything held in them is not shown. {err}</div>;
  if (!fields.length) return null;
  const display = (f: any) => { const raw = cd[f.code]; if (raw == null || raw === '') return '—'; if (f.dataType === 'boolean') return raw ? 'Yes' : 'No'; if (f.lookupSetCode) return (lookups[f.lookupSetCode] || []).find((o) => o.code === raw)?.label || String(raw); if (f.dataType === 'money') return money(raw); return String(raw); };
  const startEdit = () => { const v: Record<string, any> = {}; fields.forEach((f) => { v[f.code] = cd[f.code] ?? (f.dataType === 'boolean' ? false : ''); }); setVals(v); setEdit(true); };
  const save = async () => { try { await api.astSaveCustomFields(asset.id, vals); setEdit(false); onReload(); } catch (e: any) { setErr(e?.message || String(e)); } };
  return (
    <div className="lg-mt-3 lg-pt-2 lg-assets-workspace__asset-view-box-7">
      <div className="lg-flex lg-justify-between lg-items-center lg-mb-1">
        <div className="lg-fw-700 lg-text-brand lg-fs-md">Additional information</div>
        {canEdit && !edit && <button className="lg-btn--sm" onClick={startEdit}>Edit</button>}
      </div>
      {!edit ? (
        <div className="lg-grid lg-gap-3 lg-assets-workspace__div-i8">{fields.map((f) => <div key={f.code} className="lg-assets-workspace__asset-view-card"><div className="lg-fs-xs lg-text-muted lg-uppercase">{f.formLabel}</div><div className="lg-fw-600">{display(f)}</div></div>)}</div>
      ) : (
        <div className="lg-assets-workspace__asset-custom-fields-box">
          {fields.map((f) => (
            <div key={f.code} className="lg-flex lg-items-center lg-gap-3 lg-mb-2">
              <label className="lg-fs-md lg-assets-workspace__asset-custom-fields-label">{f.formLabel}</label>
              {f.dataType === 'boolean' ? <input type="checkbox" checked={!!vals[f.code]} onChange={(e) => setVals((s) => ({ ...s, [f.code]: e.target.checked }))} />
                : f.lookupSetCode ? <select className="lg-input lg-flex-1" value={vals[f.code] ?? ''} onChange={(e) => setVals((s) => ({ ...s, [f.code]: e.target.value }))}><option value="">Not set</option>{(lookups[f.lookupSetCode] || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select>
                  : <input className="lg-input lg-flex-1" type={['money', 'decimal', 'integer'].includes(f.dataType) ? 'number' : f.dataType === 'date' ? 'date' : 'text'} value={vals[f.code] ?? ''} onChange={(e) => setVals((s) => ({ ...s, [f.code]: e.target.value }))} />}
            </div>
          ))}
          <div className="lg-flex lg-gap-2 lg-mt-2"><button className="lg-btn" onClick={save}>Save</button><button className="lg-btn--ghost" onClick={() => setEdit(false)}>Cancel</button></div>
        </div>
      )}
    </div>
  );
}

// ---- Depreciation run -------------------------------------------------------
function Depreciation({ canEdit }: { canEdit: boolean }) {
  const [asOf, setAsOf] = useState(new Date().toISOString().slice(0, 10));
  const [preview, setPreview] = useState<any>(null);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function doPreview() { setError(null); setResult(null); try { setPreview(await api.astDepreciationRun({ asOf, preview: true })); } catch (e: any) { setError(e.message); } }
  async function run() { setBusy(true); setError(null); try { const r = await api.astDepreciationRun({ asOf }); setResult(r); setPreview(null); } catch (e: any) { setError(e.message); } finally { setBusy(false); } }
  return (
    <Panel title="Depreciation run" blurb="Charge straight-line depreciation up to a date. It's computed per component where components exist, posts one journal split by function, and is idempotent — running again to the same date does nothing.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-4">
        <div><label className="lg-label">Depreciate up to</label><DateInput type="date" className="lg-input" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></div>
        <button className="lg-btn--ghost" onClick={doPreview}>Preview</button>
        {/* LEFT DEAD DELIBERATELY, and it is both of the recognised shapes: the
            button's own label carries the amount it would post, so with nothing
            to depreciate it reads "$0.00"; and `preview` is the read-back — this
            button only exists once the run has been previewed, because a
            depreciation journal must not be posted before somebody has seen what
            it would contain. */}
        {canEdit && preview && <button className="lg-btn" title="The preview found no assets to depreciate up to this date." disabled={busy || !preview.assets} onClick={run}>{busy ? 'Posting…' : `Post depreciation · ${money(preview.totalDepreciation)}`}</button>}
      </div>
      {preview && (
        <>
          <div className="lg-hint lg-mb-2" >{preview.assets} asset(s), total depreciation {money(preview.totalDepreciation)}</div>
          <table className="lg-w-full lg-collapse">
            <thead><tr><th className="lg-th--last">Asset</th><th className="lg-text-right lg-th--last">Depreciation</th></tr></thead>
            <tbody>{(preview.details || []).map((d: any, i: number) => <tr key={i}><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{d.name}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(d.depreciation)}</td></tr>)}
              {!preview.details?.length && <tr><td colSpan={2} className="lg-empty">Nothing to depreciate up to this date.</td></tr>}</tbody>
          </table>
        </>
      )}
      {result && <div className="lg-banner lg-assets-workspace__depreciation-panel" role="status">Posted depreciation {result.journalNumber} — {money(result.totalDepreciation)} across {result.assets} asset(s).</div>}
    </Panel>
  );
}

// ---- Special Schedule 7 -----------------------------------------------------
function SpecialSchedule7({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [drill, setDrill] = useState<any | null>(null);
  /* A statutory return. Swallowed, a failed load drew the schedule with no
     ratios and no classes, which reads as a council with no infrastructure
     rather than as a report that could not be produced. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.astSs7().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); });
  useEffect(() => { load(); }, []);
  const r = d?.ratios;
  const Ratio = ({ label, value, ok, bench }: any) => (
    <div className="lg-flex-1 lg-assets-workspace__special-schedule7-box lg-assets-workspace__div-i9" style={cssVars({ '--lg-assets-workspace-i9-border': cssPx(`1px solid ${value == null ? 'var(--lg-brand-edge)' : ok ? 'var(--lg-green-200-2)' : 'var(--lg-red-150)'}`), '--lg-assets-workspace-i9-background': cssPx(value == null ? 'var(--lg-white)' : ok ? 'var(--lg-grey-50-15)' : 'var(--lg-grey-50-11)') })}>
      <div className="lg-fs-sm lg-text-muted lg-uppercase lg-fw-600 lg-assets-workspace__special-schedule7-text">{label}</div>
      <div className="lg-fw-800 lg-mt-1 lg-assets-workspace__special-schedule7-box-2 lg-assets-workspace__div-i10" style={cssVars({ '--lg-assets-workspace-i10-color': cssPx(value == null ? MUT : ok ? 'var(--lg-green-750)' : 'var(--lg-danger-text)') })}>{value == null ? '—' : `${value}%`}</div>
      <div className="lg-fs-sm lg-text-muted lg-mt-1">benchmark {bench}{value != null && <> · <b className={`${(ok) ? 'lg-assets-workspace__b-i11--v1a' : 'lg-assets-workspace__b-i11--v1b'}`}>{ok ? 'met' : 'not met'}</b></>}</div>
    </div>
  );
  return (
    <Panel title="Special Schedule 7 — Report on Infrastructure Assets" blurb="Buildings & infrastructure by class: carrying amount, current replacement cost, condition, the estimated cost to bring assets to a satisfactory standard (the backlog) and required vs actual maintenance — with the three IP&R infrastructure ratios. Click a class to review and update the condition of its assets.">
      {err && <div className="lg-err" role="alert">Special Schedule 7 could not be produced, so nothing below is this council's position. {err}</div>}
      {r && <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
        <Ratio label="Infrastructure backlog ratio" value={r.infrastructureBacklogRatio} ok={r.infrastructureBacklogRatio <= 2} bench={r.benchmarks.infrastructureBacklogRatio} />
        <Ratio label="Asset maintenance ratio" value={r.assetMaintenanceRatio} ok={r.assetMaintenanceRatio != null && r.assetMaintenanceRatio >= 100} bench={r.benchmarks.assetMaintenanceRatio} />
        <Ratio label="Asset renewals ratio" value={r.assetRenewalsRatio} ok={r.assetRenewalsRatio != null && r.assetRenewalsRatio >= 100} bench={r.benchmarks.assetRenewalsRatio} />
      </div>}
      {d && <div className="lg-gridwrap"><table className="lg-w-full lg-collapse lg-assets-workspace__table-i12">
        <thead><tr><th className="lg-th--last">Asset class</th><th className="lg-text-right lg-th--last">Carrying</th><th className="lg-text-right lg-th--last">Replacement</th><th className="lg-text-right lg-th--last">Backlog</th><th className="lg-text-right lg-th--last">Req. maint.</th><th className="lg-text-right lg-th--last">Actual maint.</th><th className="lg-text-right lg-th--last">Avg cond.</th></tr></thead>
        <tbody>
          {/* Opening a class was `onClick` on the <tr> alone, which no keyboard
              can reach (WCAG 2.1.1). The class name in the first cell is now a
              real button carrying the same action, rather than role="button" on
              the row itself: a row with a button role stops being a row, and
              its cells lose the parent their own roles require. The mouse
              behaviour on the row is unchanged.

              That button was then named "Review the assets in Land" while it
              read "Land (non-infra)", so the name dropped the "(non-infra)" the
              officer can see (WCAG 2.5.3 Label in Name, Level A). The visible
              words lead now and the action follows them. */}
          {d.classes.map((r: any) => (<tr key={r.class} className="lg-pointer" onClick={() => setDrill(r)} title="Click to review the assets in this class"><td className="lg-text-brand lg-fs-base lg-assets-workspace__asset-view-cell"><button type="button" onClick={(e) => { e.stopPropagation(); setDrill(r); }} className="lg-p-0 lg-pointer lg-text-left lg-assets-workspace__special-schedule7-button" aria-label={`${r.class}${r.isInfrastructure ? '' : ' (non-infra)'}, review the assets in this class`}>{r.class}{r.isInfrastructure ? '' : <span className="lg-text-muted lg-fs-xs"> (non-infra)</span>} <span className="lg-text-muted lg-fs-xs">↗</span></button></td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(r.carrying)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(r.replacementCost)}</td><td className={`lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell ${(r.costToSatisfactory > 0) ? 'lg-assets-workspace__td-i13--v1a' : 'lg-assets-workspace__td-i13--v1b'}`}>{r.costToSatisfactory > 0 ? money(r.costToSatisfactory) : '—'}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(r.requiredMaintenance)}</td><td className={`lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell ${(r.actualMaintenance < r.requiredMaintenance) ? 'lg-assets-workspace__td-i14--v1a' : 'lg-assets-workspace__td-i14--v1b'}`}>{money(r.actualMaintenance)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{r.avgCondition ?? '—'}</td></tr>))}
          {!d.classes.length && !err && <tr><td colSpan={7} className="lg-empty">No assets.</td></tr>}
        </tbody>
        <tfoot><tr className="lg-fw-800 lg-assets-workspace__special-schedule7-row"><td className="lg-fs-base lg-assets-workspace__asset-view-cell">Total</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(d.totals.carrying)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(d.totals.replacementCost)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(d.totals.costToSatisfactory)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(d.totals.requiredMaintenance)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(d.totals.actualMaintenance)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell"></td></tr></tfoot>
      </table></div>}
      {drill && <ConditionReview cls={drill} canEdit={canEdit} onClose={() => { setDrill(null); load(); }} />}
    </Panel>
  );
}
function ConditionReview({ cls, canEdit, onClose }: { cls: any; canEdit: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edits, setEdits] = useState<Record<string, { condition: string; replacementCost: string }>>({});
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const load = () => api.astList(undefined, cls.classId, 'active').then((r) => {
    setRows(r);
    const e: any = {}; r.forEach((a: any) => { e[a.id] = { condition: a.condition ? String(a.condition) : '', replacementCost: a.replacementCost != null ? String(a.replacementCost) : '' }; }); setEdits(e);
  }).catch((err) => setError(err.message));
  useEffect(() => { load(); }, [cls.classId]);
  async function save(id: string) {
    setError(null);
    try { await api.astUpdateCondition(id, { condition: edits[id].condition || null, replacementCost: edits[id].replacementCost || null }); setSaved((s) => new Set(s).add(id)); setTimeout(() => setSaved((s) => { const n = new Set(s); n.delete(id); return n; }), 1500); }
    catch (e: any) { setError(e.message); }
  }
  const setE = (id: string, patch: any) => setEdits((s) => ({ ...s, [id]: { ...s[id], ...patch } }));
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  return (
    <Drawer title={<>{cls.class} — condition review</>} onClose={onClose}>
        <div className="lg-hint lg-mb-3" >Update each asset's condition (1 excellent … 5 very poor) and current replacement cost. Cost and carrying come from the register and can't be changed here.</div>
        {error && <div className="lg-err" role="alert">{error}</div>}
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Number</th><th className="lg-th--last">Name</th><th className="lg-text-right lg-th--last">Cost</th><th className="lg-text-right lg-th--last">Carrying</th><th className="lg-th--last">Condition</th><th className="lg-th--last">Replacement cost</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id}>
                <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{a.assetNumber}</td><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{a.name}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(a.cost)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(a.carrying)}</td>
                <td className="lg-fs-base lg-assets-workspace__asset-view-cell">
                  <select className="lg-input lg-assets-workspace__w130" disabled={!canEdit} value={edits[a.id]?.condition || ''} onChange={(e) => setE(a.id, { condition: e.target.value })}>
                    <option value="">Not set</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {CONDITION[n]}</option>)}
                  </select>
                </td>
                <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><input className="lg-input lg-assets-workspace__w130" disabled={!canEdit} value={edits[a.id]?.replacementCost || ''} onChange={(e) => setE(a.id, { replacementCost: e.target.value })} placeholder="0.00" /></td>
                {canEdit && <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><button className="lg-btn--sm" onClick={() => save(a.id)}>{saved.has(a.id) ? '✓ Saved' : 'Save'}</button></td>}
              </tr>
            ))}
            {/* Never assert "no active assets" over a load that failed: the
                banner above already says what went wrong and the two would
                contradict each other. */}
            {!rows.length && !error && <tr><td colSpan={7} className="lg-empty">No active assets in this class.</td></tr>}
          </tbody>
        </table>
        <div className="lg-flex lg-justify-end lg-mt-4"><button className="lg-btn" onClick={onClose}>Done</button></div>
      </Drawer>
  );
}

// ---- Modal helper -----------------------------------------------------------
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

// ---- Renewal forecast -------------------------------------------------------
function RenewalForecast({ go, canEdit }: { go: (t: string) => void; canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  /* This one left "Loading…" on the screen for ever when the load failed, which
     is the least honest empty state in the module: nothing ever arrives and
     nothing ever says why. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.astRenewalForecast(10).then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  const maxCost = d ? Math.max(1, ...d.profile.map((p: any) => Number(p.cost)), Number(d.overdue.cost)) : 1;
  return (
    <Panel title="Renewal forecast" blurb="When each asset falls due for renewal — from its assessed remaining life, or its useful life less age — and the renewal-demand profile over the next ten years. Assets past their life show as renewals overdue now.">
      {err && <div className="lg-err" role="alert">The renewal forecast could not be produced. {err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <div className="lg-flex lg-col lg-gap-5">
          <div className="lg-flex lg-gap-4 lg-wrap">
            <div className={`lg-assets-workspace__renewal-forecast-card lg-assets-workspace__div-i17 ${(d.overdue.cost > 0) ? 'lg-assets-workspace__div-i17--v1a' : 'lg-assets-workspace__div-i17--v1b'}`}><div className="lg-fs-sm lg-text-muted lg-uppercase lg-fw-600 lg-assets-workspace__special-schedule7-text">Renewals overdue now</div><div className={`lg-fw-800 lg-mt-1 lg-assets-workspace__renewal-forecast-box ${(d.overdue.cost > 0) ? 'lg-assets-workspace__div-i18--v1a' : 'lg-assets-workspace__div-i18--v1b'}`}>{money(d.overdue.cost)}</div><div className="lg-fs-sm lg-text-muted">{d.overdue.count} asset{d.overdue.count === 1 ? '' : 's'}</div></div>
            <div className="lg-assets-workspace__renewal-forecast-card-2 lg-assets-workspace__div-i17"><div className="lg-fs-sm lg-text-muted lg-uppercase lg-fw-600 lg-assets-workspace__special-schedule7-text">Next {d.horizon} years</div><div className="lg-fw-800 lg-text-brand lg-mt-1 lg-assets-workspace__renewal-forecast-box">{money(d.totalWithinHorizon)}</div><div className="lg-fs-sm lg-text-muted">renewal demand</div></div>
            <div className="lg-assets-workspace__renewal-forecast-card-2 lg-assets-workspace__div-i17"><div className="lg-fs-sm lg-text-muted lg-uppercase lg-fw-600 lg-assets-workspace__special-schedule7-text">Beyond {d.horizon} years</div><div className="lg-fw-800 lg-text-brand lg-mt-1 lg-assets-workspace__renewal-forecast-box">{money(d.beyond.cost)}</div><div className="lg-fs-sm lg-text-muted">{d.beyond.count} asset{d.beyond.count === 1 ? '' : 's'}</div></div>
          </div>
          <div className="lg-p-5 lg-assets-workspace__renewal-forecast-card-3">
            <div className="lg-flex lg-justify-between lg-mb-3"><div className="lg-fw-700 lg-text-brand">Renewal demand by year</div><button className="lg-btn--ghost" onClick={() => go('works')}>Open works program →</button></div>
            <div className="lg-flex lg-items-end lg-gap-2 lg-assets-workspace__renewal-forecast-box-2">
              {d.overdue.cost > 0 && <Bar label="Overdue" cost={d.overdue.cost} max={maxCost} color="var(--lg-red-550)" />}
              {d.profile.map((p: any) => <Bar key={p.year} label={String(p.year)} cost={p.cost} max={maxCost} color={PURPLE} />)}
            </div>
          </div>
          <div className="lg-gridwrap"><table className="lg-w-full lg-collapse lg-assets-workspace__table-i21">
            <thead><tr><th className="lg-th--last">Asset</th><th className="lg-th--last">Class</th><th className="lg-th--last">Condition</th><th className="lg-th--last">Criticality</th><th className="lg-text-right lg-th--last">Remaining life</th><th className="lg-text-right lg-th--last">Renewal year</th><th className="lg-text-right lg-th--last">Renewal cost</th></tr></thead>
            <tbody>
              {d.assets.map((a: any) => (
                <tr key={a.id}>
                  <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><b className="lg-text-brand">{a.assetNumber}</b> {a.name}</td>
                  <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{a.class}</td>
                  <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{a.condition ? <span className="lg-fw-600 lg-assets-workspace__span-i22" style={cssVars({ '--lg-assets-workspace-i22-color': cssPx(COND_COLOR[a.condition]) })}>{a.condition} · {CONDITION[a.condition]}</span> : '—'}</td>
                  <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{a.criticality ? <span className="lg-fw-600 lg-assets-workspace__span-i23" style={cssVars({ '--lg-assets-workspace-i23-color': cssPx(CRIT_COLOR[a.criticality]) })}>{CRIT[a.criticality]}</span> : '—'}</td>
                  <td className={`lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell ${(a.remainingLife != null && a.remainingLife <= 0) ? 'lg-assets-workspace__td-i24--v1a' : 'lg-assets-workspace__td-i24--v1b'} ${(a.remainingLife != null && a.remainingLife <= 2) ? 'lg-assets-workspace__td-i24--v2a' : 'lg-assets-workspace__td-i24--v2b'}`}>{a.remainingLife == null ? '—' : a.remainingLife <= 0 ? 'overdue' : `${a.remainingLife} yrs`}</td>
                  <td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{a.renewalYear ?? '—'}</td>
                  <td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(a.renewalCost)}</td>
                </tr>
              ))}
              {!d.assets.length && <tr><td colSpan={7} className="lg-empty">No depreciable assets with a useful life set.</td></tr>}
            </tbody>
          </table></div>
        </div>
      )}
      <AssetVisionPanel canEdit={canEdit} />
    </Panel>
  );
}
function Bar({ label, cost, max, color }: { label: string; cost: number; max: number; color: string }) {
  return (
    <div className="lg-flex-1 lg-flex lg-col lg-items-center lg-gap-1">
      <div className="lg-fs-xs lg-text-muted lg-tabular">{cost > 0 ? (cost >= 1000 ? `${Math.round(cost / 1000)}k` : cost) : ''}</div>
      <div className={`lg-w-full lg-assets-workspace__bar-box lg-assets-workspace__div-i25 ${(cost > 0) ? 'lg-assets-workspace__div-i25--v1a' : 'lg-assets-workspace__div-i25--v1b'}`} style={cssVars({ '--lg-assets-workspace-i25-height': cssPx(`${Math.max(2, (cost / max) * 110)}px`), '--lg-assets-workspace-i25-background': cssPx(color) })} />
      <div className="lg-fs-xs lg-text-muted">{label}</div>
    </div>
  );
}

// ---- Works program ----------------------------------------------------------
const WORK_TYPES: [string, string][] = [['renewal', 'Renewal'], ['maintenance', 'Maintenance'], ['upgrade', 'Upgrade'], ['new', 'New'], ['disposal', 'Disposal']];
const WORK_STATUS: [string, string][] = [['proposed', 'Proposed'], ['programmed', 'Programmed'], ['funded', 'Funded'], ['in_progress', 'In progress'], ['complete', 'Complete'], ['deferred', 'Deferred']];
const FUNDING: [string, string][] = [['general_revenue', 'General revenue'], ['grant', 'Grant'], ['loan', 'Loan'], ['reserve', 'Reserve'], ['contributions', 'Contributions (s7.11)'], ['unfunded', 'Unfunded']];
/* The colours that were here are gone: every one of these six words is in
 * statusTone's map now, so the chip picks its own tone and "Complete" is the one
 * green the whole product uses rather than the grey this screen had chosen. */
function WorksProgram({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [edit, setEdit] = useState<any | 'new' | null>(null);
  const [fType, setFType] = useState(''); const [fStatus, setFStatus] = useState('');
  const [key, setKey] = useState(0);
  /* Both swallowed, so a refused or broken read drew an empty program with no
     summary: a council with a funding gap looked like a council with no
     forward works at all. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  useEffect(() => {
    api.astWorks({ workType: fType || undefined, status: fStatus || undefined }).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
    api.astWorksSummary().then(setSummary).catch((e: any) => { setSummary(null); setErr(e?.message || String(e)); });
  }, [key, fType, fStatus]);
  return (
    <Panel title="Forward works program" blurb="The multi-year capital and maintenance program — renewals, upgrades, new works and maintenance — with the year, estimated cost, funding source and status. Unfunded work is the funding gap councils report against their asset plans.">
      {confirmNode}
      {err && <div className="lg-err" role="alert">The works program could not be loaded, so nothing below is the council's program. {err}</div>}
      {summary && <div className="lg-flex lg-gap-4 lg-wrap lg-mb-4">
        <div className="lg-assets-workspace__renewal-forecast-card-2 lg-assets-workspace__div-i26"><div className="lg-fs-sm lg-text-muted lg-uppercase lg-fw-600 lg-assets-workspace__special-schedule7-text">Program total</div><div className="lg-fs-2xl lg-fw-800 lg-text-brand lg-mt-1">{money(summary.total)}</div></div>
        <div className="lg-assets-workspace__works-program-card lg-assets-workspace__div-i26"><div className="lg-fs-sm lg-text-muted lg-uppercase lg-fw-600 lg-assets-workspace__special-schedule7-text">Funded</div><div className="lg-fs-2xl lg-fw-800 lg-mt-1 lg-assets-workspace__works-program-box">{money(summary.funded)}</div></div>
        <div className={`lg-assets-workspace__renewal-forecast-card lg-assets-workspace__div-i26 ${(summary.unfunded > 0) ? 'lg-assets-workspace__div-i28--v1a' : 'lg-assets-workspace__div-i28--v1b'}`}><div className="lg-fs-sm lg-text-muted lg-uppercase lg-fw-600 lg-assets-workspace__special-schedule7-text">Unfunded (gap)</div><div className={`lg-fs-2xl lg-fw-800 lg-mt-1 ${(summary.unfunded > 0) ? 'lg-assets-workspace__div-i29--v1a' : 'lg-assets-workspace__div-i29--v1b'}`}>{money(summary.unfunded)}</div></div>
      </div>}
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by work type" className="lg-input lg-mb-0 lg-assets-workspace__w150" value={fType} onChange={(e) => setFType(e.target.value)}><option value="">All work types</option>{WORK_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select aria-label="Filter by status" className="lg-input lg-mb-0 lg-assets-workspace__w150" value={fStatus} onChange={(e) => setFStatus(e.target.value)}><option value="">All statuses</option>{WORK_STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <div className="lg-flex-1" />
        {canEdit && <button className="lg-btn" onClick={() => setEdit('new')}>+ Add work item</button>}
      </div>
      <div className="lg-gridwrap"><table className="lg-w-full lg-collapse lg-assets-workspace__table-i12">
        <thead><tr><th className="lg-text-right lg-th--last">Year</th><th className="lg-th--last">Work</th><th className="lg-th--last">Type</th><th className="lg-th--last">Asset / class</th><th className="lg-text-right lg-th--last">Est. cost</th><th className="lg-th--last">Funding</th><th className="lg-th--last">Status</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
        <tbody>
          {rows.map((w) => (
            /* Opening a work item was `onClick` on the row alone, so it could
               not be reached from the keyboard (WCAG 2.1.1). The title is now a
               real button with the same action, rather than role="button" on
               the <tr>, which would stop the row being a row and leave its
               cells without the parent their roles require. */
            <tr key={w.id} className={`${(canEdit) ? 'lg-assets-workspace__tr-i31--v1a' : 'lg-assets-workspace__tr-i31--v1b'}`} onClick={() => canEdit && setEdit(w)}>
              <td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{w.plannedYear || '—'}</td>
              <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{canEdit
                ? <button type="button" onClick={(e) => { e.stopPropagation(); setEdit(w); }} aria-label={`Open work item ${w.title}`}
                    className="lg-p-0 lg-pointer lg-text-left lg-assets-workspace__special-schedule7-button">{w.title}</button>
                : w.title}</td>
              <td className="lg-capitalize lg-fs-base lg-assets-workspace__asset-view-cell">{w.workType}</td>
              <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{w.assetName ? `${w.assetNumber} · ${w.assetName}` : (w.class || '—')}</td>
              <td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(w.estimatedCost)}</td>
              <td className="lg-capitalize lg-fs-base lg-assets-workspace__asset-view-cell">{(w.fundingSource || '—').replace(/_/g, ' ')}</td>
              <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><StatusChip status={w.status} label={WORK_STATUS.find(([k]) => k === w.status)?.[1] || w.status} /></td>
              {/* THE NAME IS THE WORDS, NOT THE GLYPH. Measured in a browser, the
                  computed accessible name of this button was exactly U+2715
                  MULTIPLICATION X. A screen reader says "multiplication X" or
                  nothing, and a voice-control user has no name to say, so the
                  control cannot be operated by voice at all. axe's button-name
                  rule passes it because the name is not empty. WCAG 1.1.1
                  Non-text Content (A), 4.1.2 Name, Role, Value (A), 2.5.3 Label
                  in Name (A). Same treatment the back arrow already has: the
                  words go in aria-label, the glyph leaves the tree. */}
              {canEdit && <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><button className="lg-btn--sm" aria-label={`Remove the work item ${w.title}`} onClick={async (e) => {
                e.stopPropagation();
                if (await ask({
                  title: 'Remove this work item?',
                  consequence: `“${w.title}” is taken out of the forward works program, and the program total, the funded figure and the unfunded gap are all recalculated without it. The asset itself is untouched, but the work item cannot be brought back and would have to be entered again.`,
                  confirmLabel: 'Remove the work item',
                  danger: true,
                }) === null) return;
                api.astRemoveWork(w.id).then(() => setKey((k) => k + 1));
              }}><span aria-hidden="true">✕</span></button></td>}
            </tr>
          ))}
          {!rows.length && !err && <tr><td colSpan={canEdit ? 8 : 7} className="lg-empty">No works programmed.</td></tr>}
        </tbody>
      </table></div>
      {edit && <WorkForm work={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setKey((k) => k + 1); }} />}
    </Panel>
  );
}
function WorkForm({ work, onClose: closeNow, onSaved }: { work: any | null; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  /* Cancel used to throw away the whole work item without a word. `work` is the
     row being edited, so only a NEW item is compared against nothing. */
  const guard = useDiscardGuard(closeNow, () => !work && Object.entries(f).some(([k, x]) =>
    k !== 'workType' && k !== 'priority' && x !== null && x !== undefined && x !== ''), 'this work item');
  const onClose = guard.close;
  const [f, setF] = useState<any>(work || { workType: 'renewal', status: 'proposed', priority: 3, plannedYear: new Date().getFullYear() + 1 });
  const [assets, setAssets] = useState<any[]>([]); const [classes, setClasses] = useState<any[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.astList().then(setAssets).catch((e: any) => setErr(`The asset list could not be loaded, so the asset picker below will be empty. ${e?.message || ''}`.trim()));
    api.astClasses().then(setClasses).catch((e: any) => setErr(`The asset classes could not be loaded, so the class picker below will be empty. ${e?.message || ''}`.trim()));
  }, []);
  async function save() { setBusy(true); setErr(null); try { await api.astSaveWork({ ...f, estimatedCost: Number(f.estimatedCost || 0), plannedYear: f.plannedYear ? Number(f.plannedYear) : null, priority: Number(f.priority || 3) }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title={work ? 'Edit work item' : 'Add work item'} onClose={onClose} wide
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {guard.node}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {/* Required fields: the marker, `aria-required` and the Save button now
          agree, and the button names what is still missing instead of going
          dead. The label used to read "Title *" as literal text, which a screen
          reader announces as part of the field's name ("Title star") and which
          the census counted as a third convention for the same thing. See the
          required-field rule in Dialog.tsx. */}
      {form.banner}
      <label className="lg-label" htmlFor={form.id('title')}>Title<RequiredMark /></label>
      <input {...form.require('title', 'Title', f.title)} className="lg-input" value={f.title || ''} onChange={(e) => setF((s: any) => ({ ...s, title: e.target.value }))} placeholder="e.g. Kellerton Bridge deck rehabilitation" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Work type</label><select className="lg-input" value={f.workType} onChange={(e) => setF((s: any) => ({ ...s, workType: e.target.value }))}>{WORK_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="lg-assets-workspace__w120"><label className="lg-label">Year</label><input type="number" className="lg-input" value={f.plannedYear || ''} onChange={(e) => setF((s: any) => ({ ...s, plannedYear: e.target.value }))} /></div>
        <div className="lg-assets-workspace__w140"><label className="lg-label">Est. cost</label><input type="number" className="lg-input" value={f.estimatedCost ?? ''} onChange={(e) => setF((s: any) => ({ ...s, estimatedCost: e.target.value }))} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Asset (optional)</label><select className="lg-input" value={f.assetId || ''} onChange={(e) => setF((s: any) => ({ ...s, assetId: e.target.value }))}><option value="">— none / class-wide —</option>{assets.map((a) => <option key={a.id} value={a.id}>{a.assetNumber} · {a.name}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label">Class (if no asset)</label><select className="lg-input" value={f.classId || ''} onChange={(e) => setF((s: any) => ({ ...s, classId: e.target.value }))}><option value="">Not set</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Funding source</label><select className="lg-input" value={f.fundingSource || ''} onChange={(e) => setF((s: any) => ({ ...s, fundingSource: e.target.value }))}><option value="">Not set</option>{FUNDING.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label">Status</label><select className="lg-input" value={f.status} onChange={(e) => setF((s: any) => ({ ...s, status: e.target.value }))}>{WORK_STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="lg-assets-workspace__w110"><label className="lg-label">Priority</label><select className="lg-input" value={f.priority} onChange={(e) => setF((s: any) => ({ ...s, priority: e.target.value }))}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select></div>
      </div>
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-assets-workspace__work-form-textarea" value={f.notes || ''} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
    </Modal>
  );
}

// ---- Levels of service ------------------------------------------------------
function ServiceLevels({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [classes, setClasses] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | 'new' | null>(null); const [key, setKey] = useState(0);
  /* `.catch(() => setRows([]))` drew "No levels of service defined yet." over a
     failed load, so a council that HAS set service levels was told it has not. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  useEffect(() => {
    api.astServiceLevels().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
    // The class list only fills a picker on the add form; the measures read without it.
    api.astClasses().then(setClasses).catch((e: any) => setErr(`The asset classes could not be loaded, so the class picker on a measure will be empty. ${e?.message || ''}`.trim()));
  }, [key]);
  const byClass = Array.from(new Set(rows.map((r) => r.class)));
  return (
    <Panel title="Levels of service" blurb="The service levels the community expects of each asset class — technical measures and community outcomes — with the target and current performance. Levels of service drive the works program and the funding a council needs.">
      {confirmNode}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-justify-end lg-mb-3">{canEdit && <button className="lg-btn" onClick={() => setEdit('new')}>+ Add measure</button>}</div>
      {byClass.map((cl) => (
        <div key={cl} className="lg-mb-4">
          <div className="lg-fw-700 lg-text-brand lg-mb-2">{cl}</div>
          <table className="lg-w-full lg-collapse">
            <thead><tr><th className="lg-th--last">Measure</th><th className="lg-th--last">Category</th><th className="lg-th--last">Target</th><th className="lg-th--last">Actual</th><th className="lg-th--last">Met</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
            <tbody>
              {rows.filter((r) => r.class === cl).map((r) => (
                /* Row click alone was mouse-only. See the note on the works
                   program table: the action goes on a real button in the first
                   cell rather than a role on the row. */
                <tr key={r.id} className={`${(canEdit) ? 'lg-assets-workspace__tr-i32--v1a' : 'lg-assets-workspace__tr-i32--v1b'}`} onClick={() => canEdit && setEdit(r)}>
                  <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{canEdit
                    ? <button type="button" onClick={(e) => { e.stopPropagation(); setEdit(r); }} aria-label={`Open the measure ${r.measure}`}
                        className="lg-p-0 lg-pointer lg-text-left lg-assets-workspace__special-schedule7-button">{r.measure}</button>
                    : r.measure}</td>
                  <td className="lg-capitalize lg-fs-base lg-assets-workspace__asset-view-cell">{r.category}</td>
                  <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{r.target || '—'}{r.unit ? ` ${r.unit}` : ''}</td>
                  <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{r.actual || '—'}{r.unit ? ` ${r.unit}` : ''}</td>
                  <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{r.isMet == null ? '—' : <span className={`lg-fw-700 ${(r.isMet) ? 'lg-assets-workspace__span-i33--v1a' : 'lg-assets-workspace__span-i33--v1b'}`}>{r.isMet ? '✓ met' : '✗ not met'}</span>}</td>
                  {/* Named in words rather than by the glyph. See the note on the
                      works-programme remove button. */}
                  {canEdit && <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><button className="lg-btn--sm" aria-label={`Remove the measure ${r.measure}`} onClick={async (e) => {
                    e.stopPropagation();
                    if (await ask({
                      title: 'Remove this measure?',
                      consequence: `“${r.measure}” is taken off the levels of service for ${r.class}, along with its target and its recorded performance, so the council no longer reports against it. The measure cannot be restored and would have to be set up again with its target.`,
                      confirmLabel: 'Remove the measure',
                      danger: true,
                    }) === null) return;
                    api.astRemoveServiceLevel(r.id).then(() => setKey((k) => k + 1));
                  }}><span aria-hidden="true">✕</span></button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {!rows.length && !err && <div className="lg-empty">No levels of service defined yet.</div>}
      {edit && <ServiceLevelForm sl={edit === 'new' ? null : edit} classes={classes} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setKey((k) => k + 1); }} />}
    </Panel>
  );
}
function ServiceLevelForm({ sl, classes, onClose, onSaved }: { sl: any | null; classes: any[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>(sl || { category: 'technical' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  async function save() { setBusy(true); setErr(null); try { await api.astSaveServiceLevel(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title={sl ? 'Edit service level' : 'Add level of service'} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('classId')}>Asset class<RequiredMark /></label><select {...form.require('classId', 'Asset class', f.classId)} className="lg-input" value={f.classId || ''} onChange={(e) => setF((s: any) => ({ ...s, classId: e.target.value }))}><option value="">Not set</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div className="lg-assets-workspace__w150"><label className="lg-label">Category</label><select className="lg-input" value={f.category} onChange={(e) => setF((s: any) => ({ ...s, category: e.target.value }))}><option value="technical">Technical</option><option value="community">Community</option></select></div>
      </div>
      <label className="lg-label" htmlFor={form.id('measure')}>Measure<RequiredMark /></label>
      <input className="lg-input" value={f.measure || ''} onChange={(e) => setF((s: any) => ({ ...s, measure: e.target.value }))} placeholder="e.g. Sealed road roughness" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Target</label><input className="lg-input" value={f.target || ''} onChange={(e) => setF((s: any) => ({ ...s, target: e.target.value }))} /></div>
        <div className="lg-flex-1"><label className="lg-label">Actual</label><input className="lg-input" value={f.actual || ''} onChange={(e) => setF((s: any) => ({ ...s, actual: e.target.value }))} /></div>
        <div className="lg-assets-workspace__w90"><label className="lg-label">Unit</label><input className="lg-input" value={f.unit || ''} onChange={(e) => setF((s: any) => ({ ...s, unit: e.target.value }))} /></div>
      </div>
      <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mt-3"><input type="checkbox" checked={f.isMet === true} onChange={(e) => setF((s: any) => ({ ...s, isMet: e.target.checked }))} /> Target currently met</label>
    </Modal>
  );
}

// ---- Asset Management Plans -------------------------------------------------
const AMP_STATUS: any = { draft: MUT, adopted: 'var(--lg-success)', under_review: 'var(--lg-orange-700-4)' };
function AssetPlans({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [classes, setClasses] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | 'new' | null>(null); const [key, setKey] = useState(0);
  /* Swallowed, a failed load said "No asset management plans yet." about a
     council that has adopted them, on a register that is part of its Integrated
     Planning and Reporting suite. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.astPlans().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
    // The class list only fills a picker on the plan form; the register reads without it.
    api.astClasses().then(setClasses).catch((e: any) => setErr(`The asset classes could not be loaded, so the class picker on a plan will be empty. ${e?.message || ''}`.trim()));
  }, [key]);
  return (
    <Panel title="Asset Management Plans" blurb="The register of Asset Management Plans — one per asset class — that set the objectives, levels of service, lifecycle strategy and 10-year financial forecast. Part of the council's Integrated Planning & Reporting suite.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-justify-end lg-mb-3">{canEdit && <button className="lg-btn" onClick={() => setEdit('new')}>+ New plan</button>}</div>
      <div className="lg-grid lg-gap-4 lg-assets-workspace__div-i34">
        {/* Opening a plan was `onClick` on a <div>: mouse-only (WCAG 2.1.1).
            A real button where the card is editable, the plain card where it is
            not, so nothing that does nothing sits in the tab order. */}
        {/* THE NAME CARRIES THE WHOLE CARD, IN PAINTED ORDER. The card was named
            "Open the asset management plan Buildings asset management plan"
            while it read "Buildings asset management plan · adopted · Buildings
            · v2.0 · 10-yr horizon · Maintain civic buildings… · Adopted 3 March
            2026", so the name kept the title and dropped everything else an
            officer can read. Saying a visible phrase then matches nothing
            (WCAG 2.5.3 Label in Name, Level A). The lines go in first, in the
            order they are painted, and "open this plan" follows them, which is extra
            context AFTER the visible text, which 2.5.3 allows. */}
        {rows.map((p) => {
          const Card: any = canEdit ? 'button' : 'div';
          const cardText = [p.name, String(p.status).replace('_', ' '),
            `${p.class || 'All classes'} · ${p.version || 'v1'} · ${p.horizonYears}-yr horizon`,
            p.objectives,
            `${p.adoptedDate ? `Adopted ${fmtDate(p.adoptedDate)}` : 'Not yet adopted'}${p.reviewDate ? ` · review by ${fmtDate(p.reviewDate)}` : ''}`,
            'open this asset management plan'].filter(Boolean).join(', ');
          return (
          <Card key={p.id} {...(canEdit ? { type: 'button', onClick: () => setEdit(p), 'aria-label': cardText } : {})}
            className={`lg-text-left lg-p-4 lg-assets-workspace__asset-plans-card ${canEdit ? 'lg-assets-workspace__plan--edit' : 'lg-assets-workspace__plan--static'}`}>
            <div className="lg-flex lg-justify-between lg-items-baseline">
              <div className="lg-fw-700 lg-text-ink">{p.name}</div>
              <span className="lg-fs-xs lg-fw-700 lg-capitalize lg-assets-workspace__asset-plans-text lg-assets-workspace__span-i35" style={cssVars({ '--lg-assets-workspace-i35-color': cssPx(AMP_STATUS[p.status] || MUT), '--lg-assets-workspace-i35-background': cssPx((AMP_STATUS[p.status] || MUT) + '18') })}>{String(p.status).replace('_', ' ')}</span>
            </div>
            <div className="lg-fs-md lg-text-muted lg-mt-1">{p.class || 'All classes'} · {p.version || 'v1'} · {p.horizonYears}-yr horizon</div>
            {p.objectives && <div className="lg-fs-md lg-mt-2 lg-assets-workspace__register-box">{p.objectives}</div>}
            <div className="lg-fs-sm lg-text-muted lg-mt-2">{p.adoptedDate ? `Adopted ${fmtDate(p.adoptedDate)}` : 'Not yet adopted'}{p.reviewDate ? ` · review by ${fmtDate(p.reviewDate)}` : ''}</div>
          </Card>
          );
        })}
        {!rows.length && !err && <div className="lg-empty">No asset management plans yet.</div>}
      </div>
      {edit && <PlanForm plan={edit === 'new' ? null : edit} classes={classes} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setKey((k) => k + 1); }} />}
    </Panel>
  );
}
function PlanForm({ plan, classes, onClose, onSaved }: { plan: any | null; classes: any[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>(plan || { status: 'draft', horizonYears: 10 });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  async function save() { setBusy(true); setErr(null); try { await api.astSavePlan({ ...f, adoptedDate: f.adoptedDate ? String(f.adoptedDate).slice(0, 10) : null, reviewDate: f.reviewDate ? String(f.reviewDate).slice(0, 10) : null }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title={plan ? 'Edit asset management plan' : 'New asset management plan'} onClose={onClose} wide
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <label className="lg-label" htmlFor={form.id('name')}>Plan name<RequiredMark /></label>
      <input {...form.require('name', 'Plan name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} placeholder="e.g. Roads & Transport Asset Management Plan" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Asset class</label><select className="lg-input" value={f.classId || ''} onChange={(e) => setF((s: any) => ({ ...s, classId: e.target.value }))}><option value="">All classes</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div className="lg-assets-workspace__w110"><label className="lg-label">Version</label><input className="lg-input" value={f.version || ''} onChange={(e) => setF((s: any) => ({ ...s, version: e.target.value }))} placeholder="v1.0" /></div>
        <div className="lg-assets-workspace__w110"><label className="lg-label">Horizon (yrs)</label><input type="number" className="lg-input" value={f.horizonYears || 10} onChange={(e) => setF((s: any) => ({ ...s, horizonYears: e.target.value }))} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-assets-workspace__w150"><label className="lg-label">Status</label><select className="lg-input" value={f.status} onChange={(e) => setF((s: any) => ({ ...s, status: e.target.value }))}><option value="draft">Draft</option><option value="adopted">Adopted</option><option value="under_review">Under review</option></select></div>
        <div className="lg-flex-1"><label className="lg-label">Adopted date</label><DateInput type="date" className="lg-input" value={f.adoptedDate ? String(f.adoptedDate).slice(0, 10) : ''} onChange={(e) => setF((s: any) => ({ ...s, adoptedDate: e.target.value }))} /></div>
        <div className="lg-flex-1"><label className="lg-label">Review by</label><DateInput type="date" className="lg-input" value={f.reviewDate ? String(f.reviewDate).slice(0, 10) : ''} onChange={(e) => setF((s: any) => ({ ...s, reviewDate: e.target.value }))} /></div>
      </div>
      <label className="lg-label">Objectives</label>
      <textarea className="lg-input lg-assets-workspace__plan-form-textarea" value={f.objectives || ''} onChange={(e) => setF((s: any) => ({ ...s, objectives: e.target.value }))} />
      <div className="lg-pt-3 lg-fw-700 lg-text-brand lg-fs-md lg-assets-workspace__plan-form-box">IP&amp;R narrative</div>
      <label className="lg-label">Lifecycle management strategy</label>
      <textarea className="lg-input lg-assets-workspace__plan-form-textarea-2" value={f.lifecycleStrategy || ''} onChange={(e) => setF((s: any) => ({ ...s, lifecycleStrategy: e.target.value }))} placeholder="How assets are operated, maintained, renewed and disposed of across their life." />
      <label className="lg-label">Demand forecast</label>
      <textarea className="lg-input lg-assets-workspace__plan-form-textarea-2" value={f.demandForecast || ''} onChange={(e) => setF((s: any) => ({ ...s, demandForecast: e.target.value }))} placeholder="Growth, usage and service-demand drivers over the horizon." />
      <label className="lg-label">Risk summary</label>
      <textarea className="lg-input lg-assets-workspace__plan-form-textarea-2" value={f.riskSummary || ''} onChange={(e) => setF((s: any) => ({ ...s, riskSummary: e.target.value }))} placeholder="Critical assets and the highest-consequence failure risks." />
      <label className="lg-label">Financial summary</label>
      <textarea className="lg-input lg-assets-workspace__plan-form-textarea-2" value={f.financialSummary || ''} onChange={(e) => setF((s: any) => ({ ...s, financialSummary: e.target.value }))} placeholder="Renewal demand vs forecast funding and the resulting gap." />
      <label className="lg-label">Improvement plan</label>
      <textarea className="lg-input lg-assets-workspace__plan-form-textarea-2" value={f.improvementPlan || ''} onChange={(e) => setF((s: any) => ({ ...s, improvementPlan: e.target.value }))} placeholder="Actions to lift data confidence and asset-management maturity." />
      <label className="lg-label">Key assumptions</label>
      <textarea className="lg-input lg-assets-workspace__plan-form-textarea-2" value={f.keyAssumptions || ''} onChange={(e) => setF((s: any) => ({ ...s, keyAssumptions: e.target.value }))} placeholder="Useful lives, replacement-cost indexation and other key bases." />
      <label className="lg-label">Data confidence</label>
      <select className="lg-input" value={f.dataConfidence || ''} onChange={(e) => setF((s: any) => ({ ...s, dataConfidence: e.target.value }))}>
        <option value="">Not rated</option>
        <option value="A">A — Highly reliable</option>
        <option value="B">B — Reliable</option>
        <option value="C">C — Uncertain</option>
        <option value="D">D — Very uncertain</option>
      </select>
    </Modal>
  );
}

// ---- Predictive deterioration modelling -------------------------------------
function Deterioration({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [models, setModels] = useState<any[]>([]);
  const [editModels, setEditModels] = useState(false);
  /* Both swallowed, and the screen's only other state is "Loading…", so a failed
     load left that on the page for ever with no explanation. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => {
    api.astDeterioration(10).then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); });
    api.astDetModels().then(setModels).catch((e: any) => { setModels([]); setErr(e?.message || String(e)); });
  };
  useEffect(() => { load(); }, []);
  const maxN = d ? Math.max(1, ...d.network.map((n: any) => [1, 2, 3, 4, 5].reduce((t, b) => t + n[b], 0))) : 1;
  return (
    <Panel title="Predictive deterioration modelling" blurb="Projects each asset's condition forward — using its own assessment history where available, otherwise the class model or its useful life — to the year it reaches the intervention condition. The stacked bars show how the network's condition profile shifts over the next ten years.">
      {err && <div className="lg-err" role="alert">The deterioration model could not be produced. {err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <div className="lg-flex lg-col lg-gap-5">
          <div className={`lg-assets-workspace__deterioration-card ${(d.interventionWithinHorizon.count) ? 'lg-assets-workspace__div-i36--v1a' : 'lg-assets-workspace__div-i36--v1b'}`}>
            <div className="lg-fs-sm lg-text-muted lg-uppercase lg-fw-600 lg-assets-workspace__special-schedule7-text">Reach intervention within 10 yrs</div>
            <div className={`lg-fw-800 lg-mt-1 lg-assets-workspace__renewal-forecast-box ${(d.interventionWithinHorizon.count) ? 'lg-assets-workspace__div-i37--v1a' : 'lg-assets-workspace__div-i37--v1b'}`}>{d.interventionWithinHorizon.count} assets · {money(d.interventionWithinHorizon.cost)}</div>
          </div>
          <div className="lg-p-5 lg-assets-workspace__renewal-forecast-card-3">
            <div className="lg-fw-700 lg-text-brand lg-mb-3">Projected network condition profile</div>
            <div className="lg-flex lg-items-end lg-gap-2 lg-assets-workspace__deterioration-box">
              {d.network.map((n: any) => {
                const total = [1, 2, 3, 4, 5].reduce((t, b) => t + n[b], 0);
                return (
                  <div key={n.year} className="lg-flex-1 lg-flex lg-col lg-items-center lg-gap-1">
                    <div className="lg-w-full lg-flex lg-col lg-justify-end lg-assets-workspace__deterioration-scroll lg-assets-workspace__div-i38" style={cssVars({ '--lg-assets-workspace-i38-height': cssPx(`${(total / maxN) * 130}px`) })}>
                      {[1, 2, 3, 4, 5].map((b) => n[b] > 0 && <div key={b} title={`${CONDITION[b]}: ${n[b]}`} className="lg-assets-workspace__div-i39" style={cssVars({ '--lg-assets-workspace-i39-height': cssPx(`${(n[b] / Math.max(1, total)) * 100}%`), '--lg-assets-workspace-i39-background': cssPx(COND_COLOR[b]) })} />)}
                    </div>
                    <div className="lg-fs-xs lg-text-muted">{n.year}</div>
                  </div>
                );
              })}
            </div>
            <div className="lg-flex lg-gap-4 lg-mt-3 lg-wrap">{[1, 2, 3, 4, 5].map((b) => <span key={b} className="lg-fs-sm lg-text-muted lg-flex lg-items-center lg-gap-1"><span className="lg-inline-block lg-assets-workspace__deterioration-text lg-assets-workspace__span-i40" style={cssVars({ '--lg-assets-workspace-i40-background': cssPx(COND_COLOR[b]) })} /> {b} · {CONDITION[b]}</span>)}</div>
          </div>
          <div className="lg-gridwrap"><table className="lg-w-full lg-collapse lg-assets-workspace__table-i21">
            <thead><tr><th className="lg-th--last">Asset</th><th className="lg-th--last">Class</th><th className="lg-th--last">Current cond.</th><th className="lg-text-right lg-th--last">Rate /yr</th><th className="lg-th--last">Basis</th><th className="lg-text-right lg-th--last">Intervention yr</th><th className="lg-text-right lg-th--last">Est. renewal</th></tr></thead>
            <tbody>
              {d.assets.map((a: any) => (
                <tr key={a.id}>
                  <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><b className="lg-text-brand">{a.assetNumber}</b> {a.name}</td>
                  <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{a.class}</td>
                  <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><span className="lg-fw-600 lg-assets-workspace__span-i42" style={cssVars({ '--lg-assets-workspace-i42-color': cssPx(COND_COLOR[a.currentCondition]) })}>{a.currentCondition} · {CONDITION[a.currentCondition]}</span></td>
                  <td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{a.annualRate}</td>
                  <td className="lg-text-muted lg-fs-sm lg-capitalize lg-fs-base lg-assets-workspace__asset-view-cell">{a.rateSource}</td>
                  <td className={`lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell ${(a.interventionYear && a.interventionYear <= d.thisYear + 3) ? 'lg-assets-workspace__td-i43--v1a' : 'lg-assets-workspace__td-i43--v1b'} ${(a.interventionYear && a.interventionYear <= d.thisYear) ? 'lg-assets-workspace__td-i43--v2a' : 'lg-assets-workspace__td-i43--v2b'}`}>{a.interventionYear ?? '—'}</td>
                  <td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(a.renewalCost)}</td>
                </tr>
              ))}
              {!d.assets.length && <tr><td colSpan={7} className="lg-empty">No assets with a condition rating to model.</td></tr>}
            </tbody>
          </table></div>
          <div>
            <div className="lg-flex lg-justify-between lg-items-center"><div className="lg-fw-700 lg-text-brand">Deterioration models by class</div>{canEdit && <button className="lg-btn--ghost" onClick={() => setEditModels((v) => !v)}>{editModels ? 'Done' : 'Configure'}</button>}</div>
            <table className="lg-w-full lg-collapse lg-mt-2">
              <thead><tr><th className="lg-th--last">Class</th><th className="lg-th--last">Intervention condition</th><th className="lg-th--last">Annual rate (blank = derived)</th></tr></thead>
              <tbody>{models.map((m) => <ModelRow key={m.classId} m={m} editable={editModels && canEdit} onSaved={load} />)}
                {!models.length && <tr><td colSpan={3} className="lg-empty">No depreciable asset classes to model.</td></tr>}</tbody>
            </table>
          </div>
        </div>
      )}
    </Panel>
  );
}
function ModelRow({ m, editable, onSaved }: { m: any; editable: boolean; onSaved: () => void }) {
  const [ic, setIc] = useState(String(m.interventionCondition));
  const [rate, setRate] = useState(m.annualRate != null ? String(m.annualRate) : '');
  /* Uncaught: a refused save left the typed intervention condition and rate on
     screen, unchanged and unsaved, with nothing said. These feed the
     deterioration model behind the renewal programme, so a figure that looks
     kept and is not is exactly the wrong thing to be quiet about. */
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { await api.astSaveDetModel({ classId: m.classId, interventionCondition: Number(ic), annualRate: rate === '' ? null : Number(rate) }); setErr(null); onSaved(); }
    catch (e: any) { setErr(`${m.class} was not saved. ${e?.message || String(e)}`.trim()); }
  }
  if (!editable) return <tr><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{m.class}</td><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{m.interventionCondition} · {CONDITION[m.interventionCondition]}</td><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{m.annualRate != null ? `${m.annualRate}/yr` : 'derived'}</td></tr>;
  return (
    <tr><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{m.class}</td>
      <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><select className="lg-input lg-assets-workspace__w130" value={ic} onChange={(e) => setIc(e.target.value)}>{[2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {CONDITION[n]}</option>)}</select></td>
      <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><input className="lg-input lg-assets-workspace__w90" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="derived" /> <button className="lg-btn--sm" onClick={save}>Save</button>
        {err && <div className="lg-err lg-mt-2 lg-mb-0" role="alert">{err}</div>}</td>
    </tr>
  );
}

// ---- Work orders ------------------------------------------------------------
const WO_TYPES: [string, string][] = [['planned', 'Planned'], ['reactive', 'Reactive'], ['inspection', 'Inspection'], ['breakdown', 'Breakdown']];
const WO_STATUS: [string, string][] = [['raised', 'Raised'], ['assigned', 'Assigned'], ['in_progress', 'In progress'], ['complete', 'Complete'], ['cancelled', 'Cancelled']];
/* Same here. "Cancelled" was this screen's own red; the product's neutral token
 * is what "Cancelled" already means in Venue and Concierge, and a cancelled work
 * order is not a failure. */
function WorkOrders({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [summary, setSummary] = useState<any>(null);
  const [edit, setEdit] = useState<any | 'new' | null>(null);
  const [fStatus, setFStatus] = useState(''); const [key, setKey] = useState(0);
  /* Both swallowed, so a maintenance backlog that could not be read looked
     exactly like a council with no open work orders. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  useEffect(() => {
    api.astWorkOrders({ status: fStatus || undefined }).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
    api.astWorkOrderSummary().then(setSummary).catch((e: any) => { setSummary(null); setErr(e?.message || String(e)); });
  }, [key, fStatus]);
  const Tile = ({ label, value, tone }: any) => <div className="lg-assets-workspace__work-orders-card lg-assets-workspace__div-i44"><div className="lg-fs-sm lg-text-muted lg-uppercase lg-fw-600 lg-assets-workspace__special-schedule7-text">{label}</div><div className="lg-fs-2xl lg-fw-800 lg-mt-1 lg-assets-workspace__div-i45" style={cssVars({ '--lg-assets-workspace-i45-color': cssPx(tone || PURPLE) })}>{value}</div></div>;
  return (
    <Panel title="Work orders" blurb="Planned and reactive maintenance work orders against assets — raised, assigned, worked and completed, with estimated and actual cost. The maintenance record behind each asset's condition.">
      {confirmNode}
      {err && <div className="lg-err" role="alert">The work orders could not be loaded, so nothing below is the council's maintenance position. {err}</div>}
      {summary && <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
        <Tile label="Open" value={summary.open} />
        <Tile label="Overdue" value={summary.overdue} tone={summary.overdue ? 'var(--lg-danger-text)' : PURPLE} />
        <Tile label="In progress" value={summary.inProgress} tone="var(--lg-info)" />
        <Tile label="Completed (mth)" value={summary.completedThisMonth} tone="var(--lg-green-750)" />
        <Tile label="Open committed" value={money(summary.openCommitted)} />
      </div>}
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by work order status" className="lg-input lg-mb-0 lg-assets-workspace__w160" value={fStatus} onChange={(e) => setFStatus(e.target.value)}><option value="">All statuses</option>{WO_STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <div className="lg-flex-1" />
        {canEdit && <button className="lg-btn" onClick={() => setEdit('new')}>+ Raise work order</button>}
      </div>
      <div className="lg-gridwrap"><table className="lg-w-full lg-collapse lg-assets-workspace__table-i46">
        <thead><tr><th className="lg-th--last">No</th><th className="lg-th--last">Description</th><th className="lg-th--last">Asset</th><th className="lg-th--last">Type</th><th className="lg-th--last">Priority</th><th className="lg-th--last">Due</th><th className="lg-text-right lg-th--last">Est / actual</th><th className="lg-th--last">Status</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
        <tbody>
          {rows.map((w) => (
            /* Row click alone was mouse-only. See the note on the works program
               table: the action goes on a real button in the first cell rather
               than a role on the row. */
            <tr key={w.id} className={`${(canEdit) ? 'lg-assets-workspace__tr-i47--v1a' : 'lg-assets-workspace__tr-i47--v1b'}`} onClick={() => canEdit && setEdit(w)}>
              <td className="lg-text-brand lg-fw-600 lg-fs-base lg-assets-workspace__asset-view-cell">{canEdit
                ? <button type="button" onClick={(e) => { e.stopPropagation(); setEdit(w); }} aria-label={`Open work order ${w.woNumber}`}
                    className="lg-p-0 lg-pointer lg-text-left lg-assets-workspace__special-schedule7-button">{w.woNumber}</button>
                : w.woNumber}</td>
              <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{w.description}</td>
              <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{w.assetName ? `${w.assetNumber} · ${w.assetName}` : '—'}</td>
              <td className="lg-capitalize lg-fs-base lg-assets-workspace__asset-view-cell">{w.woType}</td>
              <td className="lg-fs-base lg-assets-workspace__asset-view-cell">{w.priority}</td>
              <td className={`lg-fs-base lg-assets-workspace__asset-view-cell ${(w.overdue) ? 'lg-assets-workspace__td-i48--v1a' : 'lg-assets-workspace__td-i48--v1b'}`}>{fmtDate(w.dueDate)}{w.overdue ? ' (overdue)' : ''}</td>
              <td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(w.estimatedCost)} / {money(w.actualCost)}</td>
              <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><StatusChip status={w.status} label={WO_STATUS.find(([k]) => k === w.status)?.[1] || w.status} /></td>
              {/* Named in words rather than by the glyph. See the note on the
                  works-programme remove button. */}
              {canEdit && <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><button className="lg-btn--sm" aria-label={`Remove work order ${w.woNumber}`} onClick={async (e) => {
                e.stopPropagation();
                if (await ask({
                  title: 'Remove this work order?',
                  consequence: `Work order ${w.woNumber} is taken off the register with everything recorded on it, including its estimated and actual cost, so it no longer counts towards the open, overdue or committed figures and no longer forms part of the maintenance history of the asset. It cannot be brought back.`,
                  confirmLabel: 'Remove the work order',
                  danger: true,
                }) === null) return;
                api.astRemoveWorkOrder(w.id).then(() => setKey((k) => k + 1));
              }}><span aria-hidden="true">✕</span></button></td>}
            </tr>
          ))}
          {!rows.length && !err && <tr><td colSpan={canEdit ? 9 : 8} className="lg-empty">No work orders.</td></tr>}
        </tbody>
      </table></div>
      {edit && <WorkOrderForm wo={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setKey((k) => k + 1); }} />}
    </Panel>
  );
}
function WorkOrderForm({ wo, onClose: closeNow, onSaved }: { wo: any | null; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const guard = useDiscardGuard(closeNow, () => !wo && Object.entries(f).some(([k, x]) =>
    k !== 'woType' && k !== 'priority' && x !== null && x !== undefined && x !== ''), 'this work order');
  const onClose = guard.close;
  const [f, setF] = useState<any>(wo || { woType: 'reactive', status: 'raised', priority: 3 });
  const [assets, setAssets] = useState<any[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.astList().then(setAssets).catch((e: any) => setErr(`The asset list could not be loaded, so the asset picker below will be empty. ${e?.message || ''}`.trim())); }, []);
  async function save() { setBusy(true); setErr(null); try { await api.astSaveWorkOrder({ ...f, estimatedCost: Number(f.estimatedCost || 0), actualCost: Number(f.actualCost || 0), priority: Number(f.priority || 3) }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title={wo ? `Work order ${wo.woNumber}` : 'Raise work order'} onClose={onClose} wide
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {guard.node}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <label className="lg-label" htmlFor={form.id('description')}>Description<RequiredMark /></label>
      <input {...form.require('description', 'Description', f.description)} className="lg-input" value={f.description || ''} onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Asset</label><select className="lg-input" value={f.assetId || ''} onChange={(e) => setF((s: any) => ({ ...s, assetId: e.target.value }))}><option value="">Not set</option>{assets.map((a) => <option key={a.id} value={a.id}>{a.assetNumber} · {a.name}</option>)}</select></div>
        <div className="lg-assets-workspace__w140"><label className="lg-label">Type</label><select className="lg-input" value={f.woType} onChange={(e) => setF((s: any) => ({ ...s, woType: e.target.value }))}>{WO_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="lg-assets-workspace__w100"><label className="lg-label">Priority</label><select className="lg-input" value={f.priority} onChange={(e) => setF((s: any) => ({ ...s, priority: e.target.value }))}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Status</label><select className="lg-input" value={f.status} onChange={(e) => setF((s: any) => ({ ...s, status: e.target.value }))}>{WO_STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="lg-assets-workspace__w150"><label className="lg-label">Due date</label><DateInput type="date" className="lg-input" value={f.dueDate ? String(f.dueDate).slice(0, 10) : ''} onChange={(e) => setF((s: any) => ({ ...s, dueDate: e.target.value }))} /></div>
        <div className="lg-flex-1"><label className="lg-label">Assigned to</label><input className="lg-input" value={f.assignedTo || ''} onChange={(e) => setF((s: any) => ({ ...s, assignedTo: e.target.value }))} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Estimated cost</label><input type="number" className="lg-input" value={f.estimatedCost ?? ''} onChange={(e) => setF((s: any) => ({ ...s, estimatedCost: e.target.value }))} /></div>
        <div className="lg-flex-1"><label className="lg-label">Actual cost</label><input type="number" className="lg-input" value={f.actualCost ?? ''} onChange={(e) => setF((s: any) => ({ ...s, actualCost: e.target.value }))} /></div>
      </div>
      {f.status === 'complete' && f.assetId && <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Condition the asset was left in (1 excellent to 5 very poor)</label><select className="lg-input" value={f.conditionAfter ?? ''} onChange={(e) => setF((s: any) => ({ ...s, conditionAfter: e.target.value }))}><option value="">Not assessed</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label">Remaining life (years), if assessed</label><input type="number" className="lg-input" value={f.remainingLifeYears ?? ''} onChange={(e) => setF((s: any) => ({ ...s, remainingLifeYears: e.target.value }))} /></div>
      </div>}
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-assets-workspace__work-form-textarea" value={f.notes || ''} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
    </Modal>
  );
}

// ---- Work in progress -------------------------------------------------------
function WorkInProgress({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [create, setCreate] = useState(false);
  const [cost, setCost] = useState<any | null>(null);
  const [cap, setCap] = useState<any | null>(null);
  const [key, setKey] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  /* `.catch(() => setRows([]))` said "No assets under construction." about a
     council mid-build whose WIP register simply could not be read. */
  useEffect(() => { api.astWip().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }); }, [key]);
  return (
    <Panel title="Work in progress" blurb="Assets under construction. Costs accumulate in the Work in Progress ledger account (1450) as they are incurred; when the asset is commissioned it is capitalised — reclassified to Property, Plant & Equipment — and depreciation begins.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-justify-end lg-mb-3">{canEdit && <button className="lg-btn" onClick={() => setCreate(true)}>+ New WIP asset</button>}</div>
      <table className="lg-w-full lg-collapse">
        <thead><tr><th className="lg-th--last">Number</th><th className="lg-th--last">Name</th><th className="lg-th--last">Class</th><th className="lg-th--last">Location</th><th className="lg-text-right lg-th--last">Accumulated cost</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id}><td className="lg-text-brand lg-fs-base lg-assets-workspace__asset-view-cell">{a.assetNumber}</td><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{a.name}</td><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{a.class}</td><td className="lg-fs-base lg-assets-workspace__asset-view-cell">{a.location || '—'}</td><td className="lg-fs-base lg-text-right lg-tabular lg-assets-workspace__asset-view-cell">{money(a.cost)}</td>
              {canEdit && <td className="lg-fs-base lg-assets-workspace__asset-view-cell"><button className="lg-btn--sm" onClick={() => setCost(a)}>+ Cost</button> <button className="lg-btn--sm" onClick={() => setCap(a)} disabled={!(Number(a.cost) > 0)}>Capitalise</button></td>}
            </tr>
          ))}
          {!rows.length && !err && <tr><td colSpan={canEdit ? 6 : 5} className="lg-empty">No assets under construction.</td></tr>}
        </tbody>
      </table>
      {create && <WipCreateForm onClose={() => setCreate(false)} onSaved={() => { setCreate(false); setKey((k) => k + 1); }} />}
      {cost && <WipCostForm wip={cost} onClose={() => setCost(null)} onSaved={() => { setCost(null); setKey((k) => k + 1); }} />}
      {cap && <CapitaliseForm wip={cap} onClose={() => setCap(null)} onSaved={() => { setCap(null); setKey((k) => k + 1); }} />}
    </Panel>
  );
}
function WipCreateForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({}); const [classes, setClasses] = useState<any[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.astClasses().then(setClasses).catch((e: any) => setErr(`The asset classes could not be loaded, so the class picker below will be empty. ${e?.message || ''}`.trim())); }, []);
  async function save() { setBusy(true); setErr(null); try { await api.astCreateWip(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title="New work-in-progress asset" onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Creating…' : 'Create'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} placeholder="e.g. New library extension" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Asset class</label><select className="lg-input" value={f.classId || ''} onChange={(e) => setF((s: any) => ({ ...s, classId: e.target.value }))}><option value="">Not set</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label">Location</label><input className="lg-input" value={f.location || ''} onChange={(e) => setF((s: any) => ({ ...s, location: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-sm lg-text-muted lg-mt-2">The WIP asset starts at $0 — add costs as they are incurred, then capitalise when it's commissioned.</div>
    </Modal>
  );
}
function WipCostForm({ wip, onClose, onSaved }: { wip: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ date: new Date().toISOString().slice(0, 10) });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  async function save() { setBusy(true); setErr(null); try { await api.astAddWipCost(wip.id, { ...f, amount: Number(f.amount) }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title={`Add cost — ${wip.name}`} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Posting…' : 'Add cost'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-2">Posts to the general ledger: Dr Work in Progress (1450) / Cr Cash at Bank.</div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-assets-workspace__w150"><label className="lg-label" htmlFor={form.id('amount')}>Amount<RequiredMark /></label><input {...form.require('amount', 'Amount', Number(f.amount) > 0 ? f.amount : '')} type="number" className="lg-input" value={f.amount ?? ''} onChange={(e) => setF((s: any) => ({ ...s, amount: e.target.value }))} /></div>
        <div className="lg-assets-workspace__w150"><label className="lg-label">Date</label><DateInput type="date" className="lg-input" value={f.date} onChange={(e) => setF((s: any) => ({ ...s, date: e.target.value }))} /></div>
      </div>
      <label className="lg-label">Description</label>
      <input className="lg-input" value={f.description || ''} onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} placeholder="e.g. Progress claim 2" />
    </Modal>
  );
}
function CapitaliseForm({ wip, onClose, onSaved }: { wip: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ date: new Date().toISOString().slice(0, 10), condition: 1 });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  async function save() {
    setBusy(true); setErr(null);
    try {
      const r: any = await api.astCapitalise(wip.id, { ...f, usefulLifeYears: f.usefulLifeYears ? Number(f.usefulLifeYears) : null });
      // A reviewed month-end step (WP04.11): proposed, not yet posted.
      if (r?.held) { setHeld(`Your council reviews capitalisation before it posts. This is proposed at ${money(r.proposed)} and waiting for approval under ${r.held.reference}. Nothing has posted yet, and adding cost before it is approved means proposing it again.`); return; }
      onSaved();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title={`Capitalise ${wip.name}`} onClose={held ? onSaved : onClose}
      footer={held ? <button className="lg-btn" onClick={onSaved}>Close</button> : <><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Capitalising…' : `Capitalise ${money(wip.cost)}`}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {held && <div className="lg-banner lg-mb-3" role="status">{held}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-3">Reclassifies {money(wip.cost)} from Work in Progress (1450) to Property, Plant & Equipment and starts depreciation from the commissioning date.</div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-assets-workspace__w150"><label className="lg-label">Commissioned</label><DateInput type="date" className="lg-input" value={f.date} onChange={(e) => setF((s: any) => ({ ...s, date: e.target.value }))} /></div>
        <div className="lg-assets-workspace__w130"><label className="lg-label">Useful life (yrs)</label><input type="number" className="lg-input" value={f.usefulLifeYears || ''} onChange={(e) => setF((s: any) => ({ ...s, usefulLifeYears: e.target.value }))} placeholder="class default" /></div>
        <div className="lg-assets-workspace__w140"><label className="lg-label">Condition</label><select className="lg-input" value={f.condition} onChange={(e) => setF((s: any) => ({ ...s, condition: e.target.value }))}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {CONDITION[n]}</option>)}</select></div>
      </div>
    </Modal>
  );
}

// ---- Asset classes ----------------------------------------------------------
function Classes({ canEdit, onGoRegister }: { canEdit: boolean; onGoRegister: () => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.astClasses().then((r) => { setRows(r); setError(null); }).catch((e) => { setRows([]); setError(e.message); });
  useEffect(() => { load(); }, []);
  async function save() { try { await api.astSaveClass(edit); setEdit(null); load(); } catch (e: any) { setError(e.message); } }
  return (
    <Panel title="Asset classes" blurb="The asset groupings (NSW Special Schedule categories). Each maps to a PP&E account, an accumulated-depreciation account, a depreciation-expense account and a reporting function, with a default useful life.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      <DataGrid gridId="assets-classes" rows={rows}
        columns={[
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'costCentreName', label: 'Function', render: (r: any) => r.costCentreName || '—' },
          { key: 'defaultUsefulLife', label: 'Default life', align: 'right' as const, render: (r: any) => r.defaultUsefulLife ? `${r.defaultUsefulLife} yrs` : '—' },
          { key: 'isDepreciable', label: 'Depreciated?', value: (r: any) => r.isDepreciable ? 'Yes' : 'No', render: (r: any) => r.isDepreciable ? 'Yes' : 'No' },
        ]}
        onCreate={canEdit ? () => setEdit({ isDepreciable: true, isActive: true, sortOrder: 100 }) : undefined} createLabel="New class"
        actions={canEdit ? [{ label: 'Edit', onClick: (r: any) => setEdit(r) }] : undefined}
        onRowClick={canEdit ? (r: any) => setEdit(r) : undefined} error={error} empty={emptyState('No asset classes yet.', <>A class groups assets that depreciate the same way and report together, such as Roads or Buildings. Every asset belongs to one, so add these before <EmptyStateLink onGo={onGoRegister} label="Open the Asset Register">the assets</EmptyStateLink>.</>)} />
      {edit && <ClassEditDialog value={edit} onChange={setEdit} onClose={() => setEdit(null)} onSave={save} />}
      <RevaluationSheetPanel classes={rows} canEdit={canEdit} />
    </Panel>
  );
}

/* Lifted out of `Classes` so it can hold `useDialog`: the hook has to mount and
 * unmount with the dialog, and a hook called from the screen would have run for
 * the whole life of the register. As a plain overlay this announced nothing,
 * left focus on the row behind it, let Tab walk into the covered register and
 * ignored Escape. */
function ClassEditDialog({ value, onChange, onClose, onSave }: { value: any; onChange: (v: any) => void; onClose: () => void; onSave: () => void }) {
  const form = useDialogForm();
  const dialog = useDialog(onClose);
  const titleId = useId();
  return (
    <Drawer title={value.id ? 'Edit class' : 'New class'} onClose={onClose}>
        <div className="lg-flex lg-gap-3">
          <div><label className="lg-label">Code</label><input className="lg-input lg-assets-workspace__w120" value={value.code || ''} onChange={(e) => onChange({ ...value, code: e.target.value.toUpperCase() })} /></div>
          <div className="lg-flex-1"><label className="lg-label">Name</label><input className="lg-input" value={value.name || ''} onChange={(e) => onChange({ ...value, name: e.target.value })} /></div>
        </div>
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div><label className="lg-label">Default life (yrs)</label><input className="lg-input lg-assets-workspace__w110" value={value.defaultUsefulLife || ''} onChange={(e) => onChange({ ...value, defaultUsefulLife: Number(e.target.value) || null })} /></div>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-5"><input type="checkbox" checked={value.isDepreciable !== false} onChange={(e) => onChange({ ...value, isDepreciable: e.target.checked })} /> Depreciated</label>
        </div>
        <div className="lg-flex lg-justify-end lg-items-center lg-gap-3 lg-mt-4">{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(onSave)} className="lg-btn">Save</button></div>
      </Drawer>
  );
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as AssetsDashboard };

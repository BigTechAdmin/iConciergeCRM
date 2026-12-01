import { useEffect, useRef, useState } from 'react';
import { ExportMenu, wholeServerGrid } from './ExportMenu';
import { api, GridResponse } from './api';
import { useFlash } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { EditProperty } from './EditProperty';
import { DeletePropertyConfirm } from './DeletePropertyConfirm';
import { Subdivide } from './Subdivide';
import { Consolidate } from './Consolidate';
import { PropertyDrawer } from './PropertyDrawer';
import { FieldDesigner } from './FieldDesigner';
import { ImportTitles } from './ImportTitles';
import { ColumnManager } from './ColumnManager';
import { ImportExportWizard } from './ImportExportWizard';
import { PropertyBulkDrawer } from './PropertyBulk';
import { AssessmentDrawers } from './AssessmentDrawers';
import { CustomerDrawers } from './CustomerDrawers';
import { DangerousDogPanel, PropertySRPanel, PropertyWastePanel } from './PropertyActionModals';
import { rowActionPermission } from './permissions';
import { RegisterHead, RegisterScroll, HeadCol } from './GridChrome';
import { RowCog } from './RowCog';
import './styles/screens/batch1.css';

type Modal =
  | { kind: 'edit'; id: string | null }
  | { kind: 'subdivide'; id: string }
  | { kind: 'consolidate'; ids: string[] }
  | { kind: 'detail'; id: string; action: string }
  | { kind: 'fields' } | { kind: 'import' } | { kind: 'columns' } | { kind: 'importexport' }
  | { kind: 'bulk'; ids: string[] }
  | { kind: 'confirmdelete'; id: string; address: string }
  | { kind: 'dog'; id: string; address: string; startNew?: boolean }
  | { kind: 'srs'; id: string; address: string }
  | { kind: 'waste'; id: string; address: string }
  | null;

const DETAIL_ACTIONS = ['view', 'edit', 'parcels', 'attributes', 'improvements', 'ownership', 'attach', 'audit'];

type MenuAction = { kind: string; nonce: number; id?: string };

export function PropertyScreen({ action, can }: { action?: MenuAction | null; can?: (p: string) => boolean }) {
  const [data, setData] = useState<GridResponse | null>(null);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [rateView, setRateView] = useState<string | null>(null);
  const [customerView, setCustomerView] = useState<{ id: string; tab?: string } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [modal, setModal] = useState<Modal>(null);
  /* A refused retire, cancel or restore used to be written into the GREEN
     banner, so the property stayed exactly as it was while the screen said it
     had changed. Failure has its own region, and the shared hook draws both:
     the confirmation on the one product-wide timer, the refusal on none at all.
     A refusal used to be cleared after 9 seconds here and 6 seconds three lines
     further down, which is timing out the only account of what went wrong. */
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [showRetired, setShowRetired] = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    clearTimeout(debounce.current);
    const effFilters = showRetired ? { ...filters, status: '__retired__' } : filters;
    debounce.current = setTimeout(() => {
      api.grid('ALL_PROPERTIES', effFilters, page).then((d) => { setData(d); setError(null); }).catch((e) => setError(String(e.message || e)));
    }, 250);
    return () => clearTimeout(debounce.current);
  }, [filters, page, reloadKey, showRetired]);

  // Respond to a left-hand-menu action (Import titles / Configure fields / Export).
  useEffect(() => {
    if (!action) return;
    if (action.kind === 'import') setModal({ kind: 'import' });
    else if (action.kind === 'fields') setModal({ kind: 'fields' });
    else if (action.kind === 'columns') setModal({ kind: 'columns' });
    else if (action.kind === 'export') setModal({ kind: 'importexport' });
    else if (action.kind === 'open' && action.id) setModal({ kind: 'detail', id: action.id, action: 'view' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action?.nonce]);

  const reload = () => setReloadKey((k) => k + 1);
  const cols = data?.columns ?? [];
  // The detail sections (parcels, attributes, improvements, documents, ownership,
  // audit) are all reachable as tabs inside View and Edit, so they no longer
  // clutter the cog. Editing the address is part of Edit, so it's gone too.
  const HIDDEN_FROM_COG = new Set(['parcels', 'attributes', 'improvements', 'attach', 'ownership', 'audit']);
  // Lifecycle actions (no icons — the cog is kept plain text).
  const lifecycle = showRetired
    ? [{ code: 'restore', label: 'Restore property' }, { code: 'delete', label: 'Delete permanently' }]
    : [{ code: 'retire', label: 'Retire property' }, { code: 'cancel', label: 'Cancel property' }, { code: 'delete', label: 'Delete permanently' }];
  // place lifecycle actions after the real actions but before the coming-soon
  // cross-module links, so they're easy to reach.
  // Row actions come from the metadata; filter them to what this user's
  // permissions will actually allow, so a Read Only officer is not offered Edit,
  // Subdivide, Change of Ownership or Delete and then told 403 by the server.
  const cfg = (data?.view.rowActions ?? [])
    .filter((a: any) => !HIDDEN_FROM_COG.has(a.code))
    .filter((a: any) => { const p = rowActionPermission(a, 'property'); return !p || !can || can(p); });
  const lifecycleAllowed = lifecycle.filter((a) => !can || can(a.code === 'delete' ? 'property.delete' : 'property.edit'));
  const actions = [...cfg.filter((a: any) => !a.future), ...lifecycleAllowed, ...cfg.filter((a: any) => a.future)];

  async function run(p: Promise<any>, msg: string) {
    try { await p; done(msg); } catch (e: any) { setFlash(e.message || String(e), 'fail'); }
  }
  function onAction(code: string, id: string) {
    const act = actions.find((a) => a.code === code);
    // Rates is live now — open the property's assessment (creating it on first access).
    if (code === 'show_rates' || code === 'pay_rates') {
      api.assessmentForProperty(id).then((a) => setRateView(a.id)).catch((e) => setFlash(String(e.message || e), 'fail'));
      return;
    }
    // "Show Payments" used to do exactly the same thing as "Show Rates" — it
    // opened the property's rates ASSESSMENT, which is a levy and balance
    // record, not a list of payments. Payments belong to the person who made
    // them, so this now opens the ratepayer/owner's 360° view on its Payments
    // tab: the receipts, refunds and gateway detail the label promises.
    if (code === 'show_payments') { openOwner(id, 'payments'); return; }
    const addrOf = (pid: string) => data?.rows.find((r) => r.id === pid)?.formatted_address || 'this property';
    // Dangerous-dog register, service requests and waste bookings — all live now,
    // opening the property-scoped panel from the action menu (iConciergeCRM parity).
    if (code === 'add_dangerous_dog') { setModal({ kind: 'dog', id, address: addrOf(id), startNew: true }); return; }
    if (code === 'view_dangerous_dog') { setModal({ kind: 'dog', id, address: addrOf(id) }); return; }
    if (code === 'show_service_requests') { setModal({ kind: 'srs', id, address: addrOf(id) }); return; }
    if (code === 'show_waste_bookings') { setModal({ kind: 'waste', id, address: addrOf(id) }); return; }
    // Customers is live now — open the property's linked customer (its owner) in the 360° view.
    if (code === 'show_customer') { openOwner(id); return; }
    if ((act as any)?.future) {
      setFlash(`“${act!.label}” opens in the ${(act as any).moduleLabel ?? 'linked'} module, which is coming soon. This action is already wired to the property, so it will work as soon as that module is switched on.`);
      return;
    }
    if (code === 'subdivide') setModal({ kind: 'subdivide', id });
    else if (code === 'retire') run(api.retireProperty(id), 'Property retired — it’s hidden from the active list. Turn on “Show retired” to restore it.');
    else if (code === 'cancel') run(api.cancelProperty(id), 'Property cancelled. Turn on “Show retired” to see or restore it.');
    else if (code === 'restore') run(api.restoreProperty(id), 'Property restored to the active list.');
    else if (code === 'delete') setModal({ kind: 'confirmdelete', id, address: data?.rows.find((r) => r.id === id)?.formatted_address || 'this property' });
    else if (DETAIL_ACTIONS.includes(code)) setModal({ kind: 'detail', id, action: code });
    else setFlash(`${act?.label ?? code} is not available yet.`);
  }
  /** Open the property's owner (or, failing that, whoever is linked to it) in
   *  the customer 360° view — optionally straight on a particular tab. */
  function openOwner(id: string, tab?: string) {
    api.roles(id).then((roles: any[]) => {
      const owner = roles.find((r) => r.role === 'owner' && r.isCurrent)
        || roles.find((r) => r.isCurrent) || roles.find((r) => r.isPrimary) || roles[0];
      if (owner?.customerId) setCustomerView({ id: owner.customerId, tab });
      else setFlash('This property has no linked customer yet — add an owner on the property first.');
    }).catch((e) => setFlash(String(e.message || e), 'fail'));
  }
  const toggleSel = (id: string) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  function done(msg: string) { setModal(null); setFlash(msg); setSelected(new Set()); reload(); }

  // Row-select column, the metadata columns, then the row cog — described to the
  // shared header rather than drawn here. The two control columns carry an
  // announced name because their labels are deliberately blank on screen.
  const headCols: HeadCol[] = [
    { key: '__select', width: 34, srLabel: 'Select property' },
    ...cols.map((c): HeadCol => ({
      key: c.code,
      label: c.label,
      filter: c.filterable
        ? <input aria-label={`Filter by ${c.label}`} placeholder="Filter…" className="lg-filter-input" value={filters[c.code] ?? ''}
            onChange={(e) => { setPage(1); setFilters((f) => ({ ...f, [c.code]: e.target.value })); }} />
        : undefined,
    })),
    { key: '__actions', width: 80, srLabel: 'Row actions' },
  ];

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader(data?.view.name ?? 'Property')} />
      {/* Changes for Claude version 8: predefined filters above the register, as on Search Bookings.
          They replace the "Show retired" tick box, which was the one filter this screen had. */}
      <div role="group" aria-label="Predefined filters" className="lg-flex lg-wrap lg-gap-2 lg-quick-filters lg-quick-filters--bar">
        <button type="button" className={!showRetired ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={!showRetired} onClick={() => { setShowRetired(false); setPage(1); }}>Current properties</button>
        <button type="button" className={showRetired ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={showRetired} onClick={() => { setShowRetired(true); setPage(1); }}>Retired and cancelled</button>
      </div>
      <div className="lg-toolbar">
        <div className="lg-flex lg-gap-2">
          {/* Changes for Claude version 8: the create button first, on the left, as on Search Bookings. */}
          {(!can || can('property.edit')) && <button className="lg-btn" onClick={() => setModal({ kind: 'edit', id: null })}>+ New Property</button>}
          {/* Build 36: one bulk update for the ticked rows, a street, a suburb or an area on the map. */}
          <button className="lg-btn--ghost" onClick={() => setModal({ kind: 'bulk', ids: [...selected] })}>{selected.size ? `Bulk update ${selected.size} selected` : 'Bulk update'}</button>
          {selected.size >= 2 && <button className="lg-btn" onClick={() => setModal({ kind: 'consolidate', ids: [...selected] })}>Consolidate {selected.size} selected</button>}
        </div>
        <div className="lg-flex lg-gap-2 lg-wrap">
          {/* Import titles, Configure fields and Import/Export now live in the
              left-hand menu. Columns stays here as a per-view control. */}
          <ExportMenu get={() => wholeServerGrid(data?.view.name || 'Properties', (p) => api.grid('ALL_PROPERTIES', showRetired ? { ...filters, status: '__retired__' } : filters, p), filters)} />
          <button className="lg-btn--ghost" onClick={() => setModal({ kind: 'columns' })}>▦ Columns</button>
        </div>
      </div>
      {showRetired && <div className="lg-banner lg-text-brand lg-property-screen__box-bg-brand-tint-spaced" role="status">Showing <b>retired &amp; cancelled</b> properties. Use the cog to Restore or Delete them.</div>}

      {flashRegion}
      {error && <div className="lg-err lg-property-screen__box-spaced" role="alert">Cannot reach API: {error}</div>}

      {/* The header comes from GridChrome, the same code that draws it on every
          other register — this screen used to hand-roll its own copy. */}
      <RegisterScroll>
          <RegisterHead cols={headCols} />
          <tbody>
            {data?.rows.map((row) => (
              <tr key={row.id}>
                <td className="lg-td"><input type="checkbox" aria-label={`Select ${row.formatted_address || 'this property'}`} checked={selected.has(row.id)} onChange={() => toggleSel(row.id)} /></td>
                {cols.map((c) => <td key={c.code} className="lg-td">{row[c.code] ?? <span className="lg-empty">{c.emptyText ?? ''}</span>}</td>)}
                <td className="lg-td lg-text-right" >
                  {/* The shared ⋯ menu, which is where the entire keyboard
                      contract lives: arrows wrap between the actions, Home / End
                      jump to the ends, Tab dismisses, and Escape closes and puts
                      focus BACK ON THE ⋯ BUTTON so the officer is still on the
                      property they were on. The copy that used to be here
                      handled Escape only, and left focus on <body>. */}
                  <RowCog actions={actions.map((a: any) => ({
                    label: a.label,
                    danger: a.code === 'delete',
                    onClick: () => onAction(a.code, row.id),
                  }))} />
                </td>
              </tr>
            ))}
            {data && data.rows.length === 0 && <tr><td className="lg-td" colSpan={cols.length + 2}>No properties match your filters.</td></tr>}
          </tbody>
      </RegisterScroll>

      <div className="lg-pager">
        <button className="lg-page-btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>‹ Prev</button>
        <span>Page {data?.page ?? 1} of {data?.totalPages ?? 1} · {data?.total ?? 0} properties</span>
        {/* PAGINATION, not a form: "Next" on the last page has nowhere to go, and
            `!data` is the register still being read. Neither is waiting on a field, and
            the page counter beside it says where the reader is. */}
        <button className="lg-page-btn" title="This is the last page, or the register is still loading." disabled={!data || page >= data.totalPages} onClick={() => setPage((p) => p + 1)}>Next ›</button>
      </div>

      {modal?.kind === 'edit' && <EditProperty propertyId={modal.id} onClose={() => setModal(null)} onSaved={done} />}
      {modal?.kind === 'subdivide' && <Subdivide propertyId={modal.id} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'consolidate' && <Consolidate propertyIds={modal.ids} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'detail' && <PropertyDrawer propertyId={modal.id} action={modal.action} onClose={() => setModal(null)} onChanged={reload} />}
      {modal?.kind === 'fields' && <FieldDesigner entity="property" onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'import' && <ImportTitles onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'columns' && <ColumnManager viewCode="ALL_PROPERTIES" onClose={() => setModal(null)} onChanged={reload} />}
      {modal?.kind === 'importexport' && <ImportExportWizard viewCode="ALL_PROPERTIES" entity="property" entityLabel="Property" filters={filters} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'bulk' && <PropertyBulkDrawer propertyIds={modal.ids} onClose={() => setModal(null)} onDone={() => { setSelected(new Set()); reload(); }} />}
      {modal?.kind === 'confirmdelete' && <DeletePropertyConfirm id={modal.id} address={modal.address} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'dog' && <DangerousDogPanel propertyId={modal.id} address={modal.address} startNew={modal.startNew} onClose={() => setModal(null)} />}
      {modal?.kind === 'srs' && <PropertySRPanel propertyId={modal.id} address={modal.address} onClose={() => setModal(null)} />}
      {modal?.kind === 'waste' && <PropertyWastePanel propertyId={modal.id} address={modal.address} onClose={() => setModal(null)} />}
      <AssessmentDrawers id={rateView} onClose={() => setRateView(null)} onChanged={reload} />
      <CustomerDrawers id={customerView?.id ?? null} initialTab={customerView?.tab} onClose={() => setCustomerView(null)} onChanged={reload} />
    </div>
  );
}

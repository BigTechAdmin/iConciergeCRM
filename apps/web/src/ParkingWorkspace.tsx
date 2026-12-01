import { IntegrationPointer } from './IntegrationPointer';
import { useEffect, useMemo, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, alpha, cssVars, cssPx } from './ui';
import { RequiredMark, useConfirm, useDialogForm } from './Dialog';
import { Drawer } from './Drawer';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { CustomerTypeahead } from './CustomerTypeahead';
import { DashHeader, KpiTiles, DashCard, DashTwoCol, SplitMeter, Worklist, SERIES, fmtInt, type KpiTile, type WorkItem } from './DashKit';
import { PasswordInput } from './PasswordInput';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* =============================================================================
 * PARKING PERMITS — the staff side.
 *
 * =============================================================================
 * ITS OWN MODULE, ITS OWN MENU, ITS OWN SWITCH
 * =============================================================================
 * This shipped as a set of tabs inside Permits & Approvals, sharing that
 * module's switch and its permissions. That was wrong. A council runs a
 * parking scheme as its own thing, with its own officers, and an officer
 * looking for it was looking under a heading about food premises approvals and
 * works zones.
 *
 * So the controller is @PermModule('parking') and this is its own section of
 * the menu. The module catalogue records that parking NEEDS permits, because a
 * parking permit IS a permit and uses the permit number, the lifecycle, the fee
 * ledger and the event history rather than carrying copies of them. What the
 * separate switch buys is the common case: a council running permits without
 * parking, or parking staffed by people who have no business in the permit
 * register.
 *
 * A parking scheme is not shaped like a permit:
 *
 *   • it is drawn on the ground — areas, and the streets and house-number
 *     ranges that belong to each one;
 *   • the entitlement belongs to the DWELLING and not to the person, so the
 *     household's count is what decides eligibility and price;
 *   • the thing being verified is that somebody LIVES where they say, which is
 *     a queue of its own with four tiers of proof;
 *   • and the permit is read at the kerb by a parking officer, on a phone, who
 *     has a registration number and nothing else.
 *
 * None of those four belongs on a register of food shop approvals, and three of
 * them are the reason a council buys this module.
 *
 * =============================================================================
 * THE ONE SCREEN A PARKING OFFICER SEES
 * =============================================================================
 * "Check a registration" is gated on `parking.enforce` and nothing else, and
 * the seeded `parking_officer` role holds only that permission. An officer with
 * that role gets this module's menu, the check, the areas they are standing in,
 * and NOTHING ELSE: no register, no resident names, no addresses, no
 * configuration. The answer they are shown is built field by field by
 * `rangerAnswer` on the server from an explicit allow-list, so it carries the
 * vehicle and the permit and no person.
 *
 * That is deliberate and it is the opposite of how these systems are usually
 * sold. An enforcement contractor is given a login to a council system, and the
 * login can read the ratepayer register.
 * ===========================================================================*/

const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';

export const PARKING_TABS: Array<{ key: string; label: string; perm?: string }> = [
  { key: 'parking', label: 'Parking Dashboard' },
  { key: 'parking-register', label: 'Parking Permits' },
  { key: 'parking-verify', label: 'Address Verification' },
  /* The officer's own screen, offered on its own permission, so a role holding
     only `parking.enforce` still gets a menu with exactly one thing in it. */
  { key: 'parking-check', label: 'Check a Registration', perm: 'parking.enforce' },
  { key: 'parking-checks', label: 'Registration Checks' },
  { key: 'parking-areas', label: 'Permit Areas & Streets' },
  { key: 'parking-rules', label: 'Permit Rules & Fees' },
  { key: 'parking-identity', label: 'Identity Checks' },
];

const TITLES: Record<string, string> = {
  parking: 'Dashboard',
  'parking-register': 'Parking Permits',
  'parking-verify': 'Address Verification',
  'parking-check': 'Check a Registration',
  'parking-checks': 'Registration Checks',
  'parking-areas': 'Areas & Streets',
  'parking-rules': 'Permit Rules',
  'parking-identity': 'Identity Checks',
};

/** The states a parking permit shares with every other permit in the product,
 *  so the words and the colours are the ones used on the permit register. */
const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', lodged: 'Lodged', under_review: 'Under review', approved: 'Approved',
  issued: 'Issued', active: 'Active', expired: 'Expired', cancelled: 'Cancelled', refused: 'Refused',
};

const KIND_LABEL: Record<string, string> = {
  resident: 'Resident', visitor: 'Visitor passes', carer: 'Carer', business: 'Business', other: 'Other',
};

/* The four ways an address can be proved, in the order the server tries them.
   Written out here because "rates_record" on a queue row is not an answer an
   officer can act on, and because the ORDER is the argument this module makes:
   a council that already holds the rates record should not be asking the
   ratepayer to prove they live there. */
const METHOD_LABEL: Record<string, string> = {
  rates_record: 'The council’s own rates record',
  register_occupier: 'The council’s own property register',
  document: 'Documents the applicant supplied',
  posted_code: 'A code posted to the property',
};

/* The six answers a registration check can give. Each is named rather than
   collapsed into valid/invalid, because a resident with an expired permit and a
   resident with no permit are different conversations at the kerb. */
const OUTCOME: Record<string, { label: string; tone: 'good' | 'warn' | 'crit' }> = {
  valid: { label: 'Valid', tone: 'good' },
  valid_visitor: { label: 'Valid, visitor pass', tone: 'good' },
  wrong_area: { label: 'Wrong area', tone: 'warn' },
  expired: { label: 'Expired', tone: 'warn' },
  suspended: { label: 'Suspended', tone: 'crit' },
  not_found: { label: 'No permit', tone: 'crit' },
};

export function ParkingWorkspace({ tab = 'parking', canEdit = true, canConfig = true, canEnforce = true, canView = true, onOpenCustomer, onOpenProperty }: {
  tab?: string;
  canEdit?: boolean;
  canConfig?: boolean;
  canEnforce?: boolean;
  /** `permits.view`. False for a parking officer, who gets the check alone. */
  canView?: boolean;
  onOpenCustomer?: (id: string) => void;
  onOpenProperty?: (id: string) => void;
}) {
  const [t, setT] = useState(tab);
  const [filter, setFilter] = useState<{ scope?: string; status?: string; areaId?: string; typeId?: string; q?: string }>({ scope: 'current' });
  useEffect(() => { setT(tab); }, [tab]);
  const goRegister = (f: any) => { setFilter(f); setT('parking-register'); };

  /* A PARKING OFFICER WHO LANDS ON A TAB THEY CANNOT READ gets the check, not
     an empty screen and not a 403. The server would refuse them either way;
     this is so the app does not ask it to. */
  const shown = (!canView && t !== 'parking-check') ? 'parking-check' : t;

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Parking Permits', TITLES[shown] || 'Parking')} />
      {shown === 'parking' && <ParkingDashboard onDrill={goRegister} onTab={setT} />}
      {shown === 'parking-register' && <ParkingRegister canEdit={canEdit} canConfig={canConfig} filter={filter} setFilter={setFilter} onOpenCustomer={onOpenCustomer} onOpenProperty={onOpenProperty} />}
      {shown === 'parking-verify' && <VerificationQueue canEdit={canEdit} canConfig={canConfig} />}
      {shown === 'parking-check' && <PlateCheck canEnforce={canEnforce} />}
      {shown === 'parking-checks' && <CheckLog canConfig={canConfig} />}
      {shown === 'parking-areas' && <AreasConfig canConfig={canConfig} />}
      {shown === 'parking-rules' && <RulesConfig canConfig={canConfig} />}
      {shown === 'parking-identity' && <IntegrationPointer integration="parkingid" name="The identity check service" />}
    </div>
  );
}

// ---- Dashboard --------------------------------------------------------------
function ParkingDashboard({ onDrill, onTab }: { onDrill: (f: any) => void; onTab: (t: string) => void }) {
  const [s, setS] = useState<any>(null);
  /* A failed read is SAID. The figures absent with nothing said reads as a
     quiet week, which is the one thing a dashboard must never do. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.parkSummary().then((r) => { setS(r); setErr(null); })
      .catch((e: any) => setErr(`The parking figures could not be loaded, so none are shown. ${e?.message || String(e)}`.trim()));
  }, []);

  const v = s?.verification || {};
  const tiles: KpiTile[] = s ? [
    { label: 'Current permits', value: fmtInt(s.current), severity: 'good', onClick: () => onDrill({ scope: 'current' }) },
    { label: 'Applications in progress', value: fmtInt(s.inProgress), severity: Number(s.inProgress) > 0 ? 'warn' : undefined, onClick: () => onDrill({ scope: 'inprogress' }) },
    { label: 'Addresses to verify', value: fmtInt(v.pending), severity: Number(v.pending) > 0 ? 'warn' : undefined, context: Number(v.documentsToCheck) > 0 ? `${v.documentsToCheck} with documents to read` : undefined, onClick: () => onTab('parking-verify') },
    /* THE TILE THAT EXISTS ON NO OTHER PARKING SYSTEM. A code raised and never
       posted is a resident waiting for a letter that does not exist, and there
       is nothing on any other screen that would ever show it. */
    { label: 'Letters to post', value: fmtInt(v.lettersToPost), severity: Number(v.lettersToPost) > 0 ? 'crit' : 'good', context: s.lettersLine, onClick: () => onTab('parking-verify') },
    { label: 'Suspended', value: fmtInt(s.suspended), severity: Number(s.suspended) > 0 ? 'crit' : undefined, onClick: () => onDrill({ scope: 'suspended' }) },
    { label: 'Expiring ≤30 days', value: fmtInt(s.expiringSoon), severity: Number(s.expiringSoon) > 0 ? 'warn' : undefined, onClick: () => onDrill({ scope: 'expiring' }) },
  ] : [];

  const areaItems: WorkItem[] = ((s?.byArea || []) as any[]).map((a) => ({
    id: a.id, title: a.name, meta: a.code, tag: fmtInt(a.current), tagKind: 'mut' as const,
    onClick: () => onDrill({ areaId: a.id, scope: 'current' }),
  }));

  const typeItems: WorkItem[] = ((s?.byType || []) as any[]).map((x) => ({
    id: x.id, title: x.name, meta: KIND_LABEL[x.kind] || x.kind, tag: fmtInt(x.current), tagKind: 'mut' as const,
    onClick: () => onDrill({ typeId: x.id, scope: 'current' }),
  }));

  return (
    <div className="lg-p-5">
      <DashHeader title="Parking Dashboard" />
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!s ? (err ? null : <div className="lg-text-muted">Loading…</div>) : <>
        <KpiTiles items={tiles} />
        <DashTwoCol
          main={
            <DashCard title="Current permits by area" sub={areaItems.length ? `${areaItems.length} areas` : undefined} pad={false}>
              <Worklist items={areaItems} empty="No parking areas have been drawn yet. Areas & Streets is where a council draws them." />
            </DashCard>
          }
          rail={<>
            <DashCard title="Visitor day passes" sub={s.visitorDays?.period ? `activated in ${s.visitorDays.period}` : undefined}>
              <div className="lg-fw-700 lg-text-ink lg-parking-workspace__parking-dashboard-box">{fmtInt(s.visitorDays?.activated)}</div>
              <div className="lg-fs-md lg-text-muted lg-mt-2 lg-parking-workspace__line-height-155">
                {fmtInt(s.visitorDays?.today)} active today. Each one names a vehicle and a date, so a parking
                officer checking a registration sees it. A scratch card cannot be checked by anybody.
              </div>
            </DashCard>
            <div className="lg-parking-workspace__height-14px" />
            <DashCard title="Registration checks" sub="last seven days">
              <SplitMeter parts={[
                { label: 'Valid', value: Math.max(0, Number(s.checks?.last7 || 0) - Number(s.checks?.last7NotValid || 0)), color: SERIES.aqua, onClick: () => onTab('parking-checks') },
                { label: 'Not valid', value: Number(s.checks?.last7NotValid || 0), color: SERIES.orange, onClick: () => onTab('parking-checks') },
              ]} />
              <div className="lg-fs-sm lg-text-muted lg-mt-2 lg-parking-workspace__line-height-155">
                Every check is recorded with the officer, the time and the answer the system gave. That record is
                what answers a contested infringement.
              </div>
            </DashCard>
          </>}
        />
        <div className="lg-mt-4">
          <DashCard title="Current permits by type" pad={false}>
            <Worklist items={typeItems} empty="No parking permit types have been configured." />
          </DashCard>
        </div>
      </>}
    </div>
  );
}

// ---- The register -----------------------------------------------------------
function ParkingRegister({ canEdit, canConfig, filter, setFilter, onOpenCustomer, onOpenProperty }: {
  canEdit: boolean;
  canConfig: boolean;
  filter: any;
  setFilter: (f: any) => void;
  onOpenCustomer?: (id: string) => void;
  onOpenProperty?: (id: string) => void;
}) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [areas, setAreas] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [editing, setEditing] = useState<any | null>(null);
  const flash = useFlash('lg-mb-3');
  const confirm = useConfirm();

  useEffect(() => {
    api.parkAreas().then((a) => setAreas(a as any[])).catch(() => setAreas([]));
    api.parkTypes().then((t) => setTypes(t as any[])).catch(() => setTypes([]));
  }, []);

  /* EVERY FILTER THE SCREEN CAN SET, in one dependency, rather than a list of
     five that quietly stopped matching the filters beside it. The typed ones
     are DEBOUNCED: a register filtered on each keystroke sends a query per
     character and renders the answers out of order, so the last one to arrive
     wins rather than the last one asked. */
  const filterKey = JSON.stringify(filter);
  useEffect(() => {
    let live = true;
    const typed = !!(filter.q || filter.holder || filter.address || filter.plate || filter.feeMin || filter.feeMax);
    const h = setTimeout(() => {
      setRows(null);
      api.parkPermits(filter)
        .then((r) => { if (live) { setRows(r as any[]); setErr(null); } })
        .catch((e: any) => { if (live) { setRows([]); setErr(e?.message || String(e)); } });
    }, typed ? 250 : 0);
    return () => { live = false; clearTimeout(h); };
  }, [filterKey, nonce]);

  const set = (k: string, v: string) => setFilter({ ...filter, [k]: v || undefined });
  const clearAll = () => setFilter({});
  const activeFilters = Object.entries(filter).filter(([, v]) => v !== undefined && v !== '').length;

  /* THE FILTER ROW IS THE SCREEN'S AND RUNS ON THE SERVER, so a cell never
     filters the capped page that came back and then reports that nothing
     matches about records that do. */
  const cols: GridCol[] = [
    {
      key: 'permitNumber', label: 'Permit', width: 150,
      filterCell: <input className="lg-filter-input lg-parking-workspace__cell-ctl" placeholder="Permit, code, plate, name" value={filter.q || ''} onChange={(e) => set('q', e.target.value)} aria-label="Search by permit number, permit code, registration number, applicant or address" />,
      render: (r: any) => <div>
        <div className="lg-fw-600">{r.permitNumber}</div>
        <div className="lg-fs-sm lg-text-muted">{r.displayCode}</div>
      </div>,
    },
    {
      key: 'status', label: 'Status', width: 130,
      filterCell: <select className="lg-filter-input lg-parking-workspace__cell-ctl" value={filter.scope || ''} onChange={(e) => setFilter({ ...filter, scope: e.target.value || undefined, status: undefined })} aria-label="Filter by what state the permit is in">
        <option value="">Every permit</option>
        <option value="current">Current</option>
        <option value="inprogress">Applications in progress</option>
        <option value="expiring">Expiring within 30 days</option>
        <option value="suspended">Suspended</option>
      </select>,
      render: (r: any) => <div>
        <StatusChip status={r.status} label={STATUS_LABEL[r.status] || r.status} />
        {r.suspendedAt ? <div className="lg-fs-sm lg-mt-1 lg-parking-workspace__color-red-650-5">Suspended</div> : null}
      </div>,
    },
    {
      key: 'typeName', label: 'Type', width: 170,
      filterCell: <select className="lg-filter-input lg-parking-workspace__cell-ctl" value={filter.typeId || ''} onChange={(e) => set('typeId', e.target.value)} aria-label="Filter by permit type">
        <option value="">Every type</option>
        {types.map((x) => <option key={x.permitTypeId} value={x.permitTypeId}>{x.name}</option>)}
      </select>,
      render: (r: any) => <div>
        <div>{r.typeName}</div>
        <div className="lg-fs-sm lg-text-muted">{KIND_LABEL[r.kind] || r.kind}{r.householdSeq > 1 ? ` · permit ${r.householdSeq} for this household` : ''}</div>
      </div>,
    },
    {
      key: 'areaName', label: 'Area', width: 160,
      filterCell: <select className="lg-filter-input lg-parking-workspace__cell-ctl" value={filter.areaId || ''} onChange={(e) => set('areaId', e.target.value)} aria-label="Filter by parking area">
        <option value="">Every area</option>
        {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>,
    },
    {
      key: 'applicant', label: 'Held by', width: 170,
      filterCell: <input className="lg-filter-input lg-parking-workspace__cell-ctl" placeholder="Name" value={filter.holder || ''} onChange={(e) => set('holder', e.target.value)} aria-label="Filter by the name of the person who holds the permit" />,
    },
    {
      key: 'address', label: 'Address',
      filterCell: <input className="lg-filter-input lg-parking-workspace__cell-ctl" placeholder="Street or suburb" value={filter.address || ''} onChange={(e) => set('address', e.target.value)} aria-label="Filter by the property address" />,
    },
    {
      key: 'plates', label: 'Vehicle', width: 130,
      /* PART OF A PLATE IS ENOUGH, and punctuation is ignored, because the
         officer typing here is reading a registration off an infringement
         notice and may have four characters of six. */
      filterCell: <input className="lg-filter-input lg-parking-workspace__cell-ctl-2" placeholder="ABC12" value={filter.plate || ''} onChange={(e) => set('plate', e.target.value)} aria-label="Filter by registration number, or part of one" />,
      render: (r: any) => r.plates ? <span className="lg-fw-600 lg-parking-workspace__font-family-ui-monospace-sfmono-regular">{r.plates}</span> : <span className="lg-text-muted">—</span>,
    },
    {
      key: 'expiryDate', label: 'Expires', width: 150,
      /* A RANGE, because the two questions an officer has are "what runs out
         before the end of the month" and "what is still current in March". */
      filterCell: <div className="lg-flex lg-gap-1">
        <DateInput type="date" className="lg-filter-input lg-cell-ctl lg-parking-workspace__dateinput-i16" value={filter.expiringAfter || ''} onChange={(e) => set('expiringAfter', e.target.value)} aria-label="Expiring on or after this date" />
        <DateInput type="date" className="lg-filter-input lg-cell-ctl lg-parking-workspace__dateinput-i20" value={filter.expiringBefore || ''} onChange={(e) => set('expiringBefore', e.target.value)} aria-label="Expiring on or before this date" />
      </div>,
      render: (r: any) => r.expiryDate
        ? fmtDate(r.expiryDate)
        : <span className="lg-text-muted" title="Not issued yet, so it has not started">Not started</span>,
    },
    {
      key: 'feeTotal', label: 'Fee', align: 'right', width: 120,
      filterCell: <div className="lg-flex lg-gap-1">
        <input type="number" min={0} className="lg-filter-input lg-parking-workspace__cell-ctl-3" placeholder="min" value={filter.feeMin || ''} onChange={(e) => set('feeMin', e.target.value)} aria-label="Fee of at least this much" />
        <input type="number" min={0} className="lg-filter-input lg-parking-workspace__cell-ctl-3" placeholder="max" value={filter.feeMax || ''} onChange={(e) => set('feeMax', e.target.value)} aria-label="Fee of at most this much" />
      </div>,
      render: (r: any) => fmtMoney(r.feeTotal),
    },
  ];

  /* ---- EDITING AND DELETING FROM THE REGISTER ITSELF --------------------
     Both were only reachable by opening a permit first, which is a click an
     officer working a list of them should not have to make, and DELETE did not
     exist anywhere at all.

     EDIT here means amend the application, which is what the register's own
     rows are mostly made of, and it is offered only while the council is still
     assessing: once a permit is issued the things that can change are the
     vehicle and the suspension, and each of those has its own action inside
     with its own history. The drawer says so rather than this menu guessing. */
  const amend = (r: any) => {
    if (['lodged', 'under_review', 'approved'].includes(r.status)) { setEditing(r); return; }
    setOpenId(r.id);
  };

  const remove = async (r: any) => {
    const reason = await confirm.ask({
      title: `Delete ${r.permitNumber}?`,
      consequence:
        'DELETING IS NOT CANCELLING. The permit is removed from the register entirely: it stops appearing in every '
        + 'list, every count and every report, as though it had never been raised. Use this for an application keyed '
        + 'against the wrong resident or the wrong property, or keyed twice. '
        + 'To stop a permit that WAS granted, cancel it instead, which keeps the record of what the council decided. '
        + 'The deletion is kept in the audit trail with your name, the time and the reason you give. '
        + 'A permit that has been issued, paid for, or checked against by an officer cannot be deleted at all.',
      confirmLabel: 'Delete it from the register',
      danger: true,
      reason: {
        label: 'Why it is being deleted',
        hint: 'Kept in the audit trail. It is the only thing that will explain the gap.',
        required: true,
        requiredMessage: 'Say why it is being deleted. The permit disappears from the register, so the reason is the only record of why there is nothing there.',
      },
    });
    if (reason == null) return;
    try {
      const out: any = await api.parkDeletePermit(r.id, reason);
      flash.setFlash(out?.note || `${r.permitNumber} has been deleted.`);
      setNonce((n) => n + 1);
    } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); }
  };

  const actions: GridAction[] = [
    { label: 'Open', onClick: (r) => setOpenId(r.id) },
    /* HIDDEN rather than greyed on a permit that cannot be amended. A row menu
       that only offers what this row can do beats one with a dead entry in it,
       and "edit" on an issued permit is not a thing this product refuses so
       much as a thing it does differently: the vehicle and the suspension each
       have their own action inside, with their own history. */
    { label: 'Edit the application', onClick: amend,
      hide: (r: any) => !canEdit || !['lodged', 'under_review', 'approved'].includes(r.status) },
    { label: 'Open the resident', onClick: (r) => onOpenCustomer?.(r.customerId), hide: (r) => !r.customerId || !onOpenCustomer },
    { label: 'Open the property', onClick: (r) => onOpenProperty?.(r.propertyId), hide: (r) => !r.propertyId || !onOpenProperty },
    { label: 'Delete', onClick: remove, danger: true, hide: () => !canConfig },
  ];

  return (
    <div className="lg-p-5">
      {flash.flashRegion}
      {confirm.node}
      <DataGrid
        gridId="parking-permits"
        columns={cols}
        rows={rows || []}
        serverFiltered
        error={err}
        actions={actions}
        /* No leading "+": the grid toolbar adds one of its own, and this
           label carried a second, so the button read "+ + New parking
           permit" on the one screen in the product that did it. */
        createLabel={canEdit ? 'New parking permit' : undefined}
        onCreate={canEdit ? () => setCreating(true) : undefined}
        toolbarExtra={activeFilters > 0
          ? <button className="lg-btn--sm" onClick={clearAll}>
              Clear {activeFilters} filter{activeFilters === 1 ? '' : 's'}
            </button>
          : undefined}
        onRowClick={(r) => setOpenId(r.id)}
        empty={emptyState('No parking permits match this view.',
          activeFilters > 0
            ? 'Nothing matches the filters above. Clear them to see the whole register.'
            : 'Residents apply from the resident app, and an application arrives here the moment it is lodged. An officer can also raise one at the counter.')}
      />
      {creating && (
        <NewPermitDrawer
          onClose={() => setCreating(false)}
          onDone={(msg, id) => { setCreating(false); flash.setFlash(msg); setNonce((n) => n + 1); if (id) setOpenId(id); }}
        />
      )}
      {openId && (
        <PermitDrawer
          id={openId}
          canEdit={canEdit}
          onClose={() => setOpenId(null)}
          onChanged={(msg) => { flash.setFlash(msg); setNonce((n) => n + 1); }}
          onOpenCustomer={onOpenCustomer}
          onOpenProperty={onOpenProperty}
        />
      )}
      {/* AMENDING STRAIGHT FROM THE ROW, with the same drawer the permit's own
          screen uses: one place decides what may be amended and when, so the
          two routes into it cannot drift apart. The grid's row carries only a
          summary, so the drawer is given the full record it loads itself. */}
      {editing && (
        <AmendFromRow
          permitId={editing.id}
          onClose={() => setEditing(null)}
          onDone={(m) => { setEditing(null); flash.setFlash(m); setNonce((n) => n + 1); }}
          onError={(m) => { setEditing(null); flash.setFlash(m, 'fail'); }}
        />
      )}
    </div>
  );
}

/** Loads the permit the row names, then hands it to the same amend drawer the
 *  permit's own screen opens. A row in a register is a summary and the drawer
 *  needs the record. */
function AmendFromRow({ permitId, onClose, onDone, onError }: {
  permitId: string; onClose: () => void; onDone: (m: string) => void; onError: (m: string) => void;
}) {
  const [p, setP] = useState<any>(null);
  useEffect(() => {
    let live = true;
    api.parkPermit(permitId)
      .then((r) => { if (live) setP(r); })
      .catch((e: any) => { if (live) onError(e?.message || String(e)); });
    return () => { live = false; };
  }, [permitId]);
  if (!p) return null;
  return <AmendDialog permit={p} onClose={onClose} onDone={onDone} />;
}

// ---- One permit -------------------------------------------------------------
function PermitDrawer({ id, canEdit, onClose, onChanged, onOpenCustomer, onOpenProperty }: {
  id: string;
  canEdit: boolean;
  onClose: () => void;
  onChanged: (msg: string) => void;
  onOpenCustomer?: (id: string) => void;
  onOpenProperty?: (id: string) => void;
}) {
  const [p, setP] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [vehicle, setVehicle] = useState<null | 'open'>(null);
  const [amending, setAmending] = useState<null | 'open'>(null);
  const [replacing, setReplacing] = useState<null | 'open'>(null);
  const confirm = useConfirm();

  const load = () => api.parkPermit(id).then((r) => { setP(r); setErr(null); })
    .catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, [id, nonce]);

  const act = async (what: string, fn: () => Promise<any>) => {
    try { await fn(); onChanged(what); setNonce((n) => n + 1); }
    catch (e: any) { setErr(e?.message || String(e)); }
  };

  const issue = () => act('The permit has been issued.', () => api.parkIssue(id));
  const suspend = async () => {
    const reason = await confirm.ask({
      title: 'Suspend this permit?',
      consequence: 'A suspended permit is not valid at the kerb and a registration check will say so. The permit is not cancelled and its history is kept. The resident is shown the reason you give.',
      confirmLabel: 'Suspend the permit',
      danger: true,
      reason: {
        label: 'Why it is suspended',
        hint: 'The resident reads this sentence in the app.',
        required: true,
        requiredMessage: 'Say why the permit is suspended. The resident is shown this sentence, and "suspended" on its own is not something they can act on.',
      },
    });
    if (reason == null) return;
    await act('The permit has been suspended.', () => api.parkSuspend(id, { reason }));
  };
  const unsuspend = () => act('The suspension has been lifted.', () => api.parkUnsuspend(id));
  const cancel = async () => {
    const reason = await confirm.ask({
      title: p?.enforceable ? 'Cancel this permit?' : 'Cancel this application?',
      consequence: p?.enforceable
        ? 'The permit stops being valid immediately and a registration check will say so. The vehicle is released, so it can be put on another permit, and the household gets its entitlement back. Anything already paid is NOT refunded automatically: do that from the payments register if the council has decided to. The permit, its history and every check made against it are kept.'
        : 'The application is closed and the household gets its entitlement back. Anything already paid is not refunded automatically.',
      confirmLabel: p?.enforceable ? 'Cancel the permit' : 'Cancel the application',
      danger: true,
      reason: {
        label: 'Why it is being cancelled',
        hint: 'The holder is shown this sentence.',
        required: true,
        requiredMessage: 'Say why it is being cancelled. The holder is shown this sentence, and "cancelled" on its own is a telephone call to the council.',
      },
    });
    if (reason == null) return;
    try {
      const r: any = await api.parkCancel(id, { reason });
      onChanged(r?.note ? `The permit has been cancelled. ${r.note}` : 'The permit has been cancelled.');
      setNonce((n) => n + 1);
    } catch (e: any) { setErr(e?.message || String(e)); }
  };

  const current = (p?.vehicles || []).filter((v: any) => !v.validTo);
  const past = (p?.vehicles || []).filter((v: any) => v.validTo);

  return (
    <Drawer
      width={720}
      title={p ? `${p.typeName} ${p.displayCode}` : 'Parking permit'}
      subtitle={p ? `${p.permitNumber}${p.areaName ? ` · ${p.areaName}` : ''}` : undefined}
      onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {canEdit && p && !['issued', 'active', 'expired', 'cancelled', 'refused'].includes(p.status) && (
          <button className="lg-btn" onClick={issue}>Issue the permit</button>
        )}
        {canEdit && p && ['lodged', 'under_review', 'approved'].includes(p.status) && (
          <button className="lg-btn--ghost" onClick={() => setAmending('open')}>Amend…</button>
        )}
        {canEdit && p && p.enforceable && p.kind !== 'visitor' && (
          <button className="lg-btn--ghost" onClick={() => setReplacing('open')}>Replace…</button>
        )}
        {canEdit && p && p.enforceable && <button className="lg-btn--ghost" onClick={suspend}>Suspend…</button>}
        {canEdit && p && p.suspendedAt && <button className="lg-btn" onClick={unsuspend}>Lift the suspension</button>}
        {canEdit && p && !['cancelled', 'refused'].includes(p.status) && (
          <button className="lg-btn--ghost" onClick={cancel}>Cancel…</button>
        )}
      </>}
    >
      <div className="lg-drawer-body">
        {confirm.node}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {!p ? (err ? null : <div className="lg-text-muted">Loading…</div>) : <>
          <Row label="Status">
            <StatusChip status={p.status} label={STATUS_LABEL[p.status] || p.status} />
            {p.suspendedAt ? <div className="lg-mt-2 lg-fs-md lg-parking-workspace__permit-drawer-box">
              Suspended {fmtDateTime(p.suspendedAt)}. {p.suspendedReason}
            </div> : null}
          </Row>
          <Row label="Held by">
            {p.customerId && onOpenCustomer
              ? <button className="lg-parking-workspace__link-btn" onClick={() => onOpenCustomer(p.customerId)}>{p.applicant}</button>
              : <span>{p.applicant || '—'}</span>}
          </Row>
          <Row label="Property">
            {p.propertyId && onOpenProperty
              ? <button className="lg-parking-workspace__link-btn" onClick={() => onOpenProperty(p.propertyId)}>{p.address}</button>
              : <span>{p.address || '—'}</span>}
            <div className="lg-fs-sm lg-text-muted lg-mt-1">
              This is permit {p.householdSeq} for this household. The entitlement and the fee are counted against
              the dwelling, not the person, which is the only way a maximum can be enforced where two people live
              at one address.
            </div>
          </Row>
          <Row label="Area">
            <div>{p.areaName || <span className="lg-text-muted">No area</span>}</div>
            {p.signText ? <div className="lg-fs-sm lg-text-muted lg-mt-1">The sign reads: {p.signText}</div> : null}
          </Row>
          {p.kind !== 'visitor' && (
            <Row label="What is printed on it">
              <div className="lg-parking-workspace__font-family-ui-monospace-sfmono-regular">
                {p.displayCode}{Number(p.replacementSeq) > 0 ? ` / ${p.replacementSeq}` : ''}
                {' '}· check number {p.checkCode}
              </div>
              <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-parking-workspace__line-height-155">
                The code is public and identifies the permit; the check number confirms it where there is no signal
                and is the part that changes when the permit is printed again.
                {Number(p.replacementSeq) > 0
                  ? ` This is printing ${p.replacementSeq}, so the number on any earlier printing no longer validates.`
                  : ''}
              </div>
            </Row>
          )}
          <Row label="Period">
            {p.startDate && p.expiryDate
              ? <>
                  <div>{fmtDate(p.startDate)} to {fmtDate(p.expiryDate)}</div>
                  {p.expiresInDays != null && p.expiresInDays >= 0 && p.expiresInDays <= 60
                    ? <div className={`lg-fs-sm lg-mt-1 ${(p.expiresInDays <= 30) ? 'lg-parking-workspace__div-i1--v1a' : 'lg-parking-workspace__div-i1--v1b'}`}>
                        {p.expiresInDays === 0 ? 'Expires today.' : `${p.expiresInDays} day${p.expiresInDays === 1 ? '' : 's'} left.`}
                      </div>
                    : null}
                </>
              /* NOT "— to —". A permit that has not been issued has not
                 started, deliberately, and two dashes read as missing data on
                 a record where the absence is the correct state. */
              : <div className="lg-text-muted">{p.periodText}</div>}
          </Row>
          <Row label="Fee">
            {fmtMoney(p.feeTotal)}{p.concession ? ` · concession${p.concessionBasis ? ` (${p.concessionBasis})` : ''}` : ''}
            {(p.fees || []).length ? <div className="lg-mt-2">
              {p.fees.map((f: any) => (
                <div key={f.id} className="lg-fs-md lg-text-muted">
                  {f.description}: {fmtMoney(f.amount)} — {f.isPaid ? `paid ${fmtDate(f.paidDate)}` : 'not paid'}
                </div>
              ))}
            </div> : null}
          </Row>

          <Section title="How the address was proved" />
          <div className="lg-fs-md lg-mb-4 lg-parking-workspace__permit-drawer-card">
            {p.verificationStatus ? <>
              <div><b>{METHOD_LABEL[p.verificationMethod] || p.verificationMethod}</b> — {p.verificationStatus}</div>
              {p.verificationBasis ? <div className="lg-mt-1">{p.verificationBasis}</div> : null}
              {p.verificationRefusedReason ? <div className="lg-mt-1">{p.verificationRefusedReason}</div> : null}
              {p.verificationDecidedAt ? <div className="lg-mt-1 lg-text-muted">
                Decided {fmtDateTime(p.verificationDecidedAt)}{p.verificationDecidedBy ? ` by ${p.verificationDecidedBy}` : ''}.
              </div> : null}
              {p.offstreetSpaces != null ? <div className="lg-mt-1 lg-text-muted">Off-street spaces declared: {p.offstreetSpaces}</div> : null}
              {p.leaseEndDate ? <div className="lg-mt-1 lg-text-muted">Lease runs to {fmtDate(p.leaseEndDate)}</div> : null}
            </> : <div className="lg-text-muted">No address check is recorded against this permit.</div>}
          </div>
          {(p.evidence || []).length ? <div className="lg-mb-4">
            {p.evidence.map((e: any) => (
              <div key={e.id} className="lg-fs-md lg-parking-workspace__permit-drawer-box-2">
                <b>{e.kindName || e.kind}</b> {e.accepted === true ? '· accepted' : e.accepted === false ? '· not accepted' : '· not yet read'}
                {e.documentDate ? ` · dated ${fmtDate(e.documentDate)}` : ''}
                {e.officerNote ? <div className="lg-text-muted lg-mt-1">{e.officerNote}</div> : null}
              </div>
            ))}
          </div> : null}

          {p.needsVehicle && <>
            <Section title="The vehicle" right={canEdit && p.enforceable ? <button className="lg-btn--sm" onClick={() => setVehicle('open')}>Change the vehicle…</button> : null} />
            {current.length ? current.map((v: any) => (
              <div key={v.id} className="lg-fs-md lg-parking-workspace__permit-drawer-box-2">
                <span className="lg-fw-700 lg-parking-workspace__font-family-ui-monospace-sfmono-regular">{v.plate}</span>
                <span className="lg-text-muted"> {v.plateState}</span>
                {v.make || v.model || v.colour ? <span> · {[v.colour, v.make, v.model].filter(Boolean).join(' ')}</span> : null}
                {v.registeredToCompany ? <div className="lg-fs-sm lg-text-muted">Registered to {v.companyName || 'a company'}</div> : null}
                <div className="lg-fs-sm lg-text-muted">Covered from {fmtDate(v.validFrom)}</div>
              </div>
            )) : <div className="lg-text-muted lg-fs-md">No vehicle is currently covered.</div>}
            {past.length ? <>
              {/* THE HISTORY, because the question that reaches this screen is
                  usually "what was covered at 2.15pm last Tuesday" and the
                  current vehicle cannot answer it. */}
              <div className="lg-fs-sm lg-text-muted lg-parking-workspace__margin-sp-3-0-sp-1">Previously covered</div>
              {past.map((v: any) => (
                <div key={v.id} className="lg-fs-md lg-text-muted lg-parking-workspace__padding-sp-1-0">
                  <span className="lg-parking-workspace__font-family-ui-monospace-sfmono-regular">{v.plate}</span>
                  {' '}· {fmtDate(v.validFrom)} to {fmtDate(v.validTo)}
                  {v.changeReason ? ` · ${v.changeReason}` : ''}
                </div>
              ))}
            </> : null}
          </>}

          {p.visitor && <>
            <Section title="Visitor day passes" />
            <div className="lg-fs-md lg-parking-workspace__line-height-16">
              {p.visitor.used} of {p.visitor.passes} used in {p.visitor.period}, {p.visitor.remaining} remaining.
              {(p.visitor.days || []).length ? <div className="lg-mt-2">
                {(p.visitor.days || []).slice(0, 12).map((d: any) => (
                  <div key={d.id} className="lg-fs-md lg-text-muted">
                    {fmtDate(d.useDate)} · {d.plate || 'no vehicle named'}{d.activatedByResident === false ? ' · activated at the counter' : ''}
                  </div>
                ))}
              </div> : null}
            </div>
          </>}

          {(p.replacements || []).length ? <>
            <Section title="Times this permit has been printed again" />
            <Lead>
              The display code never changes, so this permit is the same permit on every notice and in every note.
              What changes with each printing is the check number, which is why an earlier printing found on a
              windscreen no longer validates.
            </Lead>
            {p.replacements.map((r: any) => (
              <div key={r.id} className="lg-fs-md lg-parking-workspace__permit-drawer-box-2">
                <b>Printing {r.seq}</b> · {r.reasonLabel} · {fmtDateTime(r.createdAt)}
                {r.byResident ? ' · asked for in the app' : ''}
                <div className="lg-text-muted lg-mt-1">
                  {r.feeWaived ? `Fee waived: ${r.waiveReason}` : Number(r.feeAmount) > 0 ? `Fee ${fmtMoney(r.feeAmount)}` : 'No fee'}
                  {r.note ? ` · ${r.note}` : ''}
                </div>
              </div>
            ))}
          </> : null}

          <Section title="Registration checks against this permit" />
          {(p.checks || []).length ? p.checks.map((c: any) => (
            <div key={c.id} className="lg-fs-md lg-parking-workspace__permit-drawer-box-2">
              <span className="lg-fw-600 lg-parking-workspace__font-family-ui-monospace-sfmono-regular">{c.plate}</span>
              {' '}· {fmtDateTime(c.checkedAt)} · {(OUTCOME[c.outcome] || { label: c.outcome }).label}
              {c.checkedBy ? ` · ${c.checkedBy}` : ''}
              <div className="lg-text-muted lg-mt-1">{c.detail}</div>
            </div>
          )) : <div className="lg-text-muted lg-fs-md">No officer has checked a registration against this permit.</div>}
        </>}
      </div>
      {vehicle && p && (
        <ChangeVehicleDialog
          permitId={id}
          onClose={() => setVehicle(null)}
          onDone={() => { setVehicle(null); onChanged('The vehicle on the permit has been changed.'); setNonce((n) => n + 1); }}
        />
      )}
      {amending && p && (
        <AmendDialog
          permit={p}
          onClose={() => setAmending(null)}
          onDone={(m) => { setAmending(null); onChanged(m); setNonce((n) => n + 1); }}
        />
      )}
      {replacing && p && (
        <ReplaceDialog
          permit={p}
          onClose={() => setReplacing(null)}
          onDone={(m) => { setReplacing(null); onChanged(m); setNonce((n) => n + 1); }}
        />
      )}
    </Drawer>
  );
}

/* The five reasons, in the words the officer at the counter would use. The same
   five the resident is offered in the app, because a council reporting on why
   permits get reprinted cannot have two lists. */
const REPLACE_REASONS: { value: string; label: string }[] = [
  { value: 'lost', label: 'Lost' },
  { value: 'stolen', label: 'Stolen' },
  { value: 'damaged', label: 'Damaged or unreadable' },
  { value: 'not_delivered', label: 'Never arrived' },
  { value: 'council_error', label: 'The council printed it wrongly' },
];

/**
 * PRINT A PERMIT AGAIN.
 *
 * The price is READ BACK from the council's own configuration as soon as a
 * reason is chosen, rather than typed by the officer, because the reason
 * changes it: a council error is nil and nobody has to remember to waive it.
 * The officer sees the number before they commit to it and the resident is
 * charged what the council adopted.
 */
function ReplaceDialog({ permit, onClose, onDone }: { permit: any; onClose: () => void; onDone: (m: string) => void }) {
  const [reason, setReason] = useState('lost');
  const [note, setNote] = useState('');
  const [waive, setWaive] = useState(false);
  const [waiveReason, setWaiveReason] = useState('');
  const [quote, setQuote] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const confirm = useConfirm();

  useEffect(() => {
    let live = true;
    setQuote(null);
    api.parkReplacementQuote(permit.id, reason)
      .then((q) => { if (live) { setQuote(q); setErr(null); } })
      .catch((e: any) => { if (live) setErr(e?.message || String(e)); });
    return () => { live = false; };
  }, [permit.id, reason]);

  const free = reason === 'council_error';
  const amount = quote ? Number(quote.amount || 0) : 0;

  const save = async () => {
    if (await confirm.ask({
      title: 'Print this permit again?',
      consequence:
        'The display code stays the same, so this is still the same permit on every notice and in every note. '
        + 'The CHECK NUMBER changes, which means the permit the holder has now stops validating: it has to be '
        + 'destroyed or returned. The dates, the area and the vehicle are untouched, so the holder has not bought '
        + 'another year.'
        + (waive || free || amount <= 0 ? ' No fee is raised.' : ` A fee of ${fmtMoney(amount)} is added to the permit for the holder to pay.`),
      confirmLabel: 'Print it again',
    }) === null) return;
    setBusy(true); setErr(null);
    try {
      const r: any = await api.parkReplace(permit.id, {
        reason, note: note.trim() || null,
        waiveFee: waive, waiveReason: waive ? waiveReason.trim() : null,
      });
      onDone(
        `${permit.displayCode} is now printing ${r?.replacementSeq}. The new check number is ${r?.checkCode}, `
        + `and the number on the permit the holder has stops working.`
        + (Number(r?.feeAmount) > 0 ? ` A fee of ${fmtMoney(r.feeAmount)} has been added.` : ''));
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer width={520} title="Print the permit again" subtitle={`${permit.typeName} ${permit.displayCode}`} onClose={onClose} footer={<>
      <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
      {form.whyDisabled}
      {/* A permit that cannot be replaced loses the button rather than being
          given a dead one: the refusal is already on the screen above in the
          council's own words, and a greyed button beside it says less. */}
      {!(quote != null && quote.allowed === false) && (
        <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Working…' : 'Print it again'}</button>
      )}
    </>}>
      <div className="lg-drawer-body">
        {confirm.node}
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {form.requiredLegend}
        <div className="lg-field">
          <label className="lg-label">Why it has to be printed again<RequiredMark /></label>
          <select className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)}>
            {REPLACE_REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
          <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-parking-workspace__line-height-155">
            A category rather than a sentence, because the council reports on this: a scheme where a third of
            permits never arrived has a problem with its post, and "lost" would hide it.
          </div>
        </div>

        {quote && quote.allowed === false ? (
          <div className="lg-err lg-mb-4" role="alert">{quote.refusal}</div>
        ) : (
          <div className="lg-fs-md lg-mb-4 lg-parking-workspace__permit-drawer-card">
            {!quote ? 'Reading the council\'s price…' : free
              ? 'No charge: the council printed the permit wrongly, so nothing is raised and there is nothing to waive.'
              : !quote.configured
                ? 'This council has not set a price for replacing this kind of permit, so the reprint is free. That is a decision rather than a gap: set a replacement price on the permit rules screen if the council charges for one.'
                : <>The council charges <b>{fmtMoney(amount)}</b> to print this permit again{quote.label ? ` (${quote.label})` : ''}. It is added to the permit as a fee for the holder to pay, receipted into the same register as every other permit fee.</>}
            {quote && Number(quote.replacementSeq) > 0
              ? <div className="lg-mt-2">This permit has already been printed again {quote.replacementSeq} time{Number(quote.replacementSeq) === 1 ? '' : 's'}.</div>
              : null}
          </div>
        )}

        <div className="lg-field">
          <label className="lg-label">Anything to record about it</label>
          <textarea className="lg-input lg-parking-workspace__min-height-64px" value={note} onChange={(e) => setNote(e.target.value)}
            placeholder="Came to the counter with the damaged permit and handed it in." />
        </div>

        {!free && quote?.configured && amount > 0 && (
          <>
            <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mb-3">
              <input type="checkbox" checked={waive} onChange={(e) => setWaive(e.target.checked)} />
              Waive the fee
            </label>
            {waive && (
              <div className="lg-field">
                <label className="lg-label" htmlFor={form.id('waiveReason')}>Why the fee is waived<RequiredMark /></label>
                <textarea {...form.require('waiveReason', 'Why the fee is waived', waiveReason)}
                  className="lg-input lg-parking-workspace__min-height-56px" value={waiveReason} onChange={(e) => setWaiveReason(e.target.value)}
                  placeholder="The permit was posted to the wrong unit number in September." />
                <div className="lg-fs-sm lg-text-muted lg-mt-1">
                  A waiver nobody explained is one nobody can answer for. This sentence is kept with the reprint.
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}

const PLATE_STATES = ['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT', 'OTHER'];

/**
 * AMEND AN APPLICATION THE COUNCIL IS STILL ASSESSING.
 *
 * The four declared facts the assessment relied on, and nothing else. The
 * VEHICLE is not here: it has its own dialog, which ends the old link and
 * dates the new one, and folding it into an "amend" that overwrote a field
 * would destroy the history that answers a contested infringement.
 *
 * The re-assessment runs as the officer types, so a change that would make the
 * application ineligible is refused before it is saved rather than after.
 */
function AmendDialog({ permit, onClose, onDone }: {
  permit: any; onClose: () => void; onDone: (message: string) => void;
}) {
  const [areas, setAreas] = useState<any[]>([]);
  const [areaId, setAreaId] = useState<string>(permit.areaId || '');
  const [offstreet, setOffstreet] = useState(permit.offstreetSpaces == null ? '' : String(permit.offstreetSpaces));
  const [leaseEnd, setLeaseEnd] = useState(permit.leaseEndDate ? String(permit.leaseEndDate).slice(0, 10) : '');
  const [concession, setConcession] = useState(!!permit.concession);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const paid = Number(permit.feeTotal || 0) > 0 && (permit.fees || []).some((f: any) => f.isPaid);

  useEffect(() => {
    api.parkPropertyAreas(permit.propertyId)
      .then((r: any) => setAreas(r?.candidates || []))
      .catch(() => setAreas([]));
  }, [permit.propertyId]);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r: any = await api.parkAmend(permit.id, {
        areaId: areaId || null,
        offstreetSpaces: offstreet === '' ? null : Number(offstreet),
        leaseEndDate: leaseEnd || null,
        concession,
      });
      onDone(r?.changed
        ? `The application has been amended: ${(r.changes || []).join(', ')}.${r.fee ? ` The fee is now ${fmtMoney(r.fee.amount)}.` : ''}`
        : 'Nothing on the application was different, so nothing was changed.');
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer width={520} title="Amend the application" subtitle={`${permit.typeName} ${permit.displayCode}`} onClose={onClose} footer={<>
      <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
      <button className="lg-btn" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save the amendment'}</button>
    </>}>
      <div className="lg-drawer-body">
        {err && <div className="lg-err" role="alert">{err}</div>}
        <Lead>
          These are the facts the council's assessment relied on. Changing one re-runs that assessment, so an
          amendment that would make the application ineligible is refused rather than saved. To change the VEHICLE,
          close this and use "Change the vehicle": that is a dated change, not a correction.
        </Lead>
        <div className="lg-field">
          <label className="lg-label">Parking area</label>
          <select className="lg-input" value={areaId} onChange={(e) => setAreaId(e.target.value)} disabled={paid}>
            <option value="">Not set</option>
            {areas.map((a: any) => <option key={a.areaId} value={a.areaId}>{a.name}</option>)}
          </select>
          <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-parking-workspace__line-height-155">
            {paid
              ? 'The area cannot be changed once the fee has been paid: it decides both the entitlement and the price, so re-pricing a paid permit would leave the council holding a debt or a credit that nothing explains. Refund it first, or cancel this and lodge the right one.'
              : 'Only the areas this property is actually in are offered. Changing it re-prices the application.'}
          </div>
        </div>
        <div className="lg-field">
          <label className="lg-label">Off-street parking spaces</label>
          <input className="lg-input" type="number" min={0} value={offstreet} onChange={(e) => setOffstreet(e.target.value)} placeholder="Not stated" />
        </div>
        <div className="lg-field">
          <label className="lg-label">Lease runs to</label>
          <DateInput className="lg-input" type="date" value={leaseEnd} onChange={(e) => setLeaseEnd(e.target.value)} />
        </div>
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center">
          <input type="checkbox" checked={concession} onChange={(e) => setConcession(e.target.checked)} />
          Concession price applies
        </label>
      </div>
    </Drawer>
  );
}

// ---- Raising one at the counter ---------------------------------------------
/**
 * A PARKING PERMIT RAISED BY AN OFFICER, ON BEHALF OF A RESIDENT.
 *
 * ============================================================================
 * WHY THIS SCREEN HAS TO EXIST
 * ============================================================================
 * Without it the scheme only works for people with a smartphone and an email
 * address, which is not a scheme a council can run. The people most likely to
 * need a resident parking permit — an older resident in an inner suburb, a
 * carer applying for somebody else's household — are the people least likely
 * to be holding the app. Every one of them turns up at the counter or rings,
 * and until now an officer could do nothing but tell them to go online.
 *
 * ============================================================================
 * IT IS THE SAME ASSESSMENT, DELIBERATELY
 * ============================================================================
 * The counter calls `assess` and `apply` — the same two the resident's form
 * calls, with an officer's name on the write instead of nobody's. It does not
 * get a looser path, and that is the point: a scheme with a strict online form
 * and a counter that can wave things through is two schemes, and the second one
 * is where every audit finding comes from. An officer here meets the same
 * refusals, in the same words, as the resident would have.
 *
 * What the counter DOES get that the app does not is the customer picker: the
 * resident is chosen from the register rather than taken from a session. The
 * property list is then that customer's own, so an officer cannot raise a
 * permit against a property the applicant has no connection to.
 */
function NewPermitDrawer({ onClose, onDone }: {
  onClose: () => void;
  onDone: (message: string, permitId?: string) => void;
}) {
  const [customer, setCustomer] = useState<any | null>(null);
  const [properties, setProperties] = useState<any[] | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const [types, setTypes] = useState<any[]>([]);
  const [typeId, setTypeId] = useState('');
  const [areaId, setAreaId] = useState('');
  const [offstreet, setOffstreet] = useState('');
  const [leaseEnd, setLeaseEnd] = useState('');
  const [concession, setConcession] = useState(false);
  const [plate, setPlate] = useState('');
  const [plateState, setPlateState] = useState('NSW');
  const [colour, setColour] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [el, setEl] = useState<any | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();

  useEffect(() => { api.parkTypes().then((t) => setTypes(t as any[])).catch(() => setTypes([])); }, []);

  /* The customer's OWN properties. Not a property search: an officer who can
     type any address into this box can issue a resident parking permit against
     a house the applicant has nothing to do with, and the whole module is
     built to make that impossible. */
  useEffect(() => {
    setProperties(null); setPropertyId(''); setEl(null);
    if (!customer?.customerId) { setProperties([]); return; }
    api.customerProperties(customer.customerId)
      .then((r: any) => {
        const list = (Array.isArray(r) ? r : r?.rows || []).filter((x: any) => x.isCurrent !== false);
        setProperties(list);
        if (list.length === 1) setPropertyId(list[0].propertyId || list[0].id);
      })
      .catch((e: any) => { setProperties([]); setErr(e?.message || String(e)); });
  }, [customer?.customerId]);

  /* THE SAME ASSESSMENT THE RESIDENT'S FORM RUNS, re-run whenever an answer
     that could change it changes. An eligibility answer one edit out of date is
     worse than none: the price on screen would be the price of the application
     the officer is no longer making. */
  useEffect(() => {
    if (!customer?.customerId || !propertyId || !typeId) { setEl(null); return; }
    let live = true;
    setChecking(true);
    api.parkAssess({
      customerId: customer.customerId, propertyId, permitTypeId: typeId,
      areaId: areaId || null,
      offstreetSpaces: offstreet === '' ? null : Number(offstreet),
      leaseEndDate: leaseEnd || null, concession,
      plate: plate.trim() || null, plateState,
    })
      .then((r) => { if (live) { setEl(r); setErr(null); } })
      .catch((e: any) => { if (live) { setEl(null); setErr(e?.message || String(e)); } })
      .finally(() => { if (live) setChecking(false); });
    return () => { live = false; };
  }, [customer?.customerId, propertyId, typeId, areaId, offstreet, leaseEnd, concession, plateState]);

  const type = types.find((t) => t.permitTypeId === typeId) || null;

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r: any = await api.parkApply({
        customerId: customer.customerId, propertyId, permitTypeId: typeId,
        areaId: el?.areaId || areaId || null,
        offstreetSpaces: offstreet === '' ? null : Number(offstreet),
        leaseEndDate: leaseEnd || null, concession,
        plate: plate.trim() || null, plateState,
        make: make.trim() || null, model: model.trim() || null, colour: colour.trim() || null,
        applicantName: customer.label,
      });
      onDone(`${r.permitNumber || 'The application'} has been lodged for ${customer.label}. ${r.next || ''}`.trim(), r.id);
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer width={640} title="New parking permit" subtitle="Raised at the counter, on behalf of a resident" onClose={onClose} footer={<>
      <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
      {form.whyDisabled}
      <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Lodging…' : 'Lodge the application'}</button>
    </>}>
      <div className="lg-drawer-body">
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {form.requiredLegend}

        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('customerId')}>Who it is for<RequiredMark /></label>
          <CustomerTypeahead value={customer} onChange={setCustomer} placeholder="Search the customer register…"
            field={form.require('customerId', 'Who it is for', customer ? 'y' : '')} />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">
            The permit is issued to this person and the entitlement is counted against their household. If they are
            not in the register yet, add them from the Customers screen first.
          </div>
        </div>

        {customer && (
          <div className="lg-field">
            <label className="lg-label" htmlFor={form.id('propertyId')}>Which of their properties<RequiredMark /></label>
            {properties === null ? <div className="lg-text-muted lg-fs-md">Loading their properties…</div> : (
              <>
                <select {...form.require('propertyId', 'Which of their properties', propertyId)} className="lg-input"
                  value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
                  <option value="">Choose a property…</option>
                  {properties.map((p: any) => (
                    <option key={p.propertyId || p.id} value={p.propertyId || p.id}>{p.address}{p.role ? ` — ${p.role}` : ''}</option>
                  ))}
                </select>
                {properties.length === 0 && (
                  <Lead tone="plain" className="lg-parking-workspace__lead-i2">
                    This customer is not linked to any property, so there is nothing to issue a permit against. Link
                    them to the property on the Customers or Properties screen first. That link is also what proves
                    they live there, so it is worth getting right rather than working around.
                  </Lead>
                )}
              </>
            )}
          </div>
        )}

        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('typeId')}>What kind of permit<RequiredMark /></label>
          <select {...form.require('typeId', 'What kind of permit', typeId)} className="lg-input" value={typeId}
            onChange={(e) => { setTypeId(e.target.value); setAreaId(''); }}>
            <option value="">Choose a permit type…</option>
            {types.filter((t) => t.isActive !== false).map((t) => <option key={t.permitTypeId} value={t.permitTypeId}>{t.name}</option>)}
          </select>
          {type?.eligibilityText ? <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-parking-workspace__line-height-155">{type.eligibilityText}</div> : null}
        </div>

        {/* The ambiguity is put to the officer exactly as it is put to the
            resident, rather than being resolved by whichever area the query
            returned first. */}
        {el?.needsAreaChoice && (el.areaCandidates || []).length > 0 && (
          <div className="lg-field">
            <label className="lg-label" htmlFor={form.id('areaId')}>Which parking area<RequiredMark /></label>
            <select {...form.require('areaId', 'Which parking area', areaId)} className="lg-input" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
              <option value="">Choose the area…</option>
              {el.areaCandidates.map((a: any) => <option key={a.areaId} value={a.areaId}>{a.signText ? `${a.name} — ${a.signText}` : a.name}</option>)}
            </select>
            <div className="lg-fs-sm lg-mt-1 lg-parking-workspace__new-permit-drawer-box">
              {el.notices?.[0] || 'This street is in more than one permit area, so somebody has to say which one this address is in.'}
            </div>
          </div>
        )}

        {/* Only the questions this council's own rule for this area makes
            matter. A counter form that asks everybody about their garage
            because three streets have a rule about garages is a form most
            answers are wrong on. */}
        {el && el.offstreetRule !== 'ignore' && (
          <div className="lg-field">
            <label className="lg-label">Off-street parking spaces at the property</label>
            <input className="lg-input" type="number" min={0} value={offstreet} onChange={(e) => setOffstreet(e.target.value)} placeholder="0" />
            <div className="lg-fs-sm lg-text-muted lg-mt-1">
              {el.offstreetRule === 'refuse'
                ? 'In this area a permit is issued only where the property has no off-street parking. A garage, a carport or a hardstand all count.'
                : el.offstreetRule === 'reduce'
                  ? `In this area the household's entitlement is reduced by one for each off-street space. A garage, a carport or a hardstand all count.${el.maxPerHousehold != null && el.allowance != null && el.offstreetReduction > 0 ? ` ${el.maxPerHousehold} allowed, ${el.offstreetReduction} taken off, ${el.allowance} left.` : ''}`
                  : 'Recorded with the application. It does not by itself refuse a permit.'}
            </div>
          </div>
        )}
        {el && el.minLeaseMonths != null && (
          <div className="lg-field">
            <label className="lg-label">If they rent, when the lease runs to</label>
            <DateInput className="lg-input" type="date" value={leaseEnd} onChange={(e) => setLeaseEnd(e.target.value)} />
            <div className="lg-fs-sm lg-text-muted lg-mt-1">
              The council needs at least {el.minLeaseMonths} month{el.minLeaseMonths === 1 ? '' : 's'} left to run. Leave blank for an owner.
            </div>
          </div>
        )}
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mb-4">
          <input type="checkbox" checked={concession} onChange={(e) => setConcession(e.target.checked)} />
          They hold a pensioner or concession card
        </label>

        {type?.needsVehicle && <>
          <Section title="The vehicle" />
          <div className="lg-field">
            <label className="lg-label" htmlFor={form.id('plate')}>Registration number<RequiredMark /></label>
            <input {...form.require('plate', 'Registration number', plate)} className="lg-input lg-uppercase lg-parking-workspace__font-family-ui-monospace-sfmono-regular"
              value={plate} onChange={(e) => setPlate(e.target.value)} maxLength={10} autoComplete="off" />
          </div>
          <div className="lg-grid lg-gap-3 lg-parking-workspace__div-i3">
            <div className="lg-field">
              <label className="lg-label">State</label>
              <select className="lg-input" value={plateState} onChange={(e) => setPlateState(e.target.value)}>
                {PLATE_STATES.map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </div>
            <div className="lg-field"><label className="lg-label">Colour</label><input className="lg-input" value={colour} onChange={(e) => setColour(e.target.value)} /></div>
            <div className="lg-field"><label className="lg-label">Make</label><input className="lg-input" value={make} onChange={(e) => setMake(e.target.value)} /></div>
            <div className="lg-field"><label className="lg-label">Model</label><input className="lg-input" value={model} onChange={(e) => setModel(e.target.value)} /></div>
          </div>
        </>}

        {checking ? <div className="lg-text-muted lg-fs-md">Checking the council's records…</div> : null}
        {el && !checking && <Eligibility el={el} />}
      </div>
    </Drawer>
  );
}

/**
 * The assessment, drawn the same way for the counter and for an amendment.
 *
 * It is a component rather than two copies because the words are the argument:
 * a refusal carries the COUNCIL'S OWN SENTENCE, and an officer reading a
 * different wording from the one the resident was shown cannot answer the
 * telephone call about it.
 */
function Eligibility({ el }: { el: any }) {
  const good = el.eligible;
  return (
    <div className={`lg-fs-md lg-mt-1 lg-parking-workspace__eligibility-box lg-parking-workspace__div-i4 ${(good) ? 'lg-parking-workspace__div-i4--v1a' : 'lg-parking-workspace__div-i4--v1b'}`} style={cssVars({ '--lg-parking-workspace-i4-border': cssPx(`1px solid ${good ? 'var(--lg-green-250)' : 'var(--lg-red-200)'}`) })} role="status">
      {good ? <>
        <div className="lg-fw-700 lg-mb-1 lg-parking-workspace__color-green-800-2">This permit can be issued.</div>
        {el.areaName ? <div>Area: {el.areaName}</div> : null}
        <div>
          Permit {el.householdSeq} for this household{el.maxPerHousehold != null ? ` of ${el.maxPerHousehold} allowed` : ''}
          {el.held > 0 ? `, and they already hold ${el.held}` : ''}.
        </div>
        <div>{Number(el.fee?.amount) > 0 ? `Fee: ${fmtMoney(el.fee.amount)}${el.fee.label ? ` — ${el.fee.label}` : ''}` : 'No fee for this permit.'}</div>
        {el.verification ? <div className="lg-mt-1"><b>Address:</b> {el.verification.residentText || METHOD_LABEL[el.verification.method] || el.verification.method}</div> : null}
        {(el.notices || []).map((n: string, i: number) => <div key={i} className="lg-mt-1">{n}</div>)}
      </> : <>
        <div className="lg-fw-700 lg-mb-1 lg-parking-workspace__color-red-700-2">This permit cannot be issued for that address.</div>
        {(el.reasons || []).map((r: string, i: number) => <div key={i}>{r}</div>)}
      </>}
    </div>
  );
}

function ChangeVehicleDialog({ permitId, onClose, onDone }: { permitId: string; onClose: () => void; onDone: () => void }) {
  const [plate, setPlate] = useState('');
  const [state, setState] = useState('NSW');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [colour, setColour] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.parkChangeVehicle(permitId, {
        plate, plateState: state, make: make.trim() || null, model: model.trim() || null,
        colour: colour.trim() || null, reason: reason.trim() || null,
      });
      onDone();
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer width={480} title="Change the vehicle on this permit" onClose={onClose} footer={<>
      <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
      {form.whyDisabled}
      <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Change the vehicle'}</button>
    </>}>
      <div className="lg-drawer-body">
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {form.requiredLegend}
        <div className="lg-fs-md lg-mb-4 lg-parking-workspace__permit-drawer-card">
          The vehicle that is covered now is ENDED rather than overwritten, so the permit can still answer what was
          covered on an earlier date. That is what a contested infringement turns on.
        </div>
        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('plate')}>Registration number<RequiredMark /></label>
          <input {...form.require('plate', 'Registration number', plate)} className="lg-input lg-uppercase lg-parking-workspace__font-family-ui-monospace-sfmono-regular"
            value={plate} onChange={(e) => setPlate(e.target.value)} maxLength={10} autoComplete="off" />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">Spaces and dashes make no difference: the comparison ignores them.</div>
        </div>
        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('plateState')}>State<RequiredMark /></label>
          <select {...form.require('plateState', 'State', state)} className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>
            {PLATE_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div className="lg-grid lg-gap-3 lg-parking-workspace__div-i5">
          <div className="lg-field"><label className="lg-label">Colour</label><input className="lg-input" value={colour} onChange={(e) => setColour(e.target.value)} /></div>
          <div className="lg-field"><label className="lg-label">Make</label><input className="lg-input" value={make} onChange={(e) => setMake(e.target.value)} /></div>
          <div className="lg-field"><label className="lg-label">Model</label><input className="lg-input" value={model} onChange={(e) => setModel(e.target.value)} /></div>
        </div>
        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('reason')}>Why it changed<RequiredMark /></label>
          <input {...form.require('reason', 'Why it changed', reason)} className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="Sold the car, corrected a typo, replacement vehicle" />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">
            Recorded against the change. "Sold the car" and "fixed a typo" are different events and the history
            should not read as one unexplained swap.
          </div>
        </div>
      </div>
    </Drawer>
  );
}

// ---- The verification queue -------------------------------------------------
function VerificationQueue({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [method, setMethod] = useState('');
  const [nonce, setNonce] = useState(0);
  const flash = useFlash('lg-mb-3');

  useEffect(() => {
    setRows(null);
    api.parkVerifications().then((r) => { setRows(r as any[]); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  }, [nonce]);

  const shown = useMemo(() => (rows || []).filter((r) => !method || r.method === method), [rows, method]);

  const cols: GridCol[] = [
    {
      key: 'customerName', label: 'Applicant', width: 190,
      filterCell: null,
    },
    { key: 'address', label: 'Address', filterCell: null },
    {
      key: 'method', label: 'How it is being proved', width: 230,
      filterCell: <select className="lg-filter-input lg-parking-workspace__cell-ctl" value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Filter by how the address is being proved">
        <option value="">Every method</option>
        {Object.entries(METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>,
      render: (r: any) => <div>
        <div>{METHOD_LABEL[r.method] || r.method}</div>
        {r.method === 'posted_code' ? <div className={`lg-fs-sm ${(r.codePostedAt) ? 'lg-parking-workspace__div-i6--v1a' : 'lg-parking-workspace__div-i6--v1b'}`}>
          {r.codePostedAt ? `Posted ${fmtDate(r.codePostedAt)}` : 'The letter has not been marked as posted'}
        </div> : null}
        {r.method === 'document' ? <div className="lg-fs-sm lg-text-muted">
          {r.documents} supplied, {r.documentsAccepted} accepted
        </div> : null}
      </div>,
    },
    { key: 'likelyArea', label: 'Area', width: 160, filterCell: null, render: (r: any) => r.likelyArea || <span className="lg-text-muted">Not resolved</span> },
    { key: 'permitNumber', label: 'Permit', width: 130, filterCell: null },
    { key: 'createdAt', label: 'Waiting since', width: 130, filterCell: null, render: (r: any) => fmtDate(r.createdAt) },
  ];

  return (
    <div className="lg-p-5">
      {flash.flashRegion}
      <Lead>
        <b>Only the applications the council has to decide reach this queue.</b> Where the council's own rates record
        or property register already names the applicant at the address, the address is proved from that record and
        nothing is asked for: a council that holds the rates record and then asks the ratepayer to prove they live
        there is asking for something it already has.
      </Lead>
      <DataGrid
        gridId="parking-verifications"
        columns={cols}
        rows={shown}
        serverFiltered
        error={err}
        actions={[{ label: 'Open', onClick: (r) => setOpenId(r.id) }]}
        onRowClick={(r) => setOpenId(r.id)}
        empty={emptyState('Nothing is waiting to be verified.', 'An application arrives here only where the council’s own records cannot prove the applicant lives at the address.')}
      />
      {openId && (
        <VerificationDrawer
          id={openId}
          canEdit={canEdit}
          canConfig={canConfig}
          onClose={() => setOpenId(null)}
          onChanged={(m) => { flash.setFlash(m); setNonce((n) => n + 1); setOpenId(null); }}
        />
      )}
    </div>
  );
}

function VerificationDrawer({ id, canEdit, canConfig, onClose, onChanged }: {
  id: string; canEdit: boolean; canConfig: boolean; onClose: () => void; onChanged: (m: string) => void;
}) {
  const [v, setV] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [basis, setBasis] = useState('');
  const [reason, setReason] = useState('');
  const [docs, setDocs] = useState<Record<string, { accepted?: boolean; note?: string }>>({});
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);
  const form = useDialogForm();

  useEffect(() => {
    api.parkVerification(id).then((r) => { setV(r); setErr(null); })
      .catch((e: any) => setErr(e?.message || String(e)));
  }, [id, nonce]);

  const decide = async (verified: boolean) => {
    setBusy(true); setErr(null);
    try {
      await api.parkDecide(id, {
        verified,
        basis: verified ? basis.trim() : undefined,
        reason: verified ? undefined : reason.trim(),
        documents: Object.entries(docs).map(([docId, d]) => ({ id: docId, accepted: d.accepted === true, note: d.note || null })),
      });
      onChanged(verified ? 'The address has been verified.' : 'The documents were not accepted, and the applicant has been told why.');
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  const raise = async () => {
    setBusy(true); setErr(null);
    try {
      const r: any = await api.parkRaisePostCode(id);
      /* THE CODE IS SHOWN ONCE, HERE, to the officer preparing the letter, and
         is never stored in a readable form: only a hash is kept, exactly as a
         password is. An officer who loses it raises another. */
      setCode(r.code);
      setNonce((n) => n + 1);
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  const markPosted = async () => {
    setBusy(true); setErr(null);
    try { await api.parkMarkPosted(id); onChanged('The letter has been marked as posted.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  const isDoc = v?.method === 'document';
  const isPost = v?.method === 'posted_code';

  return (
    <Drawer
      width={620}
      title="Does this person live at this address?"
      subtitle={v ? `${v.customerName} · ${v.address}` : undefined}
      onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {canEdit && isDoc && <>
          {form.whyDisabled}
          <button className="lg-btn--ghost" onClick={() => decide(false)} disabled={busy}>Not accepted</button>
          <button {...form.saveButton(() => decide(true), { busy })} className="lg-btn">{busy ? 'Saving…' : 'Verify the address'}</button>
        </>}
        {canEdit && isPost && v && v.codeHash == null && canConfig && <button className="lg-btn" onClick={raise} disabled={busy}>Raise a code for the letter</button>}
        {canEdit && isPost && v && v.code_posted_at == null && v.code_expires_at != null && <button className="lg-btn" onClick={markPosted} disabled={busy}>The letter has gone in the post</button>}
      </>}
    >
      <div className="lg-drawer-body">
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {!v ? (err ? null : <div className="lg-text-muted">Loading…</div>) : <>
          <Row label="How it is being proved">{METHOD_LABEL[v.method] || v.method}</Row>
          <Row label="Waiting since">{fmtDateTime(v.created_at)}</Row>
          {v.offstreet_spaces != null ? <Row label="Off-street spaces declared">{v.offstreet_spaces}</Row> : null}
          {v.lease_end_date ? <Row label="Lease runs to">{fmtDate(v.lease_end_date)}</Row> : null}

          {isPost && <>
            <Section title="The posted code" />
            <Lead>
              A code posted to the property is the one address check a forged document cannot beat, because it tests
              possession of the letterbox rather than possession of a PDF. It costs a letter and a mail run, which is
              why it is not the default.
            </Lead>
            {code ? <div className="lg-mb-3 lg-parking-workspace__verification-drawer-card" role="status">
              <div className="lg-fs-md lg-fw-600 lg-parking-workspace__color-green-750-3">Put this code in the letter. It is shown once.</div>
              <div className="lg-fw-800 lg-mt-2 lg-parking-workspace__verification-drawer-box">{code}</div>
              <div className="lg-fs-sm lg-text-muted lg-mt-2 lg-parking-workspace__line-height-155">
                Only a hash of it is kept, exactly as a password is, so nobody can read it back out of the system
                later. If it is lost before the letter goes out, raise another.
              </div>
            </div> : null}
            <Row label="Code raised">{v.code_expires_at ? `Expires ${fmtDate(v.code_expires_at)}` : 'Not yet raised'}</Row>
            <Row label="Letter posted">{v.code_posted_at ? fmtDate(v.code_posted_at) : <span className="lg-parking-workspace__color-red-650-5">Not marked as posted</span>}</Row>
            <Row label="Attempts used">{v.code_attempts || 0} of 5</Row>
            {v.code_confirmed_at ? <Row label="Confirmed">{fmtDateTime(v.code_confirmed_at)}</Row> : null}
          </>}

          {isDoc && <>
            <Section title="What the applicant supplied" />
            {(v.evidence || []).length ? v.evidence.map((e: any) => (
              <div key={e.id} className="lg-mb-3 lg-parking-workspace__verification-drawer-card-2">
                <div className="lg-fw-600 lg-fs-md">{e.kindName || e.kind}</div>
                <div className="lg-fs-sm lg-text-muted lg-mt-1">
                  Proves {e.proves}{e.documentDate ? ` · dated ${fmtDate(e.documentDate)}` : ''} · added {fmtDate(e.createdAt)}
                </div>
                {canEdit && <div className="lg-mt-2 lg-flex lg-gap-4 lg-items-center lg-wrap">
                  <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center">
                    <input type="radio" name={`doc-${e.id}`} checked={docs[e.id]?.accepted === true}
                      onChange={() => setDocs({ ...docs, [e.id]: { ...docs[e.id], accepted: true } })} />
                    Accepted
                  </label>
                  <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center">
                    <input type="radio" name={`doc-${e.id}`} checked={docs[e.id]?.accepted === false}
                      onChange={() => setDocs({ ...docs, [e.id]: { ...docs[e.id], accepted: false } })} />
                    Not accepted
                  </label>
                  <input className="lg-flex-1 lg-filter-input lg-parking-workspace__cell-ctl lg-parking-workspace__input-i7" placeholder="Note about this document"
                    value={docs[e.id]?.note || ''} onChange={(ev) => setDocs({ ...docs, [e.id]: { ...docs[e.id], note: ev.target.value } })}
                    aria-label={`Note about the ${e.kindName || e.kind}`} />
                </div>}
              </div>
            )) : <div className="lg-text-muted lg-fs-md">Nothing has been supplied yet.</div>}

            {/* EACH DOCUMENT GETS ITS OWN OUTCOME, so "the lease was fine and
                the bill named somebody else" survives as two facts rather than
                as one refusal nobody can unpick a year later. */}
            <Section title="The decision" />
            <div className="lg-field">
              <label className="lg-label" htmlFor={form.id('basis')}>What you relied on<RequiredMark /></label>
              <textarea {...form.require('basis', 'What you relied on', basis)} className="lg-input lg-parking-workspace__min-height-64px"
                value={basis} onChange={(e) => setBasis(e.target.value)}
                placeholder="Lease in the applicant's name to 30 June 2027, and an electricity account at the same address" />
              <div className="lg-fs-sm lg-text-muted lg-mt-1">
                Required to verify. A verified address with nothing written against it cannot be audited, and this
                sentence is what somebody reads in two years when asked why the permit was issued.
              </div>
            </div>
            <div className="lg-field">
              <label className="lg-label">Why it was not accepted</label>
              <textarea className="lg-input lg-parking-workspace__min-height-56px" value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder="The electricity account is in another name and the lease has expired" />
              <div className="lg-fs-sm lg-text-muted lg-mt-1">
                Required to refuse, because the applicant is shown this sentence and "not accepted" on its own is a
                door rather than an answer.
              </div>
            </div>
          </>}
        </>}
      </div>
    </Drawer>
  );
}

// ---- The officer's check ----------------------------------------------------
function PlateCheck({ canEnforce }: { canEnforce: boolean }) {
  const [plate, setPlate] = useState('');
  const [state, setState] = useState('NSW');
  const [areaId, setAreaId] = useState('');
  const [areas, setAreas] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [r, setR] = useState<any>(null);

  useEffect(() => {
    if (!canEnforce) return;
    api.parkCheckAreas().then((a) => setAreas(a as any[])).catch(() => setAreas([]));
  }, [canEnforce]);

  const run = async () => {
    if (!plate.trim()) { setErr('Enter a registration number.'); return; }
    setBusy(true); setErr(null); setR(null);
    try { setR(await api.parkCheck({ plate, state, areaId: areaId || null })); }
    catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  if (!canEnforce) {
    return <div className="lg-p-5">
      <div className="lg-err" role="alert">
        Checking a registration against a parking permit needs the "Check a number plate against a parking permit"
        permission. Ask an administrator to add it to your role.
      </div>
    </div>;
  }

  const o = r ? (OUTCOME[r.outcome] || { label: r.outcome, tone: 'warn' as const }) : null;
  const tone = o?.tone === 'good' ? { bg: 'var(--lg-grey-50-8)', edge: 'var(--lg-green-750-3)', fg: 'var(--lg-green-800-2)' }
    : o?.tone === 'warn' ? { bg: 'var(--lg-grey-50-2)', edge: 'var(--lg-amber-550)', fg: 'var(--lg-amber-750-4)' }
      : { bg: 'var(--lg-grey-50-11)', edge: 'var(--lg-red-550-2)', fg: 'var(--lg-red-700-2)' };

  return (
    <div className="lg-p-5 lg-parking-workspace__max-width-620px">
      {/* ONE BIG BOX AND ONE BIG ANSWER. This screen is used standing at a kerb,
          on a phone, in sunlight, with one hand. Everything else on it is in
          service of those four facts. */}
      <div className="lg-p-5 lg-parking-workspace__plate-check-card">
        <label className="lg-label lg-fs-md" htmlFor="pk-plate">Registration number</label>
        <input id="pk-plate" value={plate} onChange={(e) => setPlate(e.target.value)} maxLength={10}
          autoComplete="off" autoCapitalize="characters" spellCheck={false}
          onKeyDown={(e) => { if (e.key === 'Enter') run(); }}
          className="lg-input lg-fw-800 lg-text-center lg-uppercase lg-parking-workspace__plate-check-input" />
        <div className="lg-grid lg-gap-3 lg-mt-3 lg-parking-workspace__div-i8">
          <div>
            <label className="lg-label" htmlFor="pk-state">State</label>
            <select id="pk-state" className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>
              {PLATE_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className="lg-label" htmlFor="pk-area">The area you are standing in</label>
            <select id="pk-area" className="lg-input" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
              <option value="">Not stated</option>
              {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
        </div>
        <div className="lg-fs-sm lg-text-muted lg-mt-2 lg-parking-workspace__line-height-155">
          Naming the area makes the answer stronger: a permit that is current for a different zone is reported as
          the wrong area rather than as valid.
        </div>
        <button className="lg-btn lg-w-full lg-mt-4 lg-fs-lg lg-parking-workspace__padding-sp-3-0" onClick={run} disabled={busy}>
          {busy ? 'Checking…' : 'Check this registration'}
        </button>
      </div>

      {err && <div className="lg-err lg-mt-4" role="alert">{err}</div>}

      {r && (
        <div className="lg-mt-4 lg-parking-workspace__plate-check-box lg-parking-workspace__div-i9" style={cssVars({ '--lg-parking-workspace-i9-background': cssPx(tone.bg), '--lg-parking-workspace-i9-border': cssPx(`2px solid ${tone.edge}`) })} role="status" aria-live="polite">
          <div className="lg-fs-md lg-fw-700 lg-uppercase lg-parking-workspace__letter-spacing-06px lg-parking-workspace__div-i10" style={cssVars({ '--lg-parking-workspace-i10-color': cssPx(tone.fg) })}>{o?.label}</div>
          <div className="lg-fw-800 lg-parking-workspace__plate-check-box-2">{r.plate}</div>
          <div className="lg-fs-base lg-text-ink lg-parking-workspace__line-height-16">{r.detail}</div>
          {r.permit && <div className="lg-mt-3 lg-pt-3 lg-fs-md lg-parking-workspace__line-height-17 lg-parking-workspace__div-i11" style={cssVars({ '--lg-parking-workspace-i11-border-top': cssPx(`1px solid ${alpha(tone.edge, 0x33 / 255)}`) })}>
            <div><b>{r.permit.typeName}</b> {r.permit.displayCode}</div>
            {r.permit.areaName ? <div>{r.permit.areaName}</div> : null}
            {r.permit.signText ? <div className="lg-text-muted">The sign reads: {r.permit.signText}</div> : null}
            <div>
              Issued against {[r.permit.colour, r.permit.make, r.permit.model].filter(Boolean).join(' ') || 'a vehicle'}
              {' '}({r.permit.plate} {r.permit.plateState})
            </div>
            {r.permit.expiryDate ? <div>Current to {fmtDate(r.permit.expiryDate)}</div> : null}
          </div>}
          {/* THE ANSWER CARRIES NO PERSON. No name, no address, no household and
              no other permit: a parking officer enforcing a sign does not need
              to know who lives there, and an enforcement contractor given a
              council login must not be able to read the ratepayer register. */}
          {(r.areas || []).length > 1 && !areaId ? <div className="lg-mt-3 lg-fs-md lg-text-muted">
            This vehicle holds a current permit for: {(r.areas as any[]).map((a) => a.areaName).join(', ')}.
          </div> : null}
          <div className="lg-mt-3 lg-fs-sm lg-text-muted">
            This check has been recorded with your name, the time and the answer above.
          </div>
        </div>
      )}

      <CodeCheck />
    </div>
  );
}

/**
 * THE OTHER CHECK: the number printed on the permit.
 *
 * The plate lookup above is the one to use and this is deliberately below it,
 * because the plate needs nothing from the driver and this needs the permit in
 * somebody's hand. It is for the two cases the plate cannot serve: a resident
 * holding a permit up at a counter, and an officer with a permit in front of
 * them and a vehicle whose plate they cannot read.
 *
 * It answers in one sentence and names nobody, so a number read off a
 * windscreen cannot be turned into a way of finding out who lives where.
 */
function CodeCheck() {
  const [open, setOpen] = useState(false);
  const [displayCode, setDisplayCode] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [r, setR] = useState<any>(null);

  const run = async () => {
    if (!displayCode.trim() || !code.trim()) { setErr('Enter both the permit code and the check number printed on it.'); return; }
    setBusy(true); setErr(null); setR(null);
    try { setR(await api.parkCheckCode({ displayCode: displayCode.trim(), code: code.trim() })); }
    catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  const tone = !r ? null : r.valid && r.current
    ? { bg: 'var(--lg-grey-50-8)', edge: 'var(--lg-green-750-3)', fg: 'var(--lg-green-800-2)', label: 'VALID' }
    : r.valid
      ? { bg: 'var(--lg-grey-50-2)', edge: 'var(--lg-amber-550)', fg: 'var(--lg-amber-750-4)', label: 'THIS COUNCIL\'S PERMIT, NOT CURRENT' }
      : { bg: 'var(--lg-grey-50-11)', edge: 'var(--lg-red-550-2)', fg: 'var(--lg-red-700-2)', label: 'DOES NOT MATCH' };

  return (
    <div className="lg-mt-5 lg-parking-workspace__plate-check-card">
      <button
        className="lg-btn--ghost lg-w-full lg-text-left lg-fs-base lg-parking-workspace__padding-sp-3-sp-4 lg-parking-workspace__button-i12"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? '▾' : '▸'} Check the number printed on a permit instead
      </button>
      {open && (
        <div className="lg-parking-workspace__padding-0-sp-4-sp-4">
          <Lead>
            For a permit somebody is holding, where the registration lookup cannot help. Both numbers are on the
            permit: the code in large type and the check number beside it. A permit that has been printed again has
            a new check number, so an older printing will not validate.
          </Lead>
          <div className="lg-grid lg-gap-3 lg-parking-workspace__div-i13">
            <div>
              <label className="lg-label" htmlFor="pk-dc">Permit code</label>
              <input id="pk-dc" className="lg-input lg-uppercase lg-parking-workspace__font-family-ui-monospace-sfmono-regular"
                value={displayCode} onChange={(e) => setDisplayCode(e.target.value)} maxLength={20}
                autoComplete="off" spellCheck={false} placeholder="P123-45678"
                onKeyDown={(e) => { if (e.key === 'Enter') run(); }} />
            </div>
            <div>
              <label className="lg-label" htmlFor="pk-cc">Check number</label>
              <input id="pk-cc" className="lg-input lg-parking-workspace__font-family-ui-monospace-sfmono-regular" inputMode="numeric"
                value={code} onChange={(e) => setCode(e.target.value)} maxLength={10}
                autoComplete="off" spellCheck={false} placeholder="000000"
                onKeyDown={(e) => { if (e.key === 'Enter') run(); }} />
            </div>
          </div>
          <button className="lg-btn lg-w-full lg-mt-3" onClick={run} disabled={busy}>
            {busy ? 'Checking…' : 'Check this permit'}
          </button>
          {err && <div className="lg-err lg-mt-3" role="alert">{err}</div>}
          {r && tone && (
            <div className="lg-mt-4 lg-parking-workspace__code-check-box lg-parking-workspace__div-i14" style={cssVars({ '--lg-parking-workspace-i14-background': cssPx(tone.bg), '--lg-parking-workspace-i14-border': cssPx(`2px solid ${tone.edge}`) })} role="status" aria-live="polite">
              <div className="lg-fs-md lg-fw-700 lg-uppercase lg-parking-workspace__letter-spacing-06px lg-parking-workspace__div-i15" style={cssVars({ '--lg-parking-workspace-i15-color': cssPx(tone.fg) })}>{tone.label}</div>
              <div className="lg-fs-base lg-text-ink lg-mt-2 lg-parking-workspace__line-height-16">{r.detail}</div>
              {r.valid && Number(r.printing) > 0
                ? <div className="lg-mt-2 lg-fs-md lg-text-muted">This is printing {r.printing} of the permit.</div>
                : null}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---- The check log ----------------------------------------------------------
function CheckLog({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [plate, setPlate] = useState('');
  const [q, setQ] = useState('');
  const [nonce, setNonce] = useState(0);
  const flash = useFlash('lg-mb-3');
  const confirm = useConfirm();

  useEffect(() => {
    setRows(null);
    api.parkChecks({ plate: q || undefined, limit: 300 }).then((r) => { setRows(r as any[]); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  }, [q, nonce]);

  /* ---- REMOVING A CHECK, WHICH IS NOT THE SAME AS LOSING IT -------------
     This register exists so that a contested infringement is a record rather
     than an argument, and the person with the strongest motive to tidy it is
     the officer whose check is being questioned. So the row leaves the list an
     officer reads and nothing is actually lost: the deletion lands in the audit
     trail with the whole row, the officer who did it, the time and the reason.

     It also sits behind the CONFIGURATION permission rather than the
     enforcement one. An officer at the kerb creates checks all day and cannot
     remove one, which is the separation that makes the register worth
     anything. */
  const remove = async (r: any) => {
    const reason = await confirm.ask({
      title: `Remove the check on ${r.plate}?`,
      consequence:
        'This register is what a contested infringement is defended from: it holds what an officer was shown at the '
        + 'moment they looked. The check will stop appearing here. It is NOT destroyed: it is kept in the audit trail '
        + 'with the whole record, your name, the time and the reason you give, so it can still be produced.',
      confirmLabel: 'Remove it from the register',
      danger: true,
      reason: {
        label: 'Why it is being removed',
        hint: 'Kept with the check in the audit trail.',
        required: true,
        requiredMessage: 'Say why it is being removed. A row leaving a register of evidence without a reason is the one thing nobody can explain later.',
      },
    });
    if (reason == null) return;
    try {
      const out: any = await api.parkDeleteCheck(r.id, reason);
      flash.setFlash(out?.note || 'The check has been removed from the register.');
      setNonce((n) => n + 1);
    } catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); }
  };

  const cols: GridCol[] = [
    {
      key: 'plate', label: 'Registration', width: 150,
      filterCell: <input className="lg-filter-input lg-parking-workspace__cell-ctl-2" placeholder="Registration"
        value={plate} onChange={(e) => setPlate(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') setQ(plate); }}
        onBlur={() => setQ(plate)} aria-label="Find the checks against one registration number" />,
      render: (r: any) => <span className="lg-fw-600 lg-parking-workspace__font-family-ui-monospace-sfmono-regular">{r.plate}</span>,
    },
    { key: 'checkedAt', label: 'When', width: 160, filterCell: null, render: (r: any) => fmtDateTime(r.checkedAt) },
    {
      key: 'outcome', label: 'Answer given', width: 160, filterCell: null,
      render: (r: any) => <StatusChip
        status={r.outcome === 'valid' || r.outcome === 'valid_visitor' ? 'active' : r.outcome === 'not_found' || r.outcome === 'suspended' ? 'refused' : 'expired'}
        label={(OUTCOME[r.outcome] || { label: r.outcome }).label} />,
    },
    { key: 'areaName', label: 'Area', width: 160, filterCell: null, render: (r: any) => r.areaName || <span className="lg-text-muted">Not stated</span> },
    { key: 'checkedBy', label: 'Officer', width: 160, filterCell: null },
    { key: 'permitNumber', label: 'Permit', width: 130, filterCell: null },
    { key: 'detail', label: 'What the officer was shown', filterCell: null },
  ];

  return (
    <div className="lg-p-5">
      {flash.flashRegion}
      {confirm.node}
      <div className="lg-fs-md lg-mb-4 lg-parking-workspace__check-log-card">
        <b>What the officer was SHOWN, not what is true now.</b> The answer is stored with the check, so a permit
        suspended this morning does not change what an officer was told last week. That is what makes this register
        usable when an infringement is contested.
        {canConfig ? <div className="lg-mt-2">
          A check can be removed from this list, with a reason, and is kept in the audit trail when it is. An officer
          who can check a registration cannot remove one.
        </div> : null}
      </div>
      <DataGrid
        gridId="parking-checks"
        columns={cols}
        rows={rows || []}
        serverFiltered
        error={err}
        actions={canConfig ? [{ label: 'Remove from the register', onClick: remove, danger: true }] : undefined}
        empty={emptyState('No registration has been checked yet.', 'Every check a parking officer makes is recorded here with the answer it gave.')}
      />
    </div>
  );
}

// ---- Areas and street mappings ---------------------------------------------
function AreasConfig({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [streetsFor, setStreetsFor] = useState<any | null>(null);
  const [nonce, setNonce] = useState(0);
  const flash = useFlash('lg-mb-3');
  const confirm = useConfirm();

  useEffect(() => {
    setRows(null);
    api.parkAreas().then((r) => { setRows(r as any[]); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  }, [nonce]);

  const remove = async (a: any) => {
    const go = await confirm.ask({
      title: `Remove ${a.name}?`,
      consequence: 'The area and its street mappings are deleted. An area that any permit names cannot be removed, because that would leave the permit valid nowhere; the server refuses it and says so.',
      confirmLabel: 'Remove the area',
      danger: true,
    });
    if (go == null) return;
    try { await api.parkDeleteArea(a.id); flash.setFlash(`${a.name} has been removed.`); setNonce((n) => n + 1); }
    catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); }
  };

  const cols: GridCol[] = [
    { key: 'name', label: 'Area', width: 220, render: (r: any) => <div><div className="lg-fw-600">{r.name}</div><div className="lg-fs-sm lg-text-muted">{r.code}</div></div> },
    { key: 'signText', label: 'What the sign reads', render: (r: any) => r.signText || <span className="lg-text-muted">Not recorded</span> },
    { key: 'streetCount', label: 'Streets', align: 'right', width: 90 },
    {
      key: 'segmentsNeedingReview', label: 'Need a person', align: 'right', width: 120,
      render: (r: any) => Number(r.segmentsNeedingReview) > 0
        ? <span className="lg-fw-600 lg-parking-workspace__color-red-650-5">{r.segmentsNeedingReview}</span>
        : <span className="lg-text-muted">0</span>,
    },
    { key: 'activePermits', label: 'Current permits', align: 'right', width: 130 },
    { key: 'isActive', label: 'In use', width: 90, render: (r: any) => r.isActive ? 'Yes' : 'No' },
  ];

  return (
    <div className="lg-p-5">
      {flash.flashRegion}
      {confirm.node}
      <Lead>
        <b>An area is a list of streets, and part of a street is a list too.</b> A whole street, a house-number range
        within a street, or one side of it. Where two areas both claim a street, the application says so and asks
        rather than guessing: a resident put in the wrong zone has a permit that is valid where they do not park.
        The "need a person" column counts the mappings described in words and not in numbers, which cannot place an
        address on their own.
      </Lead>
      <DataGrid
        gridId="parking-areas"
        columns={cols}
        rows={rows || []}
        error={err}
        createLabel={canConfig ? 'New area' : undefined}
        onCreate={canConfig ? () => setEdit({}) : undefined}
        actions={[
          { label: 'Streets in this area', onClick: (r) => setStreetsFor(r) },
          ...(canConfig ? [
            { label: 'Edit', onClick: (r: any) => setEdit(r) },
            { label: 'Remove', onClick: remove, danger: true },
          ] as GridAction[] : []),
        ]}
        onRowClick={(r) => setStreetsFor(r)}
        empty={emptyState('No parking areas have been drawn.', 'An area is the zone a permit is valid in, and the words on its sign. Nothing can be issued until at least one exists.')}
      />
      {edit && <AreaDialog area={edit} onClose={() => setEdit(null)} onDone={(m) => { setEdit(null); flash.setFlash(m); setNonce((n) => n + 1); }} />}
      {streetsFor && <AreaStreets area={streetsFor} canConfig={canConfig} onClose={() => { setStreetsFor(null); setNonce((n) => n + 1); }} />}
    </div>
  );
}

function AreaDialog({ area, onClose, onDone }: { area: any; onClose: () => void; onDone: (m: string) => void }) {
  const [code, setCode] = useState(area.code || '');
  const [name, setName] = useState(area.name || '');
  const [signText, setSignText] = useState(area.signText || '');
  const [description, setDescription] = useState(area.description || '');
  const [notes, setNotes] = useState(area.notes || '');
  const [isActive, setIsActive] = useState(area.isActive !== false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.parkSaveArea({
        id: area.id, code: code.trim(), name: name.trim(),
        signText: signText.trim() || null, description: description.trim() || null,
        notes: notes.trim() || null, isActive,
      });
      onDone(area.id ? `${name.trim()} has been saved.` : `${name.trim()} has been added.`);
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer width={520} title={area.id ? 'Edit the parking area' : 'New parking area'} onClose={onClose} footer={<>
      <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
      {form.whyDisabled}
      <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save the area'}</button>
    </>}>
      <div className="lg-drawer-body">
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {form.requiredLegend}
        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'Name', name)} className="lg-input" value={name} onChange={(e) => setName(e.target.value)}
            placeholder="Central business area" />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">The words a resident and a parking officer both see.</div>
        </div>
        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'Code', code)} className="lg-input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="AREA_A" />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">The council's own short identifier, used when areas are loaded from a file.</div>
        </div>
        <div className="lg-field">
          <label className="lg-label">What the sign reads</label>
          <input className="lg-input" value={signText} onChange={(e) => setSignText(e.target.value)}
            placeholder="2P PERMIT HOLDERS EXCEPTED AREA A" />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">
            Typed by the council rather than chosen by this product. NSW councils use "Permit Holders Excepted" and
            "Permit Holders Accepted", and a resident comparing their permit against a sign is entitled to read the
            same words on both.
          </div>
        </div>
        <div className="lg-field">
          <label className="lg-label">How to describe it to a resident</label>
          <textarea className="lg-input lg-parking-workspace__min-height-60px" value={description} onChange={(e) => setDescription(e.target.value)}
            placeholder="The streets between the railway line and the river" />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">A code means nothing to somebody deciding whether this area is theirs.</div>
        </div>
        <div className="lg-field">
          <label className="lg-label">Notes for staff</label>
          <textarea className="lg-input lg-parking-workspace__min-height-50px" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          In use
        </label>
      </div>
    </Drawer>
  );
}

function AreaStreets({ area, canConfig, onClose }: { area: any; canConfig: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [nonce, setNonce] = useState(0);
  const flash = useFlash('lg-mb-3');
  const confirm = useConfirm();

  useEffect(() => {
    setRows(null);
    api.parkAreaStreets(area.id).then((r) => { setRows(r as any[]); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  }, [area.id, nonce]);

  const remove = async (s: any) => {
    const go = await confirm.ask({
      title: `Take ${s.streetName} out of ${area.name}?`,
      consequence: 'Addresses on that street, or in that range, stop resolving to this area. A resident whose permit is already issued keeps it; a new application will no longer be placed here.',
      confirmLabel: 'Take it out',
      danger: true,
    });
    if (go == null) return;
    try { await api.parkDeleteAreaStreet(s.id); flash.setFlash('The street mapping has been removed.'); setNonce((n) => n + 1); }
    catch (e: any) { flash.setFlash(e?.message || String(e), 'fail'); }
  };

  const cols: GridCol[] = [
    { key: 'streetName', label: 'Street', width: 220, render: (r: any) => <div><div className="lg-fw-600">{r.fullName || r.streetName}</div><div className="lg-fs-sm lg-text-muted">{r.suburb}</div></div> },
    {
      key: 'houseFrom', label: 'Covers', width: 200,
      render: (r: any) => r.houseFrom
        ? `Numbers ${r.houseFrom} to ${r.houseTo}${r.side ? `, ${r.side} side` : ''}`
        : r.segmentNote ? <span>{r.segmentNote}</span> : <span>The whole street{r.side ? `, ${r.side} side` : ''}</span>,
    },
    {
      key: 'needsReview', label: 'Can place an address', width: 170,
      render: (r: any) => r.needsReview
        ? <span className="lg-fw-600 lg-parking-workspace__color-red-650-5">No, it needs numbers</span>
        : <span className="lg-text-muted">Yes</span>,
    },
    {
      key: 'alsoIn', label: 'Also in', render: (r: any) => r.alsoIn
        ? <span className="lg-parking-workspace__color-amber-750-4">{r.alsoIn}</span>
        : <span className="lg-text-muted">No other area</span>,
    },
  ];

  return (
    <Drawer width={820} title={`Streets in ${area.name}`} subtitle={area.signText || area.code} onClose={onClose} footer={<>
      <button className="lg-btn--ghost" onClick={onClose}>Close</button>
      {canConfig && <button className="lg-btn" onClick={() => setAdding(true)}>Add a street</button>}
    </>}>
      <div className="lg-parking-workspace__padding-0-sp-5-sp-5">
        {flash.flashRegion}
        {confirm.node}
        <div className="lg-fs-md lg-parking-workspace__area-streets-card">
          "Also in" is the column to read. Where a street belongs to two areas, an application against an address on
          it is reported as ambiguous and the resident is asked, rather than being placed in whichever area the
          query happened to return first.
        </div>
        <DataGrid
          gridId="parking-area-streets"
          columns={cols}
          rows={rows || []}
          error={err}
          actions={canConfig ? [{ label: 'Take it out', onClick: remove, danger: true }] : undefined}
          empty={emptyState('No street is in this area yet.', 'Until a street is mapped, no address resolves to this area and no permit can be issued for it.')}
        />
      </div>
      {adding && <StreetDialog areaId={area.id} areaName={area.name} onClose={() => setAdding(false)}
        onDone={(m) => { setAdding(false); flash.setFlash(m); setNonce((n) => n + 1); }} />}
    </Drawer>
  );
}

function StreetDialog({ areaId, areaName, onClose, onDone }: { areaId: string; areaName: string; onClose: () => void; onDone: (m: string) => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<any[]>([]);
  const [picked, setPicked] = useState<any | null>(null);
  const [houseFrom, setHouseFrom] = useState('');
  const [houseTo, setHouseTo] = useState('');
  const [side, setSide] = useState('');
  const [segmentNote, setSegmentNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();

  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    let live = true;
    const h = setTimeout(() => {
      api.parkStreets(q.trim()).then((r) => { if (live) setHits(r as any[]); }).catch(() => { if (live) setHits([]); });
    }, 220);
    return () => { live = false; clearTimeout(h); };
  }, [q]);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.parkSaveAreaStreet({
        areaId, streetId: picked?.id,
        houseFrom: houseFrom.trim() || null, houseTo: houseTo.trim() || null,
        side: side || null, segmentNote: segmentNote.trim() || null,
      });
      onDone(`${picked?.fullName || picked?.name} has been put in ${areaName}.`);
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer width={560} title={`Put a street in ${areaName}`} onClose={onClose} footer={<>
      <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
      {form.whyDisabled}
      <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Add the street'}</button>
    </>}>
      <div className="lg-drawer-body">
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {form.requiredLegend}
        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('streetId')}>Street<RequiredMark /></label>
          <input {...form.require('streetId', 'Street', picked ? 'y' : '')} className="lg-input" value={picked ? (picked.fullName || picked.name) : q}
            onChange={(e) => { setPicked(null); setQ(e.target.value); }} placeholder="Start typing a street name" autoComplete="off" />
          {!picked && hits.length > 0 && (
            <div className="lg-mt-2 lg-parking-workspace__street-dialog-card">
              {hits.map((h) => (
                <button key={h.id} type="button" onClick={() => { setPicked(h); setQ(''); setHits([]); }}
                  className="lg-block lg-w-full lg-text-left lg-pointer lg-fs-md lg-parking-workspace__street-dialog-btn">
                  <div className="lg-fw-600">{h.fullName || h.name}</div>
                  <div className="lg-fs-sm lg-text-muted">
                    {h.suburb}{h.postcode ? ` ${h.postcode}` : ''} · {h.properties} propert{h.properties === 1 ? 'y' : 'ies'}
                    {h.alreadyIn ? ` · already in ${h.alreadyIn}` : ''}
                  </div>
                </button>
              ))}
            </div>
          )}
          {picked?.alreadyIn && (
            <div className="lg-fs-md lg-mt-2 lg-parking-workspace__street-dialog-card-2" role="status">
              This street is already in <b>{picked.alreadyIn}</b>. Putting the whole street in a second area makes
              every address on it ambiguous, and a resident applying will be asked to choose. Give a house-number
              range below if the two areas divide the street between them.
            </div>
          )}
        </div>
        <div className="lg-grid lg-gap-3 lg-parking-workspace__div-i5">
          <div className="lg-field"><label className="lg-label">House numbers from</label><input className="lg-input" value={houseFrom} onChange={(e) => setHouseFrom(e.target.value)} placeholder="1" /></div>
          <div className="lg-field"><label className="lg-label">to</label><input className="lg-input" value={houseTo} onChange={(e) => setHouseTo(e.target.value)} placeholder="99" /></div>
          <div className="lg-field">
            <label className="lg-label">Side</label>
            <select className="lg-input" value={side} onChange={(e) => setSide(e.target.value)}>
              <option value="">Both sides</option>
              <option value="odd">Odd numbers</option>
              <option value="even">Even numbers</option>
            </select>
          </div>
        </div>
        <div className="lg-fs-sm lg-text-muted lg-mb-3 lg-parking-workspace__street-dialog-box">
          Give both ends of the range or neither. One end on its own reads as part of a street to a person and as
          the rest of the street to the matcher, and the two disagree the first time somebody at the far end applies.
        </div>
        <div className="lg-field">
          <label className="lg-label">Where the boundary is, in words</label>
          <input className="lg-input" value={segmentNote} onChange={(e) => setSegmentNote(e.target.value)}
            placeholder="East of the roundabout" />
          <Lead tone="plain" className="lg-parking-workspace__lead-i17">
            For a boundary the council only knows in words. A mapping described this way CANNOT place an address on
            its own: it is offered to the resident as a candidate for a person to decide, and it is counted in the
            "need a person" column until somebody gives it numbers.
          </Lead>
        </div>
      </div>
    </Drawer>
  );
}

// ---- Permit rules: entitlements and fees ------------------------------------
function RulesConfig({ canConfig }: { canConfig: boolean }) {
  const [types, setTypes] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    setTypes(null);
    api.parkTypes().then((r) => { setTypes(r as any[]); setErr(null); })
      .catch((e: any) => { setTypes([]); setErr(e?.message || String(e)); });
  }, [nonce]);

  const cols: GridCol[] = [
    { key: 'name', label: 'Permit type', width: 240, render: (r: any) => <div><div className="lg-fw-600">{r.name}</div><div className="lg-fs-sm lg-text-muted">{r.code}</div></div> },
    { key: 'kind', label: 'Kind', width: 130, render: (r: any) => KIND_LABEL[r.kind] || r.kind },
    {
      key: 'maxPerHousehold', label: 'Per household', width: 130,
      render: (r: any) => r.kind === 'visitor'
        ? `${r.passesPerBook} passes a book`
        : r.maxPerHousehold == null ? <span className="lg-text-muted">No limit</span> : `${r.maxPerHousehold} at once`,
    },
    {
      key: 'offstreetRule', label: 'Off-street parking', width: 170,
      render: (r: any) => r.offstreetRule === 'refuse' ? 'Any space refuses a permit'
        : r.offstreetRule === 'reduce' ? 'One fewer permit for each space'
        : r.offstreetRule === 'disclose' ? 'Must be declared' : 'Makes no difference',
    },
    {
      key: 'documentsRequired', label: 'Proof asked for', width: 190,
      render: (r: any) => <div className="lg-fs-md lg-parking-workspace__line-height-15">
        {r.acceptRatesRecord ? 'The council’s own records first' : 'Documents always'}
        <div className="lg-text-muted">{r.documentsRequired} document{r.documentsRequired === 1 ? '' : 's'} where they are needed{r.requirePostedCode ? ', plus a posted code' : ''}</div>
      </div>,
    },
    { key: 'monthsValid', label: 'Valid for', width: 100, render: (r: any) => `${r.monthsValid} months` },
    {
      key: 'areaOverrides', label: 'Area exceptions', align: 'right', width: 130,
      render: (r: any) => Number(r.areaOverrides) > 0 ? <b>{r.areaOverrides}</b> : <span className="lg-text-muted">None</span>,
    },
    { key: 'isActive', label: 'Being issued', width: 110, render: (r: any) => r.isActive ? 'Yes' : 'No' },
  ];

  return (
    <div className="lg-p-5">
      <Lead>
        <b>The type carries the council's general rule; an area can override it.</b> That is the shape every scheme
        this product has met actually has: one resident permit type, and three streets where the rule is different
        because the parking there is worse. Open a type to set its area exceptions and its fee tiers.
      </Lead>
      <DataGrid
        gridId="parking-types"
        columns={cols}
        rows={types || []}
        error={err}
        actions={[{ label: 'Rules and fees', onClick: (r) => setOpenId(r.permitTypeId) }]}
        onRowClick={(r) => setOpenId(r.permitTypeId)}
        empty={emptyState('No parking permit types are configured.', 'A parking permit type is created in Permits & Approvals and given its parking rules here.')}
      />
      {openId && <TypeRules
        typeId={openId}
        type={(types || []).find((t) => t.permitTypeId === openId)}
        canConfig={canConfig}
        onClose={() => { setOpenId(null); setNonce((n) => n + 1); }}
      />}
    </div>
  );
}

function TypeRules({ typeId, type: initialType, canConfig, onClose }: { typeId: string; type: any; canConfig: boolean; onClose: () => void }) {
  /* THE TYPE IS RELOADED HERE rather than read once from the grid behind the
     drawer: the general rule is now editable in here, and a screen that showed
     the officer the old value after they changed it would be worse than one
     that never let them change it. */
  const [type, setType] = useState<any>(initialType);
  const [ents, setEnts] = useState<any[] | null>(null);
  const [fees, setFees] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [entEdit, setEntEdit] = useState<any | null>(null);
  const [feeEdit, setFeeEdit] = useState<any | null>(null);
  const [ruleEdit, setRuleEdit] = useState<null | 'open'>(null);
  const [nonce, setNonce] = useState(0);
  const flash = useFlash('lg-mb-3');
  const confirm = useConfirm();

  useEffect(() => {
    api.parkEntitlements(typeId).then((r) => setEnts(r as any[])).catch((e: any) => { setEnts([]); setErr(e?.message || String(e)); });
    api.parkFees(typeId).then((r) => setFees(r as any[])).catch((e: any) => { setFees([]); setErr(e?.message || String(e)); });
    api.parkTypes().then((r) => {
      const found = (r as any[]).find((t) => t.permitTypeId === typeId);
      if (found) setType(found);
    }).catch(() => { /* The rule panel keeps the value it was opened with. */ });
  }, [typeId, nonce]);

  const removeEnt = async (e: any) => {
    const go = await confirm.ask({
      title: `Remove the exception for ${e.areaName}?`,
      consequence: `${e.areaName} goes back to the permit type's own rules. If the exception was what refused applications there, they will start being accepted.`,
      confirmLabel: 'Remove the exception',
      danger: true,
    });
    if (go == null) return;
    try { await api.parkDeleteEntitlement(e.id); flash.setFlash('The area exception has been removed.'); setNonce((n) => n + 1); }
    catch (x: any) { flash.setFlash(x?.message || String(x), 'fail'); }
  };

  const removeFee = async (f: any) => {
    const go = await confirm.ask({
      title: 'Remove this fee tier?',
      consequence: 'Permits already issued keep the price they were charged. A new application falls back to the nearest tier below this one.',
      confirmLabel: 'Remove the tier',
      danger: true,
    });
    if (go == null) return;
    try { await api.parkDeleteFee(f.id); flash.setFlash('The fee tier has been removed.'); setNonce((n) => n + 1); }
    catch (x: any) { flash.setFlash(x?.message || String(x), 'fail'); }
  };

  return (
    <Drawer width={760} title={type?.name || 'Parking permit rules'} subtitle={KIND_LABEL[type?.kind] || undefined} onClose={onClose} footer={
      <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    }>
      <div className="lg-parking-workspace__padding-0-sp-5-sp-5">
        {flash.flashRegion}
        {confirm.node}
        {err && <div className="lg-err lg-mt-4" role="alert">{err}</div>}

        {/* ---- THE TYPE'S OWN RULE, WHICH THIS SCREEN PROMISED AND DID NOT HAVE
             The empty state on the grid behind this drawer says a type "is
             created in Permits & Approvals and given its parking rules here",
             and there was nowhere here to give them: the route existed, the
             loader did not cover the type, and the only ways to set the rules
             were a seed or the API. An officer could read every rule on this
             screen and change none of them. */}
        <Section title="The council's general rule" right={canConfig ? <button className="lg-btn--sm" onClick={() => setRuleEdit('open')}>Change it</button> : null} />
        {type ? (
          <div className="lg-fs-md lg-mb-4 lg-grid lg-parking-workspace__type-rules-box lg-parking-workspace__div-i18">
            <div className="lg-text-muted">Permits per household</div>
            <div>{type.maxPerHousehold == null ? 'No limit' : `${type.maxPerHousehold}`}</div>
            <div className="lg-text-muted">Off-street parking</div>
            <div>{type.offstreetRule === 'refuse' ? 'Any space refuses a permit'
              : type.offstreetRule === 'reduce' ? 'One fewer permit for each space'
              : type.offstreetRule === 'disclose' ? 'Must be declared, but does not refuse'
              : 'Makes no difference'}</div>
            <div className="lg-text-muted">Valid for</div>
            <div>{type.monthsValid} months from the day it is issued</div>
            <div className="lg-text-muted">A tenant's lease must run</div>
            <div>{type.minLeaseMonths == null ? 'Not asked' : `${type.minLeaseMonths} more months`}</div>
            <div className="lg-text-muted">Issued in</div>
            <div>{Number(type.areaCount) > 0
              ? <>{(type.areas || []).map((a: any) => a.name).join(', ')}
                  <div className="lg-text-muted lg-fs-sm">
                    A resident at an address outside these areas is not offered this permit at all.
                  </div>
                </>
              : <>Every parking area
                  <div className="lg-text-muted lg-fs-sm">
                    No areas named, so it is offered everywhere. That is the right answer for a council running one
                    scheme, and the wrong one for a council running two.
                  </div>
                </>}</div>
            <div className="lg-text-muted">A permit for the windscreen</div>
            <div>{type.issuesPhysical
              ? 'Yes, the council posts one. A lost permit can be replaced, and a fee for that can be set below.'
              : 'No. The permit is the record and an officer confirms it from the registration number.'}</div>
          </div>
        ) : null}

        <Section title="Area exceptions" right={canConfig ? <button className="lg-btn--sm" onClick={() => setEntEdit({})}>Add an exception</button> : null} />
        <Lead>
          An exception that REFUSES has to say why, because the resident is shown that sentence. "Not eligible" is a
          door; "properties in these three streets are eligible for one permit, and only where there is no off-street
          parking" is an answer.
        </Lead>
        <DataGrid
          gridId="parking-entitlements"
          columns={[
            { key: 'areaName', label: 'Area', width: 200 },
            { key: 'maxPerHousehold', label: 'Per household', width: 130, render: (r: any) => r.maxPerHousehold == null ? <span className="lg-text-muted">Type default</span> : `${r.maxPerHousehold}` },
            { key: 'offstreetRule', label: 'Off-street parking', width: 170, render: (r: any) => r.offstreetRule === 'refuse' ? 'Any space refuses' : r.offstreetRule === 'reduce' ? 'One fewer for each space' : r.offstreetRule === 'disclose' ? 'Must be declared' : r.offstreetRule === 'ignore' ? 'Makes no difference' : <span className="lg-text-muted">Type default</span> },
            { key: 'minLeaseMonths', label: 'Lease months', width: 120, render: (r: any) => r.minLeaseMonths == null ? <span className="lg-text-muted">Type default</span> : r.minLeaseMonths },
            { key: 'reason', label: 'What the resident is told' },
          ]}
          rows={ents || []}
          error={err}
          actions={canConfig ? [{ label: 'Remove', onClick: removeEnt, danger: true }] : undefined}
          empty={emptyState('No area changes the rules for this type.', 'Every area uses the permit type’s own entitlement, off-street rule and lease requirement.')}
        />

        <Section title="Fee tiers" right={canConfig ? <button className="lg-btn--sm" onClick={() => setFeeEdit({})}>Add a tier</button> : null} />
        <Lead>
          A tier applies from its permit number upwards until a later tier says otherwise, so a council charging more
          for a household's second permit than its first needs two rows. Which permit of the household this is, is
          stored on the permit rather than recomputed, because a permit whose sequence changed later would be a
          permit whose price changed. A <b>replacement</b> row is not a tier: it is the one charge for printing a
          permit again that has been lost, and with no such row a reprint is free.
        </Lead>
        <DataGrid
          gridId="parking-fees"
          columns={[
            {
              key: 'fromSeq', label: 'From permit', width: 150,
              render: (r: any) => r.purpose === 'replacement'
                ? <span className="lg-fw-600">Replacing a permit</span>
                : `Permit ${r.fromSeq} onwards`,
            },
            { key: 'concession', label: 'Concession', width: 110, render: (r: any) => r.concession ? 'Yes' : 'No' },
            { key: 'amount', label: 'Amount', align: 'right', width: 110, render: (r: any) => fmtMoney(r.amount) },
            { key: 'feeName', label: 'From the fee register', width: 200, render: (r: any) => r.feeName || <span className="lg-text-muted">A typed amount</span> },
            { key: 'label', label: 'What the receipt says' },
          ]}
          rows={fees || []}
          error={err}
          actions={canConfig ? [{ label: 'Remove', onClick: removeFee, danger: true }] : undefined}
          empty={emptyState('No fee is set for this type.', 'With no tier the permit is free, which is a decision rather than an omission: set a tier if the council charges for it.')}
        />
      </div>
      {entEdit && <EntitlementDialog permitTypeId={typeId} onClose={() => setEntEdit(null)}
        onDone={(m) => { setEntEdit(null); flash.setFlash(m); setNonce((n) => n + 1); }} />}
      {ruleEdit && type && <TypeRuleDialog type={type} onClose={() => setRuleEdit(null)}
        onDone={(m) => { setRuleEdit(null); flash.setFlash(m); setNonce((n) => n + 1); }} />}
      {feeEdit && <FeeDialog permitTypeId={typeId} onClose={() => setFeeEdit(null)}
        onDone={(m) => { setFeeEdit(null); flash.setFlash(m); setNonce((n) => n + 1); }} />}
    </Drawer>
  );
}

function EntitlementDialog({ permitTypeId, onClose, onDone }: { permitTypeId: string; onClose: () => void; onDone: (m: string) => void }) {
  const [areas, setAreas] = useState<any[]>([]);
  const [areaId, setAreaId] = useState('');
  const [maxPerHousehold, setMax] = useState('');
  const [offstreetRule, setRule] = useState('');
  const [minLeaseMonths, setLease] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();

  useEffect(() => { api.parkAreas(true).then((a) => setAreas(a as any[])).catch(() => setAreas([])); }, []);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.parkSaveEntitlement({
        permitTypeId, areaId,
        maxPerHousehold: maxPerHousehold === '' ? null : Number(maxPerHousehold),
        offstreetRule: offstreetRule || null,
        minLeaseMonths: minLeaseMonths === '' ? null : Number(minLeaseMonths),
        reason: reason.trim() || null,
      });
      onDone('The area exception has been saved.');
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer width={520} title="An area where the rules are different" onClose={onClose} footer={<>
      <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
      {form.whyDisabled}
      <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save the exception'}</button>
    </>}>
      <div className="lg-drawer-body">
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {form.requiredLegend}
        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('areaId')}>Area<RequiredMark /></label>
          <select {...form.require('areaId', 'Area', areaId)} className="lg-input" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
            <option value="">Choose an area…</option>
            {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        <div className="lg-field">
          <label className="lg-label">Permits per household here</label>
          <input className="lg-input" type="number" min={0} value={maxPerHousehold} onChange={(e) => setMax(e.target.value)} placeholder="Leave blank to use the type's own number" />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">Zero means no permit is issued in this area at all.</div>
        </div>
        <div className="lg-field">
          <label className="lg-label">Off-street parking here</label>
          <select className="lg-input" value={offstreetRule} onChange={(e) => setRule(e.target.value)}>
            <option value="">Use the type's own rule</option>
            <option value="ignore">Makes no difference</option>
            <option value="disclose">Must be declared, but does not refuse</option>
            <option value="reduce">One fewer permit for each off-street space</option>
            <option value="refuse">Any off-street space refuses a permit</option>
          </select>
          <Lead tone="plain" className="lg-parking-workspace__lead-i19">
            "One fewer for each space" is the commonest of the four: two permits a
            household becomes one where there is a garage, and none where there
            are two. "Any space refuses" is the stricter line, for a street where
            the council has decided a garage means no permit at all.
          </Lead>
        </div>
        <div className="lg-field">
          <label className="lg-label">Months a tenant's lease must still run</label>
          <input className="lg-input" type="number" min={0} value={minLeaseMonths} onChange={(e) => setLease(e.target.value)} placeholder="Leave blank to use the type's own number" />
        </div>
        <div className="lg-field">
          <label className="lg-label">What the resident is told<RequiredMark /></label>
          <textarea {...form.require('reason', 'What the resident is told', reason)} className="lg-input lg-parking-workspace__min-height-70px"
            value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="These streets are too narrow for parking on both sides, and the properties in them were built with off-street parking, so a permit is issued only where there is none." />
          <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-parking-workspace__line-height-155">
            Shown to the resident when this exception refuses or limits them. The server will not accept an
            exception that refuses and says nothing.
          </div>
        </div>
      </div>
    </Drawer>
  );
}

/**
 * THE COUNCIL'S GENERAL RULE FOR ONE PARKING PERMIT TYPE.
 *
 * Every field here is one the assessment actually reads, which is why they are
 * together and in this order: how many a household may hold, what a garage
 * does to that, how long the permit runs, what a tenant has to show, and
 * whether anything is posted. The route behind it has existed since the module
 * was built and nothing in the staff app drove it: an officer could read all of
 * this on the screen behind and change none of it.
 */
function TypeRuleDialog({ type, onClose, onDone }: { type: any; onClose: () => void; onDone: (m: string) => void }) {
  const [maxPerHousehold, setMax] = useState(type.maxPerHousehold == null ? '' : String(type.maxPerHousehold));
  const [offstreetRule, setRule] = useState(String(type.offstreetRule || 'ignore'));
  const [monthsValid, setMonths] = useState(String(type.monthsValid ?? 12));
  const [minLeaseMonths, setLease] = useState(type.minLeaseMonths == null ? '' : String(type.minLeaseMonths));
  const [maxPassesPerYear, setYearly] = useState(type.maxPassesPerYear == null ? '' : String(type.maxPassesPerYear));
  const [issuesPhysical, setPhysical] = useState(type.issuesPhysical === true);
  /* WHICH AREAS THIS PERMIT IS ISSUED IN. Held as a set and saved as the whole
     list, because the question an officer is answering is "which areas is this
     permit for" and answering it one row at a time is how a type ends up still
     issued in an area nobody meant to leave on. */
  const [areas, setAreas] = useState<any[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set((type.areas || []).map((a: any) => a.areaId)));
  useEffect(() => {
    api.parkAreas().then((a) => setAreas(a as any[])).catch(() => setAreas([]));
  }, []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const confirm = useConfirm();

  const save = async () => {
    /* A RULE CHANGE DOES NOT REACH PERMITS ALREADY ISSUED, and that is the one
       consequence an officer cannot work out from the form, so it is said. */
    if (await confirm.ask({
      title: 'Change the rule for this permit type?',
      consequence:
        'Permits already issued are not touched: they keep the term they were issued for and the price they were '
        + 'charged. The new rule applies to applications assessed from now on, including ones already lodged and '
        + 'not yet decided. Area exceptions still override it.',
      confirmLabel: 'Change the rule',
    }) === null) return;
    setBusy(true); setErr(null);
    try {
      /* The WHOLE type is sent, not a patch, because the route is an upsert of
         the parking rules on a permit type: a field left out would be written
         back as its default and silently undo something. */
      await api.parkSaveType({
        permitTypeId: type.permitTypeId,
        kind: type.kind,
        needsVehicle: type.needsVehicle,
        maxVehicles: type.maxVehicles,
        passesPerBook: type.passesPerBook,
        monthsValid: Number(monthsValid) || 12,
        maxPerHousehold: maxPerHousehold === '' ? null : Number(maxPerHousehold),
        maxPassesPerYear: maxPassesPerYear === '' ? null : Number(maxPassesPerYear),
        offstreetRule,
        minLeaseMonths: minLeaseMonths === '' ? null : Number(minLeaseMonths),
        allowCompanyVehicle: type.allowCompanyVehicle,
        maxTonnes: type.maxTonnes,
        excludeTrailers: type.excludeTrailers,
        acceptRatesRecord: type.acceptRatesRecord,
        documentsRequired: type.documentsRequired,
        requirePostedCode: type.requirePostedCode,
        eligibilityText: type.eligibilityText,
        issuesPhysical,
      });
      await api.parkSaveTypeAreas(type.permitTypeId, [...chosen]);
      onDone(chosen.size
        ? `The rule for this permit type has been changed. It is issued in ${chosen.size} area${chosen.size === 1 ? '' : 's'}.`
        : 'The rule for this permit type has been changed. It is offered in every parking area.');
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer width={540} title="The council's general rule" subtitle={type.name} onClose={onClose} footer={<>
      <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
      {form.whyDisabled}
      <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save the rule'}</button>
    </>}>
      <div className="lg-drawer-body">
        {confirm.node}
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {form.requiredLegend}

        {type.kind === 'visitor' && (
          <div className="lg-field">
            <label className="lg-label">Visitor days one property may use a year</label>
            <input className="lg-input" type="number" min={0} max={500} value={maxPassesPerYear}
              onChange={(e) => setYearly(e.target.value)} placeholder="Leave blank for no yearly ceiling" />
            <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-parking-workspace__line-height-155">
              An entitlement, not a basket size: a resident who buys a book of twenty-five and then another has
              bought fifty days and is entitled to this many. Counted across every book the property buys.
            </div>
          </div>
        )}

        {type.kind !== 'visitor' && (
          <div className="lg-field">
            <label className="lg-label">Permits one household may hold at once</label>
            <input className="lg-input" type="number" min={0} max={99} value={maxPerHousehold}
              onChange={(e) => setMax(e.target.value)} placeholder="Leave blank for no limit" />
            <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-parking-workspace__line-height-155">
              Counted against the dwelling and not the person, which is the only way a maximum can be enforced
              where two people live at one address. A lodged application counts, so four applications cannot defeat
              a maximum of two.
            </div>
          </div>
        )}

        <div className="lg-field">
          <label className="lg-label">What off-street parking at the property does</label>
          <select className="lg-input" value={offstreetRule} onChange={(e) => setRule(e.target.value)}>
            <option value="ignore">Makes no difference</option>
            <option value="disclose">Must be declared, but does not refuse</option>
            <option value="reduce">One fewer permit for each off-street space</option>
            <option value="refuse">Any off-street space refuses a permit</option>
          </select>
          <Lead tone="plain" className="lg-parking-workspace__lead-i17">
            "One fewer for each space" is the commonest of the four: two permits a household becomes one where
            there is a garage, and none where there are two. "Any space refuses" is the stricter line, and most
            councils that run it run it in a handful of streets rather than everywhere, which is an area exception
            rather than this field.
          </Lead>
        </div>

        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('monthsValid')}>Months a permit runs for<RequiredMark /></label>
          <input {...form.require('monthsValid', 'Months a permit runs for', monthsValid)} className="lg-input"
            type="number" min={1} max={120} value={monthsValid} onChange={(e) => setMonths(e.target.value)} />
          <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-parking-workspace__line-height-155">
            Counted from the day the council ISSUES it, not from the day the resident applied: a council that takes
            ten working days to assess should not spend ten days of the resident's permit doing it.
          </div>
        </div>

        <div className="lg-field">
          <label className="lg-label">Months a tenant's lease must still have to run</label>
          <input className="lg-input" type="number" min={0} max={60} value={minLeaseMonths}
            onChange={(e) => setLease(e.target.value)} placeholder="Leave blank to not ask" />
          <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-parking-workspace__line-height-155">
            Only ever asked of somebody the rates record does not already name. Asking a ratepayer when their lease
            runs out makes a council look like it does not know who its own ratepayers are.
          </div>
        </div>

        <div className="lg-field">
          <label className="lg-label">Which areas this permit is issued in</label>
          <Lead tone="plain" className="lg-parking-workspace__lead-i21">
            Tick none and it is offered everywhere, which is what a council running ONE scheme wants and what every
            type starts as. Tick the areas of a scheme where the council runs more than one: a resident is then only
            ever offered the permits their own address could actually hold, instead of every permit the council has
            ever configured with a suburb in the name of one of them to tell them apart.
          </Lead>
          <div className="lg-parking-workspace__type-rule-dialog-card">
            {areas.length === 0 ? <div className="lg-text-muted lg-fs-md">This council has no parking areas yet.</div> : null}
            {areas.map((a) => (
              <label key={a.id} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-parking-workspace__padding-sp-1-0">
                <input
                  type="checkbox"
                  checked={chosen.has(a.id)}
                  onChange={(e) => setChosen((prev) => {
                    const next = new Set(prev);
                    if (e.target.checked) next.add(a.id); else next.delete(a.id);
                    return next;
                  })}
                />
                <span>{a.name} <span className="lg-text-muted lg-fs-sm">{a.code}</span></span>
              </label>
            ))}
          </div>
          <div className="lg-fs-sm lg-text-muted lg-mt-1">
            {chosen.size === 0
              ? 'Offered in every parking area.'
              : `Offered in ${chosen.size} of ${areas.length} areas.`}
          </div>
        </div>

        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-start lg-mb-2">
          <input type="checkbox" checked={issuesPhysical} onChange={(e) => setPhysical(e.target.checked)} className="lg-mt-1" />
          <span>The council posts a permit for the windscreen</span>
        </label>
        <Lead tone="plain" className="lg-parking-workspace__lead-i22">
          Leave this off for the scheme this product is built around: the permit is the record, an officer confirms
          it from the registration number, and the resident is told there is nothing to print. Turn it on where the
          council actually posts something. That is what makes a <b>replacement</b> possible, because a reprint only
          means anything where there is something to reprint, and it is what puts the check number on the resident's
          permit for confirming it where there is no signal.
        </Lead>
      </div>
    </Drawer>
  );
}

function FeeDialog({ permitTypeId, onClose, onDone }: { permitTypeId: string; onClose: () => void; onDone: (m: string) => void }) {
  const [fromSeq, setFromSeq] = useState('1');
  const [purpose, setPurpose] = useState<'permit' | 'replacement'>('permit');
  const [concession, setConcession] = useState(false);
  const [mode, setMode] = useState<'amount' | 'fee'>('amount');
  const [amount, setAmount] = useState('');
  const [feeId, setFeeId] = useState('');
  const [feeList, setFeeList] = useState<any[]>([]);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();

  useEffect(() => {
    /* The council's own fee register, so a parking fee can be the same row the
       rest of the product receipts and reports against rather than a number
       typed into a parking screen and never reconciled. */
    api.fees({ activeOnly: 'true' }).then((f: any) => setFeeList((Array.isArray(f) ? f : f?.rows || []) as any[])).catch(() => setFeeList([]));
  }, []);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.parkSaveFee({
        permitTypeId, fromSeq: purpose === 'replacement' ? 1 : (Number(fromSeq) || 1), concession, purpose,
        amount: mode === 'amount' ? Number(amount) : null,
        feeId: mode === 'fee' ? feeId : null,
        label: label.trim() || null,
      });
      onDone(purpose === 'replacement'
        ? 'The charge for replacing a permit has been saved.'
        : 'The fee tier has been saved.');
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer width={520} title="A fee tier" onClose={onClose} footer={<>
      <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
      {form.whyDisabled}
      <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save the tier'}</button>
    </>}>
      <div className="lg-drawer-body">
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {form.requiredLegend}
        <div className="lg-field">
          <label className="lg-label">What this price is for</label>
          <select className="lg-input" value={purpose} onChange={(e) => setPurpose(e.target.value as any)}>
            <option value="permit">The permit itself</option>
            <option value="replacement">Replacing a permit that has been lost</option>
          </select>
          <Lead tone="plain" className="lg-parking-workspace__lead-i17">
            A replacement is the one charge for printing a permit again, not a tier: a resident who loses their
            second permit is not charged the second permit's price to have it reprinted. Set no replacement price
            and a reprint is free, which is deliberate rather than a gap.
          </Lead>
        </div>
        {purpose === 'permit' && (
          <div className="lg-field">
            <label className="lg-label" htmlFor={form.id('fromSeq')}>Applies from which of the household's permits<RequiredMark /></label>
            <input {...form.require('fromSeq', 'Applies from which permit', fromSeq)} className="lg-input" type="number" min={1} max={99}
              value={fromSeq} onChange={(e) => setFromSeq(e.target.value)} />
            <div className="lg-fs-sm lg-text-muted lg-mt-1">
              1 is a household's first permit. A tier applies from its number upwards until a later tier says
              otherwise, so "1" and "2" are what a council charging more for a second permit needs.
            </div>
          </div>
        )}
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mb-4">
          <input type="checkbox" checked={concession} onChange={(e) => setConcession(e.target.checked)} />
          This is the concession price
        </label>
        <div className="lg-field">
          <label className="lg-label">Where the price comes from</label>
          <select className="lg-input" value={mode} onChange={(e) => setMode(e.target.value as any)}>
            <option value="amount">An amount typed here</option>
            <option value="fee">A fee from the council's fee register</option>
          </select>
          <Lead tone="plain" className="lg-parking-workspace__lead-i17">
            One or the other, never both: two prices for one tier is a question nobody can answer, and the database
            refuses it. The fee register is the better answer where the council has one, because the price then
            moves with the adopted fees and schedules rather than being retyped here each year.
          </Lead>
        </div>
        {mode === 'amount' ? (
          <div className="lg-field">
            <label className="lg-label" htmlFor={form.id('amount')}>Amount<RequiredMark /></label>
            <input {...form.require('amount', 'Amount', amount)} className="lg-input" type="number" min={0} step="0.01"
              value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        ) : (
          <div className="lg-field">
            <label className="lg-label" htmlFor={form.id('feeId')}>Fee<RequiredMark /></label>
            <select {...form.require('feeId', 'Fee', feeId)} className="lg-input" value={feeId} onChange={(e) => setFeeId(e.target.value)}>
              <option value="">Choose a fee…</option>
              {feeList.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </div>
        )}
        <div className="lg-field">
          <label className="lg-label">What the receipt says</label>
          <input className="lg-input" value={label} onChange={(e) => setLabel(e.target.value)}
            placeholder="Second resident parking permit for this household" />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">
            "Permit fee" beside an unexpected number is a complaint. A sentence is an explanation.
          </div>
        </div>
      </div>
    </Drawer>
  );
}

// ---- Identity checks ---------------------------------------------------------
/**
 * HOW THIS COUNCIL PROVES SOMEBODY IS WHO THEY SAY THEY ARE.
 *
 * ============================================================================
 * THE DISTINCTION THE WHOLE SCREEN TURNS ON
 * ============================================================================
 * An identity check and an address check are different questions, and a single
 * word keeps collapsing them. Verifying a driver licence proves the applicant
 * is who they say; it says nothing about where they live. A council that
 * treated a verified licence as proof of residency would be issuing resident
 * parking permits to anybody who holds a licence.
 *
 * So the two capabilities are separate ticks, the second one can only be set
 * where the provider can genuinely do it, and the third — "an address answer
 * is enough to issue on" — is refused by the database itself unless the second
 * is on. That rule decides whether somebody gets a permit with no officer
 * reading anything, which is too important to leave to a screen.
 */
export function IdentityConfig({ canConfig }: { canConfig: boolean }) {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const flash = useFlash('lg-mb-3');

  const load = () => api.parkIdentitySettings()
    .then((r) => { setS(r); setErr(null); })
    .catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, []);

  const start = () => setEdit({
    provider: s?.provider || 'SIMULATOR', mode: s?.mode || 'simulator',
    apiUrl: s?.apiUrl || '', username: s?.username || '', secret: '',
    checksIdentity: s?.checksIdentity !== false, checksAddress: !!s?.checksAddress,
    addressProvesResidency: !!s?.addressProvesResidency,
    validMonths: s?.validMonths || 24, isActive: !!s?.isActive, notes: s?.notes || '',
    keepSecret: !!s?.hasSecret,
  });

  const save = async () => {
    setBusy(true);
    try {
      await api.parkSaveIdentity(edit);
      setEdit(null); flash.setFlash('The identity arrangement has been saved.'); await load();
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  const cat: any[] = s?.catalogue || [];
  const chosen = edit ? cat.find((d) => d.code === edit.provider) : (s?.descriptor || null);

  return (
    <div className="lg-p-5 lg-parking-workspace__max-width-820px">
      {flash.flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        <b>The council&rsquo;s own records come first and cost nothing.</b> An owner named on the rates record is never
        asked for anything, and that is true whatever is configured here. This is for the people the council&rsquo;s
        records cannot place — above all TENANTS, who are not on the rates record and who otherwise upload a lease and
        wait for an officer to read it.
      </Lead>

      {!s ? <div className="lg-text-muted">Loading…</div> : !edit ? (
        <>
          <Section title="How it is set up now" right={canConfig ? <button className="lg-btn--sm" onClick={start}>Change…</button> : null} />
          <Row label="Provider">{s.descriptor?.name || s.provider}</Row>
          <Row label="Answers come from">{s.descriptor?.source || '—'}</Row>
          <Row label="Switched on">{s.isActive ? 'Yes' : <span className="lg-text-muted">No, so residents are not offered a check</span>}</Row>
          <Row label="Mode">
            {s.mode === 'live'
              ? <span className="lg-fw-700 lg-parking-workspace__color-orange-650">LIVE — real checks, and each one costs the council</span>
              : <span className="lg-fw-700 lg-parking-workspace__color-teal-750">SIMULATOR — nothing is sent anywhere and nothing is proved</span>}
          </Row>
          <Row label="Can check identity">{s.checksIdentity ? 'Yes' : 'No'}</Row>
          <Row label="Can check an address">{s.checksAddress ? 'Yes' : <span className="lg-text-muted">No</span>}</Row>
          <Row label="An address answer issues a permit">
            {s.addressProvesResidency
              ? 'Yes — a resident whose enrolled address matches is verified with no officer involved'
              : <span className="lg-text-muted">No — a check strengthens the application, and an officer still reads a document</span>}
          </Row>
          <Row label="A check stands for">{s.validMonths} months</Row>
          <Row label="Credential">{s.hasSecret ? 'Stored, encrypted' : <span className="lg-text-muted">Not stored</span>}</Row>
          {chosen ? <>
            <Section title="What it costs, and what it cannot do" />
            <div className="lg-fs-md lg-text-ink lg-parking-workspace__line-height-165">
              <p className="lg-mt-0"><b>Cost.</b> {chosen.cost}</p>
              <p><b>Limits.</b> {chosen.limits}</p>
              {chosen.commitment ? <p><b>Before you switch it to live.</b> {chosen.commitment}</p> : null}
            </div>
          </> : null}
        </>
      ) : (
        <>
          <Section title="Change the identity arrangement" />
          <div className="lg-field">
            <label className="lg-label">Provider</label>
            <select className="lg-input" value={edit.provider} onChange={(e) => {
              const d = cat.find((x) => x.code === e.target.value);
              setEdit({
                ...edit, provider: e.target.value,
                /* A capability the new provider does not have is switched off
                   as the provider changes, rather than left set and refused on
                   save: the screen should not let somebody look at a tick that
                   cannot be true. */
                checksAddress: edit.checksAddress && !!d?.capable?.includes('address'),
                addressProvesResidency: edit.addressProvesResidency && !!d?.addressIsResidency,
              });
            }}>
              {cat.map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}
            </select>
            {chosen ? <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-parking-workspace__line-height-155">{chosen.source}</div> : null}
          </div>
          {chosen ? (
            <div className="lg-fs-sm lg-parking-workspace__identity-config-card">
              <div><b>What it costs.</b> {chosen.cost}</div>
              <div className="lg-mt-1"><b>What it cannot do.</b> {chosen.limits}</div>
              {chosen.commitment ? <div className="lg-mt-1"><b>Before going live.</b> {chosen.commitment}</div> : null}
            </div>
          ) : null}

          <div className="lg-field">
            <label className="lg-label">Mode</label>
            <select className="lg-input" value={edit.mode} onChange={(e) => setEdit({ ...edit, mode: e.target.value })}>
              <option value="simulator">Simulator — nothing is sent and nothing is proved</option>
              <option value="live">Live — real checks, each one chargeable</option>
            </select>
          </div>

          {(chosen?.credentials || []).map((f: any) => (
            <div key={f.key} className="lg-field">
              <label className="lg-label">
                {f.label}{f.required ? ' *' : ''}
                {f.secret && s.hasSecret ? <span className="lg-text-muted lg-fw-400">{' (stored — leave blank to keep it)'}</span> : null}
              </label>
              <PasswordInput className="lg-input" type={f.secret ? 'password' : 'text'}
                value={f.key === 'secret' ? (edit.secret || '') : (edit[f.key] || '')}
                onChange={(e) => setEdit({ ...edit, [f.key]: e.target.value })}
                autoComplete={f.secret ? 'new-password' : 'off'}
                placeholder={f.secret && s.hasSecret ? '••••••••' : ''} />
              {f.hint ? <div className="lg-fs-sm lg-text-muted lg-mt-1">{f.hint}</div> : null}
            </div>
          ))}

          <Section title="What this council has actually bought" />
          <div className="lg-fs-sm lg-text-muted lg-mb-3 lg-parking-workspace__line-height-16">
            A gateway provider sells the document checks and the electoral-roll address check separately. Tick only
            what the council pays for: a module that believes it can check an address it cannot will tell residents
            they are finished when they are not.
          </div>
          <label className="lg-flex lg-parking-workspace__chk">
            <input type="checkbox" checked={edit.checksIdentity}
              onChange={(e) => setEdit({ ...edit, checksIdentity: e.target.checked })} />
            It can confirm who somebody is
          </label>
          <label className={`lg-flex lg-parking-workspace__chk ${(chosen?.capable?.includes('address')) ? 'lg-parking-workspace__label-i25--v1a' : 'lg-parking-workspace__label-i25--v1b'}`}>
            <input type="checkbox" checked={edit.checksAddress} disabled={!chosen?.capable?.includes('address')}
              onChange={(e) => setEdit({ ...edit, checksAddress: e.target.checked, addressProvesResidency: e.target.checked && edit.addressProvesResidency })} />
            It can confirm an address against the electoral roll
          </label>
          <label className={`lg-flex lg-parking-workspace__chk ${(edit.checksAddress && chosen?.addressIsResidency) ? 'lg-parking-workspace__label-i26--v1a' : 'lg-parking-workspace__label-i26--v1b'}`}>
            <input type="checkbox" checked={edit.addressProvesResidency}
              disabled={!edit.checksAddress || !chosen?.addressIsResidency}
              onChange={(e) => setEdit({ ...edit, addressProvesResidency: e.target.checked })} />
            A confirmed address is enough to issue a permit, with no officer involved
          </label>
          <Lead tone="plain" className="lg-parking-workspace__lead-i27">
            The last one is the one that matters. With it on, a tenant enrolled to vote at the property is verified in
            seconds and never uploads anything. With it off, the check still runs and still helps — the name on the
            lease an officer then reads is a verified name — but a person still decides.
          </Lead>

          <div className="lg-flex lg-gap-3">
            <div className="lg-field lg-flex-1" >
              <label className="lg-label">A check stands for (months)</label>
              <input className="lg-input" type="number" min={1} max={120} value={edit.validMonths}
                onChange={(e) => setEdit({ ...edit, validMonths: e.target.value })} />
              <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-parking-workspace__line-height-15">
                An identity check is evidence of a moment, not a permanent fact about a person.
              </div>
            </div>
          </div>
          <label className="lg-flex lg-parking-workspace__chk">
            <input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} />
            Offer identity checks to residents
          </label>
          <div className="lg-flex lg-justify-end lg-gap-2 lg-mt-4">
            <button className="lg-btn--ghost" onClick={() => { setEdit(null); setErr(null); }}>Cancel</button>
            <button className="lg-btn" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </>
      )}
    </div>
  );
}


// ---- Small shared pieces ----------------------------------------------------
function Row({ label, children }: { label: string; children: any }) {
  return (
    <div className="lg-grid lg-gap-3 lg-fs-md lg-parking-workspace__row-box lg-parking-workspace__div-i28">
      <div className="lg-text-muted">{label}</div>
      <div>{children}</div>
    </div>
  );
}

function Section({ title, right }: { title: string; right?: any }) {
  return (
    <div className="lg-flex lg-items-center lg-justify-between lg-parking-workspace__margin-sp-5-0-sp-3">
      <h3 className="lg-m-0 lg-fs-md lg-fw-700 lg-text-brand lg-uppercase lg-parking-workspace__letter-spacing-05px">{title}</h3>
      {right}
    </div>
  );
}

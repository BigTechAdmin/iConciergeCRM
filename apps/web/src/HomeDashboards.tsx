import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScreenTitleBar } from './ScreenChrome';
/* The one table of modules: it is what says which of them a council's day
   actually runs on, so the first screen a new officer ever sees is not decided
   by the alphabet. See Modules.ts. */
import { editPermFor, moduleRank } from './Modules';
import { permModuleIsOn, useEnabledModules } from './ModuleSwitches';
import { HomeOverview } from './HomeOverview';
import { SrDashboard } from './ServiceRequestsWorkspace';
import { CustomerDashboard } from './CustomerDashboard';
import { FinanceDashboard } from './FinanceWorkspace';
import { ArDashboard } from './ArWorkspace';
import { ApDashboard } from './ApWorkspace';
import { AssetsDashboard } from './AssetsWorkspace';
import { PlanningDashboard } from './PlanningWorkspace';
import { ContributionsDashboard } from './ContributionsWorkspace';
import { PermitsDashboard } from './PermitsWorkspace';
import { InfringementsDashboard } from './InfringementsWorkspace';
import { OrdersDashboard } from './OrdersWorkspace';
import { HealthDashboard } from './HealthWorkspace';
import { AnimalsDashboard } from './AnimalsWorkspace';
import { WasteDashboard } from './WasteWorkspace';
import { VenueDashboard } from './VenueWorkspace';
import { KbDashboard } from './KbWorkspace';
import { CommunityDashboard } from './CommunityWorkspace';
import { ProcurementDashboard } from './ProcurementWorkspace';
import './styles/screens/batch4.css';

/**
 * Home landing — every module's dashboard behind a tab strip, shown the moment
 * you open LGERP (the way iConcierge opened onto its module dashboards). Each tab
 * reuses that module's real dashboard (live figures, charts, shortcuts); clicking
 * a figure or shortcut jumps straight into the module via `onOpen(nav, tab)`.
 * Only the modules the signed-in user may view appear.
 *
 * Tabs are shown in ALPHABETICAL order by default so a new module dashboard
 * (e.g. Councillor Requests) slots itself into place automatically. Because
 * different officers live in different modules, the strip is drag-to-reorder:
 * a user drags the dashboards they use most to the front and that order is
 * remembered per-user in this browser. Any dashboard not in the saved order
 * (a newly added one) falls back to its alphabetical position at the end.
 */
export function HomeDashboards({ can, onOpen, canEdit, userId, userName, onCreateCustomer, onCustomerAction }: { can: (p: string) => boolean; onOpen: (nav: string, tab?: string) => void; canEdit: (p: string) => boolean; userId?: string; userName?: string | null; onCreateCustomer?: () => void; onCustomerAction?: (action: string, id?: string) => void }) {
  // "Create Customer" must open the create screen, not customer search.
  // Re-renders this strip once the council's module switches land.
  useEnabledModules();
  const createCustomer = onCreateCustomer || (() => onOpen('customers'));
  const custAction = onCustomerAction || ((a: string) => onOpen('customers'));
  type Mod = { key: string; label: string; perm: string; main?: string; mainLabel?: string; render: (open: (tab?: string) => void) => JSX.Element };
  const mods: Mod[] = [
    /* Build 61 (design brief 5.4): the start-of-day Overview, first in the strip for
       every officer. It shows only what each officer may see. Drag it elsewhere, or
       another dashboard in front of it, and that order is kept as before. */
    { key: 'overview', label: 'Overview', perm: '', render: () => <HomeOverview can={can} onOpen={onOpen} name={userName} /> },
    /* `onOpenRequest` names ONE request, and it travels as `overdue#<id>`: the
       shell's open() carries a tab name only, and the workspace splits the id
       back off it. Without this the board's Top 5 overdue rows would open the
       overdue LIST, which is a link that does not go where it says. */
    { key: 'servicerequests', label: 'Service Requests', perm: 'requests.view', main: 'search', mainLabel: 'Search Service Requests', render: (open) => <SrDashboard fill onGo={(t: string) => open(t)} onOpenRequest={(id: string) => open(`overdue#${id}`)} onCreateCustomer={createCustomer} onSearchCustomers={() => onOpen('customers')} /> },
    { key: 'councillorrequests', label: 'Councillor Requests', perm: 'requests.view', main: 'search', mainLabel: 'Search Councillor Requests', render: (open) => <SrDashboard fill kind="councillor" moduleName="Councillor Requests" onGo={(t: string) => open(t)} onOpenRequest={(id: string) => open(`overdue#${id}`)} onCreateCustomer={createCustomer} onSearchCustomers={() => onOpen('customers')} /> },
    { key: 'customers', label: 'Customers', perm: 'customers.view', render: () => <CustomerDashboard fill onAction={custAction as any} /> },
    { key: 'finance', label: 'Financials', perm: 'finance.view', render: (open) => <FinanceDashboard go={(t: string) => open(t)} /> },
    { key: 'ar', label: 'Accounts Receivable', perm: 'receivables.view', render: (open) => <ArDashboard go={(t: string) => open(t)} /> },
    { key: 'ap', label: 'Accounts Payable', perm: 'finance.view', render: (open) => <ApDashboard go={(t: string) => open(t)} /> },
    { key: 'assets', label: 'Assets', perm: 'assets.view', render: (open) => <AssetsDashboard go={(t: string) => open(t)} /> },
    { key: 'planning', label: 'Building & Planning', perm: 'planning.view', main: 'register', mainLabel: 'the register', render: (open) => <PlanningDashboard onOpen={() => open('register')} onNav={() => open('register')} onRegister={() => open('register')} /> },
    { key: 'contributions', label: 'Contributions', perm: 'planning.view', main: 'register', mainLabel: 'the register', render: (open) => <ContributionsDashboard onRegister={() => open('register')} onPlans={() => open('plans')} /> },
    { key: 'permits', label: 'Permits & Approvals', perm: 'permits.view', main: 'register', mainLabel: 'All Permits', render: (open) => <PermitsDashboard onDrill={() => open('register')} /> },
    /* On the landing strip because the thing it is for is a GLANCE: how many
       notices are overdue, how much is outstanding, and how many reviews the
       council has been asked to decide and has not. Each tile opens the register
       already filtered, so the glance is one tap from the work. */
    { key: 'infringements', label: 'Infringements', perm: 'infringements.view', main: 'register', mainLabel: 'the register', render: (open) => <InfringementsDashboard onRegister={() => open('register')} onEnforcement={() => open('enforcement')} onOffences={() => open('offences')} /> },
    { key: 'orders', label: 'Orders & Notices', perm: 'orders.view', main: 'register', mainLabel: 'the register', render: (open) => <OrdersDashboard onRegister={() => open('register')} onWorklist={() => open('worklist')} onTypes={() => open('types')} /> },
    /* On the landing strip because two of its figures are the kind nobody goes
       looking for. "Overdue" is ordinary. "Premises that never become due" is
       a backlog that can never appear as overdue, because nothing says how
       often to see them, and a dashboard is the only place it ever surfaces. */
    { key: 'health', label: 'Food & Health', perm: 'health.view', main: 'register', mainLabel: 'the register', render: (open) => <HealthDashboard onRegister={() => open('register')} onWorklist={() => open('worklist')} onRiskClasses={() => open('riskclasses')} /> },
    /* On the landing strip because the thing it is for is a GLANCE, and one of
       its tiles is an alarm rather than a figure: an animal held past its
       statutory period is an animal the council is holding with nothing
       decided. */
    { key: 'animals', label: 'Companion Animals', perm: 'animals.view', main: 'register', mainLabel: 'the register', render: (open) => <AnimalsDashboard onRegister={() => open('register')} onPound={() => open('pound')} onDeclarations={() => open('declarations')} onIncidents={() => open('incidents')} onRenewals={() => open('renewals')} /> },
    { key: 'waste', label: 'Waste Bookings', perm: 'waste.view', main: 'bookings', mainLabel: 'Search Waste Bookings', render: (open) => <WasteDashboard go={(t: string) => open(t)} /> },
    { key: 'venue', label: 'Venue Hire', perm: 'venue.view', main: 'bookings', mainLabel: 'the bookings', render: (open) => <VenueDashboard onGo={(t: string) => open(t)} /> },
    { key: 'kb', label: 'Knowledge Base', perm: 'kb.view', main: 'articles', mainLabel: 'the articles', render: (open) => <KbDashboard go={(t: string) => open(t)} /> },
    { key: 'community', label: 'Community', perm: 'community.view', render: (open) => <CommunityDashboard canEdit={canEdit('community.edit')} goContacts={() => open('contacts')} go={(v: string) => open(v)} /> },
    { key: 'procurement', label: 'Procurement', perm: 'procurement.view', main: 'orders', mainLabel: 'the purchase orders', render: (open) => <ProcurementDashboard onOpenPo={() => open('orders')} go={(t: string) => open(t)} /> },
  ];
  /* ---- THE BASELINE ORDER WAS THE ALPHABET, AND IT SHOWED ------------------
   * `sort((a, b) => a.label.localeCompare(b.label))` meant the first tab was
   * whichever dashboard happened to sort first, and with the usual counter role
   * that is ACCOUNTS PAYABLE: the very first screen a front-counter officer ever
   * saw in this product was a list of the council's unpaid supplier bills. The
   * alphabet is not an opinion about a council's day, and on a landing screen an
   * opinion is exactly what is needed.
   * The order now comes from `rank` in Modules.ts — customers, property,
   * requests and rates before the back office — with the alphabet only as the
   * tie-break, so a NEW dashboard still slots itself in somewhere sensible
   * instead of disappearing. */
  /* AND WHAT THIS COUNCIL ACTUALLY RUNS. A dashboard for a module the council
     has switched off would draw an empty board over endpoints that answer 403,
     which reads as a broken product rather than as a decision somebody made. */
  const allowed = mods.filter((m) => m.key === 'overview' || (can(m.perm) && permModuleIsOn(m.perm)))
    .sort((a, b) => Number(b.key === 'overview') - Number(a.key === 'overview') || moduleRank(a.key) - moduleRank(b.key) || a.label.localeCompare(b.label));

  // Saved per-user order (drag to rearrange). Unknown/new keys fall back to
  // their alphabetical spot at the end, so future dashboards always appear.
  const storeKey = `lgerp:home-dash-order:${userId || 'default'}`;
  const [savedOrder, setSavedOrder] = useState<string[]>(() => {
    try { const o = JSON.parse(localStorage.getItem(storeKey) || '[]'); return Array.isArray(o) ? o : []; } catch { return []; }
  });
  useEffect(() => { try { localStorage.setItem(storeKey, JSON.stringify(savedOrder)); } catch { /* ignore */ } }, [storeKey, savedOrder]);

  const shown = useMemo(() => {
    const byKey = new Map(allowed.map((m) => [m.key, m]));
    const ordered: Mod[] = [];
    for (const k of savedOrder) { const m = byKey.get(k); if (m) { ordered.push(m); byKey.delete(k); } }
    // Anything not in the saved order keeps its alphabetical position, appended.
    for (const m of allowed) if (byKey.has(m.key)) ordered.push(m);
    return ordered;
  }, [allowed, savedOrder]);

  /* ---- WHICH DASHBOARD OPENS ----------------------------------------------
   * The officer's own choice wins, and always did: dragging a dashboard to the
   * front is remembered per-user in this browser, and `shown` already puts it
   * first, so a saved order is taken as given.
   * With nothing saved, the default is the most central module this officer can
   * WRITE to rather than merely read — a rates officer lands on Rates, a records
   * officer does not land on a register they can only look at — and the most
   * central they can view if they can write to nothing at all. The write
   * permission is derived from the read one the same way AuthGuard derives it on
   * the server (see editPermFor). */
  const [active, setActive] = useState<string>(() => {
    if (savedOrder.length) return shown[0]?.key || 'servicerequests';
    const editable = shown.find((m) => canEdit(editPermFor(m.perm)));
    return (editable || shown[0])?.key || 'servicerequests';
  });
  const cur = shown.find((m) => m.key === active) || shown[0];
  const dragKey = useRef<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);

  // Commit a drag: move `from` to sit before `to` (or to the end).
  const reorder = (from: string, to: string | null) => {
    if (from === to) return;
    const keys = shown.map((m) => m.key).filter((k) => k !== from);
    const idx = to == null ? keys.length : keys.indexOf(to);
    keys.splice(idx < 0 ? keys.length : idx, 0, from);
    setSavedOrder(keys);
  };

  /* ---- REORDERING WITHOUT DRAGGING (WCAG 2.5.7, AA) ------------------------
   *
   * The strip was drag-only. Measured in a browser: there was no move control
   * anywhere on the screen, no context menu on a tab, and none of ArrowRight,
   * ArrowLeft, Ctrl+Arrow, Alt+Arrow, Shift+Arrow or Ctrl+Shift+Arrow changed
   * the order, so anybody who cannot hold a pointer down and drag it, which
   * includes every keyboard user and anybody using a touch device with limited
   * dexterity, could not put the dashboard they live in at the front.
   *
   * 2.5.7 asks for a SINGLE-POINTER alternative, not merely a keyboard one, so
   * the fix is a pair of real buttons (Move left / Move right, acting on the
   * dashboard currently shown), with Ctrl+Shift+Arrow as the shortcut while a
   * tab has focus. The dragging is untouched for those who prefer it. This is
   * the same answer the Kanban board gives with its per-card "Move to" control. */
  const moveBy = (key: string, delta: number) => {
    const keys = shown.map((m) => m.key);
    const i = keys.indexOf(key);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= keys.length) return;
    keys.splice(i, 1);
    keys.splice(j, 0, key);
    setSavedOrder(keys);
    // Keep the tab that just moved where the person can see it.
    requestAnimationFrame(() => {
      stripRef.current?.querySelector<HTMLElement>(`[data-dash="${key}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  };
  const posOf = (key: string) => shown.findIndex((m) => m.key === key);

  // The tab strip scrolls horizontally with chevron arrows instead of a
  // scrollbar. `arrows` tracks whether there is more to reveal on each side.
  const stripRef = useRef<HTMLDivElement>(null);
  const [arrows, setArrows] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const updateArrows = useCallback(() => {
    const el = stripRef.current; if (!el) return;
    setArrows({ left: el.scrollLeft > 4, right: el.scrollLeft < el.scrollWidth - el.clientWidth - 4 });
  }, []);
  useEffect(() => {
    updateArrows();
    const el = stripRef.current; if (!el) return;
    const ro = new ResizeObserver(updateArrows); ro.observe(el);
    window.addEventListener('resize', updateArrows);
    return () => { ro.disconnect(); window.removeEventListener('resize', updateArrows); };
  }, [updateArrows, shown.length, active]);
  const nudge = (dx: number) => stripRef.current?.scrollBy({ left: dx, behavior: 'smooth' });

  /* ---- A TAB THAT TAKES FOCUS IS BROUGHT INTO VIEW (WCAG 2.4.11, AA) -------
   *
   * The strip scrolls sideways, and there are more dashboards than fit across a
   * 1440 pixel window. Measured in a browser, focusing each control in turn and
   * sampling five points of its box: eight of the fifteen tabs were COMPLETELY
   * covered by the strip's own clipped edge while they held focus. Chromium's
   * own scroll-on-focus moved the strip a little and stopped short, so a
   * keyboard user tabbing along the strip was operating a control that was not
   * on the display. 2.4.11 Focus Not Obscured (Minimum) asks that the focused
   * component is not entirely hidden.
   *
   * `scrollIntoView` with `inline: 'nearest'` scrolls the strip by exactly the
   * amount that brings the tab's nearest edge inside, and `block: 'nearest'`
   * keeps it from scrolling the page vertically, so nothing moves for a tab
   * already in view. It is the same call `moveBy` makes after a reorder, for the
   * same reason.
   *
   * `behavior: 'instant'` rather than the default, because index.html gives
   * `.lg-tabstrip` a `scroll-behavior: smooth` that this call would otherwise
   * inherit: measured with the animation running, a tab focused from the
   * keyboard was still outside the visible run 120 ms later, and tabbing along
   * the strip interrupted each animation with the next. Focus should arrive, not
   * travel, and a jump is also the right answer for anybody who has asked their
   * system for reduced motion. The chevron buttons keep their smooth scroll,
   * because that one is a deliberate nudge and not a focus move. */
  const revealOnFocus = (e: { currentTarget: HTMLElement }) => {
    e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' as ScrollBehavior });
  };

  if (!shown.length) return (
    <div className="lg-app"><ScreenTitleBar title="Home" /><div className="lg-p-6 lg-text-muted">No module dashboards are available for your role.</div></div>
  );

  return (
    <div className="lg-app lg-flex lg-col lg-home-dashboards__box">
      <ScreenTitleBar title="Home" />
      {/* Module tab strip — alphabetical by default, drag a tab to reorder.
          Scrolls horizontally via the chevron arrows (no scrollbar). */}
      {/* `flexWrap` keeps the row inside a 320px viewport (WCAG 1.4.10 Reflow).
          The strip itself is `flex: 1` from a zero basis, so it never forces a
          break; only the fixed controls at the end of the row can wrap, and at
          a desktop width there is nothing to wrap. */}
      <div className="lg-flex lg-items-center lg-wrap lg-pr-2 lg-home-dashboards__panel lg-sticky-under-title">
        <TabArrow dir="left" show={arrows.left} onClick={() => nudge(-280)} />
        <div ref={stripRef} className="lg-tabstrip lg-flex lg-gap-1 lg-flex-1 lg-home-dashboards__box-2 lg-home-dashboards__div-i1" onScroll={updateArrows}
          
          onDragOver={(e) => { e.preventDefault(); }}
          onDrop={(e) => { e.preventDefault(); if (dragKey.current) reorder(dragKey.current, dragOver); dragKey.current = null; setDragOver(null); }}
        >
          {shown.map((m) => {
            const on = m.key === cur?.key;
            const isOver = dragOver === m.key && dragKey.current && dragKey.current !== m.key;
            return (
              <button key={m.key} onClick={() => setActive(m.key)}
                draggable
                data-dash={m.key}
                onFocus={revealOnFocus}
                title="Drag to reorder, or use the Move left and Move right buttons (Ctrl+Shift+Left / Ctrl+Shift+Right)"
                onKeyDown={(e) => {
                  // The keyboard half of 2.5.7: a modified arrow moves the tab
                  // itself, so a plain arrow is still free to do whatever the
                  // browser does with it.
                  if (!e.ctrlKey || !e.shiftKey) return;
                  if (e.key === 'ArrowLeft') { e.preventDefault(); moveBy(m.key, -1); }
                  else if (e.key === 'ArrowRight') { e.preventDefault(); moveBy(m.key, 1); }
                }}
                onDragStart={(e) => { dragKey.current = m.key; e.dataTransfer.effectAllowed = 'move'; }}
                onDragOver={(e) => { e.preventDefault(); if (dragOver !== m.key) setDragOver(m.key); }}
                onDragEnd={() => { dragKey.current = null; setDragOver(null); }}
                className={`lg-fs-base lg-nowrap lg-home-dashboards__button lg-home-dashboards__button-i2 ${(on) ? 'lg-home-dashboards__button-i2--v1a' : 'lg-home-dashboards__button-i2--v1b'} ${(isOver) ? 'lg-home-dashboards__button-i2--v2a' : 'lg-home-dashboards__button-i2--v2b'} ${(dragKey.current === m.key) ? 'lg-home-dashboards__button-i2--v3a' : 'lg-home-dashboards__button-i2--v3b'}`}>
                {m.label}
              </button>
            );
          })}
        </div>
        <TabArrow dir="right" show={arrows.right} onClick={() => nudge(280)} />
        {cur && (
          <div role="group" aria-label="Reorder the dashboard tabs" className="lg-flex lg-items-center lg-gap-1 lg-ml-2 lg-home-dashboards__box-3">
            <MoveButton dir="left" label={cur.label} disabled={posOf(cur.key) <= 0} onClick={() => moveBy(cur.key, -1)} />
            <MoveButton dir="right" label={cur.label} disabled={posOf(cur.key) >= shown.length - 1} onClick={() => moveBy(cur.key, 1)} />
          </div>
        )}
        {/* OPENS THE MODULE'S MAIN LIST, AND SAYS WHICH (build 26, staff
            testing 16 November: "Open Permits & Approvals" opened the same
            dashboard again). A dashboard with no main list of its own has no
            button: every figure on it already opens its own list. */}
        {cur && cur.main && <button onClick={() => onOpen(cur.key, cur.main)} className="lg-btn--ghost lg-fs-md lg-nowrap lg-home-dashboards__button-2">Open {String(cur.mainLabel || '').startsWith('the ') ? `${cur.label}: ${String(cur.mainLabel).slice(4)}` : cur.mainLabel} →</button>}
      </div>
      <div className="lg-flex-1 lg-flex lg-col lg-home-dashboards__box-4">
        {cur && cur.render((tab) => onOpen(cur.key, tab))}
      </div>
    </div>
  );
}

/** Moves the dashboard you are looking at one place along the strip. It is
 *  named after that dashboard ("Move Financials left") rather than "Move left",
 *  because a control whose name does not say what it moves is no use to anyone
 *  who cannot see which tab is selected. */
function MoveButton({ dir, label, disabled, onClick }: { dir: 'left' | 'right'; label: string; disabled: boolean; onClick: () => void }) {
  const text = `Move ${label} ${dir}`;
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={text} title={text}
      className={`lg-flex lg-items-center lg-justify-center lg-text-brand lg-home-dashboards__move-button-button lg-home-dashboards__button-i3 ${(disabled) ? 'lg-home-dashboards__button-i3--v1a' : 'lg-home-dashboards__button-i3--v1b'}`}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {dir === 'left' ? <path d="M19 12H5M11 6l-6 6 6 6" /> : <path d="M5 12h14M13 6l6 6-6 6" />}
      </svg>
    </button>
  );
}

// A round chevron button that scrolls the tab strip. It always occupies its slot
// (so tabs never jump) and fades in only when there's more to reveal that way.
//
// IT IS HIDDEN WITH `visibility`, NOT WITH `opacity` ALONE. At `opacity: 0` the
// button is invisible and still a live control: still in the accessibility tree,
// still focusable programmatically, and measured in a browser it was one of the
// controls that was completely covered while holding focus (WCAG 2.4.11 Focus
// Not Obscured, AA). `visibility: hidden` keeps the slot, so the tabs still
// never jump, and takes the button out of the tab order and out of the tree
// together, so there is no invisible control to land on. The transition names
// `visibility` as well so the fade still reads as a fade.
function TabArrow({ dir, show, onClick }: { dir: 'left' | 'right'; show: boolean; onClick: () => void }) {
  return (
    <button aria-label={dir === 'left' ? 'Scroll tabs left' : 'Scroll tabs right'} onClick={onClick} tabIndex={show ? 0 : -1}
      className={`lg-flex lg-items-center lg-justify-center lg-text-brand lg-pointer lg-home-dashboards__tab-arrow-button lg-home-dashboards__button-i3 ${(show) ? 'lg-home-dashboards__button-i4--v1a' : 'lg-home-dashboards__button-i4--v1b'}`}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
        {dir === 'left' ? <path d="M15 6l-6 6 6 6" /> : <path d="M9 6l6 6-6 6" />}
      </svg>
    </button>
  );
}

import { createContext, useContext, ReactNode, useRef, useLayoutEffect } from 'react';
import { BRAND } from './ui';
import { NavIcon } from './NavIcon';
import { useCoveredInert } from './Dialog';
import { moduleHasRoute, moduleIcon, moduleName, screenName, type ModuleName } from './Modules';
import './styles/screens/batch1.css';

/**
 * Build consistent header props (icon tile + "Home › Module › Tab" breadcrumb +
 * title) for a module screen, so every screen's header looks the same. Spread
 * the result into <ScreenTitleBar {...moduleHeader('Knowledge Base', tabLabel)} />
 * and optionally add a `count`.
 *
 * ---- WHY THE HEADING IS THE SCREEN, NOT THE MODULE ---------------------------
 * The title used to be `label`, which is the MODULE. Measured in the running
 * app, that made the only heading on twenty different administration screens
 * say "Administration": System Health, Council Identity, Public Holidays,
 * Document Templates and the rest all answered the same word to heading
 * navigation, all 48 Financials screens answered "Financials", and Journals,
 * Trial Balance and Year-End Close were indistinguishable from one another.
 * A heading that is the same on 48 screens describes none of them, which is
 * WCAG 2.4.6 Headings and Labels (AA) on the one landmark a screen-reader user
 * jumps to first.
 *
 * The module has not gone anywhere: it is the middle segment of the breadcrumb
 * directly above the heading, where it already was, and it is still a link back
 * to the module. So nothing is lost and the heading now names the thing you are
 * looking at.
 *
 * `tab || label` and not `tab ?? label` on purpose: a caller can compute the tab
 * name from a lookup that misses (PrivacyWorkspace's `TABS.find(...)?.[1]`) and
 * hand us undefined or an empty string, and an empty heading is worse than the
 * module's name. A screen with no tab at all, a module landing page such as
 * Reports, Procurement or Query Builder, keeps the module as its heading,
 * which on that screen IS the screen's name.
 *
 * a11y.ts composes the document title from the BREADCRUMB rather than from this
 * heading, and its own note says the composition holds "if the heading is ever
 * made the screen name", so the browser tab text is unchanged by this.
 *
 * ---- AND WHY THE MODULE IS NO LONGER A FREE STRING --------------------------
 * `label` used to be `string`, typed out again by each of the ~80 screens that
 * call this. That made the breadcrumb a SECOND list of module names, kept in
 * agreement with the menu's list and with the router's `openModule` switch by
 * nothing at all — and fourteen of them had drifted out of it. Every clickable
 * segment naming one of those fourteen went through `openModule`'s
 * `default: return onNav('home')`, so pressing it discarded whatever the officer
 * had open and dropped them on the Home dashboards.
 *
 * The parameter is now `ModuleName`, a union derived from the one table in
 * Modules.ts, so a screen that invents a module name fails to COMPILE rather
 * than shipping a breadcrumb that goes nowhere. The name is resolved through
 * that table on the way out, which is also what makes the heading agree with
 * the menu entry that opened it: `moduleHeader('Property')` is the metadata grid
 * view's own title and now draws "Properties", the name the menu uses.
 *
 * The one-argument form is a SCREEN that is its own module landing (Reports,
 * Cost Allocation, a metadata register). That string lands in the LAST
 * breadcrumb segment, which is never a link, so it stays an ordinary string.
 */
export function moduleHeader(module: ModuleName, tab: string | undefined): { icon: ReactNode; breadcrumb: string; title: string };
export function moduleHeader(screen: string): { icon: ReactNode; breadcrumb: string; title: string };
export function moduleHeader(label: string, tab?: string): { icon: ReactNode; breadcrumb: string; title: string } {
  const mod = moduleName(label);
  const screen = tab ? screenName(label, tab) : undefined;
  return {
    icon: <NavIcon label={moduleIcon(label)} size={20} />,
    breadcrumb: screen ? `Home › ${mod} › ${screen}` : `Home › ${mod}`,
    title: screen || mod,
  };
}

/**
 * Shared screen chrome so every screen opened from the left-hand menu looks and
 * behaves the same way — a purple title bar with a pop-out / pop-in toggle, just
 * like the action drawers (Create Customer, Configure Fields, …).
 *
 * "Pop out" puts the screen into focus mode: the left menu is hidden and the
 * content fills the whole window. "Pop in" brings the menu back. The state lives
 * in App and is shared through this context so the toggle works from any screen
 * without threading props through every component.
 */
export const FocusContext = createContext<{ full: boolean; toggle: () => void }>({ full: false, toggle: () => {} });

/**
 * Lets the shared header turn breadcrumb segments into working links: `home()`
 * returns to the Home dashboards and `openModule(label)` opens that module's
 * landing screen. App provides the real implementations.
 *
 * ---- WHY `openScreen` WAS ADDED ---------------------------------------------
 * `openModule(label)` opens a module's LANDING screen and nothing else. Ten of
 * the seventy-four empty states name a destination, and three of them could not
 * be turned into a control at all: all three say "Administration, Set Up Your
 * Council", and Administration's landing screen is Council Identity. The
 * sentence named a screen inside a module, and nothing outside App.tsx could
 * open one — so AssetsWorkspace, FinanceWorkspace and OrganisationWorkspace each
 * kept telling an officer to go and find it from memory.
 *
 * `openScreen(nav)` is that missing half, and it answers the permission question
 * as well as the navigation one: it returns a FUNCTION when this officer may
 * open that screen and NULL when they may not, which is exactly the shape
 * `EmptyStateLink`'s `onGo` takes — no permission, no control, and the sentence
 * stays true. App implements it on `resolveFix`, the go-live checklist's own
 * permission-checked resolver, rather than on a second opinion about which
 * permission each screen needs. The DEFAULT returns null, so a screen rendered
 * outside the shell (a test, a preview) draws the words rather than a dead
 * button.
 */
export const ScreenNav = createContext<{
  home: () => void;
  openModule: (label: string) => void;
  /** The navigation for a screen by its nav key, or null where this officer
   *  lacks the permission that screen's own endpoints require. */
  openScreen: (nav: string) => (() => void) | null;
}>({ home: () => {}, openModule: () => {}, openScreen: () => null });

/** Renders a "Home › Module › Screen" breadcrumb where every segment except the
 *  current (last) one is a working link back to that screen.
 *
 *  ---- Why these are <button>s now ------------------------------------------
 *  The clickable segments were `<span onClick>`: no tabIndex, no role, no key
 *  handler. That is exactly the Level A failure (WCAG 2.1.1 Keyboard) the left
 *  menu had — mouse-only — and it matters here because on a screen reached from
 *  three menu levels down the breadcrumb is often the shortest way back out.
 *
 *  `<nav aria-label="Breadcrumb">` around an ordered list is the structure
 *  assistive technology expects, and `aria-current="page"` marks the segment you
 *  are already on so it is not announced as somewhere else to go.
 *
 *  ---- Why it WRAPS instead of truncating -----------------------------------
 *  It was `whiteSpace: nowrap` with an ellipsis. At 320 CSS pixels (WCAG 1.4.10
 *  Reflow) a nowrap breadcrumb inside a flex header does not truncate — it
 *  refuses to shrink, and it was one of the two things pushing every register
 *  screen wider than the viewport. Wrapping costs a line of height on a phone
 *  and nothing at all on a desktop, where it has never needed a second line.
 *
 *  ---- Why a segment is sometimes NOT a link --------------------------------
 *  Every segment but the last used to be drawn as a button unconditionally, and
 *  fourteen of the module names screens were handing in had no route behind them
 *  at all, so the button ran `openModule`'s `default: return onNav('home')`. It
 *  looked like a link, focused like a link, announced as a link, and what it did
 *  was throw away whatever the officer had open. The table in Modules.ts says
 *  which modules have somewhere to go; one that does not is drawn as plain text
 *  — no link colour, no pointer cursor, no tab stop, no button role — because a
 *  control that cannot do anything should not look like one, and offering it to
 *  a keyboard or screen-reader user is worse than not offering it at all. */
function Breadcrumb({ text }: { text: string }) {
  const nav = useContext(ScreenNav);
  const segs = text.split('›').map((s) => s.trim()).filter(Boolean);
  return (
    <nav aria-label="Breadcrumb" className="lg-fs-sm lg-fw-600 lg-mb-1 lg-screen-chrome__nav-tinted-tracked lg-screen-chrome__nav-i1">
      <ol className="lg-flex lg-wrap lg-items-center lg-m-0 lg-p-0 lg-screen-chrome__list-bare-list">
        {segs.map((seg, i) => {
          const last = i === segs.length - 1;
          // Home always goes home. Anything else is a link only while the one
          // table says that module has a landing screen.
          const linked = !last && (seg === 'Home' || moduleHasRoute(seg));
          return (
            <li key={i} className="lg-flex lg-items-center lg-screen-chrome__li-i2">
              {i > 0 && <span aria-hidden="true" className="lg-screen-chrome__text-faded-spaced">›</span>}
              {last
                ? <span aria-current="page">{seg}</span>
                : linked
                  ? <button type="button" className="lg-crumb lg-p-0 lg-m-0 lg-pointer lg-screen-chrome__btn-min-h24-bg-none"
                    onClick={(e) => { e.stopPropagation(); seg === 'Home' ? nav.home() : nav.openModule(seg); }}>{seg}</button>
                  : <span>{seg}</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * A menu-launched screen (Configure Fields, Import/Export, Create Customer, …)
 * rendered as a full content-area page — the same chrome as the base screens
 * (Debt Recovery etc.): a purple title bar with the pop-out/pop-in toggle, no
 * close "×". It covers the content area (the menu stays visible and clickable);
 * you leave it by choosing another menu item. Optional footer for form actions.
 */
/** The shell of a menu-launched page: a grey content-area backdrop with the same
 *  centered card (S.app) and title bar as the base screens (Search Properties,
 *  Debt Recovery, …), so every screen looks identical. Children render inside the
 *  card, directly below the title bar (provide your own body padding / footer). */
export function PageShell({ title, lead, children }: { title: ReactNode; lead?: ReactNode; children: ReactNode }) {
  const focus = useContext(FocusContext);
  // ---- What this overlay covers, it also has to cover for a screen reader ----
  // This is a full-screen overlay: the register, the workspace or the wizard
  // underneath is completely hidden on the display. It was not hidden in the
  // accessibility tree. Measured with the governance meeting page open over the
  // Council Meetings register, the tree still exposed the whole register — two
  // level-1 headings, hundreds of controls — so heading navigation offered two
  // different pages at once and the virtual cursor could walk off the record
  // into a screen nobody could see. See useCoveredInert in Dialog.tsx.
  const shell = useRef<HTMLDivElement>(null);
  useCoveredInert(shell);
  // The left menu stays visible even when popped out: the overlay always sits to
  // the right of the sidebar. "Pop out" just lets the card use the full width of
  // the content area instead of the centered, max-width card.
  // Popped out: lg-screen-chrome__card--full drops the card's max width, margin, corners and side borders.
  // `lg-content-overlay` is what tells the narrow-viewport rules in index.html
  // to drop the 240px gap this overlay leaves for the left menu. Below 960px the
  // menu is a drawer behind a Menu button, so that gap is no longer beside anything:
  // measured at 320 CSS pixels it left the card 80px wide and clipped most of
  // the screen out of reach (WCAG 1.4.10 Reflow).
  return (
    <div ref={shell} className="lg-content-overlay lg-overlay-content lg-screen-chrome__box-bg-page-scroll lg-screen-chrome__div-i3">
      <div className={`lg-screen lg-app${focus.full ? ' lg-screen-chrome__card--full' : ''}`}>
        <ScreenTitleBar title={title} lead={lead} />
        {children}
      </div>
    </div>
  );
}

export function ScreenPage({ title, lead, footer, children }: { title: ReactNode; lead?: ReactNode; footer?: ReactNode; children: ReactNode }) {
  return (
    <PageShell title={title} lead={lead}>
      <div className="lg-p-5">{children}</div>
      {footer && <div className="lg-drawer-foot">{footer}</div>}
    </PageShell>
  );
}

/* ---- THE TOP THREE BARS STAY PUT (Changes for Claude v3, 12 November) ------
 * The open-screen tabs, the screen header and the bar directly under it (the
 * Home dashboard tabs) all stay at the top while the page scrolls.
 *
 * The header sits under the tabs ONLY when it scrolls with the page itself. On
 * 11 November it was pushed down by the tabs' height everywhere, and on screens
 * that scroll inside their own box (a full-page screen such as Set up your
 * council, which is drawn over the tabs) that left a gap above the header and
 * hid its buttons. So the header now looks for its own scrolling box: none
 * means the page scrolls, the tabs are above it, and it takes the class that
 * moves it under them; a box of its own means it stays at that box's top.
 * Its height is published to its parent, so the bar under it can sit under it.
 * ------------------------------------------------------------------------- */
function scrollsInOwnBox(el: HTMLElement): boolean {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if (oy === 'auto' || oy === 'scroll') return true;
    if (getComputedStyle(p).position === 'fixed') return true;
  }
  return false;
}
function useStickyUnderTabs(bar: { current: HTMLDivElement | null }) {
  useLayoutEffect(() => {
    const el = bar.current; if (!el) return;
    const own = scrollsInOwnBox(el);
    el.classList.toggle('lg-titlebar--under-tabs', !own);
    const parent = el.parentElement;
    const publish = () => { if (parent) parent.style.setProperty('--lg-titlebar-h', `${Math.round(el.getBoundingClientRect().height)}px`); };
    publish();
    const RO = (window as any).ResizeObserver;
    const ro = RO ? new RO(publish) : null;
    ro?.observe(el);
    return () => { ro?.disconnect(); };
  }, []);
}

/**
 * The defined screen header: a solid deep-teal band with a white title, an
 * optional icon tile, an optional record-count chip and breadcrumb, and the
 * pop-out/pop-in toggle. Every menu-launched screen shares it, so all screens
 * get the same strong, branded header. All extras are optional — a bare
 * `title` still renders a complete teal header.
 */
export function ScreenTitleBar({ title, icon, count, breadcrumb, lead, children }: { title: ReactNode; icon?: ReactNode; count?: ReactNode; breadcrumb?: ReactNode; lead?: ReactNode; children?: ReactNode }) {
  const { full, toggle } = useContext(FocusContext);
  const hasCount = count != null && count !== '';
  const bar = useRef<HTMLDivElement>(null);
  useStickyUnderTabs(bar);
  return (
    /* ---- WHY THIS BAR WRAPS --------------------------------------------
        At 320 CSS pixels (WCAG 1.4.10 Reflow, AA) this was a single
        non-wrapping flex line, and the toolbar controls a screen adds through
        `children` are `flexShrink: 0`, so the title block was the only thing
        that could give. It gave everything: measured on System Health at 320
        px the <h1> rendered 27 px wide against a 147 px content width, so the
        heading, which is the screen's name and the thing a screen-reader user
        navigates by, showed as "A..". Council Meetings and Service Requests
        were cut the same way. Number Formats, whose bar carries no extra
        controls, was fine at the same width, which is what identified the
        cause.

        So the bar wraps: the title block asks for a 220 px basis and grows,
        and the trailing controls carry `marginLeft: auto` in place of the old
        flexible spacer, which keeps them hard against the right edge on one
        line and moves them onto a second line rather than squeezing the
        heading when there is not room for both. On a desktop the bar still
        draws as exactly one line, unchanged. */
    <div ref={bar} className="lg-flex lg-wrap lg-items-center lg-text-white lg-screen-chrome__box-sticky-bg-brand">
      {/* Controls that belong BESIDE the title rather than inside it. A Back
          button used to be passed in as part of `title` and so ended up inside
          the <h1>: the record page for a council meeting announced as "left
          arrow M T G dash 0 0 0 0 2 — Ordinary Council Meeting", with the glyph
          read as part of the heading, and the button itself named by nothing
          but that glyph. */}
      {lead}
      {icon && <span className="lg-flex lg-items-center lg-justify-center lg-shrink-0 lg-screen-chrome__text-w38-h38">{icon}</span>}
      <div className="lg-screen-chrome__div-i4">
        {breadcrumb && (typeof breadcrumb === 'string'
          ? <Breadcrumb text={breadcrumb} />
          : <div className="lg-fs-sm lg-fw-600 lg-mb-1 lg-nowrap lg-screen-chrome__box-tinted-clip">{breadcrumb}</div>)}
        <div className="lg-flex lg-wrap lg-items-center lg-gap-3 lg-screen-chrome__div-i5">
          {/* ---- Why this is an <h1> ------------------------------------------
              Before this it was a <span>, and so was every other screen title in
              the product: an audit of all 273 staff screens found ZERO headings
              of any level anywhere. Visually the app is full of headings; in the
              accessibility tree it was one flat run of text, so a screen-reader
              user had no document outline and no way to jump to the content —
              the single most common way blind users navigate a page simply did
              not work. That is WCAG 1.3.1 (Info and Relationships), Level A.

              One <h1> per screen is correct here: the shell renders exactly one
              ScreenTitleBar at a time, and this is that screen's title. The
              styling is unchanged — a heading element carries no appearance of
              its own once font-size/weight/margin are set.

              It no longer clips. `whiteSpace: nowrap` with an ellipsis is what
              turned "Administration" into "A.." at 320 px: an ellipsis hides
              the screen's name from the person who most needs it and gives
              nothing back, because the text has nowhere to go on a line it is
              not allowed to leave. Wrapping costs a line of height on a phone
              and nothing on a desktop, where these titles have never needed a
              second line. */}
          <h1 className="lg-m-0 lg-fs-2xl lg-fw-800 lg-text-white lg-screen-chrome__heading-inherit-font-tracked lg-screen-chrome__h1-i6">{title}</h1>
          {hasCount && <span className="lg-fs-sm lg-fw-700 lg-text-white lg-shrink-0 lg-nowrap lg-screen-chrome__text-bg-shade-rounded">{count}</span>}
        </div>
      </div>
      <div className="lg-flex lg-items-center lg-gap-3 lg-shrink-0 lg-ml-auto">
        {children}
        <button onClick={toggle}
          title={full ? 'Collapse to standard width' : 'Pop out to full width'}
          aria-label={full ? 'Collapse to standard width' : 'Pop out to full width'}
          className="lg-text-white lg-pointer lg-flex lg-items-center lg-justify-center lg-screen-chrome__btn-w32-h28">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {full
              ? <path d="M9 4v5H4M15 20v-5h5M20 9h-5V4M4 15h5v5" />
              : <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />}
          </svg>
        </button>
      </div>
    </div>
  );
}

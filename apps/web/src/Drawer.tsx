import { cssVars, cssPx } from './ui';
import { ReactNode, createContext, useContext, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { FocusContext, ScreenPage } from './ScreenChrome';
import { useDialog } from './Dialog';
import './styles/screens/batch6.css';
import { GuidedForm } from './GuidedForm';

/** How many drawers deep this is: 0 on a screen, 1 inside a drawer (build 38). */
const DrawerDepth = createContext(0);

/** A form that makes a new record, by its title: "New booking", "Create Customer", "+ New position". */
export function isCreateTitle(title: ReactNode): boolean {
  return typeof title === 'string' && /^(\+\s*)?(new|create)\b/i.test(title.trim());
}

/**
 * Reusable side drawer with a built-in "pop out to full screen" toggle.
 *
 * Every screen opened from a cog / action menu uses this, so the layout, the
 * full-screen behaviour and the close affordance are identical everywhere — and
 * the same components render sensibly on a phone (a drawer is already ~full
 * width on a narrow screen; the toggle makes it edge-to-edge). Keeping this one
 * wrapper is part of building "mobile-first": the screens a future native app
 * mirrors are consistent and self-contained.
 */
export function Drawer({ title, subtitle, width = 560, onClose, onBack, headerActions, footer, children, initialFull, page, dismissOnBackdrop, guided }: {
  title: ReactNode; subtitle?: ReactNode; width?: number; onClose: () => void; onBack?: () => void;
  headerActions?: ReactNode; footer?: ReactNode; children: ReactNode; initialFull?: boolean; page?: boolean;
  // By default a click on the dark backdrop does NOT close the drawer — otherwise
  // a stray click while filling in a screen (e.g. logging a service request) would
  // silently discard the work in progress. Close is always available via the ×,
  // the ← back button, or a footer Cancel. Opt in per-drawer only for lightweight,
  // nothing-to-lose viewers where quick click-away dismissal is genuinely wanted.
  dismissOnBackdrop?: boolean;
  /** Build 38: false for a form that has a wizard of its own (Create Customer, Create a Service Request). */
  guided?: boolean;
}) {
  /* ---- EVERY FORM THAT MAKES A NEW RECORD OPENS WHERE CREATE CUSTOMER DOES ------------------
     Changes for Claude version 8: "The opening position of new forms is inconsistent ... Please
     use the same positioning currently used for the Create Customer form in all forms where
     relevant." Create Customer opens as a page in the content area, beside the menu, with the
     screen's own header and a Back arrow. So does every form that makes a new record when it is
     opened from a screen (not from inside another form, where it stays a drawer over that form so
     the form underneath is not lost). Editing an existing record still opens beside the register,
     as Edit Customer does. A long form there gets the Guided / Single form choice. */
  /* Build 39 (Changes for Claude version 9): "Some forms are still right aligned when they open.
     For example: Viewing property." So every form opened from a screen now opens as a page where
     Create Customer does, viewing and editing as well as creating; only a form opened from inside
     another form stays a drawer over it, and a light viewer that closes on a click outside it
     (dismissOnBackdrop) stays beside the screen. Every long form opened as a page gets the Guided
     / Single form choice. */
  const depth = useContext(DrawerDepth);
  const asPage = page ?? (depth === 0 && !dismissOnBackdrop);
  const longForm = guided !== false && (asPage || isCreateTitle(title));
  const [full, setFull] = useState(!!initialFull);
  /* A SUBTITLE THAT IS A PLAIN STRING GETS ITS OWN SEPARATOR.
     The header renders {title}{subtitle} with nothing between them, which is
     right for the callers that pass an already-styled element (a badge, a
     muted span carrying its own margin) and wrong for the ones that pass a
     bare string: "Resident parking permit" beside "Resident" came out as
     "Resident parking permitResident" in the heading of every drawer that did
     it. Wrapping only the string case keeps the styled callers exactly as they
     are. */
  const subtitleNode = typeof subtitle === 'string' && subtitle
    ? <span className="lg-fs-md lg-ml-3 lg-fw-400 lg-drawer__text">{subtitle}</span>
    : subtitle;
  const focus = useContext(FocusContext);
  // Dialog semantics + keyboard behaviour for every action screen in the
  // product: role/aria-modal, initial focus, a focus trap, Escape to close and
  // focus restored to whatever opened it. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  // Menu-launched screens render as a full content-area page (same chrome as the
  // base screens) rather than a drawer with a close "×".
  // The Back button goes in the title bar's `lead` slot, NOT inside the title.
  // Inside it, it landed inside the <h1>: the heading announced as "left arrow
  // MTG-00002 — Ordinary Council Meeting", and the button's own accessible name
  // was the arrow character and nothing else. axe passes both — a heading with
  // text is a heading, and a button with a glyph in it has a name.
  if (asPage) return (
    <DrawerDepth.Provider value={depth + 1}>
    {/* A non-modal dialog: named by its title, the menu beside it still usable. */}
    <div role="dialog" aria-labelledby={titleId} className="lg-drawer-page">
    <ScreenPage
      lead={onBack || onClose ? <button className="lg-flex lg-text-white lg-pointer lg-fs-xl lg-items-center lg-justify-center lg-shrink-0 lg-drawer__btn" title="Back" aria-label="Back" onClick={onBack || onClose}>←</button> : undefined}
      title={<span className="lg-flex lg-items-center lg-gap-3"><span id={titleId}>{title}{subtitleNode}</span>{headerActions && <span className="lg-ml-auto lg-flex lg-gap-2">{headerActions}</span>}</span>}
      footer={longForm ? undefined : footer}
    >{longForm ? <GuidedForm footer={footer}>{children}</GuidedForm> : children}</ScreenPage>
    </div>
    </DrawerDepth.Provider>
  );
  /* RENDERED ON THE PAGE ITSELF, NOT WHERE IT WAS OPENED FROM. A drawer opened
     from inside the menu (the user manuals), from inside a grid, or from inside
     another drawer sat in that parent's stacking context, so a sticky grid
     header could be painted over it, and a drawer opened from a drawer could
     open BEHIND the one it came from and close along with it. A portal to the
     body puts every drawer on top of the page, the most recently opened on top
     of the rest, and closing the top one leaves the one beneath exactly as it
     was. useDialog still makes everything else inert while it is open. */
  return createPortal(
    <div className={`${full ? `lg-content-overlay lg-overlay-content${focus.full ? ' lg-drawer__overlay-flush' : ''}` : 'lg-overlay'} lg-drawer-layer`} onClick={dismissOnBackdrop ? (onBack || onClose) : undefined}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className={full ? 'lg-drawer--full lg-drawer__panel' : 'lg-drawer lg-drawer__panel lg-drawer__panel-side lg-drawer__div-i3--v1b'} style={full ? undefined : cssVars({ '--lg-drawer-i3-width': cssPx(width) })} onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          {/* A <div>, not a <span>: it now contains a heading, and a heading
              inside phrasing content is invalid markup that some parsers and
              some assistive technology handle differently from each other. */}
          <div className="lg-flex lg-items-center lg-gap-3 lg-drawer__div-i1">
            {onBack && <button className="lg-flex lg-text-white lg-pointer lg-fs-xl lg-items-center lg-justify-center lg-shrink-0 lg-drawer__btn" title="Back" aria-label="Back" onClick={onBack}>←</button>}
            {/* ---- Why the drawer's title is an <h1> ------------------------
                This drawer is the wrapper behind every action screen in the
                product, and while one is open EVERYTHING else is inert (see
                useDialog) — so this is not a second heading competing with the
                screen's, it is the only heading exposed at all. Measured before
                this change, an open action drawer exposed no heading of any
                level: the dialog announced its name once on entry and then a
                screen-reader user had no outline whatever inside a form that can
                run to forty fields. Heading navigation, the commonest way a
                blind user moves around a page, did nothing in exactly the state
                where the work happens.

                It also carries `id={titleId}`, so the same element both names
                the dialog and structures it — one source, so they cannot drift.
                The font is inherited, so nothing changes on screen. */}
            <h1 id={titleId} title={typeof title === 'string' ? title : undefined}
                className="lg-m-0 lg-nowrap lg-drawer__heading lg-drawer__h1-i2">{title}{subtitleNode}</h1>
          </div>
          <div className="lg-flex lg-gap-2 lg-items-center lg-shrink-0">
            {headerActions}
            <button className="lg-flex lg-text-white lg-pointer lg-fs-base lg-items-center lg-justify-center lg-drawer__btn-2" title={full ? 'Exit full screen' : 'Pop out to full screen'} aria-label={full ? 'Exit full screen' : 'Full screen'} onClick={() => setFull((f) => !f)}>
              {full ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M9 4v5H4M15 20v-5h5M20 9h-5V4M4 15h5v5" /></svg> : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>}
            </button>
            <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
          </div>
        </div>
        <DrawerDepth.Provider value={depth + 1}>
        {longForm
          ? <GuidedForm footer={footer} bodyClassName="lg-drawer-body">{children}</GuidedForm>
          : <><div className="lg-drawer-body">{children}</div>{footer && <div className="lg-drawer-foot">{footer}</div>}</>}
        </DrawerDepth.Provider>
      </div>
    </div>,
    document.body,
  );
}


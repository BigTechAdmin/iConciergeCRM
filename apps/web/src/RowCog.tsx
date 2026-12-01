import { cssVars, cssPx } from './ui';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './styles/screens/batch6.css';

export type RowAction = { label: string; onClick: () => void; danger?: boolean };

/**
 * The standard ⋯ row-action menu used across the grids — a fixed-position
 * dropdown that never clips and closes on outside click / page scroll.
 *
 * ---- Why this was the worst accessibility defect in the product -------------
 * The ⋯ trigger was already a <button>, so a keyboard user could open the menu.
 * Every item inside it was `<div onClick>`: no tabIndex, no role, no key
 * handler. So the menu opened, showed its actions, and there was no way to
 * choose one without a mouse — and this menu is the primary route into the
 * action screens on every register in the product (Edit, Merge, Issue notice,
 * Record payment…). Opening a door onto a wall is worse than no door: it is
 * WCAG 2.1.1 (Keyboard) at Level A, and it silently closed most of the day-to-day
 * work of the application to keyboard and screen-reader users.
 *
 * What it is now, and why each part:
 *
 *   • Items are real <button>s inside `role="menu"` / `role="menuitem"`, so they
 *     are focusable, activate on Enter and Space for free, and are announced as
 *     "menu item, 2 of 7" rather than as a stray line of text.
 *
 *   • Opening moves focus to the FIRST item. A menu that opens without moving
 *     focus leaves a keyboard user's focus on the trigger with a list floating
 *     somewhere they cannot get to — the tab order does not follow a fixed-position
 *     popup, because in the DOM it is a sibling, not a child.
 *
 *   • Arrow keys move between items, Home/End jump to the ends. This is the
 *     WAI-ARIA menu pattern and it is what a screen-reader user will try first.
 *
 *   • Escape closes and returns focus to the ⋯ button, so the row you were on is
 *     still the row you are on. Tab also closes it — a menu you have tabbed out
 *     of is not open any more, and leaving it on screen while focus is elsewhere
 *     is how you end up with two menus visible at once.
 *
 *   • `aria-haspopup` / `aria-expanded` on the trigger tell you, before you press
 *     it, that it opens something and whether it is already open.
 *
 * The trigger also carries a real `aria-label`: "⋯" announced on its own is the
 * horizontal-ellipsis character, which is not a description of anything.
 */
export function RowCog({ actions, label = 'Row actions' }: { actions: RowAction[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; right: number; maxW: number; maxH: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    const onScroll = (e: Event) => { if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return; setOpen(false); };
    const onResize = () => setOpen(false);
    window.addEventListener('scroll', onScroll, true); window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', onResize); };
  }, [open]);

  // Focus the first action as soon as the menu is on screen. Without this the
  // menu is open but unreachable from the keyboard: it is position:fixed and a
  // DOM sibling of the trigger, so Tab does not walk into it.
  useEffect(() => { if (open) itemRefs.current[0]?.focus(); }, [open]);

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  };

  function toggle(e: React.MouseEvent<HTMLButtonElement>) {
    if (open) { setOpen(false); return; }
    const r = e.currentTarget.getBoundingClientRect();
    // Anchor the menu's right edge to the button's right edge so it grows
    // leftwards to fit its content — never wider than the space available.
    const right = Math.max(8, Math.round(window.innerWidth - r.right));
    const maxW = Math.round(window.innerWidth - right - 8);
    const below = window.innerHeight - r.bottom - 12, above = r.top - 12;
    /* OPEN TOWARDS THE SIDE THE WHOLE MENU FITS. Opening downwards whenever
       there were 180 pixels below the row meant a nine-item menu near the foot
       of a list opened down into a scrolling strip of four items. The menu now
       opens upwards when it would not fit below and there is more room above,
       and it only scrolls when it fits on neither side. */
    const needed = actions.length * 44 + 10;
    const up = below < needed && above > below;
    const maxH = Math.round(Math.min(up ? above : below, window.innerHeight * 0.8));
    setPos(up ? { bottom: window.innerHeight - r.top + 4, right, maxW, maxH } : { top: r.bottom + 4, right, maxW, maxH });
    setOpen(true);
  }

  // The WAI-ARIA menu keyboard contract. Arrow keys wrap, so a long list of row
  // actions can be walked in either direction without counting.
  function onMenuKeyDown(e: React.KeyboardEvent) {
    const items = itemRefs.current.filter(Boolean) as HTMLButtonElement[];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (i: number) => { e.preventDefault(); items[(i + items.length) % items.length].focus(); };
    switch (e.key) {
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(true); break;
      case 'Tab': close(false); break;                    // tabbed away — the menu is done
      case 'ArrowDown': focusAt(at + 1); break;
      case 'ArrowUp': focusAt(at - 1); break;
      case 'Home': focusAt(0); break;
      case 'End': focusAt(items.length - 1); break;
      default: break;
    }
  }

  return (
    <>
      <button ref={triggerRef} type="button" className="lg-cog" onClick={toggle}
        aria-haspopup="menu" aria-expanded={open} aria-label={label}>
        <span aria-hidden="true">⋯</span>
      </button>
      {/* RENDERED ON THE PAGE ITSELF, NOT INSIDE THE GRID. Drawn inside the
          table, the menu sat in the row's stacking context, so a sticky column
          header (which makes its own) was painted over it: the menu showed half
          hidden behind the filter row and the covered items could not be clicked.
          A portal to the body with a z-index above every panel and drawer puts
          it on top of everything, on every grid, whatever the grid is inside. */}
      {open && pos && createPortal(
        <>
          <div className="lg-row-cog__layer" onClick={() => close(false)} />
          <div ref={ref} role="menu" aria-label={label} onKeyDown={onMenuKeyDown}
            className="lg-row-cog__scroll lg-row-cog__div-i1" style={cssVars({ '--lg-row-cog-i1-top': cssPx(pos.top), '--lg-row-cog-i1-bottom': cssPx(pos.bottom), '--lg-row-cog-i1-right': cssPx(pos.right), '--lg-row-cog-i1-max-width': cssPx(pos.maxW), '--lg-row-cog-i1-max-height': cssPx(pos.maxH) })}>
            {actions.map((a, i) => (
              <button key={i} type="button" role="menuitem"
                ref={(n) => { itemRefs.current[i] = n; }}
                onClick={() => { setOpen(false); a.onClick(); }}
                className={`lg-menu-item lg-w-full lg-text-left lg-fs-base lg-block lg-row-cog__item ${(a.danger) ? 'lg-row-cog__button-i2--v1a' : 'lg-row-cog__button-i2--v1b'}`}>{a.label}</button>
            ))}
          </div>
        </>,
        document.body,
      )}
    </>
  );
}

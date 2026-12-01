import { useEffect, useRef, useState } from 'react';
import { cssVars, cssPx } from './ui';
import './styles/screens/batch6.css';

/**
 * THE SCREENS YOU HAVE OPEN, ALONG THE TOP (testers' suggestion, 6 November).
 *
 * An officer moving between a customer, the waste bookings and a venue had to go
 * back through the menu, or search for each, every time. Every screen opened
 * from the menu now leaves a tab here, named as the screen names itself, and a
 * press on the tab goes straight back to it. The × takes a tab away. The list is
 * kept in this browser only, for this officer's convenience, and holds the ten
 * most recent screens.
 *
 * These are ordinary buttons, not an ARIA tab list: each one navigates to a
 * screen, which is what a link or button is for, and the one on show is marked
 * with aria-current like the menu row it matches.
 *
 * MORE THAN A ROW'S WORTH (11 November, Changes for Claude v1: "harder to
 * navigate once more than 9 tabs are open and a scroll bar appears ... An
 * option to close all open tabs"). The strip now scrolls with arrow buttons
 * either end instead of a thin scroll bar, keeps the screen on show in view,
 * and ends with an "All tabs" list: every open screen by name, one press to
 * reach the last one, plus "Close all tabs" and "Close the other tabs".
 */
export type OpenTab = { key: string; label: string };

export function OpenTabs({ tabs, activeKey, onOpen, onClose, onCloseAll, onCloseOthers }: { tabs: OpenTab[]; activeKey: string; onOpen: (key: string) => void; onClose: (key: string) => void; onCloseAll?: () => void; onCloseOthers?: (keep: string) => void }) {
  const strip = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  /* The strip stays at the top while the page scrolls, and says how tall it is
     (--lg-tabs-h) so the screen header can sit directly under it (Changes v3).
     With fewer than two tabs nothing is drawn, so the height is nil. */
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = document.documentElement;
    const el = barRef.current;
    const publish = () => root.style.setProperty('--lg-tabs-h', `${el ? Math.round(el.getBoundingClientRect().height) : 0}px`);
    publish();
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(publish) : null;
    if (el) ro?.observe(el);
    return () => { ro?.disconnect(); root.style.setProperty('--lg-tabs-h', '0px'); };
  }, [tabs.length >= 2]);
  const measure = () => {
    const el = strip.current; if (!el) return;
    setEdges({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
  };
  useEffect(() => {
    measure();
    const el = strip.current; if (!el) return;
    // The screen on show is always scrolled into view, so the last tab opened is never off the end.
    const on = el.querySelector('[aria-current="page"]') as HTMLElement | null;
    if (on && typeof on.scrollIntoView === 'function') on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [tabs.length, activeKey]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [menu]);
  if (tabs.length < 2) return null;
  const nudge = (dir: number) => { const el = strip.current; if (el) el.scrollBy({ left: dir * Math.max(200, el.clientWidth * 0.7), behavior: 'smooth' }); };
  return (
    <div ref={barRef} className="lg-open-tabs lg-open-tabs__bar lg-open-tabs--pinned">
      <button type="button" className="lg-open-tabs__arrow" aria-label="Scroll the open screens left" title="Scroll left" disabled={edges.left === false} onClick={() => nudge(-1)}>‹</button>
      <nav ref={strip} onScroll={measure} className="lg-flex lg-gap-1 lg-open-tabs__nav" aria-label="Open screens">
        {tabs.map((t) => {
          const on = t.key === activeKey;
          return (
            <span key={t.key} className={`lg-inline-flex lg-items-center lg-shrink-0 lg-open-tabs__text lg-open-tabs__span-i1 ${(on) ? 'lg-open-tabs__span-i1--v1a' : 'lg-open-tabs__span-i1--v1b'}`} style={cssVars({ '--lg-open-tabs-i1-border': cssPx(`1px solid ${on ? 'var(--lg-grey-100-2)' : 'transparent'}`) })}>
              <button type="button" onClick={() => onOpen(t.key)} aria-current={on ? 'page' : undefined} title={t.label}
                className={`lg-fs-md lg-pointer lg-nowrap lg-open-tabs__btn lg-open-tabs__button-i2 ${(on) ? 'lg-open-tabs__button-i2--v1a' : 'lg-open-tabs__button-i2--v1b'}`}>{t.label}</button>
              <button type="button" onClick={() => onClose(t.key)} aria-label={`Close the ${t.label} tab`} title="Close this tab"
                className="lg-text-muted lg-fs-base lg-pointer lg-open-tabs__btn-2">×</button>
            </span>
          );
        })}
      </nav>
      <button type="button" className="lg-open-tabs__arrow" aria-label="Scroll the open screens right" title="Scroll right" disabled={edges.right === false} onClick={() => nudge(1)}>›</button>
      <div className="lg-open-tabs__menu-wrap" ref={menuRef}>
        <button type="button" className="lg-open-tabs__all" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} title="Every open screen, and close all">
          All tabs ({tabs.length}) <span aria-hidden="true">▾</span>
        </button>
        {menu && (
          <div className="lg-open-tabs__menu" role="menu" aria-label="Open screens">
            {tabs.map((t) => (
              <button key={t.key} type="button" role="menuitem" title={t.label} className={`lg-open-tabs__menu-item${t.key === activeKey ? ' lg-open-tabs__menu-item--on' : ''}`}
                onClick={() => { setMenu(false); onOpen(t.key); }}>{t.label}</button>
            ))}
            <div className="lg-open-tabs__menu-sep" role="separator" />
             {onCloseOthers && <button type="button" role="menuitem" title="Close the other tabs" className="lg-open-tabs__menu-item" onClick={() => { setMenu(false); onCloseOthers(activeKey); }}>Close the other tabs</button>}
            {onCloseAll && <button type="button" role="menuitem" title="Close all tabs" className="lg-open-tabs__menu-item lg-open-tabs__menu-item--danger" onClick={() => { setMenu(false); onCloseAll(); }}>Close all tabs</button>}
          </div>
        )}
      </div>
    </div>
  );
}

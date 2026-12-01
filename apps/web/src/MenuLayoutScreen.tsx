import { useEffect, useMemo, useState } from 'react';
import { api, type MenuLayout, type MenuLayoutEntry } from './api';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { MenuIconPicker, defaultItemIcon } from './MenuIcons';
import { moduleIcon } from './Modules';

/* =============================================================================
 * THE COUNCIL'S MENU LAYOUT (11 November, Changes for Claude v1: "is it
 * possible for the administrator to manage, name and reorder menus and
 * groupings").
 *
 * Every heading in the left menu, and every sub heading inside one, can be
 * given the council's own name, moved up or down, or hidden. It changes what
 * the menu is called and where things sit, nothing else: every row keeps its
 * own permission, and a hidden heading still answers the menu search, so an
 * officer who knows the name can still find a screen.
 *
 * The headings listed are the ones the menu drew for the administrator, read
 * from the menu itself as it is built (`menuShape`), so this screen cannot
 * offer a heading that does not exist.
 * ===========================================================================*/
export type ShapeItem = { key: string; label: string; group: string };
export const menuShape: { sections: Map<string, string[]>; items: Map<string, ShapeItem[]> } = { sections: new Map(), items: new Map() };
export function recordMenuShape(label: string, subs: string[], items: ShapeItem[] = []) { menuShape.sections.set(label, subs); menuShape.items.set(label, items); }

type Row = { key: string; label: string; entry: MenuLayoutEntry };

export function MenuLayoutScreen({ canEdit }: { canEdit: boolean }) {
  const [layout, setLayout] = useState<MenuLayout | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showItems, setShowItems] = useState<Record<string, boolean>>({});
  useEffect(() => { api.menuLayout().then((l) => setLayout(l || {})).catch((e: any) => { setErr(String(e?.message || e)); setLayout({}); }); }, []);
  const shape = useMemo(() => [...menuShape.sections.entries()], [layout === null]);

  if (!layout) return <div><ScreenTitleBar {...moduleHeader('Administration', 'Menu Layout')} /><div className="lg-menu-layout lg-text-muted">Loading…</div></div>;

  const secs = layout.sections || {}; const grps = layout.groups || {}; const items = layout.items || {};
  const ordered = (rows: Row[]) => rows.map((r, i) => ({ r, i })).sort((a, b) => (a.r.entry.order ?? 1000 + a.i) - (b.r.entry.order ?? 1000 + b.i)).map((x) => x.r);
  const sectionRows: Row[] = ordered(shape.map(([label]) => ({ key: label, label, entry: secs[label] || {} }))
    .sort((a, b) => (a.entry.label || a.label).localeCompare(b.entry.label || b.label)));
  const set = (kind: 'sections' | 'groups' | 'items', key: string, patch: MenuLayoutEntry) => {
    setMsg(null);
    setLayout((l) => {
      const cur = { ...((l || {})[kind] || {}) };
      const next = { ...(cur[key] || {}), ...patch };
      if (!next.label) delete next.label;
      if (!next.hidden) delete next.hidden;
      if (!next.icon) delete next.icon;
      cur[key] = next;
      return { ...(l || {}), [kind]: cur };
    });
  };
  /* Moving writes an order for every row in the list, so the result is the
     order on the screen, exactly. */
  const move = (kind: 'sections' | 'groups', rows: Row[], idx: number, dir: -1 | 1) => {
    const j = idx + dir; if (j < 0 || j >= rows.length) return;
    const list = [...rows]; [list[idx], list[j]] = [list[j], list[idx]];
    setMsg(null);
    setLayout((l) => {
      const cur = { ...((l || {})[kind] || {}) };
      list.forEach((r, i) => { cur[r.key] = { ...(cur[r.key] || {}), order: (i + 1) * 10 }; });
      return { ...(l || {}), [kind]: cur };
    });
  };
  const save = async () => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const saved = await api.saveMenuLayout(layout);
      setLayout(saved);
      window.dispatchEvent(new CustomEvent('lg-menu-layout', { detail: saved }));
      setMsg('Saved. The menu has changed for you now, and for other staff the next time they open the app.');
    } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); }
  };
  const reset = () => { setLayout({}); setMsg('Every heading is back to the name and order it is shipped with. Press Save to keep this.'); };

  /* A heading's standard icon is its module's own picture; the picker offers the
     closest named icon as the standard one. */
  const iconSlug = (label: string) => ({ Property: 'building', Properties: 'building', Customers: 'users', Rates: 'home', Financials: 'bank', Procurement: 'cart', Assets: 'box', Administration: 'settings', Certificates: 'certificate', 'Companion Animals': 'paw', 'Waste Bookings': 'trash', 'Service Requests': 'map-pin', 'Venues & Fields': 'ticket', 'People & Payroll': 'payroll', 'Plant and Fleet': 'truck', 'Water Billing': 'water', 'Pool & Fire Safety': 'pool', Infringements: 'receipt', 'Permits & Approvals': 'certificate', 'Parking Permits': 'parking', 'Knowledge Base': 'book', Reporting: 'chart-bar', 'Council Meetings': 'meeting', 'Building & Planning': 'building', 'Information Management': 'archive', 'Job Costing': 'clipboard', 'Fees & Charges': 'tag', 'Community Engagement': 'message', 'Stores and Inventory': 'box', Registers: 'register', Appointments: 'calendar' } as Record<string, string>)[moduleIcon(label)] || ({} as Record<string, string>)[label] || 'folder';
  const rowEl = (kind: 'sections' | 'groups', rows: Row[], r: Row, i: number, sub = false) => (
    <div key={r.key} className={`lg-menu-layout__row${sub ? ' lg-menu-layout__row--sub' : ''}${r.entry.hidden ? ' lg-menu-layout__row--hidden' : ''}`}>
      <MenuIconPicker value={r.entry.icon} fallback={kind === 'groups' ? 'folder' : iconSlug(r.label)} label={r.entry.label || r.label} disabled={!canEdit}
        onChange={(icon) => set(kind, r.key, { icon })} />
      <div className="lg-menu-layout__name">
        <input className="lg-input lg-m-0" aria-label={`Name shown for ${r.label}`} value={r.entry.label || ''} placeholder={r.label} disabled={!canEdit}
          onChange={(e) => set(kind, r.key, { label: e.target.value })} />
        {r.entry.label && <span className="lg-fs-sm lg-text-muted">Shipped as &ldquo;{r.label}&rdquo;</span>}
      </div>
      <div className="lg-menu-layout__controls">
        <button type="button" className="lg-btn lg-btn--ghost" disabled={!canEdit || i === 0} aria-label={`Move ${r.entry.label || r.label} up`} onClick={() => move(kind, rows, i, -1)}>↑</button>
        <button type="button" className="lg-btn lg-btn--ghost" disabled={!canEdit || i === rows.length - 1} aria-label={`Move ${r.entry.label || r.label} down`} onClick={() => move(kind, rows, i, 1)}>↓</button>
        <label className="lg-flex lg-items-center lg-gap-1 lg-fs-md"><input type="checkbox" disabled={!canEdit} checked={!!r.entry.hidden} onChange={(e) => set(kind, r.key, { hidden: e.target.checked })} /> Hidden</label>
      </div>
    </div>
  );

  return (
    <div>
      <ScreenTitleBar {...moduleHeader('Administration', 'Menu Layout')} />
      <div className="lg-menu-layout">
        <p className="lg-fs-md lg-text-muted lg-mb-3">
          Name, reorder or hide the headings in the left menu, and the sub headings inside them, and choose the icon shown beside any
          heading, sub heading or menu item. Each screen keeps its own permission: this changes only what the menu calls things, where
          they sit and the picture beside them. A hidden heading can still be found with the menu search.
        </p>
        {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
        {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
        {sectionRows.map((r, i) => {
          const subs = (menuShape.sections.get(r.key) || []);
          const subRows = ordered(subs.map((sub) => ({ key: `${r.key}:${sub}`, label: sub, entry: grps[`${r.key}:${sub}`] || {} })));
          return (
            <div key={r.key} className="lg-menu-layout__section">
              {rowEl('sections', sectionRows, r, i)}
              {subRows.map((g, j) => rowEl('groups', subRows, g, j, true))}
              {(menuShape.items.get(r.key) || []).length > 0 && (
                <div className="lg-menu-layout__items">
                  <button type="button" className="lg-btn lg-btn--ghost lg-fs-sm" aria-expanded={!!showItems[r.key]}
                    onClick={() => setShowItems((o) => ({ ...o, [r.key]: !o[r.key] }))}>
                    {showItems[r.key] ? 'Hide the menu items' : `Choose icons for the ${(menuShape.items.get(r.key) || []).length} menu items`}
                  </button>
                  {showItems[r.key] && (menuShape.items.get(r.key) || []).map((it) => (
                    <div key={it.key} className="lg-menu-layout__item">
                      <MenuIconPicker value={items[it.key]?.icon} fallback={defaultItemIcon(it.label)} label={it.label} disabled={!canEdit}
                        onChange={(icon) => set('items', it.key, { icon })} />
                      <span>{it.label}</span>{it.group && <span className="lg-fs-sm lg-text-muted">{it.group}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        <div className="lg-flex lg-gap-2 lg-justify-end lg-mt-3">
          <button type="button" className="lg-btn lg-btn--ghost" disabled={!canEdit || busy} onClick={reset}>Back to the shipped menu</button>
          <button type="button" className="lg-btn" disabled={!canEdit || busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}

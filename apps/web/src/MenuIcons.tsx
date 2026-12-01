import { useMemo, useState } from 'react';
import { NAV_ICON_PATHS } from './NavIcon';

/* =============================================================================
 * THE MENU'S ICON SET (Changes for Claude v3, 12 November: "add an appropriate
 * indicator icon for a submenu. Also add an icon to the child menu options.
 * Allow icons to be changed in the Menu Layout screen with a lookup to the svg
 * font source").
 *
 * One line drawing per name, 24 by 24, drawn with the current text colour, the
 * same style as the module icons in NavIcon.tsx. They are written here rather
 * than loaded from an icon font: the app makes no outside requests, and an
 * icon font would be a new dependency for a handful of shapes.
 *
 * Every heading, sub heading and menu item has a sensible icon by default
 * (worked out from its name), and an administrator can choose another one for
 * any of them on Administration, Menu Layout. The choice is stored by NAME, and
 * a name this build does not know falls back to the default, so a council's
 * layout can never draw a broken picture.
 * ===========================================================================*/
const P: Record<string, string> = {
  'folder': '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>',
  'folder-open': '<path d="M3 8V6a1 1 0 011-1h5l2 2h8a1 1 0 011 1v2"/><path d="M3 10h18l-2 9H5z"/>',
  'dot': '<circle cx="12" cy="12" r="2.6"/>',
  'chevron-right': '<path d="M9 6l6 6-6 6"/>',
  'dashboard': '<rect x="3" y="3" width="8" height="10" rx="1"/><rect x="13" y="3" width="8" height="6" rx="1"/><rect x="13" y="11" width="8" height="10" rx="1"/><rect x="3" y="15" width="8" height="6" rx="1"/>',
  'search': '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  'plus': '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  'list': '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  'register': '<path d="M5 4a2 2 0 012-2h12v18H7a2 2 0 00-2 2z"/><path d="M5 20V6M9 7h6M9 11h6"/>',
  'calendar': '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  'calendar-check': '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M9 15l2 2 4-4"/>',
  'clock': '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  'settings': '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  'sliders': '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  'chart-bar': '<path d="M4 20V10M10 20V4M16 20v-8M20 20H3"/>',
  'chart-line': '<path d="M4 5v14h16M8 15l3-4 3 2 4-6"/>',
  'chart-pie': '<circle cx="12" cy="12" r="9"/><path d="M12 12V3M12 12l7.5 4.2"/>',
  'upload': '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  'download': '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  'import-export': '<path d="M7 4v14M3 14l4 4 4-4M17 20V6M13 10l4-4 4 4"/>',
  'money': '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 10v4M18 10v4"/>',
  'dollar': '<path d="M12 3v18M16.5 7.5c0-1.7-2-3-4.5-3s-4.5 1.3-4.5 3 2 2.6 4.5 3 4.5 1.3 4.5 3-2 3-4.5 3-4.5-1.3-4.5-3"/>',
  'card': '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
  'receipt': '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9.5 8h5M9.5 12h5"/>',
  'invoice': '<path d="M6 2h9l4 4v16H6z"/><path d="M9 10h6M9 14h6M12 17v1"/>',
  'bank': '<path d="M3 21h18M5 10h14M12 3l8 4H4z"/><path d="M6 10v8M10 10v8M14 10v8M18 10v8"/>',
  'scales': '<path d="M12 3v18M5 7h14M5 7l-3 6a3 3 0 006 0zM19 7l-3 6a3 3 0 006 0zM8 21h8"/>',
  'document': '<path d="M6 2h9l4 4v16H6z"/><path d="M9 10h6M9 14h6M9 18h4"/>',
  'certificate': '<path d="M6 3h9l3 3v15H6z"/><path d="M9 9h6M9 13h6"/><circle cx="12" cy="17.5" r="1.6"/>',
  'template': '<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M4 8h16M9 8v13"/>',
  'mail': '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  'message': '<path d="M21 15a2 2 0 01-2 2H8l-5 4V5a2 2 0 012-2h14a2 2 0 012 2z"/>',
  'phone': '<path d="M5 3h4l2 5-2.5 1.5a11 11 0 005 5L15 12l5 2v4a2 2 0 01-2 2A16 16 0 013 5a2 2 0 012-2z"/>',
  'bell': '<path d="M18 9a6 6 0 10-12 0c0 5-2 6-2 6h16s-2-1-2-6"/><path d="M10.4 20a1.9 1.9 0 003.2 0"/>',
  'user': '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6"/>',
  'users': '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 3-5.5 6-5.5s6 2.2 6 5.5"/><path d="M16 5.2a3 3 0 010 5.6M18 14.6c1.8.7 3 2.5 3 5.4"/>',
  'user-plus': '<circle cx="9" cy="8" r="3.5"/><path d="M2 20c0-3.6 3.1-6 7-6s7 2.4 7 6M19 8v6M16 11h6"/>',
  'id-card': '<rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="8" cy="12" r="2.4"/><path d="M14 10h5M14 14h4"/>',
  'shield': '<path d="M12 3l8 3v6c0 4.2-3.3 7.6-8 9-4.7-1.4-8-4.8-8-9V6z"/>',
  'lock': '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>',
  'key': '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3"/>',
  'home': '<path d="M4 11l8-7 8 7v9a1 1 0 01-1 1h-5v-6h-4v6H5a1 1 0 01-1-1z"/>',
  'building': '<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 21v-5h6v5M8 7h1M15 7h1M8 11h1M15 11h1"/>',
  'map': '<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14"/>',
  'map-pin': '<path d="M12 2a7 7 0 00-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 00-7-7z"/><circle cx="12" cy="9" r="2.4"/>',
  'road': '<path d="M8 3L5 21M16 3l3 18M12 5v2M12 11v2M12 17v2"/>',
  'tree': '<path d="M12 22v-6M12 2l6 8h-3l4 6H5l4-6H6z"/>',
  'truck': '<path d="M2 6h11v10H2zM13 10h4l3 3v3h-7"/><circle cx="6" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
  'tools': '<path d="M14.7 6.3a4 4 0 00-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 005.4-5.4l-2.5 2.5-2.5-2.5z"/>',
  'wrench': '<path d="M14.7 6.3a4 4 0 00-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 005.4-5.4l-2.5 2.5-2.5-2.5z"/>',
  'box': '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 12l9-5M12 12v10M12 12L3 7"/>',
  'cart': '<circle cx="9" cy="20" r="1.3"/><circle cx="17" cy="20" r="1.3"/><path d="M2 4h2.5l2.5 12h10L20 7H7"/>',
  'tag': '<path d="M20 12l-8 8-9-9V3h8z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
  'clipboard': '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3h6v3H9z"/><path d="M8.5 13l2.2 2.2L15.5 10"/>',
  'check-circle': '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.5 2.5L16 9.5"/>',
  'alert': '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.01"/>',
  'flag': '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  'star': '<path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
  'heart': '<path d="M12 20s-7-4.5-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.5-7 10-7 10z"/>',
  'paw': NAV_ICON_PATHS['Companion Animals'],
  'trash': '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14"/>',
  'recycle': '<path d="M7 19H4l3-5M17 19h3l-3-5M12 4l-2 3h4z"/><path d="M7 14l3-5M17 14l-3-5M8 19h8"/>',
  'water': '<path d="M12 3s6 7 6 11a6 6 0 01-12 0c0-4 6-11 6-11z"/>',
  'bolt': '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  'globe': '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>',
  'link': '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  'plug': '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0zM12 17v4"/>',
  'refresh': '<path d="M20 11a8 8 0 00-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0014.3 4.9L20 16M20 20v-4h-4"/>',
  'history': '<path d="M3 12a9 9 0 103-6.7L3 8M3 3v5h5M12 7v5l3 2"/>',
  'archive': '<path d="M4 7h16v13H4z"/><path d="M4 7l2-3h12l2 3M9 12h6"/>',
  'book': '<path d="M5 4a2 2 0 012-2h12v18H7a2 2 0 00-2 2z"/><path d="M5 20V6"/>',
  'gavel': '<path d="M14 4l6 6M11 7l6 6M8 10l6-6M12.5 14.5L4 23M3 21h8"/>',
  'megaphone': '<path d="M3 10v4h4l8 5V5L7 10zM18 9a4 4 0 010 6"/>',
  'briefcase': '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V4h8v3M3 12h18"/>',
  'pulse': '<path d="M3 12h4l2.5-6 4 12L16 12h5"/>',
  'filter': '<path d="M3 5h18l-7 8v6l-4-2v-4z"/>',
  'grid': '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  'kanban': '<rect x="3" y="3" width="5" height="18" rx="1"/><rect x="10" y="3" width="5" height="11" rx="1"/><rect x="17" y="3" width="4" height="7" rx="1"/>',
  'queue': '<path d="M4 6h16M4 12h16M4 18h10"/>',
  'ticket': '<path d="M3 8a2 2 0 012-2h14a2 2 0 012 2 2 2 0 000 4 2 2 0 000 4 2 2 0 01-2 2H5a2 2 0 01-2-2 2 2 0 000-4 2 2 0 000-4z"/>',
  'parking': '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 17V7h4a3 3 0 010 6H9"/>',
  'pool': '<path d="M3 17c2 0 2-1.5 4.5-1.5S9.5 17 12 17s2.5-1.5 4.5-1.5S19 17 21 17M3 21c2 0 2-1.5 4.5-1.5S9.5 21 12 21s2.5-1.5 4.5-1.5S19 21 21 21M8 14V5a2 2 0 014 0M16 14V5a2 2 0 00-4 0M8 9h8"/>',
  'fire': '<path d="M12 22a7 7 0 007-7c0-4-3-6-4-10-2 2-2 4-3 5-1-2-2-3-2-5-3 3-5 6-5 10a7 7 0 007 7z"/>',
  'cross': '<path d="M10 3h4v6h6v4h-6v8h-4v-8H4V9h6z"/>',
  'cemetery': '<path d="M7 21V9a5 5 0 0110 0v12M4 21h16M12 9v6M9.5 12h5"/>',
  'golf': '<path d="M12 18V3l7 3.5-7 3.5"/><ellipse cx="12" cy="19" rx="7" ry="2"/>',
  'meeting': '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  'payroll': '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2"/><path d="M6 16c.5-1.5 1.7-2.5 3-2.5s2.5 1 3 2.5M15 10h3M15 13h3"/>',
  'leave': '<path d="M3 20h18M6 20l3-9h6l3 9M12 11V4M9 4h6"/>',
  'graduation': '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5"/>',
  'ai': '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
};

/** Every icon an administrator can choose, by name. */
export const MENU_ICONS: Readonly<Record<string, string>> = P;
export const MENU_ICON_NAMES = Object.keys(P).sort();
export const isMenuIcon = (name: unknown): name is string => typeof name === 'string' && Object.prototype.hasOwnProperty.call(P, name);

/* What an item is called says what it does often enough to pick a fitting icon.
   First match wins, so the more particular words come first. */
const BY_WORD: Array<[RegExp, string]> = [
  [/dashboard|overview/i, 'dashboard'],
  [/\bai\b|by meaning|assistant/i, 'ai'],
  [/kanban/i, 'kanban'],
  [/triage|queue|inbox|needs attention/i, 'queue'],
  [/search|enquir|find|look ?up/i, 'search'],
  [/^create|^new\b|^add\b|^issue\b|^book\b|^log\b/i, 'plus'],
  [/calendar|roster|slots|schedule|holiday/i, 'calendar'],
  [/booking/i, 'calendar-check'],
  [/import|export|extract|drop folder|batch|bpay|file/i, 'import-export'],
  [/report|statistic|breakdown|bar chart|analysis|kpi|performance/i, 'chart-bar'],
  [/settings|configur|parameters|rules|types?\b|codes|classes|categor|structures?|layout|formats|attributes|modules|controls/i, 'settings'],
  [/forecast|model|trend|deterioration|ltfp|long term/i, 'chart-line'],
  [/budget|allocation/i, 'chart-pie'],
  [/receipt|cashier|takings/i, 'receipt'],
  [/invoice|bill|credit note|statement/i, 'invoice'],
  [/payment|pay run|payroll|salary|pay history|single touch|stp/i, 'payroll'],
  [/bank|reconcil|settlement|trust|loan|investment|reserve|fund|ledger|journal|balance|account/i, 'bank'],
  [/levy|rate|interest|arrears|debt|dunning|recovery|write.?off|hardship|exemption|postpon|subsid|concession|refund/i, 'dollar'],
  [/fee|charge|price|tariff/i, 'tag'],
  [/card/i, 'card'],
  [/certificate/i, 'certificate'],
  [/template|letter|correspondence|form/i, 'template'],
  [/mail|email|sms|notif|mail-out|reminder/i, 'mail'],
  [/complain|feedback|survey|rating|consult|engagement|moderation/i, 'message'],
  [/customer|resident|ratepayer|contact|participant|household|people|employee|staff|member|host|organisation|volunteer|councillor/i, 'users'],
  [/user|role|identity|access/i, 'key'],
  [/audit|history|trail|log\b/i, 'history'],
  [/privacy|erasure|security|encryption|risk|whs|safety|dangerous/i, 'shield'],
  [/property|propert|assessment|title|subdivision|land/i, 'building'],
  [/suburb|street|map|gis|address|area|zone|location/i, 'map-pin'],
  [/road|works|work order|job|project|program/i, 'tools'],
  [/plant|fleet|vehicle|fuel/i, 'truck'],
  [/asset|stock|store|inventory|catalogue|transfer|stocktake/i, 'box'],
  [/procure|purchas|requisition|order|tender|quote|rfq|contract|supplier|creditor|panel/i, 'cart'],
  [/animal|dog|cat|pound/i, 'paw'],
  [/waste|bin|kerbside|collection/i, 'trash'],
  [/water|reading|meter|consumption/i, 'water'],
  [/pool/i, 'pool'],
  [/fire/i, 'fire'],
  [/cemeter|interment|burial|grave|plot|memorial/i, 'cemetery'],
  [/ticket/i, 'ticket'],
  [/hire|pricing|resources/i, 'tag'],
  [/\broom/i, 'building'],
  [/season|sport/i, 'flag'],
  [/venue|field|hall|facility|closure/i, 'ticket'],
  [/parking|permit/i, 'parking'],
  [/meeting|agenda|committee|election|decision|minutes/i, 'meeting'],
  [/approval|approve|compliance|check|verif|inspection/i, 'check-circle'],
  [/leave|onboard|offboard|recruit|establishment|position/i, 'briefcase'],
  [/time|attendance|timesheet/i, 'clock'],
  [/integration|api|webhook|gateway|microsoft|technologyone|push/i, 'plug'],
  [/knowledge|article|guide|which bin|library|conditions/i, 'book'],
  [/record|archive|legacy|disposal|classification|edrms|document/i, 'archive'],
  [/health/i, 'pulse'],
  [/register|list|log|kpi/i, 'register'],
  [/legal|prosecution|enforcement|offence|infringement|penalt|order|notice/i, 'gavel'],
  [/favourite/i, 'star'],
];
/* Build 55 (styling fixes): no menu item is drawn with a bare dot. A name that
   matches none of the words above gets the plain page icon, so the column of
   icons down the menu stays consistent. ('dot' stays in the set, for a council
   that chooses it on Menu Layout.) */
export const ITEM_ICON_FALLBACK = 'document';
export function defaultItemIcon(label: string): string {
  for (const [re, name] of BY_WORD) if (re.test(label)) return name;
  return ITEM_ICON_FALLBACK;
}

/** One icon, by name, falling back to `fallback` for a name this build lacks. */
export function MenuIcon({ name, fallback = ITEM_ICON_FALLBACK, size = 14, className }: { name?: string | null; fallback?: string; size?: number; className?: string }) {
  const n = isMenuIcon(name) ? name : (isMenuIcon(fallback) ? fallback : ITEM_ICON_FALLBACK);
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false" className={`lg-shrink-0${className ? ' ' + className : ''}`} dangerouslySetInnerHTML={{ __html: P[n] }} />
  );
}

/** The chooser on Menu Layout: a searchable grid of every icon. */
export function MenuIconPicker({ value, fallback, onChange, label, disabled }: {
  value?: string; fallback: string; onChange: (name: string | undefined) => void; label: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const names = useMemo(() => MENU_ICON_NAMES.filter((n) => !q || n.includes(q.trim().toLowerCase())), [q]);
  return (
    <div className="lg-icon-pick">
      <button type="button" className="lg-btn lg-btn--ghost lg-icon-pick__btn" disabled={disabled} aria-expanded={open}
        aria-label={`Icon for ${label}: ${value || fallback}. Change it`} title="Change the icon" onClick={() => setOpen((o) => !o)}>
        <MenuIcon name={value} fallback={fallback} size={18} />
      </button>
      {open && (
        <div className="lg-icon-pick__panel" role="dialog" aria-label={`Choose an icon for ${label}`}>
          <input className="lg-input lg-m-0" placeholder="Search icons (for example money, map, users)" aria-label="Search icons" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <div className="lg-icon-pick__grid">
            {names.map((n) => (
              <button key={n} type="button" className={`lg-icon-pick__opt${(value || fallback) === n ? ' lg-icon-pick__opt--on' : ''}`} title={n} aria-label={n}
                onClick={() => { onChange(n === fallback ? undefined : n); setOpen(false); }}>
                <MenuIcon name={n} size={18} />
              </button>
            ))}
            {!names.length && <span className="lg-fs-sm lg-text-muted">No icon has that name. Try a shorter word.</span>}
          </div>
          <div className="lg-flex lg-justify-between lg-items-center lg-mt-2">
            <button type="button" className="lg-btn lg-btn--ghost" onClick={() => { onChange(undefined); setOpen(false); }}>Use the standard icon</button>
            <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setOpen(false)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}


// One line icon per top-level module, keyed by its menu label. Shared by the
// left-hand navigation and the screen headers so a module shows the same icon
// in both places.
export const NAV_ICON_PATHS: Record<string, string> = {
  'Property': '<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 21v-5h6v5M8 7h1M15 7h1M8 11h1M15 11h1"/>',
  'Customers': '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 3-5.5 6-5.5s6 2.2 6 5.5"/><path d="M16 5.2a3 3 0 010 5.6"/>',
  'Rates': '<path d="M4 20V8l8-4 8 4v12"/><path d="M9 20v-6h6v6"/>',
  'Financials': '<path d="M3 21h18M5 10h14M12 3l8 4H4z"/><path d="M6 10v8M10 10v8M14 10v8M18 10v8"/>',
  'Cost Allocation': '<circle cx="12" cy="12" r="9"/><path d="M12 12V3M12 12l7.5 4.2"/>',
  'Procurement': '<circle cx="9" cy="20" r="1.3"/><circle cx="17" cy="20" r="1.3"/><path d="M2 4h2.5l2.5 12h10L20 7H7"/>',
  'Building & Planning': '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 9h5M3 14h5M17 4v5M12 4v3"/>',
  'Developer Contributions': '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
  'Permits & Approvals': '<path d="M6 3h9l4 4v14H6z"/><path d="M9 13l2 2 4-4"/>',
  'Fees & Charges': '<path d="M20 12l-8 8-9-9V3h8z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
  // A notice slip with a torn bottom edge: the thing an officer leaves on a
  // windscreen, which is what a penalty notice is before it is anything else.
  'Infringements': '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9.5 8h5M9.5 12h5"/>',
  // A paw. The property action menu has used the word "paw" for its own icon
  // since migration 0016, so the module it belongs to wears the same thing.
  'Companion Animals': '<circle cx="7" cy="9" r="1.7"/><circle cx="11.5" cy="6.5" r="1.7"/><circle cx="16.5" cy="7.5" r="1.7"/><circle cx="19.5" cy="12" r="1.7"/><path d="M13 11.5c3.2 0 5 2.2 5 4.4 0 2-1.6 3.6-3.6 3.6-1 0-1.6-.3-2.4-.3s-1.4.3-2.4.3C7.6 19.5 6 17.9 6 15.9c0-2.2 1.8-4.4 7-4.4z"/>',
  'Assets': '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 12l9-5M12 12v10M12 12L3 7"/>',
  // A clipboard with a tick: a job is work ordered, done, and costed.
  'Job Costing': '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3h6v3H9z"/><path d="M8.5 13l2.2 2.2L15.5 10"/>',
  // A machine with a boom, on wheels: the plant register, not the car park.
  'Plant and Fleet': '<circle cx="7" cy="18" r="2.2"/><circle cx="16" cy="18" r="2.2"/><path d="M4 14V9h6l2 5M12 14h8"/><path d="M10 9l4-4 3 3"/>',
  'Service Requests': '<path d="M12 2a7 7 0 00-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 00-7-7z"/><circle cx="12" cy="9" r="2.4"/>',
  'Councillor Requests': '<path d="M12 3l8 4v5c0 4.5-3.4 7.8-8 9-4.6-1.2-8-4.5-8-9V7z"/><path d="M9.2 11.5l2 2 3.6-3.8"/>',
  'Waste Bookings': '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14"/>',
  'Venues & Fields': '<path d="M3 8a2 2 0 012-2h14a2 2 0 012 2 2 2 0 000 4 2 2 0 000 4 2 2 0 01-2 2H5a2 2 0 01-2-2 2 2 0 000-4 2 2 0 000-4z"/>',
  'Knowledge Base': '<path d="M5 4a2 2 0 012-2h12v18H7a2 2 0 00-2 2z"/><path d="M5 20V6"/>',
  // A laptop with a spanner mark: the council's own IT help desk (build 41).
  'IT Service Management': '<rect x="4" y="5" width="16" height="10" rx="1.5"/><path d="M2 19h20M9.5 10.5l2 2 3.5-4"/>',
  'Community Engagement': '<path d="M21 15a2 2 0 01-2 2H8l-5 4V5a2 2 0 012-2h14a2 2 0 012 2z"/>',
  // A shield with a redaction bar through it: the record is protected AND the
  // person has been taken out of it — which is exactly what an erasure does.
  'Privacy & Erasure': '<path d="M12 3l8 3v6c0 4.2-3.3 7.6-8 9-4.7-1.4-8-4.8-8-9V6z"/><path d="M8.3 11.4h7.4"/>',
  'Notifications': '<path d="M18 9a6 6 0 10-12 0c0 5-2 6-2 6h16s-2-1-2-6"/><path d="M10.4 20a1.9 1.9 0 003.2 0"/>',
  'Concierge': '<path d="M4 18h16M12 7a6 6 0 016 6v5H6v-5a6 6 0 016-6zM12 7V4.5"/>',
  'Appointments': '<path d="M4 18h16M12 7a6 6 0 016 6v5H6v-5a6 6 0 016-6zM12 7V4.5"/>',
  'Form Builder': '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h5"/>',
  'Forms': '<path d="M6 2h9l4 4v16H6z"/><path d="M9 10h6M9 14h6M9 18h4"/>',
  'Query Builder': '<path d="M3 5h18l-7 8v6l-4-2v-4z"/>',
  'Reports': '<path d="M4 20V10M10 20V4M16 20v-8M20 20H3"/>',
  'Reporting': '<path d="M4 20V10M10 20V4M16 20v-8M20 20H3"/>',
  'Certificates': '<path d="M6 3h9l3 3v15H6z"/><path d="M9 9h6M9 13h6M9 17h3"/>',
  'Information Management': '<path d="M4 7h16v13H4z"/><path d="M4 7l2-3h12l2 3M9 12h6"/>',
  'Navigation': '<circle cx="12" cy="12" r="9"/><path d="M16 8l-6 2-2 6 6-2z"/>',
  'Service Request Statistics': '<path d="M4 5v14h16M8 15l3-4 3 2 4-6"/>',
  'Streets': '<path d="M8 3L5 21M16 3l3 18M12 5v2M12 11v2M12 17v2"/>',
  'Suburbs': '<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14"/>',
  'Administration': '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  // A pulse trace: the same "is it alive" idea a monitor on a wall shows, used
  // by the System Health screen's summary banner.
  'System Health': '<path d="M3 12h4l2.5-6 4 12L16 12h5"/>',
};
export const DEFAULT_NAV_ICON = '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>';

export function NavIcon({ label, size = 16, className }: { label: string; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"
      className={`lg-shrink-0${className ? ' ' + className : ''}`} dangerouslySetInnerHTML={{ __html: NAV_ICON_PATHS[label] || DEFAULT_NAV_ICON }} />
  );
}

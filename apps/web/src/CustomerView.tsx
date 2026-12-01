import { ContentManagerDocuments } from './ContentManagerDocuments';
import { useEffect, useState } from 'react';
import { api, auth } from './api';
import { PURPLE, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, type StatusTone, cssVars, cssPx } from './ui';
import { RowCog } from './RowCog';
import { BookingView as WasteBookingView } from './WasteWorkspace';
import { BookingView as VenueBookingView } from './VenueWorkspace';
import { grants } from './permissions';
import { Drawer } from './Drawer';
import { FourStateBarcode } from './FourStateBarcode';
import { CommunicationsPanel } from './CommunicationsPanel';
import { SendLetter, WhoViewed } from './CrmScreens';
import { CustomerSummary, CustomerSurveys } from './CrmScreens3';
/* THE CUSTOMER'S FILE. `GET /api/records/file/customer/:id` has always answered;
 * the 360° view had twelve tabs and none of them was the documents held about
 * this person, so an officer answering "what do you hold about me" had nowhere
 * to look. One component draws every register's file — see FileDocuments.tsx. */
import { FileDocuments } from './FileDocuments';
import { ServiceRequestCreateModal, ServiceRequestViewModal } from './ServiceRequestsWorkspace';
import { useDialogForm, RequiredMark } from './Dialog';
import './styles/screens/batch4.css';

/**
 * Customer 360° View — a tabbed overview of everything about a customer: their
 * details and their records across every module (service requests, waste,
 * properties, rates, applications, payments, communications) plus an audit trail.
 *
 * There used to be a `live:false` flag here, a ComingSoon panel and a `soon()`
 * message for modules that had not shipped. Every module in this list has been
 * live for a long time — the flag was `true` on all twelve tabs and the panel
 * was unreachable — so the whole apparatus has gone. Where a BOOKING handler
 * isn't wired (this view is also opened from inside the property drawer, where
 * there is nowhere to send you), the button is simply not offered, rather than
 * offered and then answered with "that module is coming soon".
 */
const TABS: Array<{ key: string; label: string }> = [
  { key: 'details', label: 'Details' },
  { key: 'service_requests', label: 'Service Requests' },
  { key: 'waste', label: 'Waste Collections' },
  { key: 'properties', label: 'Properties' },
  { key: 'financials', label: 'Financials' },
  { key: 'rates', label: 'Rates' },
  { key: 'applications', label: 'Applications & Permits' },
  { key: 'venue_bookings', label: 'Venue Bookings' },
  { key: 'payments', label: 'Payments' },
  { key: 'contacts', label: 'Contacts' },
  { key: 'documents', label: 'Documents' },
  { key: 'communications', label: 'Communications' },
  { key: 'audit', label: 'Audit Trail' },
];

export function CustomerView({ customerId, initialTab, onEdit, onProperties, onClose, onBack, onOpenApplication, onOpenPermit, onOpenProperty, onBookWaste, onBookVenue }: {
  customerId: string; initialTab?: string; onEdit: () => void; onProperties: (name?: string) => void; onClose: () => void; onBack?: () => void;
  onOpenApplication?: (id: string) => void; onOpenPermit?: (id: string) => void; onOpenProperty?: (id: string) => void;
  onBookWaste?: (id: string, name?: string) => void; onBookVenue?: (id: string, name?: string) => void;
}) {
  const [c, setC] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState(initialTab && TABS.some((t) => t.key === initialTab) ? initialTab : 'details');
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 5-second timer over its own `notice` state, one of
     the nine lengths of time the product showed the same kind of sentence for. */
  const { setFlash, flashRegion } = useFlash();
  const [srMode, setSrMode] = useState<'ai' | 'form' | null>(null);
  const [srKey, setSrKey] = useState(0);

  useEffect(() => { api.customer(customerId).then(setC).catch((e) => setError(String(e.message || e))); }, [customerId]);

  const props = c?.properties || [];

  // Edit lives in the header (consistent with the property View screen). The
  // action row keeps the cross-module actions only.
  const actions = [
    { label: 'Create Service Request', onClick: () => setSrMode('form') },
    { label: 'AI Service Request', onClick: () => setSrMode('ai') },
    ...(onBookWaste ? [{ label: 'Book a Waste Collection', onClick: () => onBookWaste(customerId, c?.fullName) }] : []),
    ...(onBookVenue ? [{ label: 'Book a Venue', onClick: () => onBookVenue(customerId, c?.fullName) }] : []),
  ];

  return (
    <Drawer width={760} onClose={onClose} onBack={onBack}
      title={<>{c?.fullName ?? 'Customer'} <span className="lg-fs-sm lg-fw-400 lg-customer-view__text">· 360° View</span></>}
      headerActions={<button className="lg-btn--ghost lg-text-white lg-customer-view__button" onClick={onEdit}>Edit</button>}
      footer={<button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      {srMode && c && <ServiceRequestCreateModal customerId={c.id} customerName={c.fullName} initialMode={srMode}
        onClose={() => setSrMode(null)} onSaved={() => { setSrMode(null); setTab('service_requests'); setSrKey((k) => k + 1); setFlash('Service request created.'); }} />}
      {!c ? <div className="lg-text-muted">Loading…</div> : (
        <>
          {/* identity strip */}
          <div className="lg-flex lg-justify-between lg-items-start lg-gap-3 lg-wrap lg-mb-3">
            <div>
              <div className="lg-fs-xl lg-fw-700 lg-text-brand">{[c.title, c.fullName].filter(Boolean).join(' ')}</div>
              <div className="lg-fs-md lg-text-muted lg-mt-1">
                Customer {c.customerNumber} · {c.kind === 'organisation' ? 'Business' : 'Person'}
                {c.customerType ? ` · ${c.customerType}` : ''}{c.isPensioner ? ' · Pensioner' : ''}
              </div>
              {(c.isMayor || c.isCouncillor) && (
                <div className="lg-mt-1">
                  <span className="lg-inline-block lg-fs-xs lg-fw-700 lg-text-brand lg-customer-view__text-2">{c.isMayor ? 'Mayor' : 'Councillor'}</span>
                </div>
              )}
            </div>
          </div>

          {/* action buttons */}
          <div className="lg-flex lg-gap-2 lg-wrap lg-mb-4">
            {actions.map((a) => (
              <button key={a.label} onClick={a.onClick} className="lg-btn--ghost lg-text-white lg-customer-view__button-2">{a.label}</button>
            ))}
          </div>

          {/* tabs */}
          <div className="lg-flex lg-gap-1 lg-mb-4 lg-customer-view__box">
            {TABS.map((t) => (
              <button key={t.key} onClick={() => setTab(t.key)} className={`lg-pointer lg-fs-md lg-fw-600 lg-nowrap lg-customer-view__button-3 lg-customer-view__button-i1 ${(tab === t.key) ? 'lg-customer-view__button-i1--v1a' : 'lg-customer-view__button-i1--v1b'}`}>{t.label}</button>
            ))}
          </div>

          {/* filter chip — which customer this 360 is scoped to */}
          <div className="lg-inline-flex lg-items-center lg-gap-2 lg-fs-md lg-text-brand lg-mb-4 lg-customer-view__card">
            Customer: <b>{c.fullName}</b>
          </div>

          {tab === 'details' && <><Details c={c} /><ConcessionClaims customerId={c.id} onDecided={() => api.customer(customerId).then(setC).catch(() => {})} /><CustomFieldSections c={c} /><PostalValidation c={c} /></>}
          {tab === 'service_requests' && <><CustomerSummary customerId={c.id} /><CustomerRequests key={srKey} customerId={c.id} /><CustomerSurveys customerId={c.id} /></>}
          {tab === 'financials' && <><FinancialPosition c={c} onShowRates={() => setTab('rates')} /><div className="lg-customer-view__box-2" /><CustomerRates customerId={c.id} /></>}
          {tab === 'rates' && <CustomerRates customerId={c.id} />}
          {tab === 'applications' && <CustomerApplications customerId={c.id} onOpenApplication={onOpenApplication} onOpenPermit={onOpenPermit} onOpenProperty={onOpenProperty} />}
          {tab === 'waste' && <CustomerWasteBookings customerId={c.id} />}
          {tab === 'venue_bookings' && <CustomerVenueBookings customerId={c.id} />}
          {tab === 'payments' && <Payments customerId={c.id} />}
          {tab === 'contacts' && <Contacts customerId={c.id} initial={c.contacts || []} />}
          {/* THE SERVER DECIDES WHETHER FILING IS ALLOWED. No `canEdit` is
              passed: `file.canFile` comes back on the response from the same
              map `POST /api/attachments` enforces, and a screen that guesses is
              how a rate assessment ended up able to show documents and not
              receive them. */}
          {tab === 'documents' && <FileDocuments register="customer" recordId={c.id} title="Documents on this customer file" />}
          {tab === 'documents' && <ContentManagerDocuments kind="customer" id={c.id} />}
          {tab === 'communications' && <><div className="lg-mb-3"><SendLetter entity="customer" recordId={c.id} /></div><CommunicationsPanel entity="customer" recordId={c.id} /></>}
          {tab === 'audit' && <><AuditTrail c={c} /><WhoViewed entity="customer" recordId={c.id} /></>}

          {tab === 'properties' && (
            <div>
              <SectionHead title="Properties" count={props.length} onManage={() => onProperties(c.fullName)} manageLabel="Manage" />
              <RecordTable
                cols={['Address', 'Residential status', 'Current']}
                rows={props.map((p: any) => [
                  p.address,
                  p.residentialStatus || (p.role || '').replace(/_/g, ' ').replace(/\b\w/g, (m: string) => m.toUpperCase()),
                  p.isCurrent ? '✓' : `— ended${p.endDate ? ' ' + fmtDate(p.endDate) : ''}`,
                ])}
                empty="No properties linked. Use “Manage” (or Edit Customer) to link one." />
            </div>
          )}

        </>
      )}
    </Drawer>
  );
}

function Details({ c }: { c: any }) {
  const postal = [c.postalLine1, c.postalLine2, c.postalSuburb, c.postalState, c.postalPostcode].filter(Boolean).join(', ');
  return (
    <div className="lg-grid lg-gap-0 lg-customer-view__details-card lg-customer-view__div-i2">
      <Row label="Mobile" value={c.mobile} />
      <Row label="Phone" value={c.phone} />
      <Row label="Email" value={c.email} span />
      {c.companyCategory && <Row label="Company category" value={c.companyCategory} />}
      {c.debtorNumber && <Row label="Debtor number" value={c.debtorNumber} />}
      {c.subsidyPercentage != null && <Row label="Subsidy %" value={String(c.subsidyPercentage)} />}
      {postal && <Row label="Postal address" span value={postal} />}
      <Row label="Consent" span value={c.consentGiven ? `Given${c.consentAt ? ' ' + fmtDate(c.consentAt) : ''}` : 'Not given'} />
    </div>
  );
}

/** The customer's custom fields, grouped into the same sections and order the
 *  in-context designer set on the edit screen — so the 360° view shows exactly
 *  the same information (Business, Contact, Concession, Identification, Licence…). */
function CustomFieldSections({ c }: { c: any }) {
  const [fields, setFields] = useState<any[]>([]);
  const [lookups, setLookups] = useState<Record<string, Array<{ code: string; label: string }>>>({});
  /* This section is the council's OWN fields on a customer. When the load was
     swallowed the whole block simply did not render, so a customer whose
     concession, licence or identification details are all in custom fields
     looked like a customer with none of them recorded. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      const { fields } = await api.fields('customer');
      const customs = (fields as any[])
        .filter((f) => f.isCustom && f.visible)
        .sort((a, b) => (a.displayOrder - b.displayOrder) || String(a.formLabel).localeCompare(String(b.formLabel)));
      setFields(customs);
      const sets = Array.from(new Set(customs.map((f) => f.lookupSetCode).filter(Boolean))) as string[];
      /* DELIBERATE: one lookup set failing costs a label, not the section. The
         raw stored value is shown instead by `fmt` below, which is still the
         truth about the record. */
      // DELIBERATE: one picklist that will not load leaves its own values
      // unlabelled rather than taking the whole custom-field panel down with
      // it. Nothing on this view is written, so no wrong value can be saved.
      const entries = await Promise.all(sets.map(async (s) => [s, await api.lookup(s).catch(() => [])] as const));
      setLookups(Object.fromEntries(entries));
      setErr(null);
    })().catch((e: any) => setErr(e?.message || String(e)));
  }, [c?.id]);

  if (err) return <div className="lg-err" role="alert">This council's own fields on a customer could not be loaded, so any details held in them are not shown below. {err}</div>;
  if (!fields.length) return null;
  const data = c.customData || {};
  const fmt = (f: any): string => {
    const raw = data[f.code];
    if (raw === undefined || raw === null || raw === '') return '—';
    if (f.lookupSetCode) return (lookups[f.lookupSetCode] || []).find((o) => o.code === raw)?.label || String(raw);
    if (f.dataType === 'boolean') return raw ? 'Yes' : 'No';
    if (f.dataType === 'date') return fmtDate(raw);
    return String(raw);
  };

  // Group into sections, preserving the designer's order (section appears where its first field does).
  const order: string[] = [];
  const bySection = new Map<string, any[]>();
  for (const f of fields) {
    const s = f.fieldGroup || 'Additional information';
    if (!bySection.has(s)) { bySection.set(s, []); order.push(s); }
    bySection.get(s)!.push(f);
  }

  return (
    <div className="lg-mt-4">
      {order.map((section) => (
        <div key={section} className="lg-mb-4">
          <SectionHead title={section} count={bySection.get(section)!.length} />
          <div className="lg-grid lg-customer-view__custom-field-sections-card lg-customer-view__div-i2">
            {bySection.get(section)!.map((f) => <Row key={f.code} label={f.formLabel} value={fmt(f)} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

/* The pensioner concession claims this resident sent from the app (0453): the
   card, as given, for an officer to check with Services Australia or DVA. The
   resident's tick on its own was never enough to grant the concession, and is
   no longer all they can send. Approving is what sets the customer's pensioner
   flag; declining needs a reason, because the resident is told it. */
function ConcessionClaims({ customerId, onDecided }: { customerId: string; onDecided: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Record<string, string>>({});
  const load = () => api.concessionClaims({ customerId }).then(setRows).catch((e: any) => setErr(e.message || String(e)));
  useEffect(() => { load(); }, [customerId]);
  if (!rows || rows.length === 0) return err ? <div className="lg-err lg-mt-4" role="alert">{err}</div> : null;
  const decide = async (id: string, decision: 'approve' | 'decline') => {
    setBusy(id); setErr(null);
    try { await api.decideConcessionClaim(id, { decision, note: note[id] || undefined }); await load(); onDecided(); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(null); }
  };
  const TONE: Record<string, { tone: StatusTone; label: string }> = {
    submitted: { tone: 'waiting', label: 'Waiting to be checked' }, approved: { tone: 'good', label: 'Approved' },
    declined: { tone: 'bad', label: 'Declined' }, withdrawn: { tone: 'warning', label: 'Withdrawn by the resident' },
  };
  return (
    <div className="lg-mt-4">
      <SectionHead title="Pensioner concession claims" count={rows.length} />
      <div className="lg-p-4 lg-customer-view__concession-claims-card">
        {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
        {rows.map((k) => (
          <div key={k.id} className="lg-customer-view__concession-claims-box">
            <div className="lg-flex lg-justify-between lg-gap-3 lg-wrap">
              <div className="lg-fs-base">
                <b>{k.cardLabel}</b> {k.cardNumber} · name on card <b>{k.holderName || 'removed'}</b>
                {k.cardExpiry ? ` · expires ${fmtDate(k.cardExpiry)}` : ' · no expiry given'}
                {k.propertyAddress ? <div className="lg-text-muted lg-fs-md">For {k.propertyAddress}</div> : null}
                <div className="lg-text-muted lg-fs-md">Sent {fmtDateTime(k.submittedAt)}{k.decidedAt ? ` · decided ${fmtDateTime(k.decidedAt)}${k.decidedBy ? ` by ${k.decidedBy}` : ''}` : ''}</div>
                {k.decisionNote && <div className="lg-fs-md lg-mt-1">{k.decisionNote}</div>}
              </div>
              <StatusChip label={(TONE[k.status] || TONE.submitted).label} tone={(TONE[k.status] || TONE.submitted).tone} />
            </div>
            {k.status === 'submitted' && (
              <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap lg-items-center">
                <input aria-label="Note to the resident" placeholder="Note to the resident (needed to decline)" value={note[k.id] || ''}
                  onChange={(e) => setNote((n) => ({ ...n, [k.id]: e.target.value }))} className="lg-input lg-flex-1 lg-customer-view__input-i4" />
                <button className="lg-btn" disabled={busy === k.id} onClick={() => decide(k.id, 'approve')}>Approve</button>
                <button className="lg-btn--ghost" disabled={busy === k.id} onClick={() => decide(k.id, 'decline')}>Decline</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function PostalValidation({ c }: { c: any }) {
  const postal = [c.postalLine1, c.postalLine2, c.postalSuburb, c.postalState, c.postalPostcode].filter(Boolean).join(', ');
  const [status, setStatus] = useState<string>(c.postalAddressStatus || 'unverified');
  const [dpid, setDpid] = useState<string | undefined>(c.postalDpid || undefined);
  const [bars, setBars] = useState<string | undefined>(c.postalBarcode || undefined);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  /* A validation the server refused used to be written into `msg`, which is
     then coloured by `status`. The failure never changes `status`, so a call
     that never reached Australia Post was drawn in the same amber as "not
     connected yet" and announced to nobody. Failure is its own state and its
     own red alert, rather than one state coloured two ways. */
  const [err, setErr] = useState<string | null>(null);

  async function validate() {
    setBusy(true); setMsg(null); setErr(null);
    try {
      const r = await api.validateCustomerPostal(c.id);
      setStatus(r.status); setDpid(r.dpid); setBars(r.barcode);
      if (r.status === 'unconfigured') setMsg(r.note || 'Australia Post isn’t connected yet.');
      else if (r.status === 'invalid') setMsg(r.error || 'Address could not be matched.');
      else setMsg(null);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  /* Whether Australia Post matched this address. Four sentences rather than four
     status words, so the tone is named: validated is good, not matched is bad,
     not yet validated is a wait, and "not connected" is a warning about the
     COUNCIL's setup rather than about this address. The four colour pairs that
     were here were a second green, a second red, a brand tint and a fifth
     amber. */
  const STATE: Record<string, { tone: StatusTone; label: string }> = {
    valid: { tone: 'good', label: '✓ Validated by Australia Post' },
    invalid: { tone: 'bad', label: '✗ Not matched' },
    unverified: { tone: 'waiting', label: 'Not yet validated' },
    unconfigured: { tone: 'warning', label: 'Australia Post not connected' },
  };
  const ch = STATE[status] || STATE.unverified;

  return (
    <div className="lg-mt-4">
      <SectionHead title="Australia Post" count={dpid ? 1 : 0} />
      <div className="lg-p-4 lg-customer-view__concession-claims-card">
        {!postal ? (
          <div className="lg-text-muted lg-fs-md">No postal address on this customer yet — add one (Edit Customer) to validate it and generate a mail-out barcode.</div>
        ) : (
          <>
            <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-wrap">
              <div className="lg-fs-base">{postal}</div>
              <StatusChip label={ch.label} tone={ch.tone} />
            </div>
            {dpid && <div className="lg-fs-md lg-mt-2 lg-customer-view__postal-validation-box">DPID <b>{dpid}</b>{c.postalBarcodeFcc ? ` · FCC ${c.postalBarcodeFcc}` : ''}</div>}
            {bars && (
              <div className="lg-mt-3 lg-customer-view__postal-validation-card">
                <FourStateBarcode bars={bars} />
                <div className="lg-hint lg-mt-2" >4-State Customer Barcode — must pass Australia Post AMAS certification before lodging discounted mail.</div>
              </div>
            )}
            {msg && <div className={`lg-hint lg-mt-2 ${(status === 'invalid') ? 'lg-customer-view__div-i5--v1a' : 'lg-customer-view__div-i5--v1b'}`} role="status">{msg}</div>}
            {err && <div className="lg-err lg-mt-2 lg-mb-0" role="alert">{err}</div>}
            <div className="lg-mt-3">
              <button className="lg-btn" disabled={busy} onClick={validate}>{busy ? 'Checking…' : (dpid ? 'Re-validate postal address' : 'Validate with Australia Post')}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function AuditTrail({ c }: { c: any }) {
  return (
    <div>
      <SectionHead title="Audit trail" count={(c.audit || []).length} />
      <table className="lg-w-full lg-collapse lg-fs-md lg-customer-view__audit-trail-table">
        <thead><tr>{['When', 'Action', 'Changed'].map((h) => <th key={h} className="lg-text-left lg-text-muted lg-fw-600 lg-customer-view__audit-trail-head-cell lg-customer-view__th-i6">{h}</th>)}</tr></thead>
        <tbody>
          {(c.audit || []).map((a: any, i: number) => (
            <tr key={i}><td className="lg-p-2 lg-customer-view__audit-trail-cell">{(a.changedAt || '').replace('T', ' ').slice(0, 16)}</td><td className="lg-p-2 lg-customer-view__audit-trail-cell">{a.action}</td><td className="lg-p-2 lg-customer-view__audit-trail-cell">{(a.changedKeys || []).join(', ')}</td></tr>
          ))}
          {(c.audit || []).length === 0 && <tr><td className="lg-text-muted lg-p-2 lg-customer-view__audit-trail-cell" colSpan={3}>No changes recorded yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** Section header with a count badge, in the LGERP purple design language. Sits
 *  flush on top of the table/panel below (which carries `borderTop: none`). */

function FinancialPosition({ c, onShowRates }: { c: any; onShowRates?: () => void }) {
  const fp = c.financialPosition || { rates: { assessments: 0, balance: 0 }, ar: { accounts: 0, balance: 0 }, totalOwed: 0 };
  const openInv: any[] = fp.ar?.openInvoices || [];
  const [showInv, setShowInv] = useState(false);
  /* A tile with an `onClick` is a control and was a <div>: not focusable, not
     operable by Enter or Space (WCAG 2.1.1). A real button when it does
     something, a plain tile when it is only a figure. */
  const Tile = ({ label, value, sub, tone, onClick, cta }: any) => {
    const El: any = onClick ? 'button' : 'div';
    return (
    <El {...(onClick ? { type: 'button', onClick, 'aria-label': `${label}: ${value}. ${cta || 'Open'}.` } : {})}
      className={`lg-card lg-text-left lg-flex-1 lg-customer-view__financial-position-card lg-customer-view__tile${onClick ? ' lg-customer-view__tile--open' : ''}`}>
      <div className="lg-fs-sm lg-text-muted lg-uppercase lg-fw-600 lg-customer-view__financial-position-text">{label}</div>
      <div className="lg-fs-2xl lg-fw-800 lg-mt-1 lg-customer-view__div-i7" style={cssVars({ '--lg-customer-view-i7-color': cssPx(tone || PURPLE) })}>{value}</div>
      {sub && <div className="lg-fs-sm lg-text-muted lg-mt-1">{sub}</div>}
      {cta && <div className="lg-fs-sm lg-text-brand lg-fw-700 lg-mt-2">{cta} →</div>}
    </El>
    );
  };
  return (
    <div>
      <SectionHead title="Financial position" count={0} />
      <div className="lg-p-4 lg-customer-view__concession-claims-card">
        <div className="lg-flex lg-gap-3 lg-wrap">
          <Tile label="Rates owing" value={fmtMoney(fp.rates.balance)} sub={`${fp.rates.assessments} assessment${fp.rates.assessments === 1 ? '' : 's'}`} tone={fp.rates.balance > 0 ? 'var(--lg-danger-text)' : 'var(--lg-green-750)'} onClick={onShowRates} cta="View rates & notices" />
          <Tile label="Sundry debtor (AR)" value={fmtMoney(fp.ar.balance)} sub={`${fp.ar.accounts} account${fp.ar.accounts === 1 ? '' : 's'}`} tone={fp.ar.balance > 0 ? 'var(--lg-danger-text)' : 'var(--lg-green-750)'}
            onClick={openInv.length ? () => setShowInv((v) => !v) : undefined} cta={openInv.length ? (showInv ? 'Hide what it is for' : 'See what it is for') : undefined} />
          <Tile label="Total owed to council" value={fmtMoney(fp.totalOwed)} tone={fp.totalOwed > 0 ? 'var(--lg-danger-text)' : 'var(--lg-green-750)'} />
        </div>
        {/* What the sundry debt is for, one invoice a row (13 November staff
            testing: the amount could not be opened to see what it was). */}
        {showInv && openInv.length > 0 && (
          <table className="lg-table lg-table--plain lg-mt-3" aria-label="Invoices still owing">
            <thead><tr><th>Invoice</th><th>What it is for</th><th>Issued</th><th>Due</th><th className="lg-text-right">Total</th><th className="lg-text-right">Still owing</th></tr></thead>
            <tbody>
              {openInv.map((i: any) => (
                <tr key={i.id}><td>{i.invoiceNumber}</td><td>{i.description || '—'}</td><td>{fmtDate(i.invoiceDate)}</td><td>{fmtDate(i.dueDate)}</td><td className="lg-text-right">{fmtMoney(i.total)}</td><td className="lg-text-right">{fmtMoney(i.balance)}</td></tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="lg-fs-sm lg-text-muted lg-mt-3">Combines the customer's rates balance (as ratepayer) and any sundry-debtor accounts. Open the <b>Rates</b> tab (or click “Rates owing” above) to see each assessment and its notices. Sundry debtors are in Financials · Accounts Receivable.</div>
      </div>
    </div>
  );
}

function CustomerRates({ customerId }: { customerId: string }) {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => api.customerRates(customerId).then(setD).catch((e) => setError(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [customerId]);
  const typeLabel: Record<string, string> = { annual: 'Annual', supplementary: 'Supplementary', instalment: 'Instalment', reminder: 'Reminder', 'final-notice': 'Final notice' };

  async function openNotice(assessmentId: string) {
    setBusy(assessmentId); setError(null);
    try { const n = await api.noticeForAssessment(assessmentId, 'annual'); window.open(api.noticePrintUrl(n.id), '_blank'); load(); }
    catch (e: any) { setError(e.message || String(e)); } finally { setBusy(null); }
  }

  const assessments = d?.assessments || [];
  const notices = d?.notices || [];
  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      <SectionHead title="Rate assessments" count={assessments.length} />
      <div className={`lg-flex lg-justify-between lg-items-center lg-customer-view__customer-rates-panel ${(notices.length || !assessments.length) ? 'lg-customer-view__div-i8--v1a' : 'lg-customer-view__div-i8--v1b'}`}>
        <span className="lg-fs-md lg-text-muted">Assessments where this customer is the nominated ratepayer. Managed in the Rates module.</span>
        <span className={`lg-fw-800 ${(d?.balance > 0) ? 'lg-customer-view__span-i9--v1a' : 'lg-customer-view__span-i9--v1b'}`}>Balance {fmtMoney(d?.balance)}</span>
      </div>
      <RecordTable
        cols={['Assessment', 'Property', 'Category', 'Rateable value', 'Balance', '']}
        rows={assessments.map((a: any) => [
          a.assessmentNumber, a.address || '—', a.category || '—', fmtMoney(a.rateableValue),
          <span key="b" className={`lg-fw-600 ${(Number(a.balance) > 0) ? 'lg-customer-view__span-i10--v1a' : 'lg-customer-view__span-i10--v1b'}`}>{fmtMoney(a.balance)}</span>,
          <button key="n" className="lg-btn--ghost lg-fs-sm lg-customer-view__customer-rates-button" disabled={busy === a.id} onClick={() => openNotice(a.id)}>{busy === a.id ? 'Opening…' : 'Rate notice'}</button>,
        ])}
        empty="This customer isn't the ratepayer on any assessment. Link them as ratepayer in the Rates module." />

      <div className="lg-customer-view__box-2" />
      {/* The count is the number of notices this ratepayer has ever been sent,
          counted in the database. It was `notices.length` over a read capped at
          200 — nothing for a household, and three years of quarterly instalments
          for a housing provider holding eighty assessments, which then read "200"
          for ever. The assessments list above is uncapped, so its count and the
          balance beside it were always the customer's real figures. */}
      <SectionHead title="Rates notices" count={d?.noticesTotal ?? notices.length} />
      <RecordTable
        cols={['Notice', 'Type', 'Assessment', 'Issued', 'Amount', '']}
        rows={notices.map((n: any) => [
          n.noticeNumber, typeLabel[n.type] || n.type || '—', n.assessmentNumber, fmtDate(n.issuedDate), fmtMoney(n.amount),
          <a key="o" href={api.noticePrintUrl(n.id)} target="_blank" rel="noreferrer" className="lg-text-brand lg-fw-600">Open</a>,
        ])}
        total={d?.noticesTotal ?? null} where="Open the assessment in the Rates module"
        empty="No notices issued to this customer yet. Use “Rate notice” above, or run a notice batch in the Rates module." />
    </div>
  );
}

function CustomerApplications({ customerId, onOpenApplication, onOpenPermit, onOpenProperty }: { customerId: string; onOpenApplication?: (id: string) => void; onOpenPermit?: (id: string) => void; onOpenProperty?: (id: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => api.customerApplications(customerId).then(setD).catch((e) => setError(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [customerId]);
  async function cloneHardship(id: string, assessment: string) {
    setError(null); setMsg(null);
    try { await api.cloneHardship(id); setMsg(`Cloned the hardship application for ${assessment} — the new copy is awaiting decision in Rates · Hardship.`); load(); }
    catch (e: any) { setError(e.message || String(e)); }
  }
  const cap = (s: any) => s ? String(s).replace(/_/g, ' ').replace(/\b\w/g, (m: string) => m.toUpperCase()) : '—';
  /* An <a> with no href is not a link and is not focusable, so opening a
     development application or permit from this list was mouse-only (WCAG
     2.1.1). A button styled as a link keeps the appearance exactly. */
  const link = (label: string, onClick?: () => void) => onClick
    ? <button type="button" onClick={onClick} className="lg-p-0 lg-text-brand lg-fw-700 lg-pointer lg-customer-view__customer-applications-button">{label} ↗</button>
    : <span className="lg-fw-600">{label}</span>;
  const das = d?.das || [];
  const permits = d?.permits || [];
  const hardship = d?.hardship || [];
  const certificates = d?.certificates || [];
  /* THE FOUR HEADINGS COUNT WHAT THE COUNCIL HOLDS, NOT WHAT CAME BACK.
     Each of the four reads is capped at 200 rows and each heading printed its
     array's own length, so a conveyancer with four hundred certificates or a
     developer named on three hundred applications read "200" — a number small
     enough to believe. The totals are counted in the database over the same
     predicates; `t` is null only until the read lands, and each table falls back
     to its own length rather than showing a heading of nothing. */
  const t = d?.totals || null;
  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      {msg && <div className="lg-banner" role="status">{msg}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-3">Everywhere this customer is named as an applicant, owner or party across the council — development applications, permits &amp; approvals, conveyancing certificates and rates hardship applications. Open a record to jump straight to it.</div>

      <SectionHead title="Development applications" count={t?.das ?? das.length} />
      <RecordTable
        cols={['Number', 'Type', 'Role', 'Property', 'Status', 'Lodged']}
        rows={das.map((a: any) => [link(a.applicationNumber, onOpenApplication ? () => onOpenApplication(a.id) : undefined), a.typeName || cap(a.category), a.role || 'Party', a.address || '—', a.statusName || '—', fmtDate(a.lodgedDate)])}
        total={t?.das ?? null} where="Search this customer in the Development Applications register"
        empty="Not named on any development application." />

      <div className="lg-customer-view__box-2" />
      <SectionHead title="Permits & approvals" count={t?.permits ?? permits.length} />
      <RecordTable
        cols={['Number', 'Type', 'Location', 'Status', 'Lodged']}
        rows={permits.map((p: any) => [link(p.permitNumber || '—', onOpenPermit ? () => onOpenPermit(p.id) : undefined), p.typeName || '—', p.address || p.location || '—', cap(p.status), fmtDate(p.lodgedDate)])}
        total={t?.permits ?? null} where="Search this customer in the Permits register"
        empty="No permits or approvals applied for." />

      <div className="lg-customer-view__box-2" />
      <SectionHead title="Certificates" count={t?.certificates ?? certificates.length} />
      <RecordTable
        cols={['Number', 'Type', 'Property', 'Status', 'Issued']}
        rows={certificates.map((cert: any) => [cert.certificateNumber || '—', cert.typeLabel || '—', cert.propertyId && onOpenProperty ? link(cert.address || '—', () => onOpenProperty(cert.propertyId)) : (cert.address || '—'), cap(cert.status), fmtDate(cert.issuedAt)])}
        total={t?.certificates ?? null} where="Search this customer in the Certificates register"
        empty="No certificates applied for." />

      <div className="lg-customer-view__box-2" />
      <SectionHead title="Rates hardship applications" count={t?.hardship ?? hardship.length} />
      <RecordTable
        cols={['Assessment', 'Relief', 'Status', 'Applied', 'Amount', '']}
        rows={hardship.map((h: any) => [h.assessmentNumber, cap(h.reliefType), cap(h.status), fmtDate(h.appliedDate), h.amount != null ? fmtMoney(h.amount) : '—',
          // Also an <a> with no href, so also mouse-only. See `link` above.
          <button key="c" type="button" onClick={() => cloneHardship(h.id, h.assessmentNumber)}
            aria-label={`Clone the hardship application on assessment ${h.assessmentNumber}`}
            className="lg-p-0 lg-text-brand lg-fw-600 lg-pointer lg-customer-view__customer-applications-button">Clone</button>])}
        total={t?.hardship ?? null} where="Open Rates · Hardship"
        empty="No rates hardship applications." />
    </div>
  );
}

/* The row overflow menu on the 360° view's cards.
 *
 * It used to be a fifth hand-rolled copy of the ⋯ menu, and the fifth one to
 * get the keyboard contract wrong. Its items were real buttons, but that was
 * all it had: no arrow keys, no Home or End, no Escape at all on the menu
 * itself, and nothing that put focus back on the ⋯ button when it closed, so a
 * keyboard user who opened it and changed their mind was dropped out of the
 * card and had to tab back through the whole record to find their place again
 * (WCAG 2.4.3 Focus Order, 2.1.1 Keyboard). Four copies of one menu also meant
 * four different behaviours for the same control, which is WCAG 3.2.4
 * Consistent Identification.
 *
 * It is the shared RowCog now, like the registers: arrows move between items
 * and wrap, Home and End jump to the ends, Tab dismisses, and Escape closes and
 * returns focus to the ⋯ button. `menuLabel` still names what the menu belongs
 * to, because "⋯" announced on its own is the horizontal-ellipsis character.
 */
function RowMenu({ items, menuLabel = 'this row' }: { items: Array<{ label: string; onClick: () => void }>; menuLabel?: string }) {
  return (
    <div className="lg-text-right">
      <RowCog label={`More actions for ${menuLabel}`} actions={items} />
    </div>
  );
}
/* The signed-in officer's permissions, for the booking drawers opened from
   this view: they offer their edit actions only to somebody who holds them. */
function useMyPerms() {
  const [perms, setPerms] = useState<string[] | undefined>(undefined);
  useEffect(() => { auth.me().then((u: any) => setPerms(u?.permissions || [])).catch(() => setPerms([])); }, []);
  return (p: string) => grants(perms, p);
}
/* EACH BOOKING OPENS. The 360° view listed a customer's waste and venue
   bookings as lines of text with nothing to click, so an officer could see that
   a booking existed and had to leave the customer to read it. The reference is
   now a link, and the row menu has View, both opening the same booking drawer
   the Waste Bookings and Venue Hire registers use, on top of this view; closing
   it comes back here. */
function CustomerWasteBookings({ customerId }: { customerId: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const can = useMyPerms();
  const load = () => api.wasteBookings({ customerId }).then(setRows).catch((e) => setError(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [customerId]);
  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      <SectionHead title="Waste collection bookings" count={rows?.length || 0} />
      <RecordTable
        cols={['Ref', 'Type', 'Address', 'Scheduled', 'Fee', 'Status', '']}
        rows={(rows || []).map((r: any) => [
          <button key="ref" type="button" onClick={() => setOpenId(r.id)} className="lg-p-0 lg-text-brand lg-pointer lg-customer-view__customer-waste-bookings-button">{r.bookingNumber || r.reference || 'Open'}</button>,
          r.type || r.typeName || '—', r.location || r.locationText || r.address || '—',
          fmtDate(r.collectionDate || r.scheduledDate), r.chargeable ? fmtMoney(r.feeAmount) : 'Free', r.status ? r.status.charAt(0).toUpperCase() + r.status.slice(1) : '—',
          <RowMenu key="m" menuLabel={`waste booking ${r.bookingNumber || ''}`} items={[{ label: 'View', onClick: () => setOpenId(r.id) }]} />,
        ])}
        empty="No waste bookings for this customer yet." />
      {openId && <WasteBookingView id={openId} canEdit={can('waste.edit')} onClose={() => setOpenId(null)} onChanged={load} onOpenCustomer={null} />}
    </div>
  );
}
function CustomerVenueBookings({ customerId }: { customerId: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const can = useMyPerms();
  const load = () => api.venueBookings({ customerId }).then(setRows).catch((e) => setError(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [customerId]);
  const STAT: Record<string, string> = { requested: 'Requested', approved: 'Approved', declined: 'Declined', confirmed: 'Confirmed', cancelled: 'Cancelled', completed: 'Completed' };
  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      <SectionHead title="Venue bookings" count={rows?.length || 0} />
      <RecordTable
        cols={['Ref', 'Venue', 'Event', 'When', 'Fees', 'Bond', 'Status', '']}
        rows={(rows || []).map((r: any) => [
          <button key="ref" type="button" onClick={() => setOpenId(r.id)} className="lg-p-0 lg-text-brand lg-pointer lg-customer-view__customer-waste-bookings-button">{r.bookingNumber || 'Open'}</button>,
          r.venue || '—', r.eventName || '—', fmtDateTime(r.startAt), fmtMoney(r.total ?? r.hireFee),
          r.bondStatus && r.bondStatus !== 'none' ? `${fmtMoney(r.bondAmount)} (${r.bondStatus})` : fmtMoney(r.bondAmount),
          STAT[r.status] || r.status,
          <RowMenu key="m" menuLabel={`venue booking ${r.bookingNumber || ''}`} items={[{ label: 'View', onClick: () => setOpenId(r.id) }]} />,
        ])}
        empty="No venue bookings for this customer yet." />
      {openId && <VenueBookingView id={openId} canEdit={can('venue.edit')} onClose={() => setOpenId(null)} onChanged={load} onOpenCustomer={null} />}
    </div>
  );
}
function CustomerRequests({ customerId }: { customerId: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const load = () => api.srList({ customerId }).then(setRows).catch((e) => setError(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [customerId]);
  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      <SectionHead title="Service requests" count={rows?.length || 0} />
      <RecordTable
        cols={['Ref', 'Type', 'Property', 'Status', 'Received', 'Due', '']}
        rows={(rows || []).map((r: any) => {
          // A request whose owner isn't this customer is one they corroborated
          // (added their report to) via the duplicate check — flag it as such.
          // The server sets `alsoReported`; fall back to an owner comparison.
          const alsoReported = r.alsoReported ?? (r.customerId && r.customerId !== customerId);
          return [
            <span key="ref" className="lg-inline-flex lg-items-center lg-gap-2">{r.referenceNumber}
              {alsoReported && <span title="This customer added their report to an existing request via the duplicate check" className="lg-fs-xs lg-fw-700 lg-text-brand lg-customer-view__customer-requests-pill">Also reported</span>}</span>,
            r.type || '—', r.property || r.location || '—', r.status || '—', fmtDate(r.receivedDate),
            r.overdue ? `${fmtDate(r.dueDate)} (overdue)` : fmtDate(r.dueDate),
            <RowMenu key="m" menuLabel={`service request ${r.referenceNumber}`} items={[{ label: 'View / update', onClick: () => setOpenId(r.id) }]} />,
          ];
        })}
        empty="No service requests logged for this customer yet." />
      {openId && <ServiceRequestViewModal id={openId} onClose={() => setOpenId(null)} onChanged={load} />}
    </div>
  );
}

function Payments({ customerId }: { customerId: string }) {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.customerPayments(customerId).then(setD).catch((e) => setError(e.message)); }, [customerId]);
  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      <SectionHead title="Payments received" count={d?.count || 0} />
      <div className="lg-flex lg-justify-between lg-items-center lg-customer-view__payments-card">
        <span className="lg-fs-md lg-text-muted">Rates receipts (as ratepayer) and sundry-debtor receipts, newest first.</span>
        <span className="lg-fw-800 lg-text-brand">Total paid {fmtMoney(d?.totalPaid)}</span>
      </div>
      <div className="lg-hint lg-customer-view__payments-box">To refund or reverse a receipt, open it in <b>Fees &amp; Charges → Payment Transactions</b> (refunds are permission-controlled and post back to the general ledger).</div>
      <RecordTable
        cols={['Date', 'Source', 'Reference', 'Against', 'Method', 'Amount']}
        rows={(d?.payments || []).map((p: any) => [
          fmtDate(p.date), p.source, p.reference || '—', p.against || '—',
          (p.method || '').toString().toUpperCase().replace('_', ' ') || '—', fmtMoney(p.amount),
        ])}
        empty="No payments recorded for this customer yet." />
    </div>
  );
}

function Contacts({ customerId, initial }: { customerId: string; initial: any[] }) {
  const contactForm = useDialogForm();
  const [rows, setRows] = useState<any[]>(initial);
  const [edit, setEdit] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const KINDS = [['agent', 'Managing agent'], ['power_of_attorney', 'Power of attorney'], ['solicitor', 'Solicitor'], ['company_contact', 'Company contact'], ['next_of_kin', 'Next of kin'], ['additional', 'Additional contact']];
  const load = () => api.customerContacts(customerId).then(setRows).catch((e) => setError(e.message));
  async function save() { try { await api.customerSaveContact(customerId, edit); setEdit(null); load(); } catch (e: any) { setError(e.message); } }
  async function del(id: string) { try { await api.customerDeleteContact(id); load(); } catch (e: any) { setError(e.message); } }
  const kindLabel = (k: string) => KINDS.find((x) => x[0] === k)?.[1] || k;
  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      <SectionHead title="Related contacts" count={rows.length} onManage={() => setEdit({ kind: 'agent' })} manageLabel="+ Add" />
      <RecordTable
        cols={['Name', 'Type', 'Relationship', 'Phone / email', '']}
        rows={rows.map((r) => [
          r.name,
          kindLabel(r.kind),
          r.relationship || '—',
          [r.phone, r.email].filter(Boolean).join(' · ') || '—',
          <button key="d" className="lg-btn--ghost lg-fs-sm lg-customer-view__contacts-button" onClick={() => del(r.id)}>Remove</button>,
        ])}
        empty="No related contacts. Add a managing agent, power of attorney, solicitor or company contact." />
      {edit && (
        <div className="lg-overlay" onClick={() => setEdit(null)}>
          <div className="lg-p-6 lg-customer-view__contacts-panel" onClick={(e) => e.stopPropagation()}>
            <div className="lg-fw-700 lg-text-brand lg-fs-lg lg-mb-3">{edit.id ? 'Edit contact' : 'Add related contact'}</div>
            <div className="lg-flex lg-gap-3">
              <div className="lg-flex-1"><label className="lg-label" htmlFor={contactForm.id('name')}>Name<RequiredMark /></label><input {...contactForm.require('name', 'Name', edit.name)} className="lg-input" value={edit.name || ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
              <div><label className="lg-label">Type</label><select className="lg-input" value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
            </div>
            <div className="lg-mt-3"><label className="lg-label">Relationship / role</label><input className="lg-input" value={edit.relationship || ''} onChange={(e) => setEdit({ ...edit, relationship: e.target.value })} placeholder="e.g. Property manager, Executor" /></div>
            <div className="lg-flex lg-gap-3 lg-mt-3">
              <div className="lg-flex-1"><label className="lg-label">Phone</label><input className="lg-input" value={edit.phone || ''} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></div>
              <div className="lg-flex-1"><label className="lg-label">Email</label><input className="lg-input" value={edit.email || ''} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></div>
            </div>
            <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4"><button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>{contactForm.whyDisabled}<button {...contactForm.saveButton(save)} className="lg-btn">Save</button></div>
          </div>
        </div>
      )}
    </div>
  );
}

function SectionHead({ title, count, onManage, manageLabel }: { title: string; count: number; onManage?: () => void; manageLabel?: string }) {
  return (
    <div className="lg-flex lg-items-center lg-justify-between lg-customer-view__section-head-card">
      <div className="lg-fw-700 lg-fs-md lg-text-brand lg-uppercase lg-customer-view__financial-position-text">
        {title} <span className="lg-text-white lg-fs-sm lg-ml-2 lg-customer-view__section-head-text">{count}</span>
      </div>
      {onManage && <button className="lg-btn--ghost lg-fs-md lg-customer-view__customer-rates-button" onClick={onManage}>{manageLabel || 'Manage'}</button>}
    </div>
  );
}

/**
 * A 360° sub-list.
 *
 * ---- WHY IT CAN SAY IT IS SHORT -------------------------------------------
 * Every list on this screen is capped at 200 rows server-side, and the headings
 * above them printed the LENGTH OF THE ARRAY. On a household both numbers are the
 * same and nothing is wrong. On the customers this screen exists for they are not:
 * a conveyancer with four hundred section 10.7 certificates read "Certificates
 * 200", and 200 is a believable figure, which is what makes it worse than an
 * obviously broken one — nobody goes looking for the other two hundred.
 *
 * The headings now carry the total counted in the database, and where the table
 * holds fewer rows than that total it says so in its last row, with the module to
 * open for the rest. This is deliberately NOT `CappedRegisterNotice`: that notice's
 * middle sentence is about the column filters below it looking only at the rows on
 * the page, and these are plain tables with no filter row at all. Saying it here
 * would be advice about a control that is not on the screen.
 *
 * `total` is optional because three of the tables on this screen are uncapped
 * (the assessments list and both halves of the merge preview), and a table that
 * cannot be short should not carry the machinery for saying it is.
 */
function RecordTable({ cols, rows, empty, total, where }: {
  cols: string[]; rows: any[][]; empty: string;
  /** How many rows there really are, counted in the database. Omit for a list
   *  that is not capped. */
  total?: number | null;
  /** Where to see the rest, as a sentence: "Open the Certificates register". */
  where?: string;
}) {
  const short = total != null && total > rows.length;
  return (
    <table className="lg-w-full lg-collapse lg-fs-md lg-customer-view__audit-trail-table">
      <thead><tr>{cols.map((h) => <th key={h} className="lg-text-left lg-text-muted lg-fw-600 lg-customer-view__audit-trail-head-cell lg-customer-view__th-i6">{h}</th>)}</tr></thead>
      <tbody>
        {rows.map((r, i) => <tr key={i}>{r.map((cCell, j) => <td key={j} className="lg-customer-view__record-table-cell">{cCell ?? '—'}</td>)}</tr>)}
        {rows.length === 0 && <tr><td colSpan={cols.length} className="lg-p-4 lg-text-muted">{empty}</td></tr>}
        {short && (
          <tr><td colSpan={cols.length} className="lg-fs-md lg-customer-view__record-table-cell-2">
            <b>The {rows.length.toLocaleString('en-AU')} most recent of {Number(total).toLocaleString('en-AU')} are listed.</b>{' '}
            {where ? `${where} for the whole history.` : 'Open the record in its own module for the whole history.'}
          </td></tr>
        )}
      </tbody>
    </table>
  );
}

function Row({ label, value, span }: { label: string; value?: string; span?: boolean }) {
  return (
    <div className={`lg-customer-view__row-box ${(span) ? 'lg-customer-view__div-i12--v1a' : ''}`}>
      <div className="lg-fs-xs lg-text-muted lg-uppercase lg-fw-600 lg-customer-view__row-text">{label}</div>
      <div className="lg-fs-base lg-mt-1 lg-customer-view__postal-validation-box">{value || '—'}</div>
    </div>
  );
}

import { KeyboardEvent as ReactKeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { FloatList } from './FloatList';
import { api } from './api';
import { fmtDate, fmtMoney, alpha, cssVars, cssPx } from './ui';
import { Drawer } from './Drawer';
import { RequiredMark, useDialogForm } from './Dialog';
import './styles/screens/batch4.css';

type Cust = { id: string; customerNumber: string; name: string; email: string; mobile: string };

const TABS = ['Waste Collections', 'Properties', 'Communications', 'Service Requests', 'Payments'];

/**
 * Customer Merge Details — pick the customer to KEEP and the one to DELETE, see a
 * match-confidence rating with the signals behind it, review each side's records
 * across the modules, then merge.
 *
 * All five tabs show real data. Three of them (Waste Collection, Service
 * Requests, Payments) used to show a "the module isn't switched on yet" panel
 * long after those modules had gone live — and on the Waste tab that panel was
 * actively hiding the bookings the officer was about to move. A merge cannot be
 * undone in practice, so whoever presses Continue has to be able to see
 * everything that is about to be combined; that is the whole point of this
 * screen.
 */
export function CustomerMerge({ survivorId, onClose, onBack, onDone }: {
  survivorId?: string; onClose: () => void; onBack?: () => void; onDone: (msg: string) => void;
}) {
  const [keep, setKeep] = useState<Cust | null>(null);
  const [del, setDel] = useState<Cust | null>(null);
  const [match, setMatch] = useState<any>(null);
  const [tab, setTab] = useState('Properties');
  const [keepProps, setKeepProps] = useState<any[]>([]);
  const [delProps, setDelProps] = useState<any[]>([]);
  const [keepComms, setKeepComms] = useState<any[]>([]);
  const [delComms, setDelComms] = useState<any[]>([]);
  const [keepWaste, setKeepWaste] = useState<any[]>([]);
  const [delWaste, setDelWaste] = useState<any[]>([]);
  const [keepSrs, setKeepSrs] = useState<any[]>([]);
  const [delSrs, setDelSrs] = useState<any[]>([]);
  const [keepPays, setKeepPays] = useState<any[]>([]);
  const [delPays, setDelPays] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* ---- WHY EVERY ONE OF THESE LOADS NOW REPORTS ITS FAILURE ----------------
   * A merge cannot be undone in practice, and this screen exists so the officer
   * can see everything that is about to be combined before pressing Continue.
   * Every load here ended in `.catch(() => setX([]))`, so a refused, timed-out
   * or broken read of a module drew the tab's own reassuring empty line —
   * "Neither customer has a waste collection booking." — over records that the
   * merge was going to move anyway. That is the worst version of this defect in
   * the product: it does not hide a list, it states the opposite of the truth on
   * the screen whose whole purpose is to be checked before something
   * irreversible.
   *
   * Errors are kept per SECTION, so the tab that could not be read says so and
   * the four that were read fine are still usable, and any failure at all also
   * raises a banner above the tabs, because the person deciding may never open
   * the tab that broke.
   * ------------------------------------------------------------------------ */
  const [errs, setErrs] = useState<Record<string, string>>({});
  const fail = (key: string) => (e: any) =>
    setErrs((m) => ({ ...m, [key]: e?.message || String(e) }));
  const sectionErr = (key: string) => errs[key] || null;

  useEffect(() => {
    if (!survivorId) return;
    api.customer(survivorId)
      .then((c) => { setKeep({ id: c.id, customerNumber: c.customerNumber, name: c.fullName, email: c.email, mobile: c.mobile }); setErrs((m) => { const n = { ...m }; delete n.survivor; return n; }); })
      .catch(fail('survivor'));
  }, [survivorId]);

  useEffect(() => {
    if (keep && del && keep.id !== del.id) {
      setErrs({});
      api.customerMatch(keep.id, del.id).then(setMatch).catch((e) => { setMatch(null); fail('match')(e); });
      api.customerProperties(keep.id).then(setKeepProps).catch((e) => { setKeepProps([]); fail('properties')(e); });
      api.customerProperties(del.id).then(setDelProps).catch((e) => { setDelProps([]); fail('properties')(e); });
      api.communications('customer', keep.id).then(setKeepComms).catch((e) => { setKeepComms([]); fail('comms')(e); });
      api.communications('customer', del.id).then(setDelComms).catch((e) => { setDelComms([]); fail('comms')(e); });
      // Everything below moves with the merge — the server moves every row that
      // references the customer — so the officer has to be able to see it first.
      api.wasteBookings({ customerId: keep.id }).then(setKeepWaste).catch((e) => { setKeepWaste([]); fail('waste')(e); });
      api.wasteBookings({ customerId: del.id }).then(setDelWaste).catch((e) => { setDelWaste([]); fail('waste')(e); });
      api.srList({ customerId: keep.id }).then(setKeepSrs).catch((e) => { setKeepSrs([]); fail('srs')(e); });
      api.srList({ customerId: del.id }).then(setDelSrs).catch((e) => { setDelSrs([]); fail('srs')(e); });
      api.customerPayments(keep.id).then((d) => setKeepPays(d?.payments || [])).catch((e) => { setKeepPays([]); fail('pays')(e); });
      api.customerPayments(del.id).then((d) => setDelPays(d?.payments || [])).catch((e) => { setDelPays([]); fail('pays')(e); });
    } else {
      setMatch(null); setDelProps([]); setDelComms([]);
      setDelWaste([]); setDelSrs([]); setDelPays([]);
      setErrs({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keep?.id, del?.id]);

  /** The sections that could not be read, named as the officer sees them. */
  const SECTION_LABEL: Record<string, string> = {
    properties: 'Properties', comms: 'Communications', waste: 'Waste Collections',
    srs: 'Service Requests', pays: 'Payments', match: 'the match confidence rating',
    survivor: 'the customer to keep',
  };
  const brokenSections = Object.keys(errs).map((k) => SECTION_LABEL[k] || k);

  async function merge() {
    if (!keep || !del) return;
    setBusy(true); setError(null);
    try {
      const r: any = await api.mergeCustomers(keep.id, [del.id]);
      const parts = [`${r.movedPropertyLinks} property link${r.movedPropertyLinks === 1 ? '' : 's'}`];
      if (r.movedCommunications) parts.push(`${r.movedCommunications} communication${r.movedCommunications === 1 ? '' : 's'}`);
      onDone(`Merged ${del.name} into ${keep.name} — ${parts.join(', ')} moved. The duplicate is retired.`);
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  /* Still used by the comparison table below, which only draws once there are
     two records to compare. The BUTTON no longer reads it: see the note there. */
  const bothChosen = !!(keep && del && keep.id !== del.id);
  const form = useDialogForm();

  return (
    <Drawer title="Customer Merge Details" width={680} initialFull page onClose={onClose} onBack={onBack}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        {/* `keep.id !== del.id` is the part of `bothChosen` that is not a missing
            field: two pickers holding the SAME customer is a merge of a record
            into itself, and the sentence under the second picker says so. What
            require() covers is the two choices themselves. */}
        <button {...form.saveButton(merge, { busy: busy || !!(keep && del && keep.id === del.id) })} className="lg-btn">{busy ? 'Merging…' : 'Continue'}</button>
      </>}>
      {form.banner}
      {error && <div className="lg-err" role="alert">{error}</div>}
      {form.requiredLegend}

      <Picker label="Customer to keep" field={form.require('keep', 'Customer to keep', keep)} value={keep} onChange={setKeep} exclude={del?.id} />
      <Picker label="Customer to delete" field={form.require('del', 'Customer to delete', del)} value={del} onChange={setDel} exclude={keep?.id} />

      {keep && del && keep.id === del.id && <div className="lg-hint lg-text-danger lg-mb-2" >Choose two different customers.</div>}

      {bothChosen && match && <Confidence match={match} />}

      {/* Raised where the decision is made, not only on the tab that broke: a
          merge cannot be undone, and a tab the officer never opened is exactly
          where an unread list would have hidden. */}
      {bothChosen && brokenSections.length > 0 && (
        <div className="lg-err lg-mt-3" role="alert">
          <b>Do not merge yet.</b> These could not be loaded, so what is shown below is not everything that will
          be combined: {brokenSections.join(', ')}. The merge still moves those records. Reopen this screen, and if
          it keeps failing check your permissions with an administrator.
        </div>
      )}

      {/* Tabs, in the iConcierge order. Every one of them shows real records. */}
      <div className="lg-flex lg-gap-1 lg-customer-merge__box">
        {TABS.map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`lg-pointer lg-fs-md lg-fw-600 lg-nowrap lg-customer-merge__button lg-customer-merge__button-i1 ${(tab === t) ? 'lg-customer-merge__button-i1--v1a' : 'lg-customer-merge__button-i1--v1b'}`}>{t}</button>
        ))}
      </div>

      {!bothChosen ? (
        <div className="lg-text-muted lg-fs-md lg-customer-merge__box-2">Choose both customers to review what will be combined.</div>
      ) : tab === 'Properties' ? (
        <div>
          <SectionHead title="Properties" count={keepProps.length + delProps.length} />
          <table className="lg-w-full lg-collapse lg-fs-md lg-customer-merge__table">
            <thead><tr>{['Address', 'Residential status', 'From'].map((h) => <th key={h} className="lg-text-left lg-text-muted lg-fw-600 lg-customer-merge__head-cell lg-customer-merge__th-i2">{h}</th>)}</tr></thead>
            <tbody>
              {keepProps.map((p) => <tr key={'k' + p.id}><td className="lg-customer-merge__cell">{p.address}</td><td className="lg-customer-merge__cell">{p.residentialStatus || humanRole(p.role)}</td><td className="lg-customer-merge__cell-2">Keep</td></tr>)}
              {delProps.map((p) => <tr key={'d' + p.id}><td className="lg-customer-merge__cell">{p.address}</td><td className="lg-customer-merge__cell">{p.residentialStatus || humanRole(p.role)}</td><td className="lg-text-danger lg-customer-merge__cell">Delete → moves to Keep</td></tr>)}
              {keepProps.length + delProps.length === 0 && (sectionErr('properties')
                ? <tr><td colSpan={3} role="alert" className="lg-text-danger lg-customer-merge__cell">The linked properties could not be loaded, so this is not a list of what will move. {sectionErr('properties')}</td></tr>
                : <tr><td colSpan={3} className="lg-text-muted lg-customer-merge__cell">Neither customer has linked properties.</td></tr>)}
            </tbody>
          </table>
        </div>
      ) : tab === 'Communications' ? (
        <MergeTable title="Communications"
          cols={['Date', 'Subject', '']}
          keepRows={keepComms.map((m) => ({ key: m.id, cells: [fmtDate(m.occurredAt), m.subject || m.kind] }))}
          delRows={delComms.map((m) => ({ key: m.id, cells: [fmtDate(m.occurredAt), m.subject || m.kind] }))}
          error={sectionErr('comms')}
          empty="Neither customer has logged communications." />
      ) : tab === 'Waste Collections' ? (
        <MergeTable title="Waste collection bookings"
          cols={['Booking', 'Type', 'Address', 'Scheduled', 'Status', '']}
          keepRows={keepWaste.map((b) => ({ key: b.id, cells: wasteCells(b) }))}
          delRows={delWaste.map((b) => ({ key: b.id, cells: wasteCells(b) }))}
          error={sectionErr('waste')}
          empty="Neither customer has a waste collection booking." />
      ) : tab === 'Service Requests' ? (
        <MergeTable title="Service requests"
          cols={['Reference', 'Type', 'Location', 'Status', 'Received', '']}
          keepRows={keepSrs.map((r) => ({ key: r.id, cells: srCells(r) }))}
          delRows={delSrs.map((r) => ({ key: r.id, cells: srCells(r) }))}
          error={sectionErr('srs')}
          empty="Neither customer has logged a service request." />
      ) : (
        <MergeTable title="Payments received"
          cols={['Date', 'Source', 'Reference', 'Against', 'Amount', '']}
          keepRows={keepPays.map((pm, i) => ({ key: String(pm.reference || '') + i, cells: payCells(pm) }))}
          delRows={delPays.map((pm, i) => ({ key: String(pm.reference || '') + i, cells: payCells(pm) }))}
          error={sectionErr('pays')}
          empty="Neither customer has a recorded payment." />
      )}

      <div className="lg-hint lg-mt-4" >On <b>Continue</b>, every record shown above under “Delete” moves to the “keep” customer — properties, communications, waste and venue bookings, service requests, payments, applications and their app login — and the duplicate is retired (kept for history).</div>
    </Drawer>
  );
}

// ---- Confidence rating ------------------------------------------------------
function Confidence({ match }: { match: any }) {
  const colors: Record<string, { bg: string; fg: string; bar: string }> = {
    High: { bg: 'var(--lg-success-wash)', fg: 'var(--lg-green-750)', bar: 'var(--lg-green-700-3)' },
    Medium: { bg: 'var(--lg-warning-wash)', fg: 'var(--lg-amber-750)', bar: 'var(--lg-amber-750-6)' },
    Low: { bg: 'var(--lg-danger-wash)', fg: 'var(--lg-danger-text)', bar: 'var(--lg-danger)' },
  };
  const c = colors[match.level] || colors.Low;
  return (
    <div className="lg-mb-2 lg-customer-merge__confidence-box lg-customer-merge__div-i3" style={cssVars({ '--lg-customer-merge-i3-border': cssPx(`1px solid ${alpha(c.bar, 0x55 / 255)}`), '--lg-customer-merge-i3-background': cssPx(c.bg) })}>
      <div className="lg-flex lg-items-center lg-justify-between lg-gap-3">
        <div className="lg-fw-700 lg-fs-base lg-customer-merge__div-i4" style={cssVars({ '--lg-customer-merge-i4-color': cssPx(c.fg) })}>Match confidence: {match.level}</div>
        <div className="lg-fw-800 lg-fs-2xl lg-customer-merge__div-i5" style={cssVars({ '--lg-customer-merge-i5-color': cssPx(c.fg) })}>{match.score}%</div>
      </div>
      <div className="lg-customer-merge__confidence-scroll">
        <div className="lg-customer-merge__confidence-box-2 lg-customer-merge__div-i6" style={cssVars({ '--lg-customer-merge-i6-width': cssPx(`${match.score}%`), '--lg-customer-merge-i6-background': cssPx(c.bar) })} />
      </div>
      <div className="lg-flex lg-wrap lg-customer-merge__confidence-box-3">
        {match.signals.map((s: any) => (
          <span key={s.label} title={s.detail} className={`lg-fs-md ${(s.matched) ? 'lg-customer-merge__span-i7--v1a' : 'lg-customer-merge__span-i7--v1b'}`}>
            {s.matched ? '✓' : '✗'} {s.label}{s.matched ? '' : ` (${s.detail})`}
          </span>
        ))}
      </div>
    </div>
  );
}

// ---- Searchable customer picker --------------------------------------------
/* `field` is how a picker here takes part in the required-field rule in
   Dialog.tsx: the spread lands on the SEARCH BOX, which is the control with
   somewhere to put a cursor, so a refused press names this picker and focuses it.
   Nothing is spread onto the chosen-customer row — by then it is filled. */
function Picker({ label, value, onChange, exclude, field }: { label: string; value: Cust | null; onChange: (c: Cust | null) => void; exclude?: string; field?: Record<string, unknown> }) {
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<Cust[]>([]);
  const [open, setOpen] = useState(false);
  // `catch {}` meant a failed customer search looked exactly like a search that
  // matched nobody, so an officer would retype the name rather than find out the
  // register could not be read.
  const [err, setErr] = useState<string | null>(null);
  // Which suggestion the arrow keys are on. -1 is "none yet".
  const [active, setActive] = useState(-1);
  const listId = useId();
  const timer = useRef<ReturnType<typeof setTimeout>>();
  function search(text: string) {
    setQ(text); clearTimeout(timer.current); setActive(-1); setErr(null);
    if (text.trim().length < 1) { setOpts([]); return; }
    timer.current = setTimeout(async () => {
      try {
        const found = (await api.searchCustomers(text, exclude)).filter((c) => c.id !== exclude);
        setOpts(found); setOpen(true);
        if (!found.length) setErr('No customer matches that.');
      } catch (e: any) { setOpts([]); setOpen(false); setErr(`The customer register could not be searched. ${e?.message || ''}`.trim()); }
    }, 220);
  }
  const choose = (c: Cust) => { onChange(c); setQ(''); setOpen(false); setActive(-1); setErr(null); };
  /* The suggestion list was a stack of <div onMouseDown>: a keyboard user could
     type a name, watch the matches appear, and have no way to take one (WCAG
     2.1.1). Down and Up move, Enter takes, Escape dismisses. */
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!open || !opts.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % opts.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i <= 0 ? opts.length - 1 : i - 1)); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(opts[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); setActive(-1); }
  };
  return (
    <div className="lg-mb-3 lg-customer-merge__picker-box">
      <label className="lg-label" htmlFor={field?.id as string | undefined}>{label} <RequiredMark /></label>
      {value ? (
        <div className="lg-flex lg-items-center lg-justify-between lg-customer-merge__picker-card">
          <span className="lg-fs-base">{value.customerNumber} · <b>{value.name}</b>{value.mobile ? ` · ${value.mobile}` : ''}{value.email ? ` · ${value.email}` : ''}</span>
          <button className="lg-btn--sm" onClick={() => { onChange(null); setQ(''); }}>Change</button>
        </div>
      ) : (
        <>
          <input {...(field || {})} className="lg-input" value={q} onChange={(e) => search(e.target.value)}
            role="combobox" aria-expanded={open && opts.length > 0} aria-controls={listId} aria-autocomplete="list"
            aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined} onKeyDown={onKeyDown}
            onFocus={() => opts.length && setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder="Search by name, ID, email or mobile…" />
          {open && opts.length > 0 && (
            <FloatList id={listId} role="listbox" aria-label={label}
              className="lg-customer-merge__floatlist-i8" maxHeight={220}>
              {opts.map((c, i) => (
                <div key={c.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
                  className={`lg-menu-item ${((i === active)) ? 'lg-customer-merge__div-i9--v1a' : ''}`}
                  onMouseDown={() => choose(c)} onMouseEnter={() => setActive(i)}>{c.customerNumber} · <b>{c.name}</b> · {c.mobile || c.email}</div>
              ))}
            </FloatList>
          )}
          {err && <div className="lg-hint lg-text-danger" role="alert">{err}</div>}
        </>
      )}
    </div>
  );
}

/**
 * The one table shape every merge tab uses: the survivor's records first, then
 * the duplicate's, each row labelled with what the merge will do to it. Written
 * once, because five tabs each showing the same idea a slightly different way is
 * how the wrong column ends up on the tab somebody actually reads.
 */
function MergeTable({ title, cols, keepRows, delRows, empty, error }: {
  title: string; cols: string[];
  keepRows: Array<{ key: string; cells: any[] }>; delRows: Array<{ key: string; cells: any[] }>;
  empty: string;
  /** The load FAILED. Shown instead of `empty`, because "neither customer has
   *  one of these" and "we could not find out" are opposite answers on a screen
   *  that is checked before something irreversible. */
  error?: string | null;
}) {
  const total = keepRows.length + delRows.length;
  return (
    <div>
      <SectionHead title={title} count={total} />
      <table className="lg-w-full lg-collapse lg-fs-md lg-customer-merge__table">
        <thead><tr>{cols.map((h, i) => <th key={h + i} className="lg-text-left lg-text-muted lg-fw-600 lg-customer-merge__head-cell lg-customer-merge__th-i2">{h}</th>)}</tr></thead>
        <tbody>
          {keepRows.map((r) => (
            <tr key={'k' + r.key}>{r.cells.map((c, i) => <td key={i} className="lg-customer-merge__cell">{c}</td>)}<td className="lg-nowrap lg-customer-merge__cell-2">Keep</td></tr>
          ))}
          {delRows.map((r) => (
            <tr key={'d' + r.key}>{r.cells.map((c, i) => <td key={i} className="lg-customer-merge__cell">{c}</td>)}<td className="lg-text-danger lg-nowrap lg-customer-merge__cell">Delete → moves to Keep</td></tr>
          ))}
          {total === 0 && (error
            ? <tr><td colSpan={cols.length} role="alert" className="lg-text-danger lg-customer-merge__cell">This could not be loaded, so it is not a list of what will move. {error}</td></tr>
            : <tr><td colSpan={cols.length} className="lg-text-muted lg-customer-merge__cell">{empty}</td></tr>)}
        </tbody>
      </table>
    </div>
  );
}

// The per-module row shapes. Fields are read defensively (`a || b`) because these
// three lists come from three different modules' list endpoints, each with its
// own naming.
const wasteCells = (b: any) => [
  b.bookingNumber || b.reference || '—',
  b.type || b.typeName || '—',
  b.locationText || b.address || '—',
  fmtDate(b.scheduledDate || b.collectionDate),
  b.status || '—',
];
const srCells = (r: any) => [
  r.referenceNumber || '—', r.type || '—', r.property || r.location || '—',
  r.status || '—', fmtDate(r.receivedDate),
];
const payCells = (p: any) => [
  fmtDate(p.date), p.source || '—', p.reference || '—', p.against || '—', fmtMoney(p.amount),
];

function SectionHead({ title, count }: { title: string; count: number }) {
  return (
    <div className="lg-flex lg-items-center lg-justify-between lg-customer-merge__section-head-card">
      <div className="lg-fw-700 lg-fs-md lg-text-brand lg-uppercase lg-customer-merge__section-head-text">
        {title} <span className="lg-text-white lg-fs-sm lg-ml-2 lg-customer-merge__section-head-text-2">{count}</span>
      </div>
    </div>
  );
}

const humanRole = (role: string) => (role || '').replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());

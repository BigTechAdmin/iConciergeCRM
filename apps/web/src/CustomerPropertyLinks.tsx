import { useEffect, useRef, useState } from 'react';
import { FloatList } from './FloatList';
import { api } from './api';
import { useDialogForm, RequiredMark } from './Dialog';
import './styles/screens/batch2.css';

/**
 * The properties-linked-to-a-customer panel (list + add + edit + remove),
 * WITHOUT any drawer chrome, so it can be used both as a standalone screen and
 * embedded inside Edit Customer. Every link — current OR ended (e.g. an ownership
 * role that came in from an import) — can be edited (residential status / current
 * state) or removed.
 */
export function CustomerPropertyLinks({ customerId, onChanged }: { customerId: string; onChanged?: () => void }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]);
  const [statuses, setStatuses] = useState<Array<{ code: string; label: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<Array<{ id: string; address: string }>>([]);
  const [picked, setPicked] = useState<{ id: string; address: string } | null>(null);
  const [statusCode, setStatusCode] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [editStatus, setEditStatus] = useState('');
  const [editCurrent, setEditCurrent] = useState(true);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const confirmRef = useRef<HTMLDivElement | null>(null);
  // Only one confirmation is ever open, so one ref is enough. Focus lands on it as
  // it appears, so the consequence is read before the buttons are reached.
  useEffect(() => { if (confirmId) confirmRef.current?.focus(); }, [confirmId]);

  async function load() { try { setRows(await api.customerProperties(customerId)); } catch (e: any) { setError(e.message || String(e)); } }
  /* DELIBERATE: the residential-status picklist is optional on a link, so an
     empty list costs the option and defaults nothing. */
  useEffect(() => { load(); api.lookup('RESIDENTIAL_STATUS').then(setStatuses).catch(() => {}); /* eslint-disable-next-line */ }, [customerId]);

  function search(text: string) {
    setQ(text); setPicked(null); clearTimeout(timer.current);
    /* From the FIRST character: a house number is how most officers start an
       address, and a box that showed nothing until the second key read as broken. */
    if (text.trim().length < 1) { setOpts([]); return; }
    // DELIBERATE: a debounced typeahead, as above.
    timer.current = setTimeout(async () => { try { setOpts(await api.findProperties(text)); } catch {} }, 250);
  }
  async function run(fn: () => Promise<any>) {
    setError(null);
    try { await fn(); await load(); onChanged?.(); } catch (e: any) { setError(e.message || String(e)); }
  }
  async function link() {
    if (!picked) { setError('Pick a property first'); return; }
    await run(async () => { await api.addCustomerProperty(customerId, { propertyId: picked.id, residentialStatusCode: statusCode || undefined }); setAdding(false); setPicked(null); setQ(''); setOpts([]); setStatusCode(''); });
  }
  function startEdit(r: any) { setEditId(r.id); setEditStatus(r.residentialStatusCode || ''); setEditCurrent(!!r.isCurrent); setConfirmId(null); }
  async function saveEdit(id: string) {
    await run(async () => { await api.updateCustomerPropertyLink(id, { residentialStatusCode: editStatus, isCurrent: editCurrent }); setEditId(null); });
  }

  const humanRole = (role: string) => (role || '').replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());

  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      {!adding && <button className="lg-btn" onClick={() => setAdding(true)}>＋ Add more properties</button>}

      {adding && (
        <div className="lg-p-4 lg-customer-property-links__card">
          <div className="lg-mb-3 lg-customer-property-links__position-relative">
            <label className="lg-label" htmlFor={form.id('property')}>Find a property<RequiredMark /></label>
            {/* The requirement is declared on the SEARCH BOX and satisfied by
                the PICKED property, which is the honest shape: what is missing is
                a choice, and the box is where the choice is made, so a refused
                press puts the cursor exactly where the answer is typed. */}
            <input {...form.require('property', 'A property', picked)} className="lg-input" value={q} onChange={(e) => search(e.target.value)} placeholder="Type an address…" />
            {opts.length > 0 && !picked && (
              <FloatList className="lg-customer-property-links__floatlist-i5" maxHeight={200}>
                {opts.map((o) => <button type="button" key={o.id} className="lg-menu-item lg-block lg-w-full lg-text-left lg-customer-property-links__btn" onMouseDown={(e) => e.preventDefault()} onClick={() => { setPicked(o); setQ(o.address); setOpts([]); }}>{o.address}</button>)}
              </FloatList>
            )}
            {picked && <div className="lg-hint lg-customer-property-links__color-green-750">✓ {picked.address}</div>}
          </div>
          <div className="lg-mb-3">
            <label className="lg-label">Residential status</label>
            <select className="lg-input" value={statusCode} onChange={(e) => setStatusCode(e.target.value)}>
              <option value="">— select —</option>
              {statuses.map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}
            </select>
          </div>
          {form.banner}
          <div className="lg-flex lg-justify-end lg-gap-2 lg-items-center">
            {form.whyDisabled}
            <button className="lg-btn--ghost" onClick={() => { setAdding(false); setPicked(null); setQ(''); }}>Cancel</button>
            <button {...form.saveButton(link)} className="lg-btn">Link property</button>
          </div>
        </div>
      )}

      <div className="lg-group-head">Linked properties</div>
      <table className="lg-w-full lg-collapse lg-fs-md">
        <thead><tr>{['Address', 'Residential status', 'Current', ''].map((h) => <th key={h} className="lg-text-left lg-text-muted lg-customer-property-links__head">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={`${(r.isCurrent || editId === r.id) ? 'lg-customer-property-links__tr-i1--v1a' : 'lg-customer-property-links__tr-i1--v1b'}`}>
              <td className="lg-customer-property-links__cell">{r.address}</td>
              {editId === r.id ? (
                <>
                  <td className="lg-customer-property-links__cell">
                    <select className="lg-input lg-mb-0" value={editStatus} onChange={(e) => setEditStatus(e.target.value)}>
                      <option value="">— none —</option>
                      {statuses.map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}
                    </select>
                  </td>
                  <td className="lg-customer-property-links__cell"><label className="lg-flex lg-gap-2 lg-items-center lg-fs-sm"><input type="checkbox" checked={editCurrent} onChange={(e) => setEditCurrent(e.target.checked)} /> current</label></td>
                  <td className="lg-nowrap lg-customer-property-links__cell">
                    <button className="lg-btn--sm lg-mr-2" onClick={() => setEditId(null)}>Cancel</button>
                    <button className="lg-btn--sm lg-text-white lg-customer-property-links__btn-2" onClick={() => saveEdit(r.id)}>Save</button>
                  </td>
                </>
              ) : (
                <>
                  <td className={`lg-customer-property-links__cell ${(r.residentialStatus) ? 'lg-customer-property-links__td-i2--v1a' : 'lg-customer-property-links__td-i2--v1b'}`}>{r.residentialStatus || humanRole(r.role)}</td>
                  <td className="lg-customer-property-links__cell">{r.isCurrent ? '✓' : `— ended${r.endDate ? ' ' + String(r.endDate).slice(0, 10) : ''}`}</td>
                  <td className="lg-nowrap lg-customer-property-links__cell">
                    {confirmId === r.id ? (
                      // "Remove?" alone, in red, said nothing about which of the two
                      // acts this is. This button deletes the link record outright,
                      // so the consequence and the reversible alternative are both
                      // spelled out in words, and focus moves here as it opens.
                      <div ref={confirmRef} tabIndex={-1} role="group" aria-label={`Confirm removing the link to ${r.address}`}
                           className="lg-p-2 lg-customer-property-links__card-2 lg-customer-property-links__div-i3">
                        <div className="lg-fs-sm lg-mb-2">
                          Delete this link to {r.address}? The link and its dates go permanently. To end it instead and keep the history, use Edit and untick “current”.
                        </div>
                        <button className="lg-btn--sm lg-mr-2" onClick={() => setConfirmId(null)}>Cancel</button>
                        <button className="lg-btn--sm lg-text-white lg-customer-property-links__btn-3" onClick={() => run(() => api.removeCustomerPropertyLink(r.id))}>Delete link</button>
                      </div>
                    ) : (
                      <>
                        <button className="lg-btn--sm lg-mr-2" onClick={() => startEdit(r)}>Edit</button>
                        <button className="lg-btn--sm" onClick={() => setConfirmId(r.id)}>Remove</button>
                      </>
                    )}
                  </td>
                </>
              )}
            </tr>
          ))}
          {rows.length === 0 && <tr><td className="lg-text-muted lg-customer-property-links__cell" colSpan={4}>No properties linked yet.</td></tr>}
        </tbody>
      </table>
      <div className="lg-hint lg-mt-2" >“Edit” sets the residential status, or ends the link and keeps it on the record by unticking “current”. “Remove” deletes the link record itself, for one keyed against the wrong customer.</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Draft mode — used on the CREATE screen, before the customer exists. It can't
// write links yet (there's no customer id), so it collects the chosen
// properties in memory and hands them back via onChange. CustomerForm writes
// them the moment the customer is created, and seeds the postal address from
// the first one.
export type PendingLink = { propertyId: string; address: string; residentialStatusCode?: string; residentialStatusLabel?: string };

export function PendingPropertyLinks({ links, onChange }: { links: PendingLink[]; onChange: (l: PendingLink[]) => void }) {
  const form = useDialogForm();
  const [statuses, setStatuses] = useState<Array<{ code: string; label: string }>>([]);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<Array<{ id: string; address: string }>>([]);
  const [picked, setPicked] = useState<{ id: string; address: string } | null>(null);
  const [statusCode, setStatusCode] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>();

  /* DELIBERATE, both: optional picklist, debounced typeahead. As above. */
  useEffect(() => { api.lookup('RESIDENTIAL_STATUS').then(setStatuses).catch(() => {}); }, []);

  function search(text: string) {
    setQ(text); setPicked(null); clearTimeout(timer.current);
    /* From the FIRST character: a house number is how most officers start an
       address, and a box that showed nothing until the second key read as broken. */
    if (text.trim().length < 1) { setOpts([]); return; }
    timer.current = setTimeout(async () => { try { setOpts(await api.findProperties(text)); } catch {} }, 250);
  }
  function add() {
    if (!picked) return;
    if (!links.some((l) => l.propertyId === picked.id)) {
      const label = statuses.find((s) => s.code === statusCode)?.label;
      onChange([...links, { propertyId: picked.id, address: picked.address, residentialStatusCode: statusCode || undefined, residentialStatusLabel: label }]);
    }
    setAdding(false); setPicked(null); setQ(''); setOpts([]); setStatusCode('');
  }
  const remove = (id: string) => onChange(links.filter((l) => l.propertyId !== id));

  return (
    <div>
      {!adding && <button className="lg-btn" onClick={() => setAdding(true)}>＋ Add a property</button>}

      {adding && (
        <div className="lg-p-4 lg-customer-property-links__card">
          <div className="lg-mb-3 lg-customer-property-links__position-relative">
            <label className="lg-label" htmlFor={form.id('property')}>Find a property<RequiredMark /></label>
            {/* The requirement is declared on the SEARCH BOX and satisfied by
                the PICKED property, which is the honest shape: what is missing is
                a choice, and the box is where the choice is made, so a refused
                press puts the cursor exactly where the answer is typed. */}
            <input {...form.require('property', 'A property', picked)} autoFocus className="lg-input" value={q} onChange={(e) => search(e.target.value)} placeholder="Type an address…" />
            {opts.length > 0 && !picked && (
              <FloatList className="lg-customer-property-links__floatlist-i5" maxHeight={200}>
                {opts.map((o) => <button type="button" key={o.id} className="lg-menu-item lg-block lg-w-full lg-text-left lg-customer-property-links__btn" onMouseDown={(e) => e.preventDefault()} onClick={() => { setPicked(o); setQ(o.address); setOpts([]); }}>{o.address}</button>)}
              </FloatList>
            )}
            {picked && <div className="lg-hint lg-customer-property-links__color-green-750">✓ {picked.address}</div>}
          </div>
          <div className="lg-mb-3">
            <label className="lg-label">Residential status</label>
            <select className="lg-input" value={statusCode} onChange={(e) => setStatusCode(e.target.value)}>
              <option value="">— select —</option>
              {statuses.map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}
            </select>
          </div>
          {form.banner}
          <div className="lg-flex lg-justify-end lg-gap-2 lg-items-center">
            {form.whyDisabled}
            <button className="lg-btn--ghost" onClick={() => { setAdding(false); setPicked(null); setQ(''); }}>Cancel</button>
            <button {...form.saveButton(add)} className="lg-btn">Add property</button>
          </div>
        </div>
      )}

      <div className="lg-group-head">Linked properties</div>
      <table className="lg-w-full lg-collapse lg-fs-md">
        <thead><tr>{['Address', 'Residential status', ''].map((h) => <th key={h} className="lg-text-left lg-text-muted lg-customer-property-links__head">{h}</th>)}</tr></thead>
        <tbody>
          {links.map((l) => (
            <tr key={l.propertyId}>
              <td className="lg-customer-property-links__cell">{l.address}</td>
              <td className={`lg-customer-property-links__cell ${(l.residentialStatusLabel) ? 'lg-customer-property-links__td-i4--v1a' : 'lg-customer-property-links__td-i4--v1b'}`}>{l.residentialStatusLabel || '—'}</td>
              <td className="lg-nowrap lg-text-right lg-customer-property-links__cell"><button className="lg-btn--sm" onClick={() => remove(l.propertyId)}>Remove</button></td>
            </tr>
          ))}
          {links.length === 0 && <tr><td className="lg-text-muted lg-customer-property-links__cell" colSpan={3}>No properties linked yet.</td></tr>}
        </tbody>
      </table>
      <div className="lg-hint lg-mt-2" >These link to the customer as soon as you press Create. The postal address defaults from the first one.</div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { ratingReviews, resolveRatingReview, addressAlignment, acceptAddress, checkAddresses, loadRegistryAddresses, narMatches, narLink, ratingReviewSettings, saveRatingReviewSettings, trustHoldings, addTrustHolding, closeTrustHolding, syncTrust, trustApi } from './api';
import { TrustModulePanel } from './TrustModule';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { fmtDate, fmtMoney } from './ui';
import { Panel, NoPerm } from './RatesFunctions';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* =============================================================================
 * RATING REVIEWS (WP14.07) and ADDRESSES AGAINST THE LAND REGISTRY (WP14.04)
 * ========================================================================== */

const SOURCE: Record<string, string> = { planning: 'Development consent', building: 'Building certificate', subdivision: 'Subdivision', pool: 'Pool', manual: 'Asked by an officer' };

export function RatingReviews({ canEdit, canConfig = false }: { canEdit: boolean; canConfig?: boolean }) {
  const [status, setStatus] = useState('open');
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [working, setWorking] = useState<any | null>(null);
  const [outcome, setOutcome] = useState('');
  const load = () => ratingReviews(status).then((r) => { setErr(null); setRows(r); }).catch((e) => { setErr(e?.message || String(e)); setRows([]); });
  useEffect(() => { load(); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

  async function finish(kind: 'changed' | 'no_change') {
    if (outcome.trim().length < 3) { setErr('Record what was decided, so the property file shows it.'); return; }
    try { await resolveRatingReview(working.id, kind, outcome.trim()); setWorking(null); setOutcome(''); await load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Panel title="Rating Reviews" blurb="Properties the rating team should look at because something has changed: an approved development, a subdivision or occupation certificate, a pool filled in or removed. Each is raised automatically when the decision is recorded, and an officer can raise one from a property's Summary tab. The threshold for the estimated cost of work is in the rates settings.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!canEdit && <NoPerm action="recording the outcome of a review" perm="rates.edit" />}
      <ReviewSettings canConfig={canConfig} />
      <div className="lg-flex lg-gap-2 lg-mb-3">
        <label htmlFor="rr-status" className="lg-label">Show</label>
        <select id="rr-status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="open">Waiting for a decision</option>
          <option value="changed">Valuation or category changed</option>
          <option value="no_change">No change needed</option>
          <option value="all">All</option>
        </select>
      </div>
      <table className="lg-table">
        <thead><tr>
          <th className="lg-th--last">Raised</th><th className="lg-th--last">Property</th><th className="lg-th--last">Assessment</th>
          <th className="lg-th--last">Why</th><th className="lg-th--last">From</th><th className="lg-th--last">Outcome</th><th className="lg-th--last" />
        </tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={7} className="lg-td lg-empty">There are no reviews in this list.</td></tr>}
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="lg-td">{fmtDate(r.raisedAt)}</td>
              <td className="lg-td">{r.address || r.propertyRef || 'Property no longer on the register'}</td>
              <td className="lg-td">{r.assessment ? `${r.assessment}${r.category ? `, ${r.category}` : ''}${r.rateableValue != null ? `, ${fmtMoney(r.rateableValue)}` : ''}` : <span className="lg-text-muted">No active assessment</span>}</td>
              <td className="lg-td">{r.reason}</td>
              <td className="lg-td">{SOURCE[r.source] || r.source}{r.ref ? ` ${r.ref}` : ''}</td>
              <td className="lg-td">{r.status === 'open' ? '' : `${r.status === 'changed' ? 'Changed' : 'No change'}: ${r.outcome}`}</td>
              <td className="lg-td">{r.status === 'open' && canEdit && <button type="button" className="lg-btn--ghost" onClick={() => { setWorking(r); setOutcome(''); }}>Decide</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {working && (
        <div role="dialog" aria-label="Record the outcome of this review" className="lg-mt-4 lg-p-4 lg-property-hub-screens__rating-reviews-card">
          <div className="lg-fw-700 lg-mb-2">{working.address || working.propertyRef}</div>
          <div className="lg-mb-2">{working.reason}</div>
          <label htmlFor="rr-outcome" className="lg-label">What was decided</label>
          <textarea id="rr-outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)} rows={3} className="lg-filter-input lg-w-full" />
          <div className="lg-flex lg-gap-2 lg-mt-2">
            <button type="button" className="lg-btn" onClick={() => finish('changed')}>Valuation or category changed</button>
            <button type="button" className="lg-btn--ghost" onClick={() => finish('no_change')}>No change needed</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setWorking(null)}>Cancel</button>
          </div>
        </div>
      )}
    </Panel>
  );
}

function ReviewSettings({ canConfig }: { canConfig: boolean }) {
  const [v, setV] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { ratingReviewSettings().then(setV).catch((e) => setMsg(e?.message || String(e))); }, []);
  if (!v) return msg ? <div className="lg-err" role="alert">{msg}</div> : null;
  async function save() {
    try { setV(await saveRatingReviewSettings({ costThreshold: Number(v.costThreshold), onPlanning: !!v.onPlanning, onPools: !!v.onPools })); setMsg('Saved.'); }
    catch (e: any) { setMsg(e?.message || String(e)); }
  }
  return (
    <details className="lg-mb-3">
      <summary>When a review is raised</summary>
      <div className="lg-flex lg-gap-4 lg-items-center lg-wrap lg-mt-2">
        <label className="lg-fs-md"><input type="checkbox" checked={!!v.onPlanning} disabled={!canConfig} onChange={(e) => setV({ ...v, onPlanning: e.target.checked })} /> Planning and building decisions</label>
        <label className="lg-fs-md"><input type="checkbox" checked={!!v.onPools} disabled={!canConfig} onChange={(e) => setV({ ...v, onPools: e.target.checked })} /> Pools filled in, removed or demolished</label>
        <label htmlFor="rr-threshold" className="lg-fs-md">Work estimated at or above</label>
        <input id="rr-threshold" type="number" className="lg-filter-input lg-property-hub-screens__width-120px" value={v.costThreshold} disabled={!canConfig} onChange={(e) => setV({ ...v, costThreshold: e.target.value })} />
        {canConfig && <button type="button" className="lg-btn--ghost" onClick={save}>Save</button>}
      </div>
      {!canConfig && <div className="lg-fs-md lg-text-muted">Changing these needs the rates.config permission.</div>}
      {msg && <div role="status" className="lg-fs-md">{msg}</div>}
    </details>
  );
}

/** "parcel,address" lines, one per parcel, with or without a heading row. */
function parseRegistry(text: string) {
  const rows: Array<{ parcel: string; address: string }> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    const i = line.search(/[,\t]/); if (i < 0) continue;
    const parcel = line.slice(0, i).trim().replace(/^"|"$/g, '');
    const address = line.slice(i + 1).trim().replace(/^"|"$/g, '');
    if (/^(parcel|lot|lpi)/i.test(parcel) && /address/i.test(address)) continue;
    rows.push({ parcel, address });
  }
  return rows;
}

export function AddressAlignmentPanel({ canEdit }: { canEdit: boolean }) {
  const [state, setState] = useState('mismatch');
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [paste, setPaste] = useState('');
  const [reasonFor, setReasonFor] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const load = () => addressAlignment(state).then((d) => { setErr(null); setData(d); }).catch((e) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  async function loadPasted() {
    const rows = parseRegistry(paste);
    if (!rows.length) { setErr('Paste one parcel and its registry address per line, separated by a comma or a tab.'); return; }
    try {
      const r = await loadRegistryAddresses(rows, 'Pasted by an officer');
      setNote(`${r.loaded} parcels updated. ${r.unmatchedCount ? `${r.unmatchedCount} lines named no current parcel. ` : ''}${r.counts.mismatch} properties now differ from the land registry.`);
      setPaste(''); await load();
    } catch (e: any) { setErr(e?.message || String(e)); }
  }
  async function recheck() {
    try { const r = await checkAddresses(); setNote(`${r.checked} properties compared: ${r.counts.matched} match, ${r.counts.mismatch} differ, ${r.counts.accepted} accepted, ${r.counts.no_registry_address} have no registry address yet.`); await load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  async function accept(id: string) {
    if (reason.trim().length < 5) { setErr('Say why the difference is right, so the next officer does not fix it back.'); return; }
    try { await acceptAddress(id, reason.trim()); setReasonFor(null); setReason(''); await load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  const c = data?.counts || {};
  return (
    <div className="lg-p-4 lg-property-hub-screens__address-alignment-panel-card">
      <Panel title="Addresses and the Land Registry" blurb="Each property's street address beside the address the land registry holds for its parcels. A difference is either a mistake to fix on the property, or right for a reason (a corner lot named by its other street), which an officer accepts with that reason. Accepted differences are asked about again if either address changes.">
        {err && <div className="lg-err" role="alert">{err}</div>}
        {note && <div role="status" className="lg-mb-3">{note}</div>}
        <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-3">
          <label htmlFor="aa-state" className="lg-label">Show</label>
          <select id="aa-state" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="mismatch">Different ({c.mismatch || 0})</option>
            <option value="accepted">Accepted ({c.accepted || 0})</option>
            <option value="matched">Matching ({c.matched || 0})</option>
            <option value="no_street_address">No street address ({c.no_street_address || 0})</option>
          </select>
          {canEdit && <button type="button" className="lg-btn--ghost" onClick={recheck}>Compare again</button>}
        </div>
        {canEdit && (
          <details className="lg-mb-3">
            <summary>Load registry addresses from a land registry extract</summary>
            <label htmlFor="aa-paste" className="lg-label lg-mt-2" >One line per parcel: the lot or parcel number, a comma or tab, then the registry address</label>
            <textarea id="aa-paste" rows={5} value={paste} onChange={(e) => setPaste(e.target.value)} className="lg-filter-input lg-w-full lg-property-hub-screens__font-family-monospace" placeholder="1//DP12345, 9 POPLAR AVENUE DEMOTOWN NSW 2000" />
            <button type="button" className="lg-btn lg-mt-2" onClick={loadPasted}>Load and compare</button>
          </details>
        )}
        <table className="lg-table">
          <thead><tr>
            <th className="lg-th--last">Property</th><th className="lg-th--last">Street address</th><th className="lg-th--last">Land registry</th>
            <th className="lg-th--last">{state === 'accepted' ? 'Why it is right' : 'What differs'}</th><th className="lg-th--last" />
          </tr></thead>
          <tbody>
            {(!data || data.rows.length === 0) && <tr><td colSpan={5} className="lg-td lg-empty">There are no properties in this list.</td></tr>}
            {data?.rows.map((r: any) => (
              <tr key={r.propertyId}>
                <td className="lg-td">{r.ref}</td>
                <td className="lg-td">{r.streetAddress}</td>
                <td className="lg-td">{r.registryAddress}</td>
                <td className="lg-td">{state === 'accepted' ? r.acceptedReason : (r.differences || []).join('; ')}</td>
                <td className="lg-td">
                  {state === 'mismatch' && canEdit && (reasonFor === r.propertyId
                    ? <span className="lg-inline-flex lg-gap-2">
                        <input aria-label="Why the difference is right" value={reason} onChange={(e) => setReason(e.target.value)} className="lg-filter-input" />
                        <button type="button" className="lg-btn" onClick={() => accept(r.propertyId)}>Accept</button>
                      </span>
                    : <button type="button" className="lg-btn--ghost" onClick={() => { setReasonFor(r.propertyId); setReason(''); }}>Accept as right</button>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}

/* =============================================================================
 * ON THE NAME AND ADDRESS REGISTER (WP14.01, WP14.05)
 *
 * Which person or organisation on the register this creditor or employee is.
 * Offered matches are on ABN, email and name only; the bank details and tax
 * file number never leave the server for this.
 * ========================================================================== */
export function RegisterLink({ kind, id, canEdit }: { kind: 'creditor' | 'employee'; id: string; canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const load = () => narMatches(kind, id).then((x) => { setErr(null); setD(x); }).catch((e) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, [kind, id]); // eslint-disable-line react-hooks/exhaustive-deps
  async function link(customerId: string | null) {
    try { await narLink(kind, id, customerId); setOpen(false); await load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  if (err && !d) return <div className="lg-fs-md lg-text-muted lg-property-hub-screens__margin-sp-2-0">The name and address register could not be read: {err}</div>;
  if (!d) return null;
  return (
    <div className="lg-fs-md lg-property-hub-screens__register-link-card">
      <b>On the name and address register: </b>
      {d.linked ? <>{d.linked.name} <span className="lg-text-muted">{d.linked.ref}{d.linked.email ? `, ${d.linked.email}` : ''}</span></> : <span className="lg-text-muted">not linked yet.</span>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {canEdit && (
        <div className="lg-mt-2">
          {!open
            ? <button type="button" className="lg-btn--ghost lg-fs-md lg-property-hub-screens__padding-sp-1-sp-3" onClick={() => setOpen(true)}>{d.linked ? 'Change the link' : 'Link to the register'}</button>
            : (
              <div>
                {d.candidates.length === 0 && <div className="lg-text-muted">Nobody on the register has this ABN, email or name. Add them in Customers first, then link.</div>}
                {d.candidates.map((c: any) => (
                  <div key={c.id} className="lg-flex lg-gap-2 lg-items-center lg-property-hub-screens__padding-sp-1-0">
                    <button type="button" className="lg-btn lg-fs-md lg-property-hub-screens__padding-sp-1-sp-3" onClick={() => link(c.id)}>Link</button>
                    <span>{c.name} <span className="lg-text-muted">{c.ref}{c.postal ? `, ${c.postal}` : ''}. Same {c.matchedOn.join(' and ')}.</span></span>
                  </div>
                ))}
                <div className="lg-flex lg-gap-2 lg-mt-2">
                  {d.linked && <button type="button" className="lg-btn--ghost" onClick={() => link(null)}>Remove the link</button>}
                  <button type="button" className="lg-btn--ghost" onClick={() => setOpen(false)}>Cancel</button>
                </div>
              </div>
            )}
        </div>
      )}
    </div>
  );
}

/* =============================================================================
 * THE TRUST REGISTER (WP14.01, WP14.05): money held for somebody else.
 * ========================================================================== */
const TRUST_KINDS: Array<[string, string]> = [['bond', 'Bond'], ['deposit', 'Deposit'], ['retention', 'Retention'], ['security', 'Security'], ['unclaimed', 'Unclaimed money'], ['other', 'Other']];
export function TrustRegister({ canEdit }: { canEdit: boolean }) {
  const [status, setStatus] = useState('held');
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState<any | null>(null);
  const [who, setWho] = useState<CustomerPick | null>(null);
  const [closing, setClosing] = useState<any | null>(null);
  const [cats, setCats] = useState<any[]>([]);
  const [refundFor, setRefundFor] = useState<any | null>(null);
  const [interestFor, setInterestFor] = useState<any | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => { trustApi.categories().then(setCats).catch(() => undefined); }, []);
  const load = () => trustHoldings(status).then((x) => { setErr(null); setD(x); }).catch((e) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

  async function add() {
    try { await addTrustHolding({ ...adding, customerId: who?.customerId || null, holderName: who?.customerId ? null : (who?.customerName || who?.label || adding.holderName) }); setAdding(null); setWho(null); await load(); setReloadKey((k) => k + 1); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  async function close() {
    try { await closeTrustHolding(closing.id, { status: closing.to, amount: closing.amountBack, note: closing.note }); setClosing(null); await load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Panel title="Trust Register" blurb="Money the council holds for somebody else: bonds, deposits, retentions, securities and unclaimed money. Each holding names whose money it is on the name and address register. Bonds taken through Fees and lease bonds marked held appear here by themselves, and close by themselves when they are refunded or no longer held.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!canEdit && <NoPerm action="recording or closing a holding" perm="receivables.edit" />}
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-3 lg-wrap">
        <label htmlFor="tr-status" className="lg-label">Show</label>
        <select id="tr-status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="held">Held now</option><option value="released">Released</option><option value="forfeited">Forfeited</option><option value="transferred">Transferred</option><option value="all">All</option>
        </select>
        {d && <span className="lg-fs-md">{d.heldCount} holdings, {fmtMoney(d.heldTotal)} held in trust.</span>}
        {canEdit && <button type="button" className="lg-btn" onClick={() => setAdding({ kind: 'bond', amount: '', description: '', typeId: '', receivedDate: new Date().toISOString().slice(0, 10), receiptReference: '', receiptNow: false })}>+ Record a holding</button>}
        {canEdit && <button type="button" className="lg-btn--ghost" onClick={async () => { try { const r = await syncTrust(); setErr(null); await load(); if (r.added) setErr(`${r.added} bonds brought onto the register.`); } catch (e: any) { setErr(e?.message || String(e)); } }}>Bring in bonds from Fees and Leases</button>}
      </div>
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Reference</th><th className="lg-th--last">Whose</th><th className="lg-th--last">For</th><th className="lg-th--last">Category</th><th className="lg-th--last">Amount</th><th className="lg-th--last">Balance</th><th className="lg-th--last">Received</th><th className="lg-th--last">Status</th><th className="lg-th--last" /></tr></thead>
        <tbody>
          {(!d || d.rows.length === 0) && <tr><td colSpan={9} className="lg-td lg-empty">There are no holdings in this list.</td></tr>}
          {d?.rows.map((t: any) => (
            <tr key={t.id}>
              <td className="lg-td">{t.reference}</td>
              <td className="lg-td">{t.holder}{t.customerRef ? <span className="lg-text-muted"> {t.customerRef}</span> : ''}</td>
              <td className="lg-td">{t.description}{t.address ? <div className="lg-fs-sm lg-text-muted">{t.address}</div> : null}</td>
              <td className="lg-td">{t.category ? `${t.category}, ${t.type}` : ''}{t.isHistorical ? <div className="lg-fs-sm lg-text-muted">Historical</div> : null}</td>
              <td className="lg-td">{fmtMoney(t.amount)}</td>
              <td className="lg-td">{t.status === 'held' ? fmtMoney(t.balance) : ''}</td>
              <td className="lg-td">{fmtDate(t.receivedDate)}</td>
              <td className="lg-td">{t.status === 'held' ? 'Held' : `${t.status[0].toUpperCase()}${t.status.slice(1)} ${fmtDate(t.closedDate)}, ${fmtMoney(t.closedAmount)}: ${t.closedNote}`}</td>
              <td className="lg-td lg-nowrap" >{t.status === 'held' && canEdit && <>
                <button type="button" className="lg-btn--ghost" aria-label={`Refund ${t.reference}`} onClick={async () => { try { const x = await trustApi.refundDefaults(t.id); setRefundFor({ ...x, amount: String(x.refundable), creditorId: x.creditors[0]?.id || '', reason: '' }); } catch (e: any) { setErr(e?.message || String(e)); } }}>Refund</button>{' '}
                <button type="button" className="lg-btn--ghost" aria-label={`Post interest on ${t.reference}`} onClick={() => setInterestFor({ id: t.id, reference: t.reference, amount: '', ratePercent: '' })}>Interest</button>{' '}
                <button type="button" className="lg-btn--ghost" aria-label={`Close ${t.reference}`} onClick={() => setClosing({ ...t, to: 'released', amountBack: t.balance ?? t.amount, note: '' })}>Close</button></>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {adding && (
        <div role="dialog" aria-label="Record a holding" className="lg-p-3 lg-mt-3 lg-property-hub-screens__rating-reviews-card">
          <label className="lg-label">Whose money it is</label>
          <CustomerTypeahead value={who} onChange={setWho} placeholder="Search the name and address register" />
          <div className="lg-flex lg-gap-3 lg-wrap lg-mt-2">
            <div><label className="lg-label" htmlFor="tr-kind">Kind</label><select id="tr-kind" value={adding.kind} onChange={(e) => setAdding({ ...adding, kind: e.target.value })}>{TRUST_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
            <div><label className="lg-label" htmlFor="tr-amt">Amount</label><input id="tr-amt" type="number" className="lg-filter-input lg-property-hub-screens__width-120px" value={adding.amount} onChange={(e) => setAdding({ ...adding, amount: e.target.value })} /></div>
            <div className="lg-flex-1 lg-property-hub-screens__div-i1"><label className="lg-label" htmlFor="tr-desc">Held for</label><input id="tr-desc" className="lg-filter-input" value={adding.description} onChange={(e) => setAdding({ ...adding, description: e.target.value })} placeholder="Footpath damage bond, 12 Main St works" /></div>
          </div>
          <div className="lg-flex lg-gap-3 lg-wrap lg-mt-2 lg-items-end">
            <div><label className="lg-label" htmlFor="tr-type">Trust category and type</label><select id="tr-type" value={adding.typeId} onChange={(e) => setAdding({ ...adding, typeId: e.target.value })}><option value="">Choose…</option>{cats.filter((c) => !c.archived).map((c) => <optgroup key={c.id} label={c.name}>{c.types.filter((ty: any) => !ty.archived).map((ty: any) => <option key={ty.id} value={ty.id}>{ty.name}</option>)}</optgroup>)}</select></div>
            <div><label className="lg-label" htmlFor="tr-date">Received</label><DateInput id="tr-date" type="date" className="lg-filter-input" wrapClassName="lg-date-input--fill lg-property-hub-screens__dateinput-wrap-i2" value={adding.receivedDate} onChange={(e) => setAdding({ ...adding, receivedDate: e.target.value })} /></div>
            <div><label className="lg-label" htmlFor="tr-rcpt">Receipt it came in on</label><input id="tr-rcpt" className="lg-filter-input lg-property-hub-screens__width-160px" value={adding.receiptReference} disabled={adding.receiptNow} onChange={(e) => setAdding({ ...adding, receiptReference: e.target.value })} /></div>
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={adding.receiptNow} onChange={(e) => setAdding({ ...adding, receiptNow: e.target.checked, receiptReference: '' })} />Receipt it here (bank to the trust account)</label>
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-3"><button type="button" className="lg-btn" onClick={add}>Record</button><button type="button" className="lg-btn--ghost" onClick={() => setAdding(null)}>Cancel</button></div>
        </div>
      )}
      {closing && (
        <div role="dialog" aria-label="Close a holding" className="lg-p-3 lg-mt-3 lg-property-hub-screens__rating-reviews-card">
          <div className="lg-fw-700">{closing.reference}: {closing.description}, {fmtMoney(closing.amount)}</div>
          <div className="lg-flex lg-gap-3 lg-wrap lg-mt-2">
            <div><label className="lg-label" htmlFor="tr-to">What happened</label><select id="tr-to" value={closing.to} onChange={(e) => setClosing({ ...closing, to: e.target.value })}><option value="released">Released back</option><option value="forfeited">Forfeited to the council</option><option value="transferred">Transferred</option></select></div>
            <div><label className="lg-label" htmlFor="tr-back">Amount</label><input id="tr-back" type="number" className="lg-filter-input lg-property-hub-screens__width-120px" value={closing.amountBack} onChange={(e) => setClosing({ ...closing, amountBack: e.target.value })} /></div>
            <div className="lg-flex-1 lg-property-hub-screens__div-i1"><label className="lg-label" htmlFor="tr-note">Why</label><input id="tr-note" className="lg-filter-input" value={closing.note} onChange={(e) => setClosing({ ...closing, note: e.target.value })} /></div>
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-3"><button type="button" className="lg-btn" onClick={close}>Close the holding</button><button type="button" className="lg-btn--ghost" onClick={() => setClosing(null)}>Cancel</button></div>
        </div>
      )}
      {refundFor && (
        <div role="dialog" aria-label="Refund a holding" className="lg-p-3 lg-mt-3 lg-property-hub-screens__rating-reviews-card">
          <div className="lg-fw-700">{refundFor.reference}: {refundFor.holder}{refundFor.address ? `, ${refundFor.address}` : ''}. {fmtMoney(refundFor.refundable)} can be refunded.</div>
          <div className="lg-fs-md lg-text-muted lg-property-hub-screens__margin-sp-1-0-sp-2">A refund is paid to a creditor in accounts payable, never to a payee typed in. Somebody confirms the creditor's bank details and somebody else approves it.</div>
          {refundFor.creditors.length === 0 && <div className="lg-fs-md">This person is not yet a creditor. Add them in Accounts Payable with their bank account, linked to their customer record, then refund.</div>}
          <div className="lg-flex lg-gap-3 lg-wrap">
            <div><label className="lg-label" htmlFor="tr-cred">Creditor</label><select id="tr-cred" value={refundFor.creditorId} onChange={(e) => setRefundFor({ ...refundFor, creditorId: e.target.value })}><option value="">Choose…</option>{refundFor.creditors.map((c: any) => <option key={c.id} value={c.id}>{c.creditorNumber} {c.name}{c.hasBank ? '' : ' (no bank account)'}</option>)}</select></div>
            <div><label className="lg-label" htmlFor="tr-ramt">Amount</label><input id="tr-ramt" type="number" className="lg-filter-input lg-property-hub-screens__width-120px" value={refundFor.amount} onChange={(e) => setRefundFor({ ...refundFor, amount: e.target.value })} /></div>
            <div className="lg-flex-1 lg-property-hub-screens__div-i1"><label className="lg-label" htmlFor="tr-rwhy">Reason</label><input id="tr-rwhy" className="lg-filter-input" value={refundFor.reason} onChange={(e) => setRefundFor({ ...refundFor, reason: e.target.value })} /></div>
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-3"><button type="button" className="lg-btn" onClick={async () => { try { await trustApi.requestRefund(refundFor.holdingId, { creditorId: refundFor.creditorId, amount: Number(refundFor.amount), reason: refundFor.reason }); setRefundFor(null); setReloadKey((k) => k + 1); } catch (e: any) { setErr(e?.message || String(e)); } }}>Raise the refund</button><button type="button" className="lg-btn--ghost" onClick={() => setRefundFor(null)}>Cancel</button></div>
        </div>
      )}
      {interestFor && (
        <div role="dialog" aria-label="Post interest" className="lg-p-3 lg-mt-3 lg-property-hub-screens__rating-reviews-card">
          <div className="lg-fw-700">Interest on {interestFor.reference}</div>
          <div className="lg-flex lg-gap-3 lg-wrap lg-mt-2">
            <div><label className="lg-label" htmlFor="tr-iamt">Interest</label><input id="tr-iamt" type="number" className="lg-filter-input lg-property-hub-screens__width-120px" value={interestFor.amount} onChange={(e) => setInterestFor({ ...interestFor, amount: e.target.value })} /></div>
            <div><label className="lg-label" htmlFor="tr-irate">Rate (%)</label><input id="tr-irate" type="number" className="lg-filter-input lg-property-hub-screens__width-100px" value={interestFor.ratePercent} onChange={(e) => setInterestFor({ ...interestFor, ratePercent: e.target.value })} /></div>
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-3"><button type="button" className="lg-btn" onClick={async () => { try { await trustApi.postInterest(interestFor.id, { amount: Number(interestFor.amount), ratePercent: interestFor.ratePercent === '' ? null : Number(interestFor.ratePercent) }); setInterestFor(null); await load(); } catch (e: any) { setErr(e?.message || String(e)); } }}>Post interest</button><button type="button" className="lg-btn--ghost" onClick={() => setInterestFor(null)}>Cancel</button></div>
        </div>
      )}
      <TrustModulePanel key={reloadKey} canEdit={canEdit} onChanged={load} />
    </Panel>
  );
}

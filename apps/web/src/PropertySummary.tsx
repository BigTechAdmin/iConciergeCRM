import { useEffect, useState } from 'react';
import { propertySummary, openModule, raiseRatingReview } from './api';
import { fmtDate, fmtMoney } from './ui';
import './styles/screens/batch6.css';

/* =============================================================================
 * EVERYTHING THE COUNCIL HOLDS ABOUT ONE PROPERTY (WP14.02)
 *
 * One card per module that has something here: how many, how many are current,
 * the money where there is money, the most recent rows, and a way into the
 * module that holds them. The server leaves out each section this officer cannot
 * open, and names them, so "no animals" is never shown to somebody who simply
 * cannot see Animals.
 * ========================================================================== */

const MONEY_KEYS = new Set(['balance', 'amount', 'total', 'bond', 'paid', 'rateableValue']);
const DATE_KEYS = new Set(['from', 'to', 'lodged', 'determined', 'due', 'nextDue', 'statementDue', 'connected', 'date', 'offenceAt']);
const HIDE = new Set(['id', 'customerId', 'current', 'primary', 'bondHeld']);
const LABEL: Record<string, string> = {
  ref: 'Reference', name: 'Name', role: 'Role', share: 'Share', from: 'From', to: 'To', category: 'Category',
  rateableValue: 'Rateable value', balance: 'Balance', status: 'Status', type: 'Type', description: 'Description',
  lodged: 'Lodged', determination: 'Determination', determined: 'Determined', holder: 'Holder', species: 'Species',
  breed: 'Breed', offenceAt: 'Offence', amount: 'Amount', due: 'Due', stage: 'Stage', compliance: 'Compliance',
  act: 'Act', provision: 'Provision', requires: 'Requires', kind: 'Kind', nextDue: 'Next due', stateRef: 'State register',
  class: 'Class', statementDue: 'Statement due', title: 'Title', lessee: 'Lessee', bond: 'Bond', connected: 'Connected',
  debtor: 'Debtor', date: 'Date', total: 'Total', regarding: 'Regarding', paid: 'Paid',
};
const cell = (k: string, v: any) => {
  if (v == null || v === '') return '';
  if (MONEY_KEYS.has(k)) return fmtMoney(v);
  if (DATE_KEYS.has(k)) return fmtDate(v);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v).replace(/_/g, ' ');
};

export function PropertySummary({ propertyId }: { propertyId: string }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [why, setWhy] = useState('');
  const [note, setNote] = useState<string | null>(null);

  const load = () => propertySummary(propertyId).then(setData).catch((e) => setError(e?.message || 'The summary could not be loaded.'));
  useEffect(() => { setData(null); setError(null); load(); }, [propertyId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div role="alert" className="lg-property-summary__block">{error}</div>;
  if (!data) return <div className="lg-empty">Loading the summary of this property.</div>;

  const withSomething = data.sections.filter((s: any) => s.total > 0);
  const nothing = data.sections.filter((s: any) => s.total === 0);

  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
        {data.sections.map((s: any) => (
          <div key={s.key} className="lg-card lg-property-summary__box lg-property-summary__div-i1">
            <div className="lg-fs-sm lg-text-muted">{s.label}</div>
            <div className="lg-fs-xl lg-fw-700">{s.current}<span className="lg-fs-sm lg-text-muted lg-fw-400"> current of {s.total}</span></div>
            {s.amount != null && s.amount !== 0 && <div className="lg-fs-md">{fmtMoney(s.amount)}</div>}
          </div>
        ))}
      </div>

      {data.address && data.address.state === 'mismatch' && (
        <div role="status" className="lg-mb-3 lg-property-summary__card">
          <b>The land registry has this property's address differently.</b>
          <ul className="lg-property-summary__list">{data.address.differences.map((d: string) => <li key={d}>{d}</li>)}</ul>
          <div className="lg-fs-md lg-text-muted">Fix it on the Details tab, or accept the difference in Property Tools, Addresses and the Land Registry.</div>
        </div>
      )}

      {data.ratingReviews?.length > 0 && (
        <div role="status" className="lg-mb-3 lg-property-summary__card-2">
          <b>Waiting for the rating team</b>
          <ul className="lg-property-summary__list">{data.ratingReviews.map((r: any) => <li key={r.id}>{r.reason} <span className="lg-text-muted">Raised {fmtDate(r.raisedAt)}.</span></li>)}</ul>
        </div>
      )}

      {withSomething.map((s: any) => {
        const cols = s.rows.length ? Object.keys(s.rows[0]).filter((k) => !HIDE.has(k)) : [];
        return (
          <section key={s.key} className="lg-mb-4">
            <div className="lg-flex lg-justify-between lg-items-baseline">
              <h4 className="lg-property-summary__heading">{s.label}</h4>
              <button type="button" className="lg-btn--ghost lg-fs-md lg-property-summary__btn" onClick={() => openModule(s.nav)}>Open {s.label.toLowerCase()}</button>
            </div>
            <table className="lg-table">
              <thead><tr>{cols.map((k) => <th key={k} className="lg-th--last">{LABEL[k] || k}</th>)}</tr></thead>
              <tbody>{s.rows.map((r: any) => (
                <tr key={r.id} className={`${((r.current === false)) ? 'lg-property-summary__tr-i2--v1a' : ''}`}>
                  {cols.map((k) => <td key={k} className="lg-td">{cell(k, r[k])}</td>)}
                </tr>
              ))}</tbody>
            </table>
            {s.more > 0 && <div className="lg-fs-md lg-text-muted lg-mt-1">And {s.more} more, in the module.</div>}
          </section>
        );
      })}

      {nothing.length > 0 && <p className="lg-text-muted lg-fs-md">Nothing recorded here for {nothing.map((s: any) => s.label.toLowerCase()).join(', ')}.</p>}
      {data.withheld?.length > 0 && (
        <p className="lg-text-muted lg-fs-md">
          Not shown, because your role does not open them or the council has switched them off: {data.withheld.map((w: string) => w.toLowerCase()).join(', ')}.
        </p>
      )}

      <div className="lg-mt-3">
        {!asking
          ? <button type="button" className="lg-btn--ghost" onClick={() => { setAsking(true); setNote(null); }}>Ask the rating team to review this property</button>
          : (
            <div className="lg-flex lg-gap-2 lg-items-center lg-wrap">
              <label htmlFor="rr-why" className="lg-fs-md">What may have changed</label>
              <input id="rr-why" value={why} onChange={(e) => setWhy(e.target.value)} className="lg-filter-input lg-property-summary__input" />
              <button type="button" className="lg-btn"
                onClick={async () => {
                  if (why.trim().length < 5) { setNote('Say what may have changed, in a few words.'); return; }
                  try { await raiseRatingReview(propertyId, why.trim()); setAsking(false); setWhy(''); setNote('The rating team has been asked.'); load(); }
                  catch (e: any) { setNote(e?.message || 'The review could not be raised.'); }
                }}>Ask</button>
              <button type="button" className="lg-btn--ghost" onClick={() => setAsking(false)}>Cancel</button>
            </div>
          )}
        {note && <div role="status" className="lg-text-brand lg-mt-2">{note}</div>}
      </div>
    </div>
  );
}

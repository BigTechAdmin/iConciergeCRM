import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch1.css';

/* =============================================================================
 * VENUE HIRE: TERMS, PRICING RULES, RESOURCES, DIRECT CONFIRMATION, CLOSURES
 * AND CHANGES (M18 BR-01 to BR-04, BR-06, BR-07, BR-17)
 * ========================================================================== */
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const KIND: Record<string, string> = { surcharge: 'Surcharge on a window', discount: 'Hirer type discount', minimum: 'Minimum hire', package: 'Package price' };
const CHANGE: Record<string, string> = { date_time: 'Date and time', venue: 'Venue', attendees: 'Number of people', details: 'Details' };

function useMsg() {
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const go = async (fn: () => Promise<any>, done?: (r: any) => void) => { setErr(null); setMsg(null); try { const r = await fn(); done?.(r); return r; } catch (e: any) { setErr(e.message); return null; } };
  return { go, setMsg, show: <>{err && <div className="lg-err" role="alert">{err}</div>}{msg && <div className="lg-mb-2 lg-venue-hire-rules__box-bg-grey-50-10-bordered" role="status">{msg}</div>}</> };
}
function useLookups() {
  const [venues, setVenues] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  useEffect(() => { api.venues().then(setVenues).catch(() => undefined); api.venueFeeCategories().then(setCats).catch(() => undefined); }, []);
  return { venues, cats };
}
const VenuePick = ({ venues, value, onChange, all = 'Every venue' }: any) => <select className="lg-input" value={value || ''} onChange={(e) => onChange(e.target.value)}><option value="">{all}</option>{venues.map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>;
const CatPick = ({ cats, value, onChange, all = 'Every hirer type' }: any) => <select className="lg-input" value={value || ''} onChange={(e) => onChange(e.target.value)}><option value="">{all}</option>{cats.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>;

export function VenueHireRules({ canConfig }: { canConfig: boolean }) {
  const [tab, setTab] = useState('terms');
  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-wrap">
        {[['terms', 'Hire terms'], ['pricing', 'Pricing rules'], ['resources', 'Resources'], ['approval', 'Direct confirmation']].map(([k, l]) => <button key={k} type="button" className={tab === k ? 'lg-btn' : 'lg-btn--ghost'} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'terms' && <Terms canConfig={canConfig} />}
      {tab === 'pricing' && <Pricing canConfig={canConfig} />}
      {tab === 'resources' && <Resources canConfig={canConfig} />}
      {tab === 'approval' && <Approval canConfig={canConfig} />}
    </div>
  );
}

function Terms({ canConfig }: { canConfig: boolean }) {
  const { go, setMsg, show } = useMsg(); const { venues, cats } = useLookups();
  const [rows, setRows] = useState<any[]>([]); const [ed, setEd] = useState<any>(null); const [all, setAll] = useState(false);
  const load = () => go(async () => setRows(await api.vhGet(`terms${all ? '' : '?current=true'}`)));
  useEffect(() => { load(); }, [all]);
  return (
    <section className="lg-p-4 lg-mt-4 lg-venue-hire-rules__section-bordered-rounded">{show}
      <h3 className="lg-fs-lg lg-text-brand lg-venue-hire-rules__heading-spaced">Hire terms</h3>
      <div className="lg-text-muted lg-fs-md">A hirer is shown the most specific current terms: this venue and their hirer type, else this venue, else their hirer type, else the council's. A resident accepts them to book, and the version they accepted is kept on the booking. Changing terms makes a new version.</div>
      <label className="lg-label lg-gap-2 lg-items-center lg-mt-2 lg-venue-hire-rules__label-i1"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show earlier versions</label>
      <table className="lg-table"><thead><tr><th className="lg-th">Venue</th><th className="lg-th">Hirer type</th><th className="lg-th">Title</th><th className="lg-th">Version</th><th className="lg-th">From</th><th className="lg-th"></th></tr></thead>
        <tbody>{rows.map((t) => <tr key={t.id} className={`${(t.isCurrent) ? 'lg-venue-hire-rules__tr-i2--v1a' : 'lg-venue-hire-rules__tr-i2--v1b'}`}><td className="lg-td">{t.venue || 'Every venue'}</td><td className="lg-td">{t.hirerType || 'Every hirer type'}</td><td className="lg-td">{t.title}</td><td className="lg-td">{t.version}{t.isCurrent ? '' : ' (replaced)'}</td><td className="lg-td">{t.effectiveFrom}</td>
          <td className="lg-td">{canConfig && t.isCurrent && <button type="button" className="lg-btn--ghost" onClick={() => setEd({ venueId: t.venueId, feeCategoryId: t.feeCategoryId, title: t.title, body: t.body })}>New version</button>}</td></tr>)}</tbody></table>
      {canConfig && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setEd({ venueId: '', feeCategoryId: '', title: '', body: '' })}>Add terms</button>}
      {ed && <div className="lg-p-4 lg-mt-4 lg-venue-hire-rules__box-bg-grey-25-bordered">
        <div className="lg-flex lg-gap-2 lg-wrap">
          <label className="lg-label">Venue<VenuePick venues={venues} value={ed.venueId} onChange={(v: string) => setEd({ ...ed, venueId: v })} /></label>
          <label className="lg-label">Hirer type<CatPick cats={cats} value={ed.feeCategoryId} onChange={(v: string) => setEd({ ...ed, feeCategoryId: v })} /></label>
          <label className="lg-label">Title<input className="lg-input" value={ed.title} onChange={(e) => setEd({ ...ed, title: e.target.value })} /></label>
        </div>
        <label className="lg-label">Wording<textarea className="lg-input lg-venue-hire-rules__textarea-min-h160" value={ed.body} onChange={(e) => setEd({ ...ed, body: e.target.value })} /></label>
        <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.vhPost('terms', { ...ed, venueId: ed.venueId || null, feeCategoryId: ed.feeCategoryId || null }), (r) => { setEd(null); setMsg(`Saved as version ${r.version}.`); load(); })}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setEd(null)}>Cancel</button></div>
      </div>}
    </section>
  );
}

function Pricing({ canConfig }: { canConfig: boolean }) {
  const { go, setMsg, show } = useMsg(); const { venues, cats } = useLookups();
  const [rows, setRows] = useState<any[]>([]); const [ed, setEd] = useState<any>(null);
  const load = () => go(async () => setRows(await api.vhGet('pricing-rules')));
  useEffect(() => { load(); }, []);
  const desc = (r: any) => r.kind === 'surcharge' ? `${Number(r.percent) > 0 ? '+' : ''}${Number(r.percent)}%${r.daysOfWeek?.length ? ` on ${r.daysOfWeek.map((d: number) => DAYS[d]).join(', ')}` : ''}${r.timeFrom ? ` from ${r.timeFrom}` : ''}${r.timeTo ? ` to ${r.timeTo}` : ''}${r.dateFrom ? ` between ${r.dateFrom} and ${r.dateTo || 'on'}` : ''}`
    : r.kind === 'discount' ? (r.percent != null ? `${Number(r.percent)}% off` : `${fmtMoney(r.amount)} off`) : r.kind === 'minimum' ? `At least ${Number(r.hours)} hours` : `${fmtMoney(r.amount)} for ${Number(r.hours)} hours or more`;
  return (
    <section className="lg-p-4 lg-mt-4 lg-venue-hire-rules__section-bordered-rounded">{show}
      <h3 className="lg-fs-lg lg-text-brand lg-venue-hire-rules__heading-spaced">Pricing rules</h3>
      <div className="lg-text-muted lg-fs-md">Applied by the quote in this order: minimum hire, surcharges on the hours in their window, the cheapest package that fits, then the hirer type's discount. Each appears on the quote and the invoice as its own line, named by the rule.</div>
      <table className="lg-table"><thead><tr><th className="lg-th">Rule</th><th className="lg-th">Kind</th><th className="lg-th">What it does</th><th className="lg-th">Venue</th><th className="lg-th">Hirer type</th><th className="lg-th">Active</th><th className="lg-th"></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="lg-td">{r.name}</td><td className="lg-td">{KIND[r.kind]}</td><td className="lg-td">{desc(r)}</td><td className="lg-td">{r.venue || 'Every venue'}</td><td className="lg-td">{r.hirerType || 'Every hirer type'}</td><td className="lg-td">{r.isActive ? 'Yes' : 'No'}</td>
          <td className="lg-td">{canConfig && <button type="button" className="lg-btn--ghost" onClick={() => setEd({ ...r, daysOfWeek: r.daysOfWeek || [] })}>Edit</button>}</td></tr>)}</tbody></table>
      {canConfig && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setEd({ name: '', kind: 'surcharge', daysOfWeek: [], isActive: true })}>Add a rule</button>}
      {ed && <div className="lg-p-4 lg-mt-4 lg-venue-hire-rules__box-bg-grey-25-bordered">
        <div className="lg-flex lg-gap-2 lg-wrap">
          <label className="lg-label">Name (shown on the quote)<input className="lg-input" value={ed.name} onChange={(e) => setEd({ ...ed, name: e.target.value })} /></label>
          <label className="lg-label">Kind<select className="lg-input" value={ed.kind} onChange={(e) => setEd({ ...ed, kind: e.target.value })}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="lg-label">Venue<VenuePick venues={venues} value={ed.venueId} onChange={(v: string) => setEd({ ...ed, venueId: v })} /></label>
          <label className="lg-label">Hirer type<CatPick cats={cats} value={ed.feeCategoryId} onChange={(v: string) => setEd({ ...ed, feeCategoryId: v })} /></label>
          {['surcharge', 'discount'].includes(ed.kind) && <label className="lg-label">Percent<input type="number" className="lg-input" value={ed.percent ?? ''} onChange={(e) => setEd({ ...ed, percent: e.target.value })} /></label>}
          {['discount', 'package'].includes(ed.kind) && <label className="lg-label">Amount<input type="number" className="lg-input" value={ed.amount ?? ''} onChange={(e) => setEd({ ...ed, amount: e.target.value })} /></label>}
          {['minimum', 'package'].includes(ed.kind) && <label className="lg-label">Hours<input type="number" className="lg-input" value={ed.hours ?? ''} onChange={(e) => setEd({ ...ed, hours: e.target.value })} /></label>}
        </div>
        {ed.kind === 'surcharge' && <div className="lg-flex lg-gap-2 lg-wrap lg-mt-2 lg-items-end">
          <div>{DAYS.map((d, i) => <label key={d} className="lg-mr-2 lg-fs-md"><input type="checkbox" checked={ed.daysOfWeek.includes(i)} onChange={(e) => setEd({ ...ed, daysOfWeek: e.target.checked ? [...ed.daysOfWeek, i] : ed.daysOfWeek.filter((x: number) => x !== i) })} /> {d}</label>)}</div>
          <label className="lg-label">From<input type="time" className="lg-input" value={ed.timeFrom || ''} onChange={(e) => setEd({ ...ed, timeFrom: e.target.value })} /></label>
          <label className="lg-label">To<input type="time" className="lg-input" value={ed.timeTo || ''} onChange={(e) => setEd({ ...ed, timeTo: e.target.value })} /></label>
          <label className="lg-label">Peak from<DateInput type="date" className="lg-input" value={ed.dateFrom || ''} onChange={(e) => setEd({ ...ed, dateFrom: e.target.value })} /></label>
          <label className="lg-label">Peak to<DateInput type="date" className="lg-input" value={ed.dateTo || ''} onChange={(e) => setEd({ ...ed, dateTo: e.target.value })} /></label>
        </div>}
        <label className="lg-label lg-gap-2 lg-items-center lg-venue-hire-rules__label-i1"><input type="checkbox" checked={ed.isActive !== false} onChange={(e) => setEd({ ...ed, isActive: e.target.checked })} /> Active</label>
        <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.vhPost('pricing-rules', { ...ed, venueId: ed.venueId || null, feeCategoryId: ed.feeCategoryId || null }), () => { setEd(null); setMsg('Rule saved.'); load(); })}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setEd(null)}>Cancel</button></div>
      </div>}
    </section>
  );
}

function Resources({ canConfig }: { canConfig: boolean }) {
  const { go, setMsg, show } = useMsg(); const { venues } = useLookups();
  const [rows, setRows] = useState<any[]>([]); const [ed, setEd] = useState<any>(null);
  const [day, setDay] = useState(new Date().toISOString().slice(0, 10)); const [sched, setSched] = useState<any[] | null>(null);
  const load = () => go(async () => setRows(await api.vhGet('resources')));
  useEffect(() => { load(); }, []);
  return (
    <section className="lg-p-4 lg-mt-4 lg-venue-hire-rules__section-bordered-rounded">{show}
      <h3 className="lg-fs-lg lg-text-brand lg-venue-hire-rules__heading-spaced">Resources</h3>
      <div className="lg-text-muted lg-fs-md">Held by a venue, or in a shared pool for every venue. A booking cannot take more than are free across the bookings that overlap it, allowing for set-up and pack-down. Staff-only resources are arranged by the council and are not offered to residents.</div>
      <table className="lg-table"><thead><tr><th className="lg-th">Resource</th><th className="lg-th">Kind</th><th className="lg-th">Held by</th><th className="lg-th">Quantity</th><th className="lg-th">Price</th><th className="lg-th">Set-up and pack-down</th><th className="lg-th"></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className={`${(r.isActive) ? 'lg-venue-hire-rules__tr-i4--v1a' : 'lg-venue-hire-rules__tr-i4--v1b'}`}><td className="lg-td">{r.name}{r.staffOnly ? ' (staff only)' : ''}</td><td className="lg-td">{r.category.replace('_', ' ')}</td><td className="lg-td">{r.venue || 'Shared pool'}</td><td className="lg-td">{r.quantity}</td><td className="lg-td">{fmtMoney(r.unitPrice)} per {r.priceBasis}</td><td className="lg-td">{r.setupMinutes + r.packdownMinutes} minutes</td>
          <td className="lg-td">{canConfig && <button type="button" className="lg-btn--ghost" onClick={() => setEd({ ...r })}>Edit</button>}</td></tr>)}</tbody></table>
      {canConfig && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setEd({ name: '', category: 'equipment', quantity: 1, unitPrice: 0, priceBasis: 'booking', taxable: true, setupMinutes: 0, packdownMinutes: 0, staffOnly: false, isActive: true })}>Add a resource</button>}
      {ed && <div className="lg-p-4 lg-mt-4 lg-venue-hire-rules__box-bg-grey-25-bordered"><div className="lg-flex lg-gap-2 lg-wrap">
        <label className="lg-label">Name<input className="lg-input" value={ed.name} onChange={(e) => setEd({ ...ed, name: e.target.value })} /></label>
        <label className="lg-label">Kind<select className="lg-input" value={ed.category} onChange={(e) => setEd({ ...ed, category: e.target.value })}>{['equipment', 'furniture', 'av', 'catering_equipment', 'marquee', 'staff', 'other'].map((k) => <option key={k} value={k}>{k.replace('_', ' ')}</option>)}</select></label>
        <label className="lg-label">Held by<VenuePick venues={venues} value={ed.venueId} onChange={(v: string) => setEd({ ...ed, venueId: v })} all="Shared pool" /></label>
        <label className="lg-label">Quantity<input type="number" className="lg-input" value={ed.quantity} onChange={(e) => setEd({ ...ed, quantity: e.target.value })} /></label>
        <label className="lg-label">Price<input type="number" className="lg-input" value={ed.unitPrice} onChange={(e) => setEd({ ...ed, unitPrice: e.target.value })} /></label>
        <label className="lg-label">Per<select className="lg-input" value={ed.priceBasis} onChange={(e) => setEd({ ...ed, priceBasis: e.target.value })}><option value="booking">Booking</option><option value="hour">Hour</option><option value="day">Day</option></select></label>
        <label className="lg-label">Set-up minutes<input type="number" className="lg-input" value={ed.setupMinutes} onChange={(e) => setEd({ ...ed, setupMinutes: e.target.value })} /></label>
        <label className="lg-label">Pack-down minutes<input type="number" className="lg-input" value={ed.packdownMinutes} onChange={(e) => setEd({ ...ed, packdownMinutes: e.target.value })} /></label>
        <label className="lg-label lg-gap-2 lg-items-center lg-venue-hire-rules__label-i1"><input type="checkbox" checked={!!ed.staffOnly} onChange={(e) => setEd({ ...ed, staffOnly: e.target.checked })} /> Staff only</label>
        <label className="lg-label lg-gap-2 lg-items-center lg-venue-hire-rules__label-i1"><input type="checkbox" checked={ed.isActive !== false} onChange={(e) => setEd({ ...ed, isActive: e.target.checked })} /> Active</label>
      </div>
        <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.vhPost('resources', { ...ed, venueId: ed.venueId || null }), () => { setEd(null); setMsg('Resource saved.'); load(); })}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setEd(null)}>Cancel</button></div></div>}
      <h3 className="lg-mt-4 lg-fs-lg lg-text-brand lg-venue-hire-rules__heading-spaced">What is booked on a day</h3>
      <div className="lg-flex lg-gap-2 lg-items-end"><label className="lg-label">Day<DateInput type="date" className="lg-input" value={day} onChange={(e) => setDay(e.target.value)} /></label><button type="button" className="lg-btn--ghost" onClick={() => go(async () => setSched(await api.vhGet(`resources/schedule?from=${day}&to=${day}`)))}>Show</button></div>
      {sched && <table className="lg-table lg-mt-2" ><thead><tr><th className="lg-th">Resource</th><th className="lg-th">Booked</th><th className="lg-th">Booking</th><th className="lg-th">Venue</th><th className="lg-th">From</th><th className="lg-th">To</th></tr></thead>
        <tbody>{sched.map((x, i) => <tr key={i}><td className="lg-td">{x.resource}</td><td className="lg-td">{x.quantity} of {x.held}</td><td className="lg-td">{x.bookingNumber}</td><td className="lg-td">{x.venue}</td><td className="lg-td">{new Date(x.startAt).toLocaleString('en-AU')}</td><td className="lg-td">{new Date(x.endAt).toLocaleString('en-AU')}</td></tr>)}
          {!sched.length && <tr><td className="lg-td lg-text-muted" colSpan={6}>Nothing booked that day.</td></tr>}</tbody></table>}
    </section>
  );
}

function Approval({ canConfig }: { canConfig: boolean }) {
  const { go, setMsg, show } = useMsg(); const { venues, cats } = useLookups();
  const [rows, setRows] = useState<any[]>([]); const [ed, setEd] = useState<any>(null);
  const load = () => go(async () => setRows(await api.vhGet('approval-rules')));
  useEffect(() => { load(); }, []);
  return (
    <section className="lg-p-4 lg-mt-4 lg-venue-hire-rules__section-bordered-rounded">{show}
      <h3 className="lg-fs-lg lg-text-brand lg-venue-hire-rules__heading-spaced">Direct confirmation</h3>
      <div className="lg-text-muted lg-fs-md">A resident's booking that meets every condition of a rule is confirmed without an officer, even at a venue that otherwise needs approval. A number of people the hirer did not give never meets a limit.</div>
      <table className="lg-table"><thead><tr><th className="lg-th">Venue</th><th className="lg-th">Hirer type</th><th className="lg-th">Kind of event</th><th className="lg-th">Up to</th><th className="lg-th">Note</th><th className="lg-th">Active</th><th className="lg-th"></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="lg-td">{r.venue || 'Any'}</td><td className="lg-td">{r.hirerType || 'Any'}</td><td className="lg-td">{r.eventType || 'Any'}</td><td className="lg-td">{r.maxAttendees ?? 'Any number'}</td><td className="lg-td">{r.note}</td><td className="lg-td">{r.isActive ? 'Yes' : 'No'}</td>
          <td className="lg-td">{canConfig && <button type="button" className="lg-btn--ghost" onClick={() => setEd({ ...r })}>Edit</button>}</td></tr>)}</tbody></table>
      {canConfig && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setEd({ isActive: true })}>Add a rule</button>}
      {ed && <div className="lg-p-4 lg-mt-4 lg-venue-hire-rules__box-bg-grey-25-bordered"><div className="lg-flex lg-gap-2 lg-wrap">
        <label className="lg-label">Venue<VenuePick venues={venues} value={ed.venueId} onChange={(v: string) => setEd({ ...ed, venueId: v })} all="Any venue" /></label>
        <label className="lg-label">Hirer type<CatPick cats={cats} value={ed.feeCategoryId} onChange={(v: string) => setEd({ ...ed, feeCategoryId: v })} all="Any hirer type" /></label>
        <label className="lg-label">Kind of event<input className="lg-input" value={ed.eventType || ''} onChange={(e) => setEd({ ...ed, eventType: e.target.value })} /></label>
        <label className="lg-label">Up to (people)<input type="number" className="lg-input" value={ed.maxAttendees ?? ''} onChange={(e) => setEd({ ...ed, maxAttendees: e.target.value })} /></label>
        <label className="lg-label">Note<input className="lg-input" value={ed.note || ''} onChange={(e) => setEd({ ...ed, note: e.target.value })} /></label>
        <label className="lg-label lg-gap-2 lg-items-center lg-venue-hire-rules__label-i1"><input type="checkbox" checked={ed.isActive !== false} onChange={(e) => setEd({ ...ed, isActive: e.target.checked })} /> Active</label>
      </div>
        <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.vhPost('approval-rules', { ...ed, venueId: ed.venueId || null, feeCategoryId: ed.feeCategoryId || null }), () => { setEd(null); setMsg('Rule saved.'); load(); })}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setEd(null)}>Cancel</button></div></div>}
    </section>
  );
}

export function VenueClosuresAndChanges({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const { go, setMsg, show } = useMsg(); const { venues } = useLookups();
  const [closures, setClosures] = useState<any[]>([]); const [preview, setPreview] = useState<any>(null); const [nc, setNc] = useState<any>(null);
  const [rules, setRules] = useState<any[]>([]); const [rule, setRule] = useState<any>(null);
  const [changes, setChanges] = useState<any[]>([]); const [decline, setDecline] = useState<any>(null);
  const load = () => go(async () => { setClosures(await api.vhGet('closures')); setRules(await api.vhGet('change-rules')); setChanges(await api.vhGet('changes?status=pending')); });
  useEffect(() => { load(); }, []);
  const describe = (c: any) => Object.entries(c.requested || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k === 'startAt' || k === 'endAt' ? (k === 'startAt' ? 'from ' : 'to ') + new Date(String(v)).toLocaleString('en-AU') : `${k}: ${v}`}`).join(', ');
  /* BR-20: copy a booking to new dates. */
  const [cp, setCp] = useState<{ ref: string; dates: string }>({ ref: '', dates: '' }); const [cpOut, setCpOut] = useState<any>(null);
  return (
    <div>{show}
      {canEdit && <section className="lg-p-4 lg-mt-4 lg-venue-hire-rules__section-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-venue-hire-rules__heading-spaced">Copy a booking to new dates</h3>
        <div className="lg-text-muted lg-fs-md">The same venue, times, hirer, details and resources on each date, priced at today's rates and checked for clashes and closures like any new booking.</div>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Booking number<input className="lg-input" value={cp.ref} onChange={(e) => setCp({ ...cp, ref: e.target.value })} /></label>
          <label className="lg-label">New dates (YYYY-MM-DD, separated by commas)<input className="lg-input lg-venue-hire-rules__input-i8" value={cp.dates} onChange={(e) => setCp({ ...cp, dates: e.target.value })} /></label>
          <button type="button" className="lg-btn" onClick={() => go(async () => { if (!cp.ref.trim() || !cp.dates.trim()) throw new Error('Enter the booking number and at least one date.'); return api.vhPost(`bookings/${encodeURIComponent(cp.ref.trim())}/copy`, { dates: cp.dates.split(/[,\s]+/).filter(Boolean) }); }, (r) => setCpOut(r))}>Copy</button>
        </div>
        {cpOut && <div className="lg-fs-md lg-mt-2">{cpOut.made.length} booking(s) made{cpOut.made.length ? `: ${cpOut.made.map((m: any) => `${m.bookingNumber || ''} on ${m.date}`).join(', ')}` : ''}.{cpOut.refused.map((x: any) => <div key={x.date} className="lg-venue-hire-rules__box-red-600-2">{x.date}: {x.why}</div>)}</div>}
      </section>}
      <section className="lg-p-4 lg-mt-4 lg-venue-hire-rules__section-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-venue-hire-rules__heading-spaced">Closures</h3>
        <div className="lg-text-muted lg-fs-md">Applying a closure cancels every booking it touches with no cancellation fee, refunds what was paid, releases any bond and tells each hirer why. New bookings in it are refused.</div>
        <table className="lg-table"><thead><tr><th className="lg-th">Venue</th><th className="lg-th">From</th><th className="lg-th">To</th><th className="lg-th">Kind</th><th className="lg-th">Reason</th><th className="lg-th">Bookings cancelled</th><th className="lg-th"></th></tr></thead>
          <tbody>{closures.map((c) => <tr key={c.id}><td className="lg-td">{c.venue || 'Every venue'}</td><td className="lg-td">{new Date(c.startsAt).toLocaleString('en-AU')}</td><td className="lg-td">{new Date(c.endsAt).toLocaleString('en-AU')}</td><td className="lg-td">{c.kind}</td><td className="lg-td">{c.reason}</td><td className="lg-td">{c.appliedAt ? c.bookingsCancelled : 'Not applied'}</td>
            <td className="lg-td">{canEdit && !c.appliedAt && <button type="button" className="lg-btn--ghost" onClick={() => go(async () => setPreview(await api.vhGet(`closures/${c.id}/preview`)))}>Preview and apply</button>}</td></tr>)}</tbody></table>
        {canEdit && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setNc({ venueId: '', startsAt: '', endsAt: '', kind: 'planned', reason: '' })}>Add a closure</button>}
        {nc && <div className="lg-p-4 lg-mt-4 lg-venue-hire-rules__box-bg-grey-25-bordered"><div className="lg-flex lg-gap-2 lg-wrap">
          <label className="lg-label">Venue<VenuePick venues={venues} value={nc.venueId} onChange={(v: string) => setNc({ ...nc, venueId: v })} /></label>
          <label className="lg-label">From<input type="datetime-local" className="lg-input" value={nc.startsAt} onChange={(e) => setNc({ ...nc, startsAt: e.target.value })} /></label>
          <label className="lg-label">To<input type="datetime-local" className="lg-input" value={nc.endsAt} onChange={(e) => setNc({ ...nc, endsAt: e.target.value })} /></label>
          <label className="lg-label">Kind<select className="lg-input" value={nc.kind} onChange={(e) => setNc({ ...nc, kind: e.target.value })}><option value="planned">Planned</option><option value="reactive">Reactive</option></select></label>
          <label className="lg-label">Reason (hirers are told)<input className="lg-input" value={nc.reason} onChange={(e) => setNc({ ...nc, reason: e.target.value })} /></label></div>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.vhPost('closures', { ...nc, venueId: nc.venueId || null, startsAt: nc.startsAt ? new Date(nc.startsAt).toISOString() : null, endsAt: nc.endsAt ? new Date(nc.endsAt).toISOString() : null }), async (r) => { setNc(null); load(); setPreview(await api.vhGet(`closures/${r.id}/preview`)); })}>Save and preview</button><button type="button" className="lg-btn--ghost" onClick={() => setNc(null)}>Cancel</button></div></div>}
        {preview && <div className="lg-p-4 lg-mt-4 lg-venue-hire-rules__box-bg-grey-50-2-bordered">
          <b>{preview.bookings.length} booking{preview.bookings.length === 1 ? '' : 's'} would be cancelled</b>
          <table className="lg-table"><tbody>{preview.bookings.map((b: any) => <tr key={b.id}><td className="lg-td">{b.bookingNumber}</td><td className="lg-td">{b.venue}</td><td className="lg-td">{b.hirer}</td><td className="lg-td">{new Date(b.startAt).toLocaleString('en-AU')}</td><td className="lg-td">{b.status}</td></tr>)}</tbody></table>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.vhPost(`closures/${preview.closureId}/apply`, {}), (r) => { setPreview(null); setMsg(`${r.cancelled} bookings cancelled; ${fmtMoney(r.refunded)} refunded.`); load(); })}>Apply the closure</button><button type="button" className="lg-btn--ghost" onClick={() => setPreview(null)}>Not now</button></div></div>}
      </section>
      <section className="lg-p-4 lg-mt-4 lg-venue-hire-rules__section-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-venue-hire-rules__heading-spaced">Changes waiting for a decision</h3>
        <table className="lg-table"><thead><tr><th className="lg-th">Booking</th><th className="lg-th">Hirer</th><th className="lg-th">Change</th><th className="lg-th">Asked for</th><th className="lg-th">Fee</th><th className="lg-th"></th></tr></thead>
          <tbody>{changes.map((c) => <tr key={c.id}><td className="lg-td">{c.bookingNumber} {c.venue}</td><td className="lg-td">{c.hirer}</td><td className="lg-td">{CHANGE[c.changeType]}</td><td className="lg-td">{describe(c)}</td><td className="lg-td">{fmtMoney(c.feeAmount)}</td>
            <td className="lg-td">{canEdit && <><button type="button" className="lg-btn--ghost" onClick={() => go(() => api.vhPost(`changes/${c.id}/apply`, {}), () => { setMsg('Change made.'); load(); })}>Make the change</button> <button type="button" className="lg-btn--ghost" onClick={() => setDecline({ id: c.id, note: '' })}>Decline</button></>}</td></tr>)}
            {!changes.length && <tr><td className="lg-td lg-text-muted" colSpan={6}>Nothing waiting.</td></tr>}</tbody></table>
        {decline && <div className="lg-flex lg-gap-2 lg-mt-2"><input className="lg-input" placeholder="Why it cannot be made (the hirer is told)" value={decline.note} onChange={(e) => setDecline({ ...decline, note: e.target.value })} /><button type="button" className="lg-btn" onClick={() => go(() => api.vhPost(`changes/${decline.id}/decline`, { note: decline.note }), () => { setDecline(null); load(); })}>Decline</button><button type="button" className="lg-btn--ghost" onClick={() => setDecline(null)}>Cancel</button></div>}
      </section>
      <section className="lg-p-4 lg-mt-4 lg-venue-hire-rules__section-bordered-rounded">
        <h3 className="lg-fs-lg lg-text-brand lg-venue-hire-rules__heading-spaced">Change rules</h3>
        <div className="lg-text-muted lg-fs-md">What a hirer may change in the app, the notice it needs, its fee, and whether it is made at once or waits for staff. Staff can make any change for a hirer.</div>
        <table className="lg-table"><thead><tr><th className="lg-th">Venue</th><th className="lg-th">Change</th><th className="lg-th">Fee</th><th className="lg-th">Notice</th><th className="lg-th">Made at once</th></tr></thead>
          <tbody>{rules.map((r) => <tr key={r.id}><td className="lg-td">{r.venue || 'Every venue'}</td><td className="lg-td">{CHANGE[r.changeType]}</td><td className="lg-td">{fmtMoney(r.feeAmount)}</td><td className="lg-td">{r.minNoticeDays} days</td><td className="lg-td">{r.autoApprove ? 'Yes' : 'Staff review'}</td></tr>)}</tbody></table>
        {canConfig && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setRule({ changeType: 'date_time', feeAmount: 0, minNoticeDays: 7, autoApprove: false })}>Set a rule</button>}
        {rule && <div className="lg-p-4 lg-mt-4 lg-venue-hire-rules__box-bg-grey-25-bordered"><div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Venue<VenuePick venues={venues} value={rule.venueId} onChange={(v: string) => setRule({ ...rule, venueId: v })} /></label>
          <label className="lg-label">Change<select className="lg-input" value={rule.changeType} onChange={(e) => setRule({ ...rule, changeType: e.target.value })}>{Object.entries(CHANGE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="lg-label">Fee<input type="number" className="lg-input" value={rule.feeAmount} onChange={(e) => setRule({ ...rule, feeAmount: e.target.value })} /></label>
          <label className="lg-label">Notice (days)<input type="number" className="lg-input" value={rule.minNoticeDays} onChange={(e) => setRule({ ...rule, minNoticeDays: e.target.value })} /></label>
          <label className="lg-label lg-gap-2 lg-items-center lg-venue-hire-rules__label-i1"><input type="checkbox" checked={!!rule.autoApprove} onChange={(e) => setRule({ ...rule, autoApprove: e.target.checked })} /> Made at once</label></div>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.vhPost('change-rules', { ...rule, venueId: rule.venueId || null }), () => { setRule(null); load(); })}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setRule(null)}>Cancel</button></div></div>}
      </section>
    </div>
  );
}

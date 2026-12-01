import { useEffect, useState } from 'react';
import { api, fetchVenueEventHtml } from './api';
import { fmtMoney } from './ui';
import './styles/screens/batch5.css';

/* =============================================================================
 * VENUE EVENTS: PIPELINE, PROPOSALS, CATERING, RUN SHEETS, EVENT ORDERS AND
 * REMINDER RULES (M18 BR-08 to BR-12)
 * ========================================================================== */
const when = (d: any) => (d ? new Date(d).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const toLocal = (d: any) => { if (!d) return ''; const x = new Date(d); const p = (n: number) => String(n).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`; };
const iso = (v: string) => (v ? new Date(v).toISOString() : null);
const vGet = (p: string) => api.veGet(p);
const vPost = (p: string, b: any) => api.vePost(p, b);
const vPut = (p: string, b: any) => api.vePut(p, b);

function useMsg() {
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const go = async (fn: () => Promise<any>, done?: (r: any) => void) => { setErr(null); setMsg(null); try { const r = await fn(); done?.(r); return r; } catch (e: any) { setErr(e.message); return null; } };
  return { go, setMsg, show: <>{err && <div className="lg-err" role="alert">{err}</div>}{msg && <div className="lg-venue-events__ok-box" role="status">{msg}</div>}</> };
}
const openHtml = async (path: string) => {
  const html = await fetchVenueEventHtml(path).catch((e: any) => `<p>${String(e?.message || 'That could not be opened.')}</p>`);
  const u = URL.createObjectURL(new Blob([html], { type: 'text/html' })); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000);
};

export function VenueEventsPanel({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const [tab, setTab] = useState('pipeline');
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-wrap">
        {[['pipeline', 'Pipeline'], ['orders', 'Event orders'], ['setup', 'Pipelines, catering and reminders']].map(([k, l]) => <button key={k} type="button" className={tab === k && !open ? 'lg-btn' : 'lg-btn--ghost'} onClick={() => { setOpen(null); setTab(k); }}>{l}</button>)}
      </div>
      {open ? <EventDetail id={open} canEdit={canEdit} onBack={() => setOpen(null)} /> : <>
        {tab === 'pipeline' && <Pipeline canEdit={canEdit} onOpen={setOpen} />}
        {tab === 'orders' && <OrdersBoard onOpen={setOpen} />}
        {tab === 'setup' && <Setup canConfig={canConfig} />}
      </>}
    </div>
  );
}

function Pipeline({ canEdit, onOpen }: any) {
  const { go, show } = useMsg();
  const [d, setD] = useState<any>(null); const [types, setTypes] = useState<any[]>([]); const [nv, setNv] = useState<any>(null);
  const load = () => go(async () => setD(await vGet('pipeline')));
  useEffect(() => { load(); api.venueEventTypes().then(setTypes).catch(() => undefined); }, []);
  return (
    <div>{show}
      {canEdit && <button type="button" className="lg-btn--ghost lg-mt-3" onClick={() => setNv({ name: '', eventTypeId: '', isMajor: false })}>New event or enquiry</button>}
      {nv && <section className="lg-venue-events__box"><div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
        <label className="lg-label">Name<input className="lg-input" value={nv.name} onChange={(e) => setNv({ ...nv, name: e.target.value })} /></label>
        <label className="lg-label">Kind of event<select className="lg-input" value={nv.eventTypeId} onChange={(e) => setNv({ ...nv, eventTypeId: e.target.value })}><option value="">Not set</option>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <label className="lg-label lg-gap-2 lg-items-center lg-venue-events__label-i1"><input type="checkbox" checked={nv.isMajor} onChange={(e) => setNv({ ...nv, isMajor: e.target.checked })} /> Major event (needs a signed contract)</label>
        <button type="button" className="lg-btn" onClick={() => go(() => vPost('', { ...nv, eventTypeId: nv.eventTypeId || null }), (r) => { setNv(null); onOpen(r.id); })}>Create</button><button type="button" className="lg-btn--ghost" onClick={() => setNv(null)}>Cancel</button></div></section>}
      {d && <div className="lg-flex lg-gap-3 lg-mt-3 lg-pb-2 lg-venue-events__pipeline-box">
        {d.stages.map((s: any) => <div key={s.code} className="lg-p-2 lg-venue-events__pipeline-box-2 lg-venue-events__div-i2">
          <div className="lg-fw-700 lg-text-brand lg-mb-2">{s.name} ({s.events.length})</div>
          {s.events.map((e: any) => <button key={e.id} type="button" onClick={() => onOpen(e.id)} className="lg-block lg-w-full lg-text-left lg-p-2 lg-mb-2 lg-pointer lg-venue-events__pipeline-btn">
            <div className="lg-fw-600">{e.name}{e.isMajor ? ' (major)' : ''}</div><div className="lg-fs-sm lg-text-muted">{e.eventNumber} {e.hirer ? `, ${e.hirer}` : ''}</div><div className="lg-fs-sm lg-text-muted">{when(e.startsAt)}</div></button>)}
        </div>)}
      </div>}
      {d?.other?.length > 0 && <div className="lg-text-muted lg-fs-md">{d.other.length} events follow their own kind of event's pipeline; open them from the event orders list or by number.</div>}
    </div>
  );
}

function EventDetail({ id, canEdit, onBack }: any) {
  const { go, setMsg, show } = useMsg();
  const [e, setE] = useState<any>(null); const [ed, setEd] = useState<any>(null);
  const [venues, setVenues] = useState<any[]>([]); const [items, setItems] = useState<any[]>([]);
  const [prop, setProp] = useState<any>(null); const [link, setLink] = useState<string | null>(null);
  const [cat, setCat] = useState<any[] | null>(null); const [run, setRun] = useState<any>(null);
  const load = () => go(async () => { const x = await vGet(id); setE(x); setEd(null); });
  useEffect(() => { load(); api.venues().then(setVenues).catch(() => undefined); vGet('catering-items?activeOnly=true').then(setItems).catch(() => undefined); }, [id]);
  if (!e) return <div>{show}Loading…</div>;
  const f = (k: string, label: string, type = 'text') => <label className="lg-label">{label}<input type={type} className="lg-input" value={ed[k] ?? ''} onChange={(x) => setEd({ ...ed, [k]: x.target.value })} /></label>;
  return (
    <div>{show}
      <button type="button" className="lg-btn--ghost lg-mt-3" onClick={onBack}>Back to the pipeline</button>
      <section className="lg-venue-events__box">
        <h3 className="lg-venue-events__h3">{e.name} ({e.eventNumber}){e.isMajor ? ', major event' : ''}</h3>
        <div className="lg-text-muted lg-fs-md">{e.eventType || 'Kind of event not set'}. {e.customer || e.contactName || 'No hirer linked'}. {e.attendees ? `${e.attendees} people.` : ''} {e.contractAcceptedAt ? `Contract signed by ${e.contractAcceptedName} on ${when(e.contractAcceptedAt)}.` : ''}</div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-mt-3">
          {e.statuses.map((s: any) => <button key={s.code} type="button" className={s.code === e.status ? 'lg-btn' : 'lg-btn--ghost'} onClick={() => canEdit && s.code !== e.status ? go(() => vPost(`${id}/status`, { status: s.code }), load) : undefined}>{s.name}{s.needsContract && e.isMajor && !e.contractAcceptedAt ? ' (needs contract)' : ''}</button>)}
        </div>
        {canEdit && !ed && <button type="button" className="lg-btn--ghost lg-mt-3" onClick={() => setEd({ ...e, startsAt: toLocal(e.startsAt), endsAt: toLocal(e.endsAt) })}>Edit the details</button>}
        {ed && <div className="lg-venue-events__box lg-venue-events__event-detail-box"><div className="lg-flex lg-gap-2 lg-wrap">
          {f('name', 'Name')}{f('contactName', 'Contact')}{f('contactPhone', 'Phone')}{f('contactEmail', 'Email')}{f('attendees', 'Numbers', 'number')}{f('startsAt', 'Starts', 'datetime-local')}{f('endsAt', 'Ends', 'datetime-local')}{f('finalNumbersCutoff', 'Final numbers by', 'date')}{f('internalTeams', 'Internal teams (comma separated)')}</div>
          {['setupNotes', 'dietaryNotes', 'staffingNotes', 'instructions'].map((k) => <label key={k} className="lg-label">{({ setupNotes: 'Room set-up', dietaryNotes: 'Dietary requirements', staffingNotes: 'Staffing', instructions: 'Special instructions' } as any)[k]}<textarea className="lg-input" value={ed[k] || ''} onChange={(x) => setEd({ ...ed, [k]: x.target.value })} /></label>)}
          <label className="lg-label lg-gap-2 lg-items-center lg-venue-events__label-i1"><input type="checkbox" checked={!!ed.overrideCutoff} onChange={(x) => setEd({ ...ed, overrideCutoff: x.target.checked })} /> Override the final numbers cut-off</label>
          <div className="lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={() => go(() => vPost('', { ...ed, id, startsAt: iso(ed.startsAt), endsAt: iso(ed.endsAt), finalNumbersCutoff: ed.finalNumbersCutoff || null }), () => { setMsg('Saved.'); load(); })}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setEd(null)}>Cancel</button></div></div>}
      </section>
      <section className="lg-venue-events__box"><h3 className="lg-venue-events__h3">Bookings</h3>
        <table className="lg-table"><tbody>{e.bookings.map((b: any) => <tr key={b.id}><td className="lg-td">{b.bookingNumber}</td><td className="lg-td">{b.venue}</td><td className="lg-td">{when(b.startAt)} to {when(b.endAt)}</td><td className="lg-td">{b.status}{b.holdExpiresAt ? `, held until ${when(b.holdExpiresAt)}` : ''}</td></tr>)}
          {!e.bookings.length && <tr><td className="lg-td lg-text-muted">No bookings yet; a proposal holds the spaces.</td></tr>}</tbody></table></section>
      <section className="lg-venue-events__box"><h3 className="lg-venue-events__h3">Proposals</h3>
        <table className="lg-table"><tbody>{e.proposals.map((p: any) => <tr key={p.id}><td className="lg-td">{p.proposalNumber}</td><td className="lg-td">{p.status}</td><td className="lg-td">{fmtMoney(p.total)}</td><td className="lg-td">expires {when(p.expiresAt)}</td><td className="lg-td">{p.acceptedName ? `accepted by ${p.acceptedName}` : ''}</td></tr>)}</tbody></table>
        {link && <div className="lg-venue-events__ok-box">Proposal sent. Its secure link, shown this once: <code className="lg-venue-events__event-detail-code">{link}</code></div>}
        {canEdit && !prop && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setProp({ validDays: 14, message: '', spaces: [{ venueId: '', startAt: toLocal(e.startsAt), endAt: toLocal(e.endsAt) }] })}>Issue a proposal</button>}
        {prop && <div className="lg-venue-events__box lg-venue-events__event-detail-box">
          {prop.spaces.map((s: any, i: number) => <div key={i} className="lg-flex lg-gap-2 lg-wrap">
            <label className="lg-label">Space<select className="lg-input" value={s.venueId} onChange={(x) => { const sp = [...prop.spaces]; sp[i] = { ...s, venueId: x.target.value }; setProp({ ...prop, spaces: sp }); }}><option value="">Choose</option>{venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
            <label className="lg-label">From<input type="datetime-local" className="lg-input" value={s.startAt} onChange={(x) => { const sp = [...prop.spaces]; sp[i] = { ...s, startAt: x.target.value }; setProp({ ...prop, spaces: sp }); }} /></label>
            <label className="lg-label">To<input type="datetime-local" className="lg-input" value={s.endAt} onChange={(x) => { const sp = [...prop.spaces]; sp[i] = { ...s, endAt: x.target.value }; setProp({ ...prop, spaces: sp }); }} /></label></div>)}
          <button type="button" className="lg-btn--ghost" onClick={() => setProp({ ...prop, spaces: [...prop.spaces, { venueId: '', startAt: '', endAt: '' }] })}>Add a space</button>
          <div className="lg-flex lg-gap-2 lg-wrap lg-mt-2"><label className="lg-label">Valid for (days)<input type="number" className="lg-input" value={prop.validDays} onChange={(x) => setProp({ ...prop, validDays: x.target.value })} /></label>
            <label className="lg-label">Message to the hirer<input className="lg-input" value={prop.message} onChange={(x) => setProp({ ...prop, message: x.target.value })} /></label></div>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => vPost(`${id}/proposals`, { ...prop, validDays: Number(prop.validDays), spaces: prop.spaces.map((s: any) => ({ venueId: s.venueId, startAt: iso(s.startAt), endAt: iso(s.endAt) })) }), (r) => { setProp(null); setLink(r.link); load(); })}>Issue and send</button><button type="button" className="lg-btn--ghost" onClick={() => setProp(null)}>Cancel</button></div></div>}
        {e.contractText && <details className="lg-mt-2"><summary>Hire contract</summary><pre className="lg-pre-wrap lg-fs-sm">{e.contractText}</pre></details>}
      </section>
      <section className="lg-venue-events__box"><h3 className="lg-venue-events__h3">Catering</h3>
        <table className="lg-table"><tbody>{e.catering.items.map((i: any) => <tr key={i.itemId}><td className="lg-td">{i.name}</td><td className="lg-td">{i.quantity} {i.pricing === 'per_head' ? 'people' : ''}</td><td className="lg-td">{fmtMoney(i.amount)}</td><td className="lg-td">{when(i.serveAt)}</td><td className={`lg-td ${(i.belowMinimum) ? 'lg-venue-events__td-i4--v1a' : ''}`}>{i.belowMinimum ? `Below the minimum of ${i.minQuantity}` : i.notes}</td></tr>)}
          <tr><td className="lg-td lg-fw-700">Total</td><td className="lg-td"></td><td className="lg-td lg-fw-700">{fmtMoney(e.catering.total)}</td><td className="lg-td" colSpan={2}></td></tr></tbody></table>
        {canEdit && !cat && items.length > 0 && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setCat(e.catering.items.map((i: any) => ({ itemId: i.itemId, quantity: i.pricing === 'per_item' ? i.quantity : '', serveAt: toLocal(i.serveAt), notes: i.notes || '' })))}>Change the catering</button>}
        {canEdit && e.catering.items.length > 0 && <button type="button" className="lg-btn--ghost lg-mt-2 lg-ml-2" onClick={() => go(() => vPost(`${id}/catering/invoice`, {}), (r) => setMsg(`Catering invoiced: ${fmtMoney(r.total)}.`))}>Invoice the catering</button>}
        {cat && <div className="lg-venue-events__box lg-venue-events__event-detail-box">
          {cat.map((c, i) => <div key={i} className="lg-flex lg-gap-2 lg-wrap">
            <label className="lg-label">Item<select className="lg-input" value={c.itemId} onChange={(x) => { const n = [...cat]; n[i] = { ...c, itemId: x.target.value }; setCat(n); }}><option value="">Choose</option>{items.map((it) => <option key={it.id} value={it.id}>{it.name} ({fmtMoney(it.price)} {it.pricing === 'per_head' ? 'a head' : 'each'})</option>)}</select></label>
            <label className="lg-label">Quantity (per item only)<input type="number" className="lg-input" value={c.quantity} onChange={(x) => { const n = [...cat]; n[i] = { ...c, quantity: x.target.value }; setCat(n); }} /></label>
            <label className="lg-label">Serve at<input type="datetime-local" className="lg-input" value={c.serveAt} onChange={(x) => { const n = [...cat]; n[i] = { ...c, serveAt: x.target.value }; setCat(n); }} /></label>
            <label className="lg-label">Notes<input className="lg-input" value={c.notes} onChange={(x) => { const n = [...cat]; n[i] = { ...c, notes: x.target.value }; setCat(n); }} /></label>
            <button type="button" className="lg-btn--ghost lg-venue-events__event-detail-btn" onClick={() => setCat(cat.filter((_, j) => j !== i))}>Remove</button></div>)}
          <button type="button" className="lg-btn--ghost" onClick={() => setCat([...cat, { itemId: '', quantity: '', serveAt: '', notes: '' }])}>Add an item</button>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => vPut(`${id}/catering`, { items: cat.filter((c) => c.itemId).map((c) => ({ ...c, serveAt: iso(c.serveAt) })), overrideCutoff: !!ed?.overrideCutoff }), () => { setCat(null); load(); })}>Save the catering</button><button type="button" className="lg-btn--ghost" onClick={() => setCat(null)}>Cancel</button></div></div>}
      </section>
      <section className="lg-venue-events__box"><h3 className="lg-venue-events__h3">Run sheet</h3>
        <table className="lg-table"><tbody>{e.runSheet.map((r: any) => <tr key={r.id}><td className="lg-td">{when(r.startsAt)}</td><td className="lg-td">{r.activity}</td><td className="lg-td">{r.responsible}</td><td className="lg-td">{canEdit && <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.veDelete(`run-items/${r.id}`), load)}>Remove</button>}</td></tr>)}</tbody></table>
        {canEdit && !run && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setRun({ startsAt: toLocal(e.startsAt), activity: '', responsible: '' })}>Add an activity</button>}
        <button type="button" className="lg-btn--ghost lg-mt-2 lg-ml-2" onClick={() => openHtml(`${id}/run-sheet`)}>Print the run sheet</button>
        {run && <div className="lg-flex lg-gap-2 lg-wrap lg-mt-2"><input type="datetime-local" className="lg-input" value={run.startsAt} onChange={(x) => setRun({ ...run, startsAt: x.target.value })} /><input className="lg-input" placeholder="Activity" value={run.activity} onChange={(x) => setRun({ ...run, activity: x.target.value })} /><input className="lg-input" placeholder="Who" value={run.responsible} onChange={(x) => setRun({ ...run, responsible: x.target.value })} />
          <button type="button" className="lg-btn" onClick={() => go(() => vPost(`${id}/run-items`, { ...run, startsAt: iso(run.startsAt) }), () => { setRun(null); load(); })}>Add</button><button type="button" className="lg-btn--ghost" onClick={() => setRun(null)}>Cancel</button></div>}
      </section>
      <section className="lg-venue-events__box"><h3 className="lg-venue-events__h3">Event order</h3>
        {e.orderNeedsReissue && <div className="lg-venue-events__ok-box lg-venue-events__event-detail-box-2">Catering, timings or arrangements have changed since the last issue. Reissue the event order.</div>}
        <table className="lg-table"><tbody>{e.orders.map((o: any) => <tr key={o.id}><td className="lg-td">Version {o.version}</td><td className="lg-td">{when(o.issuedAt)}</td><td className="lg-td">{o.sentTo}</td><td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={() => openHtml(`orders/${o.id}`)}>Open</button></td></tr>)}</tbody></table>
        {canEdit && <button type="button" className="lg-btn lg-mt-2" onClick={() => go(() => vPost(`${id}/orders`, {}), (r) => { setMsg(r.reissued ? `Reissued as version ${r.version}.` : r.version === 1 ? 'Event order issued.' : 'Nothing has changed since the last issue.'); load(); })}>{e.orders.length ? 'Reissue the event order' : 'Produce the event order'}</button>}
      </section>
      <section className="lg-venue-events__box"><h3 className="lg-venue-events__h3">History</h3>
        <table className="lg-table"><tbody>{e.log.map((l: any, i: number) => <tr key={i}><td className="lg-td">{when(l.changedAt)}</td><td className="lg-td">{l.changedBy || 'The hirer'}</td><td className="lg-td">{l.from && l.from !== l.to ? `${l.from} to ${l.to}` : l.to}</td><td className="lg-td">{l.note}</td></tr>)}</tbody></table></section>
    </div>
  );
}

function OrdersBoard({ onOpen }: any) {
  const { go, show } = useMsg(); const [rows, setRows] = useState<any[]>([]); const [team, setTeam] = useState('');
  const load = () => go(async () => setRows(await vGet(`orders${team ? `?team=${encodeURIComponent(team)}` : ''}`)));
  useEffect(() => { load(); }, []);
  return (
    <section className="lg-venue-events__box">{show}<h3 className="lg-venue-events__h3">Event orders for the teams</h3>
      <div className="lg-flex lg-gap-2 lg-items-end"><label className="lg-label">Team<input className="lg-input" value={team} onChange={(e) => setTeam(e.target.value)} /></label><button type="button" className="lg-btn--ghost" onClick={load}>Show</button></div>
      <table className="lg-table lg-mt-2"><thead><tr><th className="lg-th">Event</th><th className="lg-th">When</th><th className="lg-th">Teams</th><th className="lg-th">Latest order</th><th className="lg-th"></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="lg-td">{r.eventNumber} {r.name}</td><td className="lg-td">{when(r.startsAt)}</td><td className="lg-td">{r.internalTeams}</td><td className={`lg-td ${(r.needsReissue) ? 'lg-venue-events__td-i5--v1a' : ''}`}>{r.latest ? `Version ${r.latest.version}${r.needsReissue ? ', needs reissue' : ''}` : 'Not issued'}</td>
          <td className="lg-td">{r.latest && <button type="button" className="lg-btn--ghost" onClick={() => openHtml(`orders/${r.latest.id}`)}>Open</button>} <button type="button" className="lg-btn--ghost" onClick={() => onOpen(r.id)}>Event</button></td></tr>)}</tbody></table>
    </section>
  );
}

function Setup({ canConfig }: { canConfig: boolean }) {
  const { go, setMsg, show } = useMsg();
  const [types, setTypes] = useState<any[]>([]); const [typeId, setTypeId] = useState(''); const [pipe, setPipe] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]); const [it, setIt] = useState<any>(null); const [venues, setVenues] = useState<any[]>([]);
  const [rules, setRules] = useState<any[]>([]); const [rule, setRule] = useState<any>(null);
  const loadPipe = (t: string) => go(async () => setPipe((await vGet(`statuses${t ? `?eventTypeId=${t}` : ''}`)).map((s: any) => ({ ...s }))));
  const load = () => go(async () => { setItems(await vGet('catering-items')); setRules(await vGet('reminder-rules')); });
  useEffect(() => { api.venueEventTypes().then(setTypes).catch(() => undefined); api.venues().then(setVenues).catch(() => undefined); loadPipe(''); load(); }, []);
  const move = (i: number, d: number) => { const n = [...pipe]; const j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; setPipe(n); };
  return (
    <div>{show}
      <section className="lg-venue-events__box"><h3 className="lg-venue-events__h3">Status pipelines</h3>
        <label className="lg-label">Kind of event<select className="lg-input" value={typeId} onChange={(e) => { setTypeId(e.target.value); loadPipe(e.target.value); }}><option value="">Default for every kind</option>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <table className="lg-table"><tbody>{pipe.map((s, i) => <tr key={i}><td className="lg-td"><input className="lg-input" value={s.name} onChange={(e) => { const n = [...pipe]; n[i] = { ...s, name: e.target.value }; setPipe(n); }} /></td><td className="lg-td"><code>{s.code}</code></td>
          <td className="lg-td"><label><input type="checkbox" checked={!!s.needsContract} onChange={(e) => { const n = [...pipe]; n[i] = { ...s, needsContract: e.target.checked }; setPipe(n); }} /> Needs a contract (major events)</label></td>
          <td className="lg-td"><label><input type="checkbox" checked={!!s.isFinal} onChange={(e) => { const n = [...pipe]; n[i] = { ...s, isFinal: e.target.checked }; setPipe(n); }} /> Final</label></td>
          <td className="lg-td">{canConfig && <><button type="button" className="lg-btn--ghost" onClick={() => move(i, -1)}>Up</button> <button type="button" className="lg-btn--ghost" onClick={() => move(i, 1)}>Down</button> <button type="button" className="lg-btn--ghost" onClick={() => setPipe(pipe.filter((_, j) => j !== i))}>Remove</button></>}</td></tr>)}</tbody></table>
        {canConfig && <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn--ghost" onClick={() => { const name = 'New status'; setPipe([...pipe, { code: `status_${pipe.length + 1}`, name }]); }}>Add a status</button>
          <button type="button" className="lg-btn" onClick={() => go(() => vPut('statuses', { eventTypeId: typeId || null, statuses: pipe }), () => { setMsg('Pipeline saved.'); loadPipe(typeId); })}>Save the pipeline</button></div>}
      </section>
      <section className="lg-venue-events__box"><h3 className="lg-venue-events__h3">Catering menus</h3>
        <table className="lg-table"><tbody>{items.map((i) => <tr key={i.id}><td className="lg-td">{i.name}</td><td className="lg-td">{i.venue || 'Every venue'}</td><td className="lg-td">{i.caterer}</td><td className="lg-td">{fmtMoney(i.price)} {i.pricing === 'per_head' ? 'a head' : 'each'}</td><td className="lg-td">min {i.minQuantity}</td><td className="lg-td">{canConfig && <button type="button" className="lg-btn--ghost" onClick={() => setIt({ ...i })}>Edit</button>}</td></tr>)}</tbody></table>
        {canConfig && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setIt({ name: '', pricing: 'per_head', price: 0, minQuantity: 0, isActive: true })}>Add a menu item</button>}
        {it && <div className="lg-venue-events__box lg-venue-events__event-detail-box"><div className="lg-flex lg-gap-2 lg-wrap">
          <label className="lg-label">Name<input className="lg-input" value={it.name} onChange={(e) => setIt({ ...it, name: e.target.value })} /></label>
          <label className="lg-label">Venue<select className="lg-input" value={it.venueId || ''} onChange={(e) => setIt({ ...it, venueId: e.target.value })}><option value="">Every venue</option>{venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
          <label className="lg-label">Caterer<input className="lg-input" value={it.caterer || ''} onChange={(e) => setIt({ ...it, caterer: e.target.value })} /></label>
          <label className="lg-label">Priced<select className="lg-input" value={it.pricing} onChange={(e) => setIt({ ...it, pricing: e.target.value })}><option value="per_head">Per head</option><option value="per_item">Per item</option></select></label>
          <label className="lg-label">Price<input type="number" className="lg-input" value={it.price} onChange={(e) => setIt({ ...it, price: e.target.value })} /></label>
          <label className="lg-label">Minimum<input type="number" className="lg-input" value={it.minQuantity} onChange={(e) => setIt({ ...it, minQuantity: e.target.value })} /></label></div>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => vPost('catering-items', { ...it, venueId: it.venueId || null }), () => { setIt(null); load(); })}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setIt(null)}>Cancel</button></div></div>}
      </section>
      <section className="lg-venue-events__box"><h3 className="lg-venue-events__h3">Reminder rules</h3>
        <div className="lg-text-muted lg-fs-md">Sent once a day for live bookings the set number of days before the date, never for a cancelled booking, and kept on the booking and the hirer's notifications. Use {'{venue}'}, {'{date}'} and {'{booking}'} in the wording.</div>
        <table className="lg-table"><tbody>{rules.map((r) => <tr key={r.id}><td className="lg-td">{r.subject}</td><td className="lg-td">{r.kind.replace('_', ' ')}</td><td className="lg-td">{r.daysBefore} days before</td><td className="lg-td">{r.venue || 'Every venue'}{r.eventType ? `, ${r.eventType}` : ''}</td><td className="lg-td">{canConfig && <button type="button" className="lg-btn--ghost" onClick={() => setRule({ ...r })}>Edit</button>}</td></tr>)}</tbody></table>
        {canConfig && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setRule({ kind: 'booking', daysBefore: 7, subject: '', body: '', isActive: true })}>Add a reminder</button>}
        {rule && <div className="lg-venue-events__box lg-venue-events__event-detail-box"><div className="lg-flex lg-gap-2 lg-wrap">
          <label className="lg-label">For<select className="lg-input" value={rule.kind} onChange={(e) => setRule({ ...rule, kind: e.target.value })}>{['booking', 'insurance', 'final_numbers', 'payment', 'custom'].map((k) => <option key={k} value={k}>{k.replace('_', ' ')}</option>)}</select></label>
          <label className="lg-label">Days before<input type="number" className="lg-input" value={rule.daysBefore} onChange={(e) => setRule({ ...rule, daysBefore: e.target.value })} /></label>
          <label className="lg-label">Venue<select className="lg-input" value={rule.venueId || ''} onChange={(e) => setRule({ ...rule, venueId: e.target.value })}><option value="">Every venue</option>{venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
          <label className="lg-label">Kind of event<input className="lg-input" value={rule.eventType || ''} onChange={(e) => setRule({ ...rule, eventType: e.target.value })} /></label>
          <label className="lg-label">Subject<input className="lg-input" value={rule.subject} onChange={(e) => setRule({ ...rule, subject: e.target.value })} /></label></div>
          <label className="lg-label">Wording<textarea className="lg-input" value={rule.body} onChange={(e) => setRule({ ...rule, body: e.target.value })} /></label>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => vPost('reminder-rules', { ...rule, venueId: rule.venueId || null }), () => { setRule(null); load(); })}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setRule(null)}>Cancel</button></div></div>}
        {canConfig && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => go(() => vPost('reminders/run', {}), (r) => setMsg(`${r.sent} reminders sent.`))}>Send the reminders due today now</button>}
      </section>
    </div>
  );
}

import { IntegrationPointer } from './IntegrationPointer';
import { useEffect, useState } from 'react';
import { fmtDateTime, StatusChip } from './ui';
import { api, cc } from './api';
import { CustomerView } from './CustomerView';
import { CustomerForm } from './CustomerForm';

const CC_LABEL: Record<string, string> = { nice_cxone: 'NICE CXone', genesys_cloud: 'Genesys Cloud', teams_phone: 'Microsoft Teams Phone', replay: 'Replay (testing)' };
import './styles/screens/batch3.css';

/* =============================================================================
 * CONTACT CENTRE (CRM-01)
 *
 * The call screen the agent's workspace opens on an inbound call: the address
 * carries the caller's number and the contact id (?ccpop=1&ani=...&contactId=...),
 * the caller is matched to the customer register, and from here the agent opens
 * the customer, raises a request from the call or links an existing one, and
 * writes a wrap-up. Calls, the report and the connection settings sit beside it.
 * ========================================================================== */

const errOf = (e: any) => e?.body?.message || e?.message || String(e);
const Err = ({ e }: { e: string | null }) => (e ? <div className="lg-err" role="alert">{e}</div> : null);
const secs = (s: any) => (s == null ? '' : `${Math.floor(Number(s) / 60)}m ${Number(s) % 60}s`);

export function ContactCentre({ canEdit, canAdmin, onOpenCustomer, onCreateCustomer }: { canEdit: boolean; canAdmin: boolean; onOpenCustomer?: (id: string) => void; onCreateCustomer?: () => void }) {
  const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
  const [view, setView] = useState<'call' | 'calls' | 'report' | 'settings'>(params.has('ccpop') ? 'call' : 'calls');
  const [pop, setPop] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lookup, setLookup] = useState({ ani: params.get('ani') || '', contactId: params.get('contactId') || '' });
  const openPop = (q: any) => cc.pop(q).then((x) => { setPop(x); setErr(null); setView('call'); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { if (params.has('ccpop')) openPop({ ani: params.get('ani') || '', contactId: params.get('contactId') || '', agentId: params.get('agentId') || '', queue: params.get('queue') || '' }); }, []);
  const tabs: Array<[typeof view, string]> = [['call', 'Call screen'], ['calls', 'Calls'], ['report', 'Report']];
  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-wrap">
        {tabs.map(([k, l]) => <button key={k} aria-pressed={view === k} className={view === k ? 'lg-btn' : 'lg-btn--ghost'} onClick={() => setView(k)}>{l}</button>)}
      </div>
      <Err e={err} />
      {view === 'call' && <>
        <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3">
          <input className="lg-input" aria-label="Caller's number" placeholder="Caller's number" value={lookup.ani} onChange={(e) => setLookup({ ...lookup, ani: e.target.value })} />
          <input className="lg-input" aria-label="Contact id" placeholder="Contact id (from the phone system)" value={lookup.contactId} onChange={(e) => setLookup({ ...lookup, contactId: e.target.value })} />
          <button className="lg-btn" onClick={() => openPop(lookup)}>Find the caller</button>
        </div>
        {pop && <CallScreen pop={pop} canEdit={canEdit} onOpenCustomer={onOpenCustomer} onCreateCustomer={onCreateCustomer} onChanged={(p: any) => setPop({ ...pop, call: p })} />}
      </>}
      {view === 'calls' && <Calls onOpen={(id) => cc.call(id).then((c) => { setPop({ call: c, ani: c.ani, matches: [], match: c.customerId ? 'one' : 'none' }); setView('call'); }).catch((e) => setErr(errOf(e)))} />}
      {view === 'report' && <Report />}
      {canAdmin && <div className="lg-mt-4"><IntegrationPointer integration="contactcentre" name="The contact centre platform" /></div>}
    </div>
  );
}

function CallScreen({ pop, canEdit, onOpenCustomer, onCreateCustomer, onChanged }: any) {
  const call = pop.call;
  const [types, setTypes] = useState<any[]>([]);
  const [req, setReq] = useState<any>({ typeId: '', description: '', location: '' });
  const [linkRef, setLinkRef] = useState('');
  const [wrap, setWrap] = useState(call?.wrapUp || '');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [picked, setPicked] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [hide360, setHide360] = useState(false);
  /* Who is calling: the call's customer, else the only match, else the one
     the agent picked. An empty `picked` after closing hides the 360 view. */
  const callerId: string | null = call?.customerId || (pop.matches?.length === 1 ? pop.matches[0].id : null) || picked || null;
  useEffect(() => { api.srTypes(undefined, { selectable: true }).then(setTypes).catch(() => setTypes([])); }, []);
  const act = (p: Promise<any>, done: string) => p.then((x) => { onChanged(x.call || x); setMsg(done); setErr(null); }).catch((e) => setErr(errOf(e)));
  return (
    <div className="lg-p-4 lg-contact-centre__call-screen-box">
      <Err e={err} />{msg && <div role="status" className="lg-fs-md lg-contact-centre__call-screen-tone">{msg}</div>}
      <div className="lg-fs-base lg-mb-2">
        <b>{pop.ani || call?.ani || 'Unknown number'}</b>{call ? ` · contact ${call.contactId}${call.queue ? ` · ${call.queue}` : ''} · ` : ''}
        {call && <StatusChip label={call.status === 'ended' ? `Ended, ${secs(call.durationS)}` : call.status === 'connected' ? 'On the call' : 'Ringing'} tone={call.status === 'ended' ? 'neutral' : 'progress'} />}
      </div>
      {call?.customerId ? (
        <div className="lg-fs-base">Caller: <b>{call.customerName}</b> <button className="lg-btn--ghost" onClick={() => onOpenCustomer?.(call.customerId)}>Open in Customers</button></div>
      ) : pop.matches?.length > 1 ? (
        <div><div className="lg-fs-md lg-mb-2">This number belongs to {pop.matches.length} customers. Which is calling?</div>
          {pop.matches.map((m: any) => <div key={m.id} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-contact-centre__call-screen-box-2">
            <b>{m.name}</b><span className="lg-text-muted">{m.address || m.email || ''}</span>
            {call && canEdit ? <button className="lg-btn--ghost" onClick={() => act(cc.setCustomer(call.id, m.id), `${m.name} chosen.`)}>This one</button>
              : <button className="lg-btn--ghost" onClick={() => setPicked(m.id)}>This one</button>}
          </div>)}</div>
      ) : pop.matches?.length === 1 && !call ? (
        <div className="lg-fs-base">Caller: <b>{pop.matches[0].name}</b> <button className="lg-btn--ghost" onClick={() => onOpenCustomer?.(pop.matches[0].id)}>Open in Customers</button></div>
      ) : (
        <div className="lg-fs-md">No customer has this number.{' '}
          {canEdit && <button className="lg-btn--ghost" onClick={() => setCreating(true)}>Create a customer with this number</button>}{' '}
          or <button className="lg-btn--ghost" onClick={() => onCreateCustomer?.()}>search the customer register</button>.</div>
      )}
      {call && canEdit && <>
        <h4 className="lg-fs-base lg-contact-centre__call-screen-heading">Raise a service request from this call</h4>
        <div className="lg-flex lg-gap-2 lg-wrap">
          <select className="lg-input" aria-label="Request type" value={req.typeId} onChange={(e) => setReq({ ...req, typeId: e.target.value })}><option value="">Request type</option>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          <input className="lg-input" aria-label="Location" placeholder="Location" value={req.location} onChange={(e) => setReq({ ...req, location: e.target.value })} />
          <input className="lg-input lg-flex-1 lg-contact-centre__input-i1" aria-label="What the caller said" placeholder="What the caller said" value={req.description} onChange={(e) => setReq({ ...req, description: e.target.value })} />
          <button className="lg-btn" onClick={() => act(cc.createRequest(call.id, { ...req, locationKind: req.location ? 'address' : undefined }), 'Request raised and linked to the call.')}>Create service request from this call</button>
        </div>
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <input className="lg-input" aria-label="Existing request id" placeholder="Or link an existing request (its id)" value={linkRef} onChange={(e) => setLinkRef(e.target.value.trim())} />
          <button className="lg-btn--ghost" onClick={() => act(cc.linkRequest(call.id, linkRef), 'Call linked to the request.')}>Link</button>
        </div>
        {call.requests?.length > 0 && <div className="lg-fs-md lg-mt-2">On this call: {call.requests.map((r: any) => `${r.reference} (${r.how})`).join(', ')}</div>}
        <h4 className="lg-fs-base lg-contact-centre__call-screen-heading">Wrap-up</h4>
        <div className="lg-flex lg-gap-2">
          <textarea className="lg-input lg-flex-1 lg-contact-centre__call-screen-textarea" aria-label="Wrap-up note" value={wrap} onChange={(e) => setWrap(e.target.value)} />
          <button className="lg-btn--ghost" onClick={() => act(cc.wrapUp(call.id, wrap), 'Wrap-up saved.')}>Save wrap-up</button>
          {call.status !== 'ended' && <button className="lg-btn--ghost" onClick={() => act(cc.end(call.id), 'Call ended and logged.')}>End and log the call</button>}
        </div>
      </>}
      {/* THE SCREEN POP OPENS THE CUSTOMER 360 VIEW (CRM-01). One match, or the
          one the agent picks, and the caller's whole record is right here under
          the call controls, so nobody has to leave the call to look them up. */}
      {callerId && hide360 && <button className="lg-btn--ghost lg-mt-3" onClick={() => setHide360(false)}>Show the customer's 360 view</button>}
      {callerId && !hide360 && <div>
        <CustomerView key={callerId} customerId={callerId} onClose={() => setHide360(true)}
          onEdit={() => onOpenCustomer?.(callerId)} onProperties={() => onOpenCustomer?.(callerId)} />
      </div>}
      {creating && !callerId && <div>
        <CustomerForm customerId={null} initialPhone={pop.ani || call?.ani || ''} onClose={() => setCreating(false)} onSaved={(m: string) => setMsg(m)}
          onCreated={(id: string, name: string) => {
            setCreating(false);
            if (call && canEdit) act(cc.setCustomer(call.id, id), `${name} created and linked to the call.`);
            else { setPicked(id); setMsg(`${name} created.`); }
          }} />
      </div>}
    </div>
  );
}

function Calls({ onOpen }: { onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { cc.calls().then(setRows).catch((e) => setErr(errOf(e))); }, []);
  return <div><Err e={err} />
    <table className="lg-table"><thead><tr>{['Started', 'Number', 'Customer', 'Agent', 'Queue', 'Length', 'Requests', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
      <tbody>{(rows || []).map((r) => <tr key={r.id}><td className="lg-td">{fmtDateTime(r.startedAt)}</td><td className="lg-td">{r.ani}</td><td className="lg-td">{r.customerName || ''}</td><td className="lg-td">{r.agentName || ''}</td>
        <td className="lg-td">{r.queue || ''}</td><td className="lg-td">{secs(r.durationS)}</td><td className="lg-td">{r.requests}</td><td className="lg-td"><button className="lg-btn--ghost" onClick={() => onOpen(r.id)}>Open</button></td></tr>)}
        {rows && !rows.length && <tr><td className="lg-td lg-text-muted" colSpan={8}>No calls yet.</td></tr>}</tbody></table></div>;
}

function Report() {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { cc.report({}).then(setR).catch((e) => setErr(errOf(e))); }, []);
  if (!r) return <Err e={err} />;
  const tbl = (title: string, rows: any[]) => <div className="lg-mt-3"><h4 className="lg-fs-base lg-contact-centre__report-heading">{title}</h4>
    <table className="lg-table"><thead><tr>{['', 'Calls', 'With a request', 'First contact resolved', 'Average length'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
      <tbody>{rows.map((x: any) => <tr key={x.name}><td className="lg-td">{x.name}</td><td className="lg-td">{x.calls}</td><td className="lg-td">{x.withRequests}</td><td className="lg-td">{x.firstContactResolved}</td><td className="lg-td">{secs(x.avgSeconds)}</td></tr>)}</tbody></table></div>;
  return <div><div className="lg-fs-md">{r.total.calls} calls, {r.total.withRequests} with a request, first contact resolution {r.total.firstContactResolvedPercent == null ? 'not yet measurable' : `${r.total.firstContactResolvedPercent}%`}.</div>
    {tbl('By queue', r.byQueue)}{tbl('By agent', r.byAgent)}</div>;
}

/** The connection to the contact centre platform, shown in Administration, Integrations. */
export function ContactCentreSettings() {
  const [c, setC] = useState<any>(null);
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { cc.config().then((x) => { setC(x); setF({ provider: x.provider, isEnabled: x.isEnabled, region: x.region || '', businessUnit: x.businessUnit || '', apiBase: x.apiBase || '', authUrl: x.authUrl || '', clientId: x.clientId || '', queues: (x.queues || []).join(', '), clickToDial: x.clickToDial }); }).catch((e) => setErr(errOf(e))); }, []);
  if (!c) return <Err e={err} />;
  const field = (k: string, label: string, type = 'text') => <label className="lg-block lg-contact-centre__settings-label"><div className="lg-label">{label}</div><input type={type} className="lg-input" value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  return <div className="lg-contact-centre__settings-max-w-640">
    <div className="lg-fs-md lg-text-muted lg-mb-2">Connect the council's contact centre platform. NICE CXone, Genesys Cloud and Microsoft Teams Phone are supported; "replay" plays CXone's events back for testing and demonstrations. The secrets are sealed and never shown again. In CXone, set the agent's custom workspace to open this server's staff app at <code>/?ccpop=1&amp;ani={'{ANI}'}&amp;contactId={'{ContactID}'}</code>, and post contact events to <code>/api/cc/events</code> signed with the event secret.</div>
    <Err e={err} />{msg && <div role="status" className="lg-fs-md lg-contact-centre__call-screen-tone">{msg}</div>}
    <label className="lg-block lg-contact-centre__settings-label"><div className="lg-label">Platform</div><select className="lg-input" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })}>{c.providers.map((p: string) => <option key={p} value={p}>{CC_LABEL[p] || p}</option>)}</select></label>
    <label className="lg-fs-md"><input type="checkbox" checked={!!f.isEnabled} onChange={(e) => setF({ ...f, isEnabled: e.target.checked })} /> Connected</label>
    {field('region', f.provider === 'genesys_cloud' ? 'Region (mypurecloud.com.au for Australia)' : 'Region (for example au1)')}{field('businessUnit', f.provider === 'teams_phone' ? 'Microsoft Entra tenant id' : 'Business unit')}{field('authUrl', 'Token address (https)')}{field('apiBase', 'API address (https)')}{field('clientId', 'API client id')}
    {field('clientSecret', c.hasClientSecret ? 'API client secret (stored, type to replace)' : 'API client secret', 'password')}
    {field('webhookSecret', c.hasWebhookSecret ? 'Event signing secret (stored, type to replace)' : 'Event signing secret', 'password')}
    {field('queues', 'Queues to listen to, separated by commas (empty for all)')}
    <label className="lg-fs-md"><input type="checkbox" checked={!!f.clickToDial} onChange={(e) => setF({ ...f, clickToDial: e.target.checked })} /> Click to dial from customer phone numbers</label>
    <div className="lg-flex lg-gap-2 lg-mt-3">
      <button className="lg-btn" onClick={() => cc.saveConfig({ ...f, queues: String(f.queues || '').split(',').map((x: string) => x.trim()).filter(Boolean) }).then((x) => { setC(x); setMsg('Saved.'); setErr(null); }).catch((e) => setErr(errOf(e)))}>Save</button>
      <button className="lg-btn--ghost" onClick={() => cc.test().then((r) => { setMsg(r.note); setErr(r.ok ? null : r.note); }).catch((e) => setErr(errOf(e)))}>Test connection</button>
    </div>
    {c.lastTestAt && <div className="lg-fs-sm lg-text-muted lg-mt-2">Last tested {fmtDateTime(c.lastTestAt)}: {c.lastTestNote}</div>}
  </div>;
}

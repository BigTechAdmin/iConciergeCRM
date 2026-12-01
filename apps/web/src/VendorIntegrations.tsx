import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtDateTime } from './ui';
import { PasswordInput } from './PasswordInput';

/* =============================================================================
 * BING MAIL, EFTSURE AND CREDIT SENSE (build 39, Changes for Claude version 9).
 *
 * The three settings panels on Administration, Integrations, and the bank
 * verification card shown on a supplier. The API key is entered here and is
 * never shown again: the server only says whether one is saved.
 * ========================================================================== */

type Msg = { ok: boolean; text: string } | null;

function useVendor(code: string) {
  const [s, setS] = useState<any>(null);
  const [key, setKey] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.vendorSettings(code).then(setS).catch((e: any) => setMsg({ ok: false, text: String(e?.message || e) })); }, [code]);
  async function save(patch: any) {
    setMsg(null); setBusy(true);
    try { const r = await api.vendorSave(code, { ...patch, apiKey: key || undefined }); setS(r); setKey(''); setMsg({ ok: true, text: 'Saved.' }); }
    catch (e: any) { setMsg({ ok: false, text: String(e?.message || e) }); }
    finally { setBusy(false); }
  }
  async function test() {
    setMsg({ ok: true, text: 'Testing the connection…' }); setBusy(true);
    try { const r = await api.vendorTest(code); setMsg({ ok: !!r.ok, text: r.message }); setS(await api.vendorSettings(code)); }
    catch (e: any) { setMsg({ ok: false, text: String(e?.message || e) }); }
    finally { setBusy(false); }
  }
  return { s, setS, key, setKey, msg, setMsg, busy, save, test };
}

function KeyField({ id, label, v }: { id: string; label: string; v: ReturnType<typeof useVendor> }) {
  return (<>
    <label className="lg-label" htmlFor={id}>{label}</label>
    <PasswordInput id={id} type="password" className="lg-input" value={v.key} onChange={(e) => v.setKey(e.target.value)} autoComplete="off"
      placeholder={v.s?.hasKey ? 'Saved. Leave blank to keep it' : 'Paste the key'} />
    {v.s?.keyUnreadable && <div className="lg-err" role="alert">A key is saved but this server cannot read it (the keyring has changed). Enter it again.</div>}
  </>);
}

function Status({ v }: { v: ReturnType<typeof useVendor> }) {
  return (<>
    {v.msg && <div role="status" className={`lg-fs-md lg-mt-2 ${v.msg.ok ? 'lg-text-success' : 'lg-err'}`}>{v.msg.text}</div>}
    {v.s?.lastTestAt && <div className="lg-hint">Last connection test {fmtDateTime(v.s.lastTestAt)}: {v.s.lastTestOk ? 'worked' : 'failed'}{v.s.lastTestMessage ? `. ${v.s.lastTestMessage}` : ''}</div>}
  </>);
}

export function BingMailPanel({ canConfig }: { canConfig: boolean }) {
  const v = useVendor('bingmail');
  const [addr, setAddr] = useState('');
  const [addrOut, setAddrOut] = useState<string | null>(null);
  const [refs, setRefs] = useState('');
  const [letters, setLetters] = useState<any[] | null>(null);
  const [events, setEvents] = useState<any[] | null>(null);
  const [note, setNote] = useState<Msg>(null);
  const [file, setFile] = useState<{ name: string; contentBase64: string } | null>(null);
  const loadEvents = () => api.bingEvents().then(setEvents).catch(() => setEvents([]));
  useEffect(() => { if (v.s?.enabled) loadEvents(); }, [v.s?.enabled]);
  if (!v.s) return <div className="lg-text-muted lg-fs-md">{v.msg?.text || 'Loading…'}</div>;
  const off = v.s.enabled !== true;
  const noRefs = refs.trim() === '';
  const noFile = file === null;
  const run = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setNote(null);
    try { const r = await fn(); setNote({ ok: true, text: ok(r) }); } catch (e: any) { setNote({ ok: false, text: String(e?.message || e) }); }
  };
  return (
    <div className="lg-panel lg-p-4">
      <p className="lg-fs-md lg-mt-0">
        Bing prints and posts letters and notices for the council, or emails them, and reports what came back. Bing Customer Service
        (customerservice@bingmail.com.au, 1300 309 800) enables the API for the council's account and issues the API key.
      </p>
      <label className="lg-label" htmlFor="bing-account">Bing account code</label>
      <input id="bing-account" className="lg-input" value={v.s.account} placeholder="ABC12345" disabled={!canConfig} onChange={(e) => v.setS({ ...v.s, account: e.target.value })} />
      <KeyField id="bing-key" label="API key" v={v} />
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={!!v.s.useForNotices} disabled={!canConfig} onChange={(e) => v.setS({ ...v.s, useForNotices: e.target.checked })} /> Mark rates notices returned, or posted after a failed email, when Bing reports them (matched by notice number)</label>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={!!v.s.enabled} disabled={!canConfig} onChange={(e) => v.setS({ ...v.s, enabled: e.target.checked })} /> Use Bing Mail</label>
      {canConfig && <div className="lg-flex lg-gap-2 lg-mt-3">
        <button className="lg-btn" disabled={v.busy} onClick={() => v.save({ account: v.s.account, useForNotices: v.s.useForNotices, enabled: v.s.enabled })}>Save</button>
        <button className="lg-btn--ghost" title={off ? 'Switch Bing Mail on and save first.' : undefined} disabled={v.busy || off} onClick={v.test}>Test the connection</button>
        {v.s.hasKey && <button className="lg-btn--ghost" disabled={v.busy} onClick={() => v.save({ clearKey: true })}>Remove the key</button>}
      </div>}
      <Status v={v} />

      <h3 className="lg-booking-section">1. EasyPost Address Check</h3>
      <label className="lg-label" htmlFor="bing-addr">An address, one line each (name, street, suburb state postcode)</label>
      <textarea id="bing-addr" className="lg-input" rows={3} value={addr} onChange={(e) => setAddr(e.target.value)} placeholder={'Mr A Sample\n1 Sample Street\nSUBURB NSW 2000'} />
      <button className="lg-btn--ghost" title={off ? 'Switch Bing Mail on first.' : undefined} disabled={off} onClick={async () => { setAddrOut('Checking…'); try { const r = await api.bingAddressCheck(addr.split(/\r?\n/)); setAddrOut(r.message); } catch (e: any) { setAddrOut(String(e?.message || e)); } }}>Check the address</button>
      {addrOut && <div className="lg-fs-md lg-mt-2" role="status">{addrOut}</div>}

      <h3 className="lg-booking-section">2. Returned Mail Listing and 3. Failover Listing</h3>
      <p className="lg-fs-sm lg-text-muted lg-mt-0">Bing keeps a list of letters returned by the carrier and of emails that failed and were posted instead. Bringing each list in clears it at Bing, so it is kept here. Bing asks for these to be read no more than once or twice a day.</p>
      <div className="lg-flex lg-gap-2">
        <button className="lg-btn--ghost" title={off ? 'Switch Bing Mail on first.' : undefined} disabled={off} onClick={() => run(() => api.bingFetch('returned'), (r) => `${r.new} returned letter${r.new === 1 ? '' : 's'} brought in${r.matchedNotices ? `, ${r.matchedNotices} matched to rates notices` : ''}.`).then(loadEvents)}>Bring in returned mail</button>
        <button className="lg-btn--ghost" title={off ? 'Switch Bing Mail on first.' : undefined} disabled={off} onClick={() => run(() => api.bingFetch('failover'), (r) => `${r.new} failover${r.new === 1 ? '' : 's'} brought in${r.matchedNotices ? `, ${r.matchedNotices} matched to rates notices` : ''}.`).then(loadEvents)}>Bring in failovers</button>
      </div>
      {note && <div role="status" className={`lg-fs-md lg-mt-2 ${note.ok ? 'lg-text-success' : 'lg-err'}`}>{note.text}</div>}
      {events && events.length > 0 && <table className="lg-table lg-mt-2"><thead><tr><th>Kind</th><th>Reference</th><th>Reason</th><th>When</th><th>Notice</th></tr></thead>
        <tbody>{events.slice(0, 50).map((e) => <tr key={e.id}><td>{e.kind === 'returned' ? 'Returned' : 'Failover'}</td><td>{e.customerReference || ''}</td><td>{e.reason || ''}</td><td>{e.eventAt ? fmtDate(e.eventAt) : ''}</td><td>{e.matchedNotice ? 'Matched' : ''}</td></tr>)}</tbody></table>}

      <h3 className="lg-booking-section">4. JSON Mailing Queries</h3>
      <label className="lg-label" htmlFor="bing-refs">Letter references (separated by spaces or commas)</label>
      <input id="bing-refs" className="lg-input" value={refs} onChange={(e) => setRefs(e.target.value)} />
      <div className="lg-flex lg-gap-2">
        <button className="lg-btn--ghost" title={off ? 'Switch Bing Mail on first.' : noRefs ? 'Enter a reference first.' : undefined} disabled={off || noRefs} onClick={async () => { try { setLetters(await api.bingLetterStatus(refs.split(/[\s,]+/).filter(Boolean))); } catch (e: any) { setNote({ ok: false, text: String(e?.message || e) }); } }}>Letter status</button>
        <button className="lg-btn--ghost" title={off ? 'Switch Bing Mail on first.' : undefined} disabled={off} onClick={() => run(() => api.bingUploads(), (r) => r.length ? `Recent uploads: ${r.slice(0, 5).map((u: any) => `${u.epid} (${u.letters} letter${u.letters === 1 ? '' : 's'}${u.uploaded ? `, ${fmtDate(u.uploaded)}` : ''})`).join('; ')}.` : 'No uploads yet.')}>Recent uploads</button>
      </div>
      {letters && (letters.length ? <table className="lg-table lg-mt-2"><thead><tr><th>Reference</th><th>Status</th><th>Sent by</th><th>Received</th></tr></thead>
        <tbody>{letters.map((l) => <tr key={l.ref}><td>{l.ref}</td><td>{l.status}{l.failover ? ' (failover)' : ''}</td><td>{l.transport}</td><td>{l.received ? fmtDateTime(l.received) : ''}</td></tr>)}</tbody></table>
        : <div className="lg-hint">Bing knows none of those references.</div>)}

      <h3 className="lg-booking-section">5. EasyPost Direct Upload</h3>
      <p className="lg-fs-sm lg-text-muted lg-mt-0">Send a PDF to Bing. Bing reads the addresses off the document, and the mailing is held in the Bing customer portal until it is released there.</p>
      {canConfig && <div className="lg-flex lg-gap-2 lg-items-center lg-wrap">
        <input type="file" accept="application/pdf" aria-label="PDF to send to Bing" onChange={(e) => { const f = e.target.files?.[0]; if (!f) { setFile(null); return; } const rd = new FileReader(); rd.onload = () => setFile({ name: f.name.replace(/[^A-Za-z0-9 _\-.]/g, '_'), contentBase64: String(rd.result).replace(/^data:[^,]*,/, '') }); rd.onerror = () => setNote({ ok: false, text: `"${f.name}" could not be read.` }); rd.readAsDataURL(f); }} />
        <button className="lg-btn--ghost" title={off ? 'Switch Bing Mail on first.' : noFile ? 'Choose a PDF first.' : undefined} disabled={off || noFile} onClick={() => run(() => api.bingUpload({ title: file?.name, files: [file] }), (r) => `Sent to Bing as upload ${r.epid}. It is held in the Bing customer portal until released.`)}>Send to Bing</button>
      </div>}
    </div>
  );
}

export function BankVerifyPanel({ code, canConfig }: { code: 'eftsure' | 'creditsense'; canConfig: boolean }) {
  const v = useVendor(code);
  if (!v.s) return <div className="lg-text-muted lg-fs-md">{v.msg?.text || 'Loading…'}</div>;
  const name = code === 'eftsure' ? 'EftSure' : 'Credit Sense';
  const isOff = v.s.enabled !== true;
  return (
    <div className="lg-panel lg-p-4">
      <p className="lg-fs-md lg-mt-0">
        {code === 'eftsure'
          ? 'EftSure checks a supplier\'s BSB, account number and account name against its ABN and business name before the council pays it.'
          : 'Credit Sense verifies a bank account through the account holder\'s own bank: they open a link, sign in to their bank and choose the account. Use it for a resident\'s direct debit, or a supplier\'s bank details.'}
        {' '}{name} gives its customers the API address, the paths to use and an API key; enter them here.
      </p>
      <label className="lg-label" htmlFor={`${code}-base`}>API address</label>
      <input id={`${code}-base`} className="lg-input" value={v.s.apiBase} disabled={!canConfig} placeholder={code === 'eftsure' ? 'https://api.eftsure.com.au' : 'https://api.creditsense.com.au'} onChange={(e) => v.setS({ ...v.s, apiBase: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor={`${code}-vp`}>Verification path</label>
          <input id={`${code}-vp`} className="lg-input" value={v.s.verifyPath} disabled={!canConfig} placeholder="/path/given/by/the/provider" onChange={(e) => v.setS({ ...v.s, verifyPath: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={`${code}-rp`}>Result path</label>
          <input id={`${code}-rp`} className="lg-input" value={v.s.resultPath} disabled={!canConfig} placeholder="/path/{reference}" onChange={(e) => v.setS({ ...v.s, resultPath: e.target.value })} /></div>
      </div>
      <div className="lg-hint">The address must be on {name}'s own domain. In the result path, {'{reference}'} is replaced by the reference {name} returns.</div>
      <KeyField id={`${code}-key`} label="API key" v={v} />
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={!!v.s.blockUnverified} disabled={!canConfig} onChange={(e) => v.setS({ ...v.s, blockUnverified: e.target.checked })} /> Leave suppliers whose current bank details are not verified out of payment runs</label>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={!!v.s.enabled} disabled={!canConfig} onChange={(e) => v.setS({ ...v.s, enabled: e.target.checked })} /> Use {name}</label>
      {canConfig && <div className="lg-flex lg-gap-2 lg-mt-3">
        <button className="lg-btn" disabled={v.busy} onClick={() => v.save({ apiBase: v.s.apiBase, verifyPath: v.s.verifyPath, resultPath: v.s.resultPath, blockUnverified: v.s.blockUnverified, enabled: v.s.enabled })}>Save</button>
        <button className="lg-btn--ghost" title={isOff ? `Switch ${name} on and save first.` : undefined} disabled={v.busy || isOff} onClick={v.test}>Test the connection</button>
        {v.s.hasKey && <button className="lg-btn--ghost" disabled={v.busy} onClick={() => v.save({ clearKey: true })}>Remove the key</button>}
      </div>}
      <Status v={v} />
      <div className="lg-hint lg-mt-3">Each supplier's bank details are verified from the supplier's record (Accounts Payable, Suppliers), and a payment run shows which suppliers' current details are verified.</div>
    </div>
  );
}

/** On a supplier or a direct debit: whether its current bank details are verified, and how to verify them. */
export function BankVerificationCard({ kind, id, canVerify }: { kind: 'supplier' | 'direct_debit'; id: string; canVerify: boolean }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api.bankChecks(kind, id).then((r) => { setD(r); setErr(null); }).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [kind, id]);
  const go = async (fn: () => Promise<any>) => { setBusy(true); setErr(null); try { setD(await fn()); } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); } };
  if (!d) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  const noteShort = note.trim().length < 5;
  const label = (p: string) => (p === 'eftsure' ? 'EftSure' : p === 'creditsense' ? 'Credit Sense' : 'An officer');
  return (
    <div className="lg-panel lg-p-3 lg-mt-3">
      <div className="lg-fw-700 lg-text-brand lg-mb-1">Bank details verification</div>
      {!d.hasDetails ? <div className="lg-text-muted lg-fs-md">No bank details are recorded yet.</div>
        : d.verified ? <div className="lg-fs-md lg-text-success">Verified by {label(d.verifiedBy)}{d.verifiedAt ? ` on ${fmtDate(d.verifiedAt)}` : ''}.</div>
          : <div className="lg-fs-md">The current bank details are not verified{d.checks.length ? ' (earlier checks were for different details, or did not pass)' : ''}.</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {canVerify && d.hasDetails && !d.verified && <>
        <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap">
          {kind === 'supplier' && <button className="lg-btn--ghost" disabled={busy} onClick={() => go(() => api.bankVerify(kind, id, 'eftsure'))}>Verify with EftSure</button>}
          <button className="lg-btn--ghost" disabled={busy} onClick={() => go(() => api.bankVerify(kind, id, 'creditsense'))}>Verify with Credit Sense</button>
        </div>
        <label className="lg-label" htmlFor={`bv-note-${id}`}>Or record how you confirmed them</label>
        <div className="lg-flex lg-gap-2">
          <input id={`bv-note-${id}`} className="lg-input lg-m-0" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Rang the supplier on the number on file and confirmed BSB and account" />
          <button className="lg-btn--ghost" title={noteShort ? 'Say how the details were confirmed first.' : undefined} disabled={busy || noteShort} onClick={() => go(() => api.bankVerifyManual(kind, id, note)).then(() => setNote(''))}>Record</button>
        </div>
      </>}
      {d.checks.length > 0 && <table className="lg-table lg-mt-2"><thead><tr><th>When</th><th>By</th><th>Account</th><th>Result</th><th /></tr></thead>
        <tbody>{d.checks.slice(0, 10).map((c: any) => <tr key={c.id}>
          <td>{fmtDateTime(c.requestedAt)}</td><td>{label(c.provider)}</td><td>{c.bsb || ''}{c.accountLast4 ? ` …${c.accountLast4}` : ''}{c.currentDetails ? '' : ' (old details)'}</td>
          <td>{c.status === 'verified' ? 'Verified' : c.status === 'mismatch' ? 'Did not match' : c.status === 'failed' ? 'Failed' : 'Waiting'}{c.message ? `. ${c.message}` : ''}{c.linkUrl ? <> <a href={c.linkUrl} target="_blank" rel="noreferrer">Link for the account holder</a></> : null}</td>
          <td>{c.status === 'pending' && c.provider !== 'manual' && <button className="lg-btn--ghost lg-fs-sm" disabled={busy} onClick={() => go(() => api.bankCheckRefresh(c.id))}>Check again</button>}</td>
        </tr>)}</tbody></table>}
    </div>
  );
}

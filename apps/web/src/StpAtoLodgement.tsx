import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { useDialog } from './Dialog';
import { PasswordInput } from './PasswordInput';
import { DateInput } from './DateInput';
import './styles/screens/batch1.css';

/* =============================================================================
 * STP PHASE 2 LODGED THROUGH TO THE ATO (WP08.03, WP08.20)
 *
 * The channel (BTC's software ID, its machine credential, the ATO endpoints,
 * the council's notification to the ATO, and BTC's conformance pass for
 * production), the declaration a payer's nominated person makes before
 * anything is sent, and each lodgement with what the ATO answered.
 * ========================================================================== */
const fileToBase64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(f); });
export const LODGEMENT_STATUS: Record<string, string> = { queued: 'Waiting to send', sending: 'Sending', received: 'Received by the ATO', partial: 'Received, some payees rejected', rejected: 'Rejected by the ATO', failed: 'Did not reach the ATO' };

/** `inIntegrations`: the settings are shown open, as the panel in Administration,
 *  Integrations. Without it (the Single Touch Payroll screen) only the status
 *  line shows, with the way to the settings. */
export function SbrChannelPanel({ canLodge, onChange, inIntegrations = false }: { canLodge: boolean; onChange?: (s: any) => void; inIntegrations?: boolean }) {
  const [s, setS] = useState<any | null>(null);
  const [open, setOpen] = useState(inIntegrations);
  const [f, setF] = useState<any>({});
  const [cred, setCred] = useState<any>({ format: 'ato_keystore', password: '', alias: '', text: '' });
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => api.stpSbrSettings().then((r) => { setS(r); setF({ softwareId: r.softwareId, softwareVersion: r.softwareVersion, sbrEndpoint: r.sbrEndpoint, stsEndpoint: r.stsEndpoint, clientNotifiedOn: r.clientNotifiedOn || '', conformancePassedOn: r.conformancePassedOn || '', conformanceReference: r.conformanceReference, environment: r.environment, enabled: r.enabled }); onChange?.(r); }).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); }, []);
  async function save(extra: any = {}) {
    setErr(null); setMsg(null);
    try { const r = await api.stpSaveSbrSettings({ ...f, ...extra }); setS(r); onChange?.(r); setMsg('Saved.'); }
    catch (e: any) { setErr(e.message); }
  }
  async function loadCredential(file?: File | null) {
    setErr(null); setMsg(null);
    try {
      const credential: any = { format: cred.format, password: cred.password || null, alias: cred.alias || null };
      if (file) credential.base64 = await fileToBase64(file); else credential.text = cred.text;
      const r = await api.stpSaveSbrSettings({ credential }); setS(r); onChange?.(r); setCred({ ...cred, password: '', text: '' }); setMsg('The machine credential is loaded and sealed.');
    } catch (e: any) { setErr(e.message); }
  }
  if (!s) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  return (
    <div className="lg-mb-4 lg-stp-ato-lodgement__box-bg-white-bordered">
      <div className="lg-flex lg-items-center lg-gap-3 lg-wrap">
        <div className="lg-fw-700 lg-fs-base">Lodging through to the ATO</div>
        <span className={`lg-fs-md ${(s.readiness.ready) ? 'lg-stp-ato-lodgement__span-i1--v1a' : 'lg-stp-ato-lodgement__span-i1--v1b'}`}>{s.readiness.ready ? `Ready: iConciergeCRM lodges to ${s.environment === 'production' ? 'the ATO (production)' : 'the ATO\'s test environment (EVTE)'}.` : 'Not set up yet: pay events are lodged through the council\'s own channel and recorded here.'}</span>
        {inIntegrations ? null : <button type="button" className="lg-btn--ghost lg-ml-auto" onClick={() => { try { window.dispatchEvent(new CustomEvent('lgerp:open-module', { detail: { nav: 'integrations', tab: 'stp' } })); } catch { /* no window */ } }}>Set up the channel in Integrations</button>}
      </div>
      {open && inIntegrations && <div className="lg-mt-3">
        {msg && <div role="status" className="lg-fs-md lg-mb-2">{msg}</div>}
        {err && <div className="lg-err" role="alert">{err}</div>}
        <ul className="lg-fs-md lg-pl-5 lg-stp-ato-lodgement__list-spaced">{s.readiness.items.map((i: any) => <li key={i.key} className={`${(i.ok) ? 'lg-stp-ato-lodgement__li-i2--v1a' : 'lg-stp-ato-lodgement__li-i2--v1b'}`}>{i.ok ? 'Done: ' : 'Still to do: '}{i.text}</li>)}</ul>
        {canLodge && <>
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
            <label className="lg-label">Software ID<input className="lg-input" value={f.softwareId || ''} onChange={(e) => setF({ ...f, softwareId: e.target.value })} /></label>
            <label className="lg-label">Version<input className="lg-input lg-stp-ato-lodgement__input-w100" value={f.softwareVersion || ''} onChange={(e) => setF({ ...f, softwareVersion: e.target.value })} /></label>
            <label className="lg-label lg-flex-1" >ATO SBR endpoint<input className="lg-input" value={f.sbrEndpoint || ''} onChange={(e) => setF({ ...f, sbrEndpoint: e.target.value })} /></label>
            <label className="lg-label lg-flex-1" >ATO security token service<input className="lg-input" value={f.stsEndpoint || ''} onChange={(e) => setF({ ...f, stsEndpoint: e.target.value })} /></label>
          </div>
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
            <label className="lg-label">Council notified the ATO on<DateInput type="date" className="lg-input" value={f.clientNotifiedOn || ''} onChange={(e) => setF({ ...f, clientNotifiedOn: e.target.value })} /></label>
            <label className="lg-label">BTC passed conformance on<DateInput type="date" className="lg-input" value={f.conformancePassedOn || ''} onChange={(e) => setF({ ...f, conformancePassedOn: e.target.value })} /></label>
            <label className="lg-label">ATO conformance reference<input className="lg-input" value={f.conformanceReference || ''} onChange={(e) => setF({ ...f, conformanceReference: e.target.value })} /></label>
            <label className="lg-label">Environment<select className="lg-input" value={f.environment} onChange={(e) => setF({ ...f, environment: e.target.value })}><option value="evte">ATO test environment (EVTE)</option><option value="production">Production</option></select></label>
            <label className="lg-fs-md"><input type="checkbox" checked={!!f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Lodge through iConciergeCRM</label>
            <button className="lg-btn" onClick={() => save()}>Save the channel</button>
          </div>
          <div className="lg-mt-3 lg-fw-600 lg-fs-md lg-text-brand">Machine credential</div>
          <div className="lg-fs-md lg-text-muted lg-stp-ato-lodgement__box-spaced">{s.credential ? `${s.credential.subject}, valid to ${s.credential.notAfter}. Stored sealed; it is never shown again.` : 'None loaded. BTC\'s machine credential comes from the ATO through Relationship Authorisation Manager.'}</div>
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
            <label className="lg-label">Form<select className="lg-input" value={cred.format} onChange={(e) => setCred({ ...cred, format: e.target.value })}><option value="ato_keystore">ATO keystore file</option><option value="pem">Certificate and key (PEM)</option></select></label>
            <label className="lg-label">Password<PasswordInput type="password" autoComplete="new-password" className="lg-input" value={cred.password} onChange={(e) => setCred({ ...cred, password: e.target.value })} /></label>
            {cred.format === 'ato_keystore' && <label className="lg-label">Credential name (if several)<input className="lg-input" value={cred.alias} onChange={(e) => setCred({ ...cred, alias: e.target.value })} /></label>}
            {cred.format === 'ato_keystore'
              ? <label className="lg-fs-md">Keystore file <input type="file" accept=".xml,application/xml,text/xml" onChange={(e) => { const x = e.target.files?.[0]; if (x) loadCredential(x); e.target.value = ''; }} /></label>
              : <><textarea aria-label="Certificate and private key as PEM text" className="lg-input lg-fs-xs lg-stp-ato-lodgement__textarea-w340-h70" value={cred.text} onChange={(e) => setCred({ ...cred, text: e.target.value })} /><button className="lg-btn--ghost" onClick={() => loadCredential(null)}>Load the credential</button></>}
          </div>
        </>}
      </div>}
    </div>
  );
}

export function LodgeDialog({ event, declaration, onClose, onDone }: { event: any; declaration: string; onClose: () => void; onDone: (r: any) => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const lodged = ['ato_received', 'ato_partial', 'recorded_lodged'].includes(event.status);
  const [action, setAction] = useState<'submit' | 'update'>(lodged ? 'update' : 'submit');
  const [ffr, setFfr] = useState(false);
  const [finalEvent, setFinalEvent] = useState(!!event.isFinalisation);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function go() {
    if (!agree) { setErr('Tick the declaration first: nothing is sent to the ATO without it.'); return; }
    setBusy(true); setErr(null);
    try { onDone(await api.stpLodgeToAto(event.id, { declare: agree, declaration, action, fullFileReplacement: ffr, finalEvent })); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="lg-overlay">
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="lg-p-5 lg-stp-ato-lodgement__box-w560-max-w">
        <h2 id={titleId} className="lg-fs-xl lg-text-brand lg-stp-ato-lodgement__heading-spaced">Lodge this pay event with the ATO</h2>
        {err && <div className="lg-err" role="alert">{err}</div>}
        <div className="lg-fs-md lg-mb-3">{event.recordCount} payee(s), pay date {event.payDate}. iConciergeCRM sends it over the ATO&rsquo;s Standard Business Reporting channel, signed with BTC&rsquo;s machine credential, and records what the ATO answers.</div>
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-2">
          <label className="lg-label">Send as<select className="lg-input" value={action} onChange={(e) => { setAction(e.target.value as any); if (e.target.value === 'update') setFfr(false); }}><option value="submit">Submit (the pay event)</option><option value="update">Update (corrected year-to-date figures)</option></select></label>
          {action === 'submit' && lodged && <label className="lg-fs-md lg-stp-ato-lodgement__label-self-flex-end"><input type="checkbox" checked={ffr} onChange={(e) => setFfr(e.target.checked)} /> Full file replacement of the submit already received</label>}
          <label className="lg-fs-md lg-stp-ato-lodgement__label-self-flex-end"><input type="checkbox" checked={finalEvent} onChange={(e) => setFinalEvent(e.target.checked)} /> Final event for the year (finalisation)</label>
        </div>
        <label className="lg-flex lg-gap-2 lg-fs-base lg-p-3 lg-stp-ato-lodgement__label-bg-grey-50-2-bordered">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span><b>Declaration.</b> {declaration}</span>
        </label>
        <div className="lg-flex lg-gap-2 lg-justify-end lg-mt-4">
          <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
          <button className="lg-btn" disabled={busy} onClick={go}>{busy ? 'Sending…' : 'Declare and lodge'}</button>
        </div>
      </div>
    </div>
  );
}

export function LodgementHistory({ eventId, canLodge }: { eventId: string; canLodge: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.stpLodgements(eventId).then(setRows).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); }, [eventId]);
  if (!rows.length && !err) return null;
  return (
    <div className="lg-mt-4">
      <div className="lg-fw-700 lg-fs-base lg-mb-1">Sent to the ATO by iConciergeCRM</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <table className="lg-table"><thead><tr>{['Sent', 'As', 'To', 'Declared by', 'Answer', 'ATO receipt', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((l) => (
          <tr key={l.id}>
            <td className="lg-td">{l.sentAt ? new Date(l.sentAt).toLocaleString('en-AU') : ''}</td>
            <td className="lg-td">{l.action}{l.fullFileReplacement ? ', full file replacement' : ''}{l.finalEvent ? ', final' : ''}<div className="lg-fs-xs lg-text-muted">Submission Id {l.submissionId}</div></td>
            <td className="lg-td">{l.environment === 'production' ? 'ATO' : 'ATO test (EVTE)'}</td>
            <td className="lg-td">{l.declaredName}</td>
            <td className="lg-td">{LODGEMENT_STATUS[l.status] || l.status}{l.lastError ? <div className="lg-fs-sm lg-stp-ato-lodgement__box-red-700-3">{l.lastError}</div> : null}
              {l.messages.map((m: any, i: number) => <div key={i} className="lg-fs-sm lg-text-muted">{m.payrollId ? `Payroll ID ${m.payrollId}: ` : ''}{m.text}{m.code ? ` (${m.code})` : ''}</div>)}</td>
            <td className="lg-td">{l.atoReceiptId || ''}</td>
            <td className="lg-td">{canLodge && l.status === 'failed' && <button className="lg-btn--ghost" onClick={() => api.stpRetryLodgement(l.id).then(load).catch((e: any) => setErr(e.message))}>Send again</button>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

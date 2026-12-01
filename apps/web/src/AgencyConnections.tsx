import { useEffect, useState } from 'react';
import { connections, api } from './api';
import { StatusChip } from './ui';
import { downloadText } from './csv';
import { PasswordInput } from './PasswordInput';
import { FieldServiceMapping } from './SecurityControls';

/* =============================================================================
 * OUTSIDE CONNECTIONS (the Market Leadership Requirements, ML-02 to ML-05)
 *
 * The Planning Portal (sending back), the fines enforcement agency, the Pet
 * Registry and a transcription service. Each is OFF until the council enters
 * its own address and credential: off, nothing is sent and officers record
 * what they lodged themselves, exactly as before. On, every message is sent,
 * retried when the agency does not answer, and shown here with the agency's
 * reference or its reason for refusing.
 * ===========================================================================*/
const errOf = (e: any) => String(e?.message || e || 'That did not work.');
const when = (v: any) => (v ? new Date(v).toLocaleString('en-AU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const STATUS: Record<string, [string, 'good' | 'warning' | 'bad' | 'neutral' | 'waiting']> = {
  queued: ['Waiting to send', 'waiting'], failed: ['Will try again', 'warning'], accepted: ['Accepted', 'good'],
  rejected: ['Refused', 'bad'], gave_up: ['Gave up', 'bad'], cancelled: ['Cancelled', 'neutral'],
};
const KIND: Record<string, string> = {
  determination: 'Determination', rfi: 'Request for further information', status: 'Status update', referral: 'Referral',
  registration: 'Registration', change_of_owner: 'Change of owner', declaration: 'Declaration', transcribe: 'Recording to transcribe',
  work_order: 'Work order',
};

export function MessageStatus({ m }: { m: any }) {
  const [label, tone] = STATUS[m.status] || [m.status, 'neutral'];
  return <StatusChip label={label} tone={tone} />;
}

/** The messages sent about one record, for the panel on that record. */
export function AgencyMessagesPanel({ subjectType, subjectId, title }: { subjectType: string; subjectId: string; title?: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => connections.forSubject(subjectType, subjectId).then(setRows).catch(() => setRows([]));
  useEffect(() => { load(); }, [subjectType, subjectId]);
  const retry = async (id: string) => { setBusy(id); setErr(null); try { await connections.retry(id); await load(); } catch (e) { setErr(errOf(e)); } finally { setBusy(null); } };
  if (!rows || !rows.length) return null;
  return (
    <div className="lg-mt-3">
      <div className="lg-group-head">{title || 'Sent to outside agencies'}</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <table className="lg-rx-table"><thead><tr><th>Sent to</th><th>What</th><th>Status</th><th>Agency reference or reason</th><th>Last tried</th><th></th></tr></thead>
        <tbody>{rows.map((m) => (
          <tr key={m.id}><td>{m.agency}</td><td>{KIND[m.kind] || m.kind}</td><td><MessageStatus m={m} /></td>
            <td>{m.agencyReference || m.lastError || ''}</td><td>{when(m.lastAttemptAt)}{m.attempts > 1 ? ` (${m.attempts} tries)` : ''}</td>
            <td>{['failed', 'rejected', 'gave_up'].includes(m.status) && <button type="button" className="lg-btn lg-btn--ghost" onClick={() => retry(m.id)} title={busy === m.id ? 'Sending.' : undefined} disabled={busy === m.id}>Send again</button>}</td></tr>
        ))}</tbody></table>
    </div>
  );
}

/** One connection's settings and its log, on the Integrations screen. */
export function AgencyChannelPanel({ code, canConfig }: { code: string; canConfig: boolean }) {
  const [ch, setCh] = useState<any | null>(null);
  const [f, setF] = useState<any | null>(null);
  const [log, setLog] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sftp, setSftp] = useState<any[]>([]);
  const fs = code === 'field_service';
  useEffect(() => { if (fs) api.sftpDestinations().then(setSftp).catch(() => setSftp([])); }, [fs]);
  const load = async () => {
    try {
      const all = await connections.list(); const c = all.find((x: any) => x.code === code) || null; setCh(c);
      setLog(await connections.messages({ channel: code, limit: 50 }));
    } catch (e) { setErr(errOf(e)); }
  };
  useEffect(() => { load(); }, [code]);
  const save = async () => {
    setBusy(true); setErr(null); setNote(null);
    try { await connections.save(code, f); setF(null); setNote('Saved.'); await load(); } catch (e) { setErr(errOf(e)); } finally { setBusy(false); }
  };
  const test = async () => {
    setBusy(true); setErr(null); setNote(null);
    try { const r = await connections.test(code); setNote(r.message); } catch (e) { setErr(errOf(e)); } finally { setBusy(false); }
  };
  const retry = async (id: string) => { setErr(null); try { await connections.retry(id); await load(); } catch (e) { setErr(errOf(e)); } };
  if (!ch) return <div className="lg-fs-md">{err || 'Loading…'}</div>;
  return (
    <div className="lg-rx-panel">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {note && <div className="lg-banner" role="status">{note}</div>}
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-3 lg-fs-md"><StatusChip label={ch.state.on ? 'On' : 'Off'} tone={ch.state.on ? 'good' : 'neutral'} /><span>{ch.state.text}</span></div>
      <div className="lg-fs-md lg-mb-3">
        {ch.accepted} accepted, {ch.waiting} waiting, {ch.problems} refused or given up.
        {code === 'pet_registry' && ' While this is off, the registry file (Companion Animals, Registry file) lists what is still to be lodged in a form the Registry can import.'}
        {code === 'transcription' && ' A recording is sent only to a service the council has confirmed keeps it in Australia.'}
        {fs && ' The other system posts status, notes, completion details and photos back to /api/field-service/inbound, signed with the signing secret (X-Signature: sha256 of the body). The manual has the message format.'}
      </div>
      {!f && canConfig && <div className="lg-flex lg-gap-2">
        <button type="button" className="lg-btn" onClick={() => setF({ enabled: ch.enabled, environment: ch.environment, endpoint: ch.endpoint || '', clientId: ch.clientId || '', agency: ch.agency, hostedInAustralia: ch.hostedInAustralia, notes: ch.notes || '',
          transport: ch.transport || 'rest', fileFolder: ch.fileFolder || '', sftpDestination: ch.sftpDestination || '', autoSend: !!ch.autoSend })}>Change the settings</button>
        {ch.endpoint && ch.transport !== 'file' && <button type="button" className="lg-btn lg-btn--ghost" onClick={test} title={busy ? 'Checking.' : undefined} disabled={busy === true}>Check the connection</button>}
      </div>}
      {!canConfig && <div className="lg-fs-md lg-text-muted">Changing this connection needs the admin.config permission.</div>}
      {f && (
        <div className="lg-rx-form">
          <label className="lg-label">Agency<input className="lg-input" value={f.agency} onChange={(e) => setF({ ...f, agency: e.target.value })} /></label>
          <label className="lg-label">Environment<select className="lg-input" value={f.environment} onChange={(e) => setF({ ...f, environment: e.target.value })}><option value="test">Test environment</option><option value="production">Production</option></select></label>
          {fs && <label className="lg-label">How work orders travel<select className="lg-input" value={f.transport} onChange={(e) => setF({ ...f, transport: e.target.value })}>
            <option value="rest">Straight to the system's interface (REST)</option><option value="platform">Through the council's integration platform (REST)</option><option value="file">As a file</option></select></label>}
          {fs && f.transport === 'file' && <>
            <label className="lg-label">SFTP destination<select className="lg-input" value={f.sftpDestination} onChange={(e) => setF({ ...f, sftpDestination: e.target.value })}>
              <option value="">None: write to a folder</option>{sftp.map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}</select></label>
            {!f.sftpDestination && <label className="lg-label lg-rx-form__wide">Folder on the server<input className="lg-input" value={f.fileFolder} placeholder="D:\Exchange\WorkOrders" onChange={(e) => setF({ ...f, fileFolder: e.target.value })} /></label>}
          </>}
          {fs && <label className="lg-label">Signing secret for messages coming back{ch.hasInboundSecret ? ' (one is saved; leave blank to keep it)' : ''}<PasswordInput className="lg-input" autoComplete="new-password" value={f.inboundSecret || ''} onChange={(e) => setF({ ...f, inboundSecret: e.target.value })} /></label>}
          {fs && <label className="lg-label lg-rx-form__wide lg-flex lg-gap-2 lg-items-center"><input type="checkbox" checked={!!f.autoSend} onChange={(e) => setF({ ...f, autoSend: e.target.checked })} /> Send requests of the mapped types automatically when they are lodged</label>}
          {!(fs && f.transport === 'file') && <>
          <label className="lg-label lg-rx-form__wide">Address the agency gave the council<input className="lg-input" value={f.endpoint} placeholder="https://" onChange={(e) => setF({ ...f, endpoint: e.target.value })} /></label>
          <label className="lg-label">Client id (if the agency gave one)<input className="lg-input" value={f.clientId} onChange={(e) => setF({ ...f, clientId: e.target.value })} /></label>
          <label className="lg-label">Credential{ch.hasKey ? ' (one is saved; leave blank to keep it)' : ''}<PasswordInput className="lg-input" autoComplete="new-password" value={f.apiKey || ''} onChange={(e) => setF({ ...f, apiKey: e.target.value })} /></label>
          </>}
          {code === 'transcription' && <label className="lg-label lg-rx-form__wide lg-flex lg-gap-2 lg-items-center"><input type="checkbox" checked={!!f.hostedInAustralia} onChange={(e) => setF({ ...f, hostedInAustralia: e.target.checked })} /> The service agreement says recordings and transcripts are kept in Australia</label>}
          <label className="lg-label lg-rx-form__wide lg-flex lg-gap-2 lg-items-center"><input type="checkbox" checked={!!f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Send to {f.agency || 'the agency'}</label>
          <label className="lg-label lg-rx-form__wide">Notes<input className="lg-input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
          <div className="lg-rx-form__wide lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={save} title={busy ? 'Saving.' : undefined} disabled={busy === true}>Save</button><button type="button" className="lg-btn lg-btn--ghost" onClick={() => setF(null)}>Cancel</button></div>
        </div>
      )}
      {fs && <FieldServiceMapping canConfig={canConfig} />}
      <div className="lg-group-head lg-mt-4">What has been sent</div>
      {!log.length ? <div className="lg-fs-md lg-text-muted">Nothing has been sent through this connection.</div> : (
        <table className="lg-rx-table"><thead><tr><th>Record</th><th>What</th><th>Status</th><th>Agency reference or reason</th><th>Last tried</th><th></th></tr></thead>
          <tbody>{log.map((m) => (
            <tr key={m.id}><td>{m.subjectLabel || m.subjectId}</td><td>{KIND[m.kind] || m.kind}</td><td><MessageStatus m={m} /></td>
              <td>{m.agencyReference || m.lastError || ''}</td><td>{when(m.lastAttemptAt)}{m.attempts > 1 ? ` (${m.attempts} tries)` : ''}</td>
              <td>{['failed', 'rejected', 'gave_up'].includes(m.status) && <button type="button" className="lg-btn lg-btn--ghost" onClick={() => retry(m.id)}>Send again</button>}</td></tr>
          ))}</tbody></table>
      )}
    </div>
  );
}

/** ML-04: what is still to be lodged with the Pet Registry, as a file it can import. */
export function RegistryFileButton() {
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setMsg(null);
    try { const r = await connections.registryFile(); downloadText(r.fileName, r.csv); setMsg(`${r.rows} lodgement${r.rows === 1 ? '' : 's'} in the file. ${r.note}`); }
    catch (e) { setMsg(errOf(e)); } finally { setBusy(false); }
  };
  return (
    <div className="lg-mt-4">
      <button type="button" className="lg-btn lg-btn--ghost" onClick={go} title={busy ? 'Preparing the file.' : undefined} disabled={busy === true}>Download the Pet Registry file</button>
      <div className="lg-fs-md lg-text-muted lg-mt-1">{msg || 'Everything not yet lodged with the Registry, for import. When the Pet Registry connection is on, lodgements are sent as they happen instead.'}</div>
    </div>
  );
}

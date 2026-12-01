import { useEffect, useState } from 'react';
import { m365Settings, saveM365Settings, m365Test, m365Status, retrySharePoint } from './api';
import './styles/screens/batch2.css';

/* =============================================================================
 * MICROSOFT 365 (WP17.15): appointments into each host's Outlook calendar, and
 * documents on chosen registers copied to a SharePoint library. Both use the
 * Microsoft Graph app registration held in the email settings, and neither is
 * ever sent from a test or training copy.
 * ========================================================================== */
export function M365SettingsPanel() {
  const [s, setS] = useState<any>(null);
  const [f, setF] = useState<any>({});
  const [st, setSt] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const x = await m365Settings();
      setS(x);
      setF({ calendarEnabled: !!x.calendarEnabled, calendarTimeZone: x.calendarTimeZone || 'Australia/Sydney', sharepointEnabled: !!x.sharepointEnabled,
        sharepointDriveId: x.sharepointDriveId || '', sharepointRoot: x.sharepointRoot || 'iConciergeCRM', sharepointRegisters: (x.sharepointRegisters || []).join(', ') });
      setSt(await m365Status());
    } catch (e: any) { setMsg(e?.message || String(e)); }
  };
  useEffect(() => { load(); }, []);
  async function save() { setBusy(true); try { await saveM365Settings(f); setMsg('Saved.'); await load(); } catch (e: any) { setMsg(e?.message || String(e)); } finally { setBusy(false); } }
  async function test() {
    setBusy(true);
    try { const r = await m365Test(); setMsg(r.drive?.name ? `Connected. The library is ${r.drive.name}.` : r.drive?.error ? `Signed in, but the library was not found: ${r.drive.error}` : r.graph ? 'Connected to Microsoft 365.' : 'Microsoft 365 did not accept the connection.'); }
    catch (e: any) { setMsg(e?.message || String(e)); } finally { setBusy(false); }
  }
  async function retry() { setBusy(true); try { const r = await retrySharePoint(); setMsg(`${r.filed} of ${r.tried} documents filed in SharePoint.`); await load(); } catch (e: any) { setMsg(e?.message || String(e)); } finally { setBusy(false); } }
  if (!s) return msg ? <div className="lg-err" role="alert">{msg}</div> : null;
  return (
    <div className="lg-p-4 lg-mt-4 lg-m365-settings-panel__card">
      <div className="lg-fw-700 lg-text-brand lg-mb-1">Microsoft 365 calendars and SharePoint</div>
      <div className="lg-hint lg-mb-3" >Uses the Microsoft Graph app registration in the email settings, which needs the Calendars.ReadWrite and Sites.ReadWrite.All application permissions. A host's Outlook calendar is set on the host, under Appointments.</div>
      {msg && <div role="status" className="lg-mb-2">{msg}</div>}
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-mb-2">
        <input type="checkbox" checked={f.calendarEnabled} onChange={(e) => setF({ ...f, calendarEnabled: e.target.checked })} />
        Add appointments to each host's Outlook calendar (subject, time and place only)
      </label>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-mb-2">
        <input type="checkbox" checked={f.sharepointEnabled} onChange={(e) => setF({ ...f, sharepointEnabled: e.target.checked })} />
        Copy documents on the registers below to a SharePoint library
      </label>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-flex-1 lg-m365-settings-panel__div-i1"><label className="lg-label" htmlFor="m365-drive">SharePoint library (drive id)</label><input id="m365-drive" className="lg-input" value={f.sharepointDriveId} onChange={(e) => setF({ ...f, sharepointDriveId: e.target.value })} placeholder="b!…" /></div>
        <div><label className="lg-label" htmlFor="m365-root">Top folder</label><input id="m365-root" className="lg-input" value={f.sharepointRoot} onChange={(e) => setF({ ...f, sharepointRoot: e.target.value })} /></div>
        <div className="lg-flex-1 lg-m365-settings-panel__div-i1"><label className="lg-label" htmlFor="m365-regs">Registers to copy</label><input id="m365-regs" className="lg-input" value={f.sharepointRegisters} onChange={(e) => setF({ ...f, sharepointRegisters: e.target.value })} placeholder="property, da_application, contract" /></div>
      </div>
      <div className="lg-hint lg-mt-1" >Documents about a person (customers, employees, hardship) stay in iConciergeCRM only, so that erasure and access requests reach every copy.</div>
      <div className="lg-flex lg-gap-2 lg-items-center lg-mt-3 lg-wrap">
        <button type="button" className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Working…' : 'Save Microsoft 365 settings'}</button>
        <button type="button" className="lg-btn--ghost" disabled={busy} onClick={test}>Test the connection</button>
        {st && st.sharepoint?.failed > 0 && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={retry}>File the {st.sharepoint.failed} failed documents again</button>}
      </div>
      {st && (
        <p className="lg-fs-md lg-text-muted lg-mt-2">
          {st.calendar.synced} appointments in Outlook calendars, {st.calendar.failed} not synced. {st.sharepoint.filed} documents in SharePoint, {st.sharepoint.failed} not filed.
        </p>
      )}
      {st?.failures?.length > 0 && (
        <ul className="lg-fs-md lg-text-muted lg-m365-settings-panel__margin-sp-1-0-0-sp-5">
          {st.failures.slice(0, 10).map((x: any) => <li key={x.kind + x.id}>{x.kind === 'appointment' ? 'Appointment' : 'Document'} {x.ref}: {x.error}</li>)}
        </ul>
      )}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { MUT, useFlash, cssVars, cssPx } from './ui';
import { PasswordInput } from './PasswordInput';
import './styles/screens/batch5.css';

/* =============================================================================
 * THE COUNCIL'S EMAIL ACCOUNT - how a notice actually leaves the building.
 *
 * ============================== WHY IT MOVED =================================
 *
 * This lived under Administration -> GIS INTEGRATION, between the Esri geocoder
 * and the Australia Post barcode settings, because that screen was where the
 * first outbound integration happened to be built. Nobody setting up email
 * would look there. Now it sits beside the wording it sends: Administration ->
 * Templates, where a staff member writing a notice can turn on the account that
 * will carry it and send themselves a test in the same visit.
 *
 * It is the SAME settings, read and written through the same API. There is one
 * place to configure the council's email, not two that can disagree.
 * ===========================================================================*/

export function EmailSettings() {
  /* `pass` and `clientSecret` are write-only. The API returns hasPassword /
     hasClientSecret instead of the values - a secret rendered into a password
     box is masked pixels, not a secret, and was readable from the network tab.
     Blank on save means "leave the stored one alone", so editing the host no
     longer wipes the mailbox password. */
  const [em, setEm] = useState<any>({ enabled: false, provider: 'smtp', host: '', port: 587, secure: false, user: '', pass: '', tenantId: '', clientId: '', clientSecret: '', senderUpn: '', fromName: '', fromEmail: '', hasPassword: false, hasClientSecret: false });
  const [savingEm, setSavingEm] = useState(false);
  const [emTestTo, setEmTestTo] = useState('');
  const [emTestOut, setEmTestOut] = useState<string | null>(null);
  const [emLoadErr, setEmLoadErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();

  /* THE FALLBACK-THAT-GETS-WRITTEN SHAPE. This reads the council's real settings
     into a form whose Save writes the form back. Swallowed, a failed read left
     the form holding this component's own defaults - email OFF with a blank
     host - and pressing Save then turned the council's mail off. So a load
     failure is kept, stated, and saving is refused until the real settings are
     in front of the person deciding. */
  useEffect(() => {
    api.emailSettings()
      .then((e) => { setEm({ ...e }); setEmLoadErr(null); })
      .catch((e: any) => setEmLoadErr(`The email settings could not be read, so what is shown below is the default rather than this council's. Saving would turn the council's email off, so saving is switched off until they load. ${e?.message || String(e)}`.trim()));
  }, []);

  async function saveEmail() {
    setSavingEm(true); setFlash(null);
    // The response is the authoritative state, including the hasPassword /
    // hasClientSecret booleans — so the boxes come back empty and correctly
    // labelled after a save rather than holding what was typed.
    try { setEm({ ...(await api.updateEmailSettings(em)) }); setFlash('Email settings saved.'); }
    catch (e: any) { setFlash(e.message || String(e), 'fail'); } finally { setSavingEm(false); }
  }

  /**
   * Removing a stored secret is its own action rather than "save a blank box",
   * because blank has to mean "leave it alone" — otherwise an administrator who
   * came to change the SMTP host would silently delete the password on the way.
   */
  async function clearSecret(what: { clearPassword?: boolean; clearClientSecret?: boolean }) {
    setFlash(null);
    try { setEm({ ...(await api.clearEmailSecret(what)) }); setFlash('Removed.'); }
    catch (e: any) { setFlash(e.message || String(e), 'fail'); }
  }

  async function testEmail() {
    if (!emTestTo.includes('@')) { setEmTestOut('Enter a recipient email to test.'); return; }
    setEmTestOut('Sending…'); setFlash(null);
    try { const r = await api.testEmail(emTestTo); setEmTestOut(r.sent ? '✓ Test email sent.' : `✗ ${r.reason || 'Not sent'}`); }
    catch (e: any) { setEmTestOut(`✗ ${e.message || e}`); }
  }

  return (
    <div className="lg-p-4 lg-email-settings__box">
      {flashRegion}
      {emLoadErr && <div className="lg-err" role="alert">{emLoadErr}</div>}

      <Lead tone="plain" className="lg-email-settings__lead-i1">
        The account every message in this product goes out from: the notices on the tab beside this one,
        certificates, letters, receipts and knowledge base articles. Send through your council’s SMTP mail
        server, or through Microsoft Graph if your council is on Microsoft 365 and would rather use an app
        registration than an SMTP credential. Graph is also the only option if your tenant has SMTP AUTH
        turned off, which Microsoft now does by default.
      </Lead>

      <div className="lg-p-4 lg-mb-5 lg-email-settings__box-2">
        <div className="lg-fw-700 lg-text-brand lg-mb-3">How we send</div>

        <label className="lg-label">Send using</label>
        <select className="lg-input" value={em.provider === 'graph' ? 'graph' : 'smtp'} onChange={(e) => setEm({ ...em, provider: e.target.value })}>
          <option value="smtp">SMTP server</option>
          <option value="graph">Microsoft Graph (Microsoft 365 app registration)</option>
        </select>

        {em.provider === 'graph' ? (
          <>
            <Lead tone="plain" className="lg-email-settings__lead-i2">
              In Entra ID (Azure AD): <b>App registrations → New registration</b> (single tenant, no redirect
              URI). Then <b>API permissions → Microsoft Graph → Application permissions → Mail.Send</b>, and
              <b> Grant admin consent</b> - an application permission does nothing until an administrator
              consents to it. Then <b>Certificates &amp; secrets → New client secret</b>, and copy the
              <b> Value</b> (not the Secret ID) here before you leave the page, because Microsoft will not show
              it again. Tenant ID and Application (client) ID are on the app’s Overview page. No user ever
              signs in and no mailbox password is stored.
            </Lead>
            <Lead tone="plain" className="lg-email-settings__lead-i3">
              Mail.Send as an application permission lets the app send as <i>any</i> mailbox in the tenant, so
              your Exchange administrator should scope it with an <b>application access policy</b> to the one
              mailbox named below. That is a Microsoft-side control, not something this product can set.
            </Lead>
            <div className="lg-flex lg-gap-3">
              <div className="lg-flex-1"><label className="lg-label">Directory (tenant) ID</label><input className="lg-input" value={em.tenantId || ''} onChange={(e) => setEm({ ...em, tenantId: e.target.value })} placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" /></div>
              <div className="lg-flex-1"><label className="lg-label">Application (client) ID</label><input className="lg-input" value={em.clientId || ''} onChange={(e) => setEm({ ...em, clientId: e.target.value })} placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" /></div>
            </div>
            <div className="lg-flex lg-gap-3">
              <div className="lg-flex-1">
                <label className="lg-label">Client secret</label>
                <PasswordInput type="password" className="lg-input" value={em.clientSecret || ''} onChange={(e) => setEm({ ...em, clientSecret: e.target.value })} autoComplete="new-password" placeholder={em.hasClientSecret ? 'Saved — leave blank to keep it' : ''} />
                {em.hasClientSecret && <div className="lg-hint lg-email-settings__box-3">A secret is saved. Leave this blank to keep it, type a new one to replace it, or <button type="button" className="lg-email-settings__l-i-n-k_-b-t-n" onClick={() => clearSecret({ clearClientSecret: true })}>remove it</button>.</div>}
              </div>
              <div className="lg-flex-1"><label className="lg-label">Sending mailbox (UPN)</label><input className="lg-input" value={em.senderUpn || ''} onChange={(e) => setEm({ ...em, senderUpn: e.target.value })} placeholder="records@council.onmicrosoft.com" autoComplete="off" /></div>
            </div>
          </>
        ) : (
          <>
            <div className="lg-flex lg-gap-3">
              <div className="lg-flex-2"><label className="lg-label">SMTP host</label><input className="lg-input" value={em.host} onChange={(e) => setEm({ ...em, host: e.target.value })} placeholder="smtp.office365.com" /></div>
              <div className="lg-email-settings__box-4"><label className="lg-label">Port</label><input className="lg-input" value={em.port} onChange={(e) => setEm({ ...em, port: e.target.value })} placeholder="587" /></div>
              <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-6"><input type="checkbox" checked={!!em.secure} onChange={(e) => setEm({ ...em, secure: e.target.checked })} /> SSL</label>
            </div>
            <div className="lg-flex lg-gap-3">
              <div className="lg-flex-1"><label className="lg-label">Username</label><input className="lg-input" value={em.user} onChange={(e) => setEm({ ...em, user: e.target.value })} autoComplete="off" /></div>
              <div className="lg-flex-1">
                <label className="lg-label">Password</label>
                <PasswordInput type="password" className="lg-input" value={em.pass || ''} onChange={(e) => setEm({ ...em, pass: e.target.value })} autoComplete="new-password" placeholder={em.hasPassword ? 'Saved — leave blank to keep it' : ''} />
                {em.hasPassword && <div className="lg-hint lg-email-settings__box-3">A password is saved. Leave this blank to keep it, type a new one to replace it, or <button type="button" className="lg-email-settings__l-i-n-k_-b-t-n" onClick={() => clearSecret({ clearPassword: true })}>remove it</button>.</div>}
              </div>
            </div>
          </>
        )}

        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-label">From name</label><input className="lg-input" value={em.fromName} onChange={(e) => setEm({ ...em, fromName: e.target.value })} placeholder="Demo Council" /></div>
          <div className="lg-flex-1"><label className="lg-label">From email</label><input className="lg-input" value={em.fromEmail} onChange={(e) => setEm({ ...em, fromEmail: e.target.value })} placeholder="records@council.nsw.gov.au" /></div>
        </div>
        {(() => {
          // The secrets are never sent back to the browser, so "is this
          // configured?" has to be answered by the server's hasPassword /
          // hasClientSecret booleans plus whatever is currently typed —
          // otherwise the Enable box would grey out the moment the page
          // reloaded with a perfectly good secret stored.
          const hasSecret = !!em.clientSecret || !!em.hasClientSecret;
          const configured = em.provider === 'graph'
            ? !!(em.tenantId && em.clientId && hasSecret && em.senderUpn && em.fromEmail)
            : !!(em.host && em.fromEmail);
          return (
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-email-settings__label">
              <input type="checkbox" checked={!!em.enabled} onChange={(e) => setEm({ ...em, enabled: e.target.checked })} disabled={!configured} /> Enable email sending {!configured ? (em.provider === 'graph' ? '(fill in the Graph app details + from email first)' : '(enter host + from email first)') : ''}
            </label>
          );
        })()}
        <div className="lg-flex lg-justify-end"><button className="lg-btn" disabled={savingEm || !!emLoadErr} onClick={saveEmail}>{savingEm ? 'Saving…' : 'Save email settings'}</button></div>
        <div className="lg-flex lg-gap-2 lg-items-end lg-mt-3">
          <div className="lg-flex-1"><label className="lg-label">Send a test to</label><input className="lg-input lg-mb-0" value={emTestTo} onChange={(e) => setEmTestTo(e.target.value)} placeholder="you@council.nsw.gov.au" /></div>
          <button className="lg-btn--ghost" onClick={testEmail}>Send test</button>
        </div>
        <div className="lg-hint lg-mt-2">
          This test proves the account works and nothing else: it sends one plain sentence. To see whether your
          own wording arrives looking right, open it on the Notices tab and use “Send this to yourself to check
          it” - that goes through the same renderer and the same wrapper as a real notice.
        </div>
        {emTestOut && <pre className="lg-mt-3 lg-p-3 lg-fs-md lg-pre-wrap lg-email-settings__pre">{emTestOut}</pre>}
      </div>
      <EmailActivity />
    </div>
  );
}

/* WHAT HAPPENED TO THE LAST EMAILS (6 November). A council's test email arrived
   and nothing else did, and this screen had no way to say why. It now lists the
   recent emails with what became of each (sent, refused by the mail server,
   skipped because the customer has no address, or withheld) and checks the two
   things that decide whether a notice is emailed at all. */
function EmailActivity() {
  const [d, setD] = useState<{ checks: Array<{ ok: boolean; text: string }>; events: any[]; retryable?: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /* Two presses, not a browser dialog: the first says how many will go, the
     second sends them. These are real notices to real residents. */
  const [confirmRetry, setConfirmRetry] = useState(false);
  const [retryOut, setRetryOut] = useState<string | null>(null);
  async function retry() {
    if (!confirmRetry) { setConfirmRetry(true); return; }
    setConfirmRetry(false); setRetryOut('Putting them back in the queue…');
    try { const r = await api.retryFailedEmails(); setRetryOut(`${r.requeued} email${r.requeued === 1 ? '' : 's'} put back in the queue. The background sender sends them within a minute; press Refresh to see what happened.`); load(); }
    catch (e: any) { setRetryOut(String(e?.message || e)); }
  }
  const load = () => api.emailActivity().then((r) => { setErr(null); setD(r); }).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const OUT: Record<string, [string, string]> = { sent: ['Sent', 'var(--lg-success)'], failed: ['Refused', 'var(--lg-danger-text)'], skipped: ['Not sent', 'var(--lg-warning-text)'], queued: ['Waiting to send', 'var(--lg-info)'], withheld: ['Withheld', 'var(--lg-danger-text)'] };
  return (
    <div className="lg-p-4 lg-mt-4 lg-email-settings__email-activity-box">
      <div className="lg-flex lg-items-center lg-gap-3 lg-mb-2">
        <div className="lg-fw-700 lg-text-brand">What happened to recent emails</div>
        <button className="lg-btn--ghost lg-fs-md lg-ml-auto lg-email-settings__email-activity-btn" onClick={load}>Refresh</button>
      </div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {d && d.checks.map((c, i) => <div key={i} className={`lg-fs-md lg-mb-1 ${(c.ok) ? 'lg-email-settings__div-i4--v1a' : 'lg-email-settings__div-i4--v1b'}`}>{c.ok ? '✓' : '✗'} {c.text}</div>)}
      {d && !!d.retryable && (
        <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-email-settings__email-activity-box-2">
          <button className={confirmRetry ? 'lg-btn' : 'lg-btn--ghost'} onClick={retry}>
            {confirmRetry ? `Yes, send ${d.retryable} email${d.retryable === 1 ? '' : 's'} now` : 'Send the refused emails again'}
          </button>
          {confirmRetry && <button className="lg-btn--ghost" onClick={() => setConfirmRetry(false)}>Cancel</button>}
          {confirmRetry && <span className="lg-fs-md lg-text-muted">They go to the residents named in the list, as they were written when they were queued.</span>}
        </div>
      )}
      {retryOut && <div role="status" className="lg-fs-md lg-email-settings__email-activity-box-3">{retryOut}</div>}
      {d && (d.events.length === 0
        ? <div className="lg-fs-md lg-text-muted lg-mt-2">No emails have been attempted yet.</div>
        : <table className="lg-w-full lg-collapse lg-fs-md lg-mt-2">
            <thead><tr>{['When', 'To', 'Subject', 'What happened'].map((h) => <th key={h} className="lg-text-left lg-text-muted lg-fw-600 lg-email-settings__email-activity-head-cell">{h}</th>)}</tr></thead>
            <tbody>{d.events.map((e, i) => { const o = OUT[e.outcome] || [e.outcome, MUT]; return (
              <tr key={i} className="lg-email-settings__email-activity-row">
                <td className="lg-nowrap lg-email-settings__email-activity-cell">{e.at ? new Date(e.at).toLocaleString('en-AU') : ''}</td>
                <td className="lg-email-settings__email-activity-cell">{e.to || ''}</td>
                <td className="lg-email-settings__email-activity-cell">{e.subject || ''}</td>
                <td className="lg-email-settings__email-activity-cell"><b className="lg-email-settings__b-i5" style={cssVars({ '--lg-email-settings-i5-color': cssPx(o[1]) })}>{o[0]}</b>{e.error ? <div className="lg-email-settings__email-activity-box-4">{e.error}</div> : null}</td>
              </tr>); })}</tbody>
          </table>)}
    </div>
  );
}

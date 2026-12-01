import { useEffect, useState } from 'react';
import { smsSettings, saveSmsSettings, smsTest } from './api';
import { PasswordInput } from './PasswordInput';
import './styles/screens/batch6.css';

/* =============================================================================
 * TEXT MESSAGES (BR-E03): the council's SMS provider. In simulator mode a text
 * is written to the resident's timeline and sent nowhere; in live mode it goes
 * through the provider. A test or training copy never sends, whatever is set.
 * ========================================================================== */
export function SmsSettingsPanel() {
  const [s, setS] = useState<any>(null);
  const [f, setF] = useState<any>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [to, setTo] = useState('');
  const load = () => smsSettings().then((x) => { setS(x); setF({ provider: x.provider, mode: x.mode, apiUrl: x.apiUrl || '', username: x.username || '', senderId: x.senderId || '', dataLocation: x.dataLocation || '', apiKey: '' }); }).catch((e) => setMsg(e?.message || String(e)));
  useEffect(() => { load(); }, []);
  async function save() { try { await saveSmsSettings({ ...f, apiKey: f.apiKey || undefined }); setMsg('Saved.'); await load(); } catch (e: any) { setMsg(e?.message || String(e)); } }
  if (!s) return msg ? <div className="lg-err" role="alert">{msg}</div> : null;
  return (
    <div className="lg-p-4 lg-mt-4 lg-sms-settings-panel__box">
      <div className="lg-fw-700 lg-text-brand lg-mb-1">Text messages (SMS)</div>
      <div className="lg-hint lg-mb-3" >Which provider sends the council's texts. Each notification category still decides whether texts are sent at all. Record where the provider holds data, for the council's sub-processor register.</div>
      {msg && <div role="status" className="lg-mb-2">{msg}</div>}
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div><label className="lg-label" htmlFor="sms-provider">Provider</label>
          <select id="sms-provider" className="lg-input" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })}>
            <option value="none">None</option><option value="messagemedia">MessageMedia</option><option value="clickatell">Clickatell</option><option value="generic_http">Another HTTPS gateway</option>
          </select></div>
        <div><label className="lg-label" htmlFor="sms-mode">Mode</label>
          <select id="sms-mode" className="lg-input" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>
            <option value="simulator">Simulator: record, do not send</option><option value="live">Live: send</option>
          </select></div>
        <div><label className="lg-label" htmlFor="sms-sender">Sender</label><input id="sms-sender" className="lg-input" value={f.senderId} onChange={(e) => setF({ ...f, senderId: e.target.value })} placeholder="Council" /></div>
      </div>
      {f.provider !== 'none' && (
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-flex-1 lg-sms-settings-panel__div-i1"><label className="lg-label" htmlFor="sms-url">Address{f.provider === 'messagemedia' || f.provider === 'clickatell' ? ' (leave blank for the standard one)' : ''}</label><input id="sms-url" className="lg-input" value={f.apiUrl} onChange={(e) => setF({ ...f, apiUrl: e.target.value })} placeholder={f.provider === 'clickatell' ? 'https://platform.clickatell.com/v1/message' : f.provider === 'messagemedia' ? 'https://api.messagemedia.com/v1/messages' : 'https://'} /></div>
          {f.provider === 'messagemedia' && <div><label className="lg-label" htmlFor="sms-user">API key</label><input id="sms-user" className="lg-input" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></div>}
          <div><label className="lg-label" htmlFor="sms-key">{f.provider === 'messagemedia' ? 'API secret' : f.provider === 'clickatell' ? 'One API key' : 'Bearer key'}{s.hasKey ? ' (blank keeps the one held)' : ''}</label><PasswordInput id="sms-key" type="password" autoComplete="off" className="lg-input" value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value })} /></div>
          <div className="lg-flex-1 lg-sms-settings-panel__div-i2"><label className="lg-label" htmlFor="sms-loc">Where the provider holds data</label><input id="sms-loc" className="lg-input" value={f.dataLocation} onChange={(e) => setF({ ...f, dataLocation: e.target.value })} placeholder="For example: Australia (Sydney)" /></div>
        </div>
      )}
      {f.provider === 'clickatell' && <div className="lg-hint">In the Clickatell portal, create a One API integration for SMS and paste its API key above. Leave the address blank for Clickatell's standard one. A sender that is a phone number registered with Clickatell is sent as the from number; otherwise Clickatell sends from the number on the council's account.</div>}
      <div className="lg-flex lg-gap-2 lg-items-center lg-mt-2">
        <button type="button" className="lg-btn" onClick={save}>Save text settings</button>
        <input aria-label="Mobile number for a test text" className="lg-filter-input lg-sms-settings-panel__input" value={to} onChange={(e) => setTo(e.target.value)} placeholder="04xx xxx xxx" />
        <button type="button" className="lg-btn--ghost" onClick={async () => { try { const r = await smsTest(to); setMsg(r.sent ? 'The test text was sent.' : r.simulated ? 'Simulator mode: the test was recorded and not sent.' : `Not sent: ${r.reason}`); } catch (e: any) { setMsg(e?.message || String(e)); } }}>Send a test text</button>
        <span className="lg-fs-md lg-text-muted">{s.live ? 'Texts are being sent.' : 'Texts are not being sent.'}</span>
      </div>
    </div>
  );
}

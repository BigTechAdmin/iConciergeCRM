import { useEffect, useState } from 'react';
import { staffPushConfig, staffPushSubscribe, staffPushUnsubscribe, staffPushDevices, staffPushRemove, staffPushTest } from './api';
import { fmtDate } from './ui';
import './styles/screens/batch3.css';

/* =============================================================================
 * NOTIFICATIONS ON THIS DEVICE (WF-E7)
 *
 * Turns push notifications on for the browser the staff member is using, so an
 * approval waiting for them, a request returned to them and a reminder reach
 * them as well as by email. The notice says only what kind of thing it is; the
 * detail is behind the sign-in.
 * ========================================================================== */
const b64ToBytes = (b64: string) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
};
const bytesToB64 = (buf: ArrayBuffer | null) => {
  if (!buf) return '';
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export function StaffPushPanel() {
  const [cfg, setCfg] = useState<any>(null);
  const [devices, setDevices] = useState<any[]>([]);
  const [here, setHere] = useState<PushSubscription | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;
  const load = async () => {
    try {
      setCfg(await staffPushConfig()); setDevices(await staffPushDevices());
      if (supported) { const reg = await navigator.serviceWorker.getRegistration(); setHere(reg ? await reg.pushManager.getSubscription() : null); }
    } catch (e: any) { setMsg(e?.message || String(e)); }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function turnOn() {
    setMsg(null);
    try {
      if (!supported) { setMsg('This browser cannot receive push notifications.'); return; }
      if (!cfg?.enabled || !cfg.publicKey) { setMsg('Push notifications are not set up on this council’s system.'); return; }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setMsg('The browser was not allowed to show notifications. Allow them for this site in the browser settings, then try again.'); return; }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(cfg.publicKey) });
      await staffPushSubscribe({ endpoint: sub.endpoint, keys: { p256dh: bytesToB64(sub.getKey('p256dh')), auth: bytesToB64(sub.getKey('auth')) }, deviceLabel: navigator.platform || 'This browser' });
      setMsg('Notifications are on for this browser.'); await load();
    } catch (e: any) { setMsg(e?.message || String(e)); }
  }
  async function turnOff() {
    try { if (here) { await staffPushUnsubscribe(here.endpoint); await here.unsubscribe(); } setMsg('Notifications are off for this browser.'); await load(); }
    catch (e: any) { setMsg(e?.message || String(e)); }
  }

  return (
    <div className="lg-p-4 lg-mt-4 lg-staff-push-panel__box">
      <div className="lg-fw-700 lg-text-brand lg-mb-1">Notifications on this device</div>
      <div className="lg-hint lg-mb-3" >Approvals waiting for you, requests returned to you and reminders, as well as by email. A notice says only what it is about; the detail is behind your sign-in.</div>
      {msg && <div role="status" className="lg-mb-2">{msg}</div>}
      {cfg && !cfg.enabled && <div className="lg-text-muted lg-fs-md">Push notifications are not set up on this council’s system.</div>}
      {cfg?.enabled && (
        <div className="lg-flex lg-gap-2 lg-mb-3">
          {!here ? <button type="button" className="lg-btn" onClick={turnOn}>Turn on for this browser</button> : <button type="button" className="lg-btn--ghost" onClick={turnOff}>Turn off for this browser</button>}
          {devices.length > 0 && <button type="button" className="lg-btn--ghost" onClick={async () => { try { const r = await staffPushTest(); setMsg(r.delivered ? `A test notice went to ${r.delivered} device${r.delivered === 1 ? '' : 's'}.` : `No device took the test notice${r.error ? `: ${r.error}` : '.'}`); } catch (e: any) { setMsg(e?.message || String(e)); } }}>Send me a test notice</button>}
        </div>
      )}
      {devices.length > 0 && (
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Device</th><th className="lg-th--last">Since</th><th className="lg-th--last">Last delivered</th><th className="lg-th--last" /></tr></thead>
          <tbody>{devices.map((d) => (
            <tr key={d.id}><td className="lg-td">{d.deviceLabel || 'A browser'}</td><td className="lg-td">{fmtDate(d.createdAt)}</td><td className="lg-td">{d.lastSuccessAt ? fmtDate(d.lastSuccessAt) : (d.lastError || 'Not yet')}</td>
              <td className="lg-td"><button type="button" className="lg-btn--sm" onClick={async () => { try { await staffPushRemove(d.id); await load(); } catch (e: any) { setMsg(e?.message || String(e)); } }}>Remove</button></td></tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { api } from './api';
import { PasswordInput } from './PasswordInput';
import './styles/screens/batch5.css';

/* =============================================================================
 * EFTPOS AT THE COUNTER THROUGH LINKLY (BR-23)
 * ========================================================================== */
const STATUS: Record<string, string> = { sending: 'On the PIN pad', approved: 'Approved', declined: 'Declined', cancelled: 'Cancelled', unknown: 'Outcome unknown: check the PIN pad', failed: 'Did not reach the PIN pad' };

/** Send an amount to a PIN pad and wait for the bank's answer. */
export async function chargeOnPinPad(terminalId: string, amount: number, onProgress: (t: string) => void): Promise<any> {
  const start = await api.eftposPurchase({ terminalId, amount });
  onProgress(`$${amount.toFixed(2)} is on ${start.terminal}. Ask the customer to tap or insert their card.`);
  for (let i = 0; i < 400; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const t = await api.eftposStatus(start.id);
    if (t.status !== 'sending') return t;
  }
  return api.eftposStatus(start.id);
}

export function useEftpos() {
  const [s, setS] = useState<any | null>(null);
  useEffect(() => { api.eftposSettings().then(setS).catch(() => setS(null)); }, []);
  return { enabled: !!s?.enabled, terminals: (s?.terminals || []).filter((t: any) => t.paired && t.isActive), reload: () => api.eftposSettings().then(setS) };
}

export function EftposSettingsPanel() {
  const [s, setS] = useState<any | null>(null);
  const [p, setP] = useState<any>({ name: '', username: '', password: '', pairCode: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [recent, setRecent] = useState<any[]>([]);
  const load = () => { api.eftposSettings().then(setS).catch((e: any) => setErr(e.message)); api.eftposTransactions().then(setRecent).catch(() => setRecent([])); };
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, ok: string) => { setErr(null); setMsg(null); try { await fn(); setMsg(ok); load(); } catch (e: any) { setErr(e.message); } };
  if (!s) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  return (
    <div className="lg-eftpos__box">
      <h3 className="lg-fs-lg lg-text-brand lg-eftpos__eftpos-settings-panel-heading">EFTPOS through Linkly</h3>
      <div className="lg-hint lg-mb-2">The cashier sends the amount to the PIN pad and the receipt is written only when the bank approves it, with the bank&rsquo;s references. iConciergeCRM never sees a card number. Off unless switched on here.</div>
      {msg && <div role="status" className="lg-fs-md lg-mb-2">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
        <label className="lg-fs-md"><input type="checkbox" checked={s.enabled} onChange={(e) => act(() => api.eftposSaveSettings({ enabled: e.target.checked }), e.target.checked ? 'EFTPOS through Linkly is on.' : 'EFTPOS through Linkly is off.')} /> Switched on</label>
        <label className="lg-label">Linkly<select className="lg-input" value={s.environment} onChange={(e) => act(() => api.eftposSaveSettings({ environment: e.target.value }), 'Saved.')}><option value="sandbox">Sandbox (testing)</option><option value="production">Production</option></select></label>
      </div>
      <div className="lg-fw-600 lg-fs-md lg-eftpos__eftpos-settings-panel-box">PIN pads</div>
      <table className="lg-table"><thead><tr>{['PIN pad', 'Counter', 'Paired'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{s.terminals.map((t: any) => <tr key={t.id}><td className="lg-td">{t.name}</td><td className="lg-td">{t.location || ''}</td><td className="lg-td">{t.pairedAt ? new Date(t.pairedAt).toLocaleDateString('en-AU') : 'Not paired'}</td></tr>)}
          {!s.terminals.length && <tr><td colSpan={3} className="lg-empty">No PIN pad is paired yet. Pair one below with the council&rsquo;s Linkly Cloud login and the code the PIN pad shows.</td></tr>}</tbody></table>
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
        <label className="lg-label">Name<input className="lg-input" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} placeholder="Front counter 1" /></label>
        <label className="lg-label">Linkly Cloud username<input className="lg-input" autoComplete="off" value={p.username} onChange={(e) => setP({ ...p, username: e.target.value })} /></label>
        <label className="lg-label">Password<PasswordInput type="password" autoComplete="new-password" className="lg-input" value={p.password} onChange={(e) => setP({ ...p, password: e.target.value })} /></label>
        <label className="lg-label">Code on the PIN pad<input className="lg-input lg-eftpos__eftpos-settings-panel-input" inputMode="numeric" value={p.pairCode} onChange={(e) => setP({ ...p, pairCode: e.target.value })} /></label>
        <button className="lg-btn--ghost" onClick={() => act(() => api.eftposPair(p), `${p.name} is paired. The password was used once and not kept.`).then(() => setP({ name: '', username: '', password: '', pairCode: '' }))}>Pair the PIN pad</button>
      </div>
      {!!recent.length && <>
        <div className="lg-fw-600 lg-fs-md lg-eftpos__eftpos-settings-panel-box">Recent EFTPOS transactions</div>
        <table className="lg-table"><thead><tr>{['When', 'PIN pad', 'Cashier', 'Amount', 'Outcome', 'Card', 'Bank reference', 'Receipted'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>{recent.slice(0, 50).map((x) => <tr key={x.id}><td className="lg-td">{new Date(x.createdAt).toLocaleString('en-AU')}</td><td className="lg-td">{x.terminal}</td><td className="lg-td">{x.cashier || ''}</td>
            <td className="lg-td">{x.txnType === 'R' ? 'Refund ' : ''}${Number(x.amount).toFixed(2)}</td><td className="lg-td">{STATUS[x.status] || x.status}</td><td className="lg-td">{[x.cardType, x.panMasked].filter(Boolean).join(' ')}</td>
            <td className="lg-td">{[x.authCode && `auth ${x.authCode}`, x.rrn && `RRN ${x.rrn}`].filter(Boolean).join(', ')}</td><td className="lg-td lg-text-muted">{x.usedBy ? 'Yes' : ''}</td></tr>)}</tbody></table>
      </>}
    </div>
  );
}

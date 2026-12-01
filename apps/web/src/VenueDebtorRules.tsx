import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';

/* =============================================================================
 * DEBTOR RULES ON FUTURE BOOKINGS (M08 BR-05)
 *
 * The council's threshold and action, the hirers currently flagged, held or
 * warned (with any override), overrides with a reason and expiry, and every
 * run with what it did. The run happens daily on its own once switched on;
 * Run now is for checking the settings.
 * ========================================================================== */
export function VenueDebtorRules({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const [s, setS] = useState<any>(null);
  const [hirers, setHirers] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [items, setItems] = useState<any[] | null>(null);
  const [ov, setOv] = useState<any>({ customerId: '', reason: '', expiresOn: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { setS(await api.venueDebtorRules()); setHirers(await api.venueDebtorHirers()); setRuns(await api.venueDebtorRuns()); };
  useEffect(() => { load().catch((e) => setErr(e.message)); }, []);
  const act = async (fn: () => Promise<any>, ok: (x: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const x = await fn(); setMsg(ok(x)); await load(); return x; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); } };
  if (!s) return <div className="lg-p-4">{err && <div className="lg-err" role="alert">{err}</div>}</div>;
  return (
    <div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-venue-debtor-rules__box">
        <h3 className="lg-venue-debtor-rules__h3">Debtor rules on future bookings</h3>
        <div className="lg-hint lg-mb-2">Checked once a day. A hirer whose oldest unpaid invoice is more than the number of days past due, for at least the smallest amount, is acted on as chosen here. A hirer who pays is cleared on the next check.</div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-fs-md"><input type="checkbox" checked={!!s.enabled} disabled={!canConfig} title={canConfig ? undefined : 'Changing the debtor rules needs configuration access'} onChange={(e) => setS({ ...s, enabled: e.target.checked })} /> Switched on</label>
          <label className="lg-label">Days overdue<input className="lg-input lg-venue-debtor-rules__input" inputMode="numeric" value={s.overdueDays} onChange={(e) => setS({ ...s, overdueDays: e.target.value })} /></label>
          <label className="lg-label">Smallest amount<input className="lg-input lg-venue-debtor-rules__input-2" inputMode="decimal" value={s.minAmount} onChange={(e) => setS({ ...s, minAmount: e.target.value })} /></label>
          <label className="lg-label">What happens<select className="lg-input" value={s.action} onChange={(e) => setS({ ...s, action: e.target.value })}><option value="flag">Flag for review</option><option value="hold">Hold new bookings</option><option value="cancel">Cancel future bookings after a warning</option></select></label>
          {s.action === 'cancel' && <label className="lg-label">Warning (days)<input className="lg-input lg-venue-debtor-rules__input" inputMode="numeric" value={s.warningDays} onChange={(e) => setS({ ...s, warningDays: e.target.value })} /></label>}
          {canConfig && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.saveVenueDebtorRules({ ...s, overdueDays: Number(s.overdueDays), minAmount: Number(s.minAmount), warningDays: Number(s.warningDays) }), () => 'Saved.')}>Save</button>}
          {canConfig && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.venueDebtorRun(), (x) => `Checked: ${x.items.length} hirers acted on, ${x.bookingsCancelled} bookings cancelled.`)}>Run now</button>}
        </div>
      </div>
      <div className="lg-venue-debtor-rules__box">
        <h3 className="lg-venue-debtor-rules__h3">Hirers acted on</h3>
        <table className="lg-table"><thead><tr>{['Hirer', 'State', 'Overdue', 'Oldest', 'Future bookings', 'Override'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{hirers.map((h) => <tr key={h.customerId}><td className="lg-td">{h.hirer}</td><td className="lg-td">{h.state}{h.cancelAfter ? ` (cancel on or after ${String(h.cancelAfter).slice(0, 10)})` : ''}</td><td className="lg-td">{fmtMoney(h.overdue)}</td><td className="lg-td">{h.oldestDays} days</td><td className="lg-td">{h.futureBookings}</td>
            <td className="lg-td">{h.override ? <>{`Until ${String(h.override.expiresOn).slice(0, 10)}: ${h.override.reason}`} {canEdit && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.venueDebtorRevoke(h.override.id), () => 'Override revoked.')}>Revoke</button>}</>
              : canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setOv({ ...ov, customerId: h.customerId })}>Override</button>}</td></tr>)}</tbody></table>
        {canEdit && ov.customerId && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label lg-flex-1 lg-venue-debtor-rules__label-i1">Why this hirer may book<input className="lg-input" value={ov.reason} onChange={(e) => setOv({ ...ov, reason: e.target.value })} /></label>
          <label className="lg-label">Until<DateInput type="date" className="lg-input" value={ov.expiresOn} onChange={(e) => setOv({ ...ov, expiresOn: e.target.value })} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const x = await act(() => api.venueDebtorOverride(ov), () => 'Override recorded.'); if (x) setOv({ customerId: '', reason: '', expiresOn: '' }); }}>Record override</button>
        </div>}
      </div>
      <div className="lg-venue-debtor-rules__box">
        <h3 className="lg-venue-debtor-rules__h3">Runs</h3>
        <table className="lg-table"><thead><tr>{['When', 'As at', 'How', 'Hirers', 'Bookings cancelled', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{runs.map((r) => <tr key={r.id}><td className="lg-td">{new Date(r.runAt).toLocaleString('en-AU')}</td><td className="lg-td">{String(r.asAt).slice(0, 10)}</td><td className="lg-td">{r.trigger}</td><td className="lg-td">{r.hirers}</td><td className="lg-td">{r.bookingsCancelled}</td>
            <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={async () => setItems(await api.venueDebtorRunItems(r.id))}>What it did</button></td></tr>)}</tbody></table>
        {items && <table className="lg-table lg-mt-2"><thead><tr>{['Hirer', 'Outcome', 'Overdue', 'Booking', 'Detail'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{items.map((i, k) => <tr key={k}><td className="lg-td">{i.hirer}</td><td className="lg-td">{String(i.outcome).replace(/_/g, ' ')}</td><td className="lg-td">{fmtMoney(i.overdue || 0)}</td><td className="lg-td">{i.bookingNumber || ''}</td><td className="lg-td">{i.detail}</td></tr>)}</tbody></table>}
      </div>
    </div>
  );
}

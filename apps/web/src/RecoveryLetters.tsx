import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate } from './ui';
import './styles/screens/batch1.css';

/* =============================================================================
 * DEBT RECOVERY LETTERS (M06 WP01.30)
 *
 * The council's letter for each recovery stage, with merge fields, and the
 * letters each recovery run produced, printed together for mailing.
 * ========================================================================== */
const STAGE: Record<string, string> = { reminder: 'Reminder', overdue_notice: 'Overdue notice', final_notice: 'Final notice', legal_referral: 'Legal referral' };

export function RecoveryLettersPanel({ canConfig }: { canConfig: boolean }) {
  const [data, setData] = useState<any>(null);
  const [edit, setEdit] = useState<any>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setData(await api.recoveryLetterTemplates()); const r: any = await api.recoveryRuns(); setRuns(Array.isArray(r) ? r : r?.runs || []); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const save = async (confirmed: boolean) => { setBusy(true); setErr(null); setMsg(null); try { await api.saveRecoveryLetterTemplate({ ...edit, confirmed }); setMsg(`${edit.name} saved${confirmed ? ' and confirmed' : ''}.`); setEdit(null); await load(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } };
  if (!data) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  return (
    <div className="lg-p-4 lg-mt-5 lg-recovery-letters__box-bordered-rounded">
      <h3 className="lg-fs-lg lg-text-brand lg-recovery-letters__heading-spaced">Recovery letters</h3>
      <div className="lg-hint lg-mb-3" >Each recovery stage produces its letter from the template below, kept with the action so the letter on file is the one that was sent. Merge fields: {data.mergeFields.map((f: string) => `{{${f}}}`).join(', ')}.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Stage</th><th className="lg-th--last">Letter</th><th className="lg-th--last">Pay within</th><th className="lg-th--last">Wording</th>{canConfig && <th className="lg-th--last"></th>}</tr></thead>
        <tbody>{data.templates.map((t: any) => <tr key={t.stage}><td className="lg-td">{STAGE[t.stage]}</td><td className="lg-td">{t.name}{!t.isActive && ' (off)'}</td><td className="lg-td">{t.payWithinDays} days</td><td className="lg-td">{t.confirmed ? 'Confirmed' : 'Proposed'}</td>
          {canConfig && <td className="lg-td"><button type="button" className="lg-btn--ghost" aria-label={`Edit the ${STAGE[t.stage]} letter`} onClick={() => setEdit({ ...t })}>Edit</button></td>}</tr>)}</tbody>
      </table>
      {edit && (
        <div className="lg-mt-3">
          <label className="lg-label">Name<input className="lg-input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
          <label className="lg-label">Subject<input className="lg-input" value={edit.subject} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} /></label>
          <label className="lg-label">Wording<textarea className="lg-input lg-recovery-letters__textarea-min-h200-inherit-font" value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></label>
          <label className="lg-label lg-recovery-letters__label-max-w200">Days to pay<input className="lg-input" inputMode="numeric" value={edit.payWithinDays} onChange={(e) => setEdit({ ...edit, payWithinDays: e.target.value })} /></label>
          <label className="lg-label lg-items-center lg-gap-2 lg-recovery-letters__label-i1"><input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} />Produce this letter</label>
          <div className="lg-flex lg-gap-2">
            <button type="button" className="lg-btn" disabled={busy} onClick={() => save(true)}>Save and confirm</button>
            <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => save(false)}>Save as proposed</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </div>
      )}
      {runs.length > 0 && (
        <div className="lg-mt-4">
          <div className="lg-fs-md lg-fw-600 lg-mb-2">Letters from recent runs</div>
          {runs.slice(0, 10).map((r: any) => <div key={r.id} className="lg-flex lg-gap-3 lg-items-center lg-fs-md lg-mb-1">
            <span>{fmtDate(r.runAt || r.asAt)}: {r.advanced ?? 0} advanced</span>
            <button type="button" className="lg-btn--ghost" onClick={() => window.open(api.recoveryRunLettersUrl(r.id), '_blank')}>Print letters</button>
            <button type="button" className="lg-btn--ghost" onClick={() => window.open(api.recoveryRunLettersUrl(r.id, true), '_blank')}>PDF</button>
          </div>)}
        </div>
      )}
    </div>
  );
}

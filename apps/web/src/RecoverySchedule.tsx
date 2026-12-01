import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney } from './ui';
import './styles/screens/batch1.css';

/* =============================================================================
 * DEBT RECOVERY ON A SCHEDULE (M06 WP01.02)
 *
 * The stages as the council sets them (days overdue, gap after the previous
 * stage, smallest balance, fee, whether a notice goes out), who is due today,
 * a run, and the daily scheduled run once it is turned on.
 * ========================================================================== */
export function RecoverySchedulePanel({ canRun, canConfig }: { canRun: boolean; canConfig: boolean }) {
  const [cfg, setCfg] = useState<any>(null);
  const [edit, setEdit] = useState<any[]>([]);
  const [due, setDue] = useState<any>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const c = await api.recoveryRules(); setCfg(c); setEdit(c.rules.map((r: any) => ({ ...r })));
      setDue(await api.recoveryDue()); setRuns(await api.recoveryRuns());
    } catch (e: any) { setErr(e.message || String(e)); }
  };
  useEffect(() => { load(); }, []);
  const set = (i: number, k: string, v: any) => setEdit((cur) => cur.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  async function save(automatic?: boolean) {
    setBusy(true); setErr(null); setMsg(null);
    try { await api.saveRecoveryRules({ rules: edit, ...(automatic != null ? { automatic } : {}) }); setMsg('Saved.'); await load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function run() {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api.runRecoverySchedule();
      setMsg(`${r.advanced} assessments moved on a stage${r.byStage.length ? ` (${r.byStage.map((b: any) => `${b.count} ${b.label.toLowerCase()}`).join(', ')})` : ''}, ${fmtMoney(r.feesTotal)} in fees.${r.failed.length ? ` ${r.failed.length} could not be: ${r.failed.slice(0, 3).join('; ')}` : ''}`);
      await load();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  if (!cfg) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  return (
    <div className="lg-p-4 lg-mt-5 lg-recovery-schedule__box-bordered-rounded">
      <h3 className="lg-fs-lg lg-text-brand lg-recovery-schedule__heading-spaced">Recovery schedule</h3>
      <div className="lg-hint lg-mb-3" >Each run moves every overdue account on by at most one stage, once it has been overdue long enough, its gap since the last stage has passed and it owes at least the minimum. The fee is charged to the account as a recovery charge. Accounts on an active payment arrangement, or with a hardship application in hand, are left alone; an arrangement that defaults is taken up again.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Stage</th><th className="lg-th--last">On</th><th className="lg-th--last">Days overdue</th><th className="lg-th--last">Days after previous</th><th className="lg-th--last">Smallest balance</th><th className="lg-th--last">Fee</th><th className="lg-th--last">Notice</th><th className="lg-th--last lg-text-right" >Due now</th></tr></thead>
        <tbody>{edit.map((r, i) => (
          <tr key={r.stage}>
            <td className="lg-td lg-fw-600" >{r.label}</td>
            <td className="lg-td"><input type="checkbox" aria-label={`${r.label} on`} checked={!!r.enabled} disabled={!canConfig} onChange={(e) => set(i, 'enabled', e.target.checked)} /></td>
            <td className="lg-td"><input aria-label={`${r.label}, days overdue`} inputMode="numeric" className="lg-input lg-recovery-schedule__input-w90-spaced" value={r.daysOverdue} readOnly={!canConfig} onChange={(e) => set(i, 'daysOverdue', e.target.value)} /></td>
            <td className="lg-td"><input aria-label={`${r.label}, days after the previous stage`} inputMode="numeric" className="lg-input lg-recovery-schedule__input-w90-spaced" value={r.daysAfterPrevious} readOnly={!canConfig} onChange={(e) => set(i, 'daysAfterPrevious', e.target.value)} /></td>
            <td className="lg-td"><input aria-label={`${r.label}, smallest balance`} inputMode="decimal" className="lg-input lg-recovery-schedule__input-w90-spaced" value={r.minBalance} readOnly={!canConfig} onChange={(e) => set(i, 'minBalance', e.target.value)} /></td>
            <td className="lg-td"><input aria-label={`${r.label}, fee`} inputMode="decimal" className="lg-input lg-recovery-schedule__input-w90-spaced" value={r.feeAmount} readOnly={!canConfig} onChange={(e) => set(i, 'feeAmount', e.target.value)} /></td>
            <td className="lg-td"><input type="checkbox" aria-label={`${r.label} sends a notice`} checked={!!r.generateNotice} disabled={!canConfig} onChange={(e) => set(i, 'generateNotice', e.target.checked)} /></td>
            <td className="lg-td lg-text-right" >{due ? due.due.filter((d: any) => d.stage === r.stage).length : ''}</td>
          </tr>))}</tbody>
      </table>
      {due && <p className="lg-fs-md lg-text-muted lg-recovery-schedule__para-spaced">{due.considered} accounts overdue today: {due.due.length} due for a stage, {due.skipped.notYet} not yet, {due.skipped.arrangement} on an arrangement, {due.skipped.hardship} with hardship in hand, {due.skipped.belowMinimum} under the minimum, {due.skipped.allStagesTaken} through every stage.</p>}
      <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mt-2">
        {canConfig && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => save()}>Save the stages</button>}
        {canConfig && <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!cfg.automatic} disabled={busy} onChange={(e) => save(e.target.checked)} />Run this every day by itself</label>}
        {canRun && <button type="button" className="lg-btn" disabled={busy} onClick={run}>{busy ? 'Working…' : 'Run the schedule now'}</button>}
        <span className="lg-fs-md lg-text-muted">{cfg.automatic ? `Runs every day${cfg.lastAutoOn ? `, last on ${fmtDate(cfg.lastAutoOn)}` : ''}.` : 'Runs only when somebody presses Run.'}</span>
      </div>
      {runs.length > 0 && (
        <table className="lg-table lg-mt-3" >
          <caption className="lg-text-left lg-fs-md lg-fw-600 lg-recovery-schedule__caption-padded">Recent runs</caption>
          <thead><tr><th className="lg-th--last">When</th><th className="lg-th--last">By</th><th className="lg-th--last lg-text-right" >Overdue</th><th className="lg-th--last lg-text-right" >Moved on</th><th className="lg-th--last lg-text-right" >Fees</th></tr></thead>
          <tbody>{runs.slice(0, 10).map((r) => <tr key={r.id}><td className="lg-td">{fmtDate(r.runAt)}</td><td className="lg-td">{r.automatic ? 'The daily run' : (r.runBy || 'Unknown')}</td><td className="lg-td lg-text-right" >{r.considered}</td><td className="lg-td lg-text-right" >{r.advanced}</td><td className="lg-td lg-text-right" >{fmtMoney(r.feesTotal)}</td></tr>)}</tbody>
        </table>
      )}
    </div>
  );
}

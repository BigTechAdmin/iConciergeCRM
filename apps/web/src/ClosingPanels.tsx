import { useEffect, useState } from 'react';
import {
  api, periodModules, periodChecklist, periodLog, closePeriod, rolloverPeriod, reopenPeriod, closingRules, saveClosingRule,
  reconDashboard, reconRegister, reconPrepare, reconSign, reconSchedule, moduleTrialBalance, moduleTrialBalanceCsvUrl,
  gstExceptions, gstExceptionsCsvUrl, fbtYears, fbtCalculation, fbtSaveBenefit, fbtRemoveBenefit, fbtReturnCsvUrl,
  ledgerExportProfiles, ledgerExportRuns, ledgerExportFileUrl,
} from './api';
import { fmtDate, fmtMoney } from './ui';
import { Panel, NoPerm } from './RatesFunctions';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';

/* =============================================================================
 * M05: closing a period module by module, the reconciliation register, module
 * trial balances, GST exceptions and fringe benefits tax.
 * ========================================================================== */

const BEHAVIOUR: Record<string, string> = { close_with_period: 'Closes with the period', open_until_rollover: 'Open until rollover', auto_close: 'Closes by itself' };

/** One period: its checklist, each module's status, and close, rollover and reopen. */
export function PeriodClose({ periodId, canEdit, onDone }: { periodId: string; canEdit: boolean; onDone: () => void }) {
  const [st, setSt] = useState<any>(null);
  const [ck, setCk] = useState<any>(null);
  const [log, setLog] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try { const [a, b, c] = await Promise.all([periodModules(periodId), periodChecklist(periodId), periodLog(periodId)]); setSt(a); setCk(b); setLog(c); setErr(null); }
    catch (e: any) { setErr(e?.message || String(e)); }
  };
  useEffect(() => { load(); }, [periodId]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn: () => Promise<any>) => { setBusy(true); try { await fn(); await load(); onDone(); } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); } };
  if (!st) return err ? <div className="lg-err" role="alert">{err}</div> : <div className="lg-empty">Loading the period.</div>;
  const p = st.period;
  return (
    <div className="lg-p-4 lg-mt-4 lg-closing-panels__period-close-box">
      <div className="lg-fw-700 lg-text-brand lg-mb-2">{p.name} ({fmtDate(p.startDate)} to {fmtDate(p.endDate)}), {p.status}{p.rolledOverAt ? ', rolled over' : ''}</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fw-600 lg-closing-panels__period-close-box-2">End-of-period checklist</div>
      <ul className="lg-fs-base lg-closing-panels__period-close-list">
        {ck?.items.map((i: any) => <li key={i.key} className={`${(i.state === 'warning') ? 'lg-closing-panels__li-i1--v1a' : ''}`}><b>{i.label}.</b> {i.detail}</li>)}
      </ul>
      {ck?.warnings > 0 && <div className="lg-fs-md lg-mb-2 lg-closing-panels__period-close-box-3">{ck.warnings} warning{ck.warnings === 1 ? '' : 's'}. A warning does not stop the close; it is recorded with it.</div>}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Module</th><th className="lg-th--last">Rule</th><th className="lg-th--last">Status</th><th className="lg-th--last">Note</th><th className="lg-th--last"/></tr></thead>
        <tbody>{st.modules.map((m: any) => (
          <tr key={m.module}>
            <td className="lg-td">{m.label}</td>
            <td className="lg-td">{BEHAVIOUR[m.behaviour]}{m.financeAfterClose ? '; Finance may post after close' : ''}</td>
            <td className={`lg-td ${(m.status === 'open') ? 'lg-closing-panels__td-i2--v1a' : 'lg-closing-panels__td-i2--v1b'}`}>{m.status === 'open' ? 'Open' : `Closed${m.closedAt ? ` ${fmtDate(m.closedAt)}` : ''}`}</td>
            <td className="lg-td">{m.warning || ''}</td>
            <td className="lg-td">{canEdit && m.status === 'closed' && <button type="button" className="lg-btn--sm" disabled={busy} onClick={() => act(() => reopenPeriod(periodId, m.module))}>Reopen</button>}</td>
          </tr>
        ))}</tbody>
      </table>
      {!canEdit && <NoPerm action="closing, rolling over or reopening a period" perm="finance.admin" />}
      {canEdit && (
        <div className="lg-flex lg-gap-2 lg-mt-3">
          {p.status === 'open' && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => closePeriod(periodId))}>Close the period</button>}
          {p.status === 'closed' && !p.rolledOverAt && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => rolloverPeriod(periodId))}>Roll over: close what is still open</button>}
          {p.status === 'closed' && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => reopenPeriod(periodId))}>Reopen the whole period</button>}
        </div>
      )}
      {log.length > 0 && (
        <details className="lg-mt-3"><summary>What has been done to this period</summary>
          <ul className="lg-fs-md">{log.map((l) => <li key={l.id}>{fmtDate(l.runAt)}: {l.action.replace('_', ' ')}{l.runBy ? ` by ${l.runBy}` : ''}{l.warnings ? `, ${l.warnings} warnings` : ''}.</li>)}</ul>
        </details>
      )}
    </div>
  );
}

/** How each module closes, kept by Finance administration. */
export function ModuleCloseRules({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const load = () => closingRules().then((r) => { setRows(r); setErr(null); }).catch((e) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, []);
  const save = async (m: string, dto: any) => { try { await saveClosingRule(m, dto); await load(); } catch (e: any) { setErr(e?.message || String(e)); } };
  return (
    <details className="lg-mt-4">
      <summary>How each module closes</summary>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <table className="lg-table lg-mt-2">
        <thead><tr><th className="lg-th--last">Module</th><th className="lg-th--last">When it closes</th><th className="lg-th--last">Reconciled first</th><th className="lg-th--last">Finance may post after close</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.module}>
            <td className="lg-td">{r.label}</td>
            <td className="lg-td"><select aria-label={`When ${r.label} closes`} value={r.behaviour} disabled={!canEdit} onChange={(e) => save(r.module, { behaviour: e.target.value })}>
              {Object.entries(BEHAVIOUR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
            <td className="lg-td"><input type="checkbox" aria-label={`Reconcile ${r.label} before close`} checked={r.checkBalance} disabled={!canEdit} onChange={(e) => save(r.module, { checkBalance: e.target.checked })} /></td>
            <td className="lg-td"><input type="checkbox" aria-label={`Finance may post into ${r.label} after close`} checked={r.financeAfterClose} disabled={!canEdit} onChange={(e) => save(r.module, { financeAfterClose: e.target.checked })} /></td>
          </tr>
        ))}</tbody>
      </table>
    </details>
  );
}

const TB_MODULES: Array<[string, string]> = [['payroll', 'Payroll'], ['trust', 'Trust'], ['infringements', 'Infringements'], ['ar', 'Debtors'], ['ap', 'Creditors'], ['rates', 'Rates'], ['assets', 'Assets']];

/** WP03.02, WP03.08, WP03.09: the reconciliation position now, the sign-off register, and each module's trial balance. */
export function ReconciliationsPanel({ canEdit, canAdmin }: { canEdit: boolean; canAdmin: boolean }) {
  const [d, setD] = useState<any>(null);
  const [reg, setReg] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [explain, setExplain] = useState<Record<string, string>>({});
  const [tbMod, setTbMod] = useState('payroll');
  const [tb, setTb] = useState<any>(null);
  const load = async () => {
    try { const [a, b] = await Promise.all([reconDashboard(), reconRegister()]); setD(a); setReg(b); setErr(null); } catch (e: any) { setErr(e?.message || String(e)); }
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { moduleTrialBalance(tbMod).then(setTb).catch((e) => setErr(e?.message || String(e))); }, [tbMod]);
  return (
    <Panel title="Reconciliations" blurb="Each module against its control account in the ledger, as it stands now, how often each is due, and the register of every reconciliation prepared and signed off. A reconciliation is prepared by one officer and signed off by another, and a difference must be explained before it is recorded.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {note && <div role="status" className="lg-mb-2">{note}</div>}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Reconciliation</th><th className="lg-th--last">Ledger</th><th className="lg-th--last">Module</th><th className="lg-th--last">Difference</th><th className="lg-th--last">How often</th><th className="lg-th--last">Last signed off</th><th className="lg-th--last"/></tr></thead>
        <tbody>
          {!d && <tr><td colSpan={7} className="lg-td lg-empty">Loading the reconciliation position.</td></tr>}
          {d?.modules.map((m: any) => (
            <tr key={m.module}>
              <td className="lg-td"><b>{m.label}</b>{m.position?.basis ? <div className="lg-fs-sm lg-text-muted">{m.position.basis}</div> : null}{m.error ? <div className="lg-fs-sm lg-text-danger">{m.error}</div> : null}</td>
              <td className="lg-td">{m.position ? fmtMoney(m.position.ledger) : ''}</td>
              <td className="lg-td">{m.position ? fmtMoney(m.position.moduleBalance) : ''}</td>
              <td className={`lg-td ${(m.position && !m.position.reconciled) ? 'lg-closing-panels__td-i3--v1a' : 'lg-closing-panels__td-i3--v1b'}`}>{m.position ? (m.position.reconciled ? 'Reconciled' : fmtMoney(m.position.difference)) : ''}</td>
              <td className="lg-td">
                {canAdmin ? <select aria-label={`How often ${m.label} is reconciled`} value={m.frequency} onChange={async (e) => { try { await reconSchedule(m.module, { frequency: e.target.value }); await load(); } catch (x: any) { setErr(x?.message || String(x)); } }}>
                  {['daily', 'weekly', 'fortnightly', 'monthly', 'quarterly'].map((f) => <option key={f} value={f}>{f[0].toUpperCase() + f.slice(1)}</option>)}</select> : m.frequency}
              </td>
              <td className={`lg-td ${(m.overdue) ? 'lg-closing-panels__td-i4--v1a' : ''}`}>{m.lastSignedOff ? `${fmtDate(m.lastSignedOff.asAt)} by ${m.lastSignedOff.signedOffBy}` : 'Never'}{m.overdue ? ', overdue' : ''}{m.awaitingSignOff ? `; ${m.awaitingSignOff} waiting for sign-off` : ''}</td>
              <td className="lg-td">{canEdit && m.position && (
                <span className="lg-inline-flex lg-gap-2">
                  {!m.position.reconciled && <input aria-label={`Explain the ${m.label} difference`} className="lg-filter-input lg-closing-panels__reconciliations-panel-input" placeholder="Explain the difference" value={explain[m.module] || ''} onChange={(e) => setExplain({ ...explain, [m.module]: e.target.value })} />}
                  <button type="button" className="lg-btn--sm" onClick={async () => { try { await reconPrepare(m.module, explain[m.module] || ''); setNote(`${m.label} recorded. Somebody else signs it off.`); await load(); } catch (x: any) { setErr(x?.message || String(x)); } }}>Record</button>
                </span>)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="lg-fw-700 lg-text-brand lg-closing-panels__reconciliations-panel-box">Sign-off register</div>
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">As at</th><th className="lg-th--last">Reconciliation</th><th className="lg-th--last">Difference</th><th className="lg-th--last">Explanation</th><th className="lg-th--last">Prepared</th><th className="lg-th--last">Signed off</th><th className="lg-th--last"/></tr></thead>
        <tbody>
          {reg.length === 0 && <tr><td colSpan={7} className="lg-td lg-empty">No reconciliation has been recorded yet.</td></tr>}
          {reg.map((r) => (
            <tr key={r.id}>
              <td className="lg-td">{fmtDate(r.asAt)}</td><td className="lg-td">{r.label}</td><td className="lg-td">{fmtMoney(r.difference)}</td><td className="lg-td">{r.explanation || ''}</td>
              <td className="lg-td">{r.preparedBy}</td><td className="lg-td">{r.status === 'signed_off' ? `${r.signedOffBy}, ${fmtDate(r.signedOffAt)}` : 'Waiting'}</td>
              <td className="lg-td">{r.status !== 'signed_off' && <button type="button" className="lg-btn--sm" onClick={async () => { try { await reconSign(r.id); await load(); } catch (x: any) { setErr(x?.message || String(x)); } }}>Sign off</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="lg-fw-700 lg-text-brand lg-closing-panels__reconciliations-panel-box">Module trial balances</div>
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-2">
        <label htmlFor="tb-mod" className="lg-label">Module</label>
        <select id="tb-mod" value={tbMod} onChange={(e) => setTbMod(e.target.value)}>{TB_MODULES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <a href={moduleTrialBalanceCsvUrl(tbMod)} className="lg-fs-md">Download as CSV</a>
      </div>
      {tb && (
        <div>
          <div className="lg-fs-md lg-mb-2">{tb.title}. Total {fmtMoney(tb.total)}{tb.ledger != null ? `; ${tb.ledgerLabel} ${fmtMoney(tb.ledger)}; difference ${fmtMoney(tb.difference)}` : '; no control account in the ledger'}.</div>
          <table className="lg-table">
            <thead><tr>{tb.columns.map((c: any) => <th key={c.key} className="lg-th--last">{c.label}</th>)}</tr></thead>
            <tbody>
              {tb.rows.length === 0 && <tr><td colSpan={tb.columns.length} className="lg-td lg-empty">Nothing is held in this module.</td></tr>}
              {tb.rows.slice(0, 500).map((r: any, i: number) => <tr key={i}>{tb.columns.map((c: any) => <td key={c.key} className="lg-td">{c.money ? fmtMoney(r[c.key]) : r[c.key]}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/** WP03.12 */
export function GstExceptionsPanel() {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = () => gstExceptions(from, to).then((x) => { setD(x); setErr(null); }).catch((e) => setErr(e?.message || String(e)));
  useEffect(() => { run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Panel title="GST Exceptions" blurb="Every bill, invoice and fee line where the GST is not what its treatment says it should be: 10% of the amount on a taxable line, one eleventh of the total on a taxable fee, nothing on a GST-free line. And every manual journal that posted to a GST account, which no invoice supports.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-3">
        <label htmlFor="gx-from" className="lg-label">From</label><DateInput id="gx-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <label htmlFor="gx-to" className="lg-label">To</label><DateInput id="gx-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <button type="button" className="lg-btn" onClick={run}>Show</button>
        <a href={gstExceptionsCsvUrl(from, to)} className="lg-fs-md">Download as CSV</a>
      </div>
      {d && <div className="lg-fs-md lg-mb-2">{d.count} exception{d.count === 1 ? '' : 's'}, a net difference of {fmtMoney(d.totalDifference)}.</div>}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Source</th><th className="lg-th--last">Reference</th><th className="lg-th--last">Party</th><th className="lg-th--last">Description</th><th className="lg-th--last">Net</th><th className="lg-th--last">GST</th><th className="lg-th--last">Expected</th><th className="lg-th--last">Treatment</th></tr></thead>
        <tbody>
          {d && d.rows.length === 0 && <tr><td colSpan={9} className="lg-td lg-empty">Every GST amount in the period is what its treatment says.</td></tr>}
          {d?.rows.map((r: any, i: number) => (
            <tr key={i}><td className="lg-td">{fmtDate(r.date)}</td><td className="lg-td">{r.source}</td><td className="lg-td">{r.reference}</td><td className="lg-td">{r.party || ''}</td><td className="lg-td">{r.description}</td>
              <td className="lg-td">{r.net == null ? '' : fmtMoney(r.net)}</td><td className="lg-td">{fmtMoney(r.gst)}</td><td className="lg-td">{r.expected == null ? '' : fmtMoney(r.expected)}</td><td className="lg-td">{r.treatment}</td></tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

const FBT_TYPES: Array<[string, string]> = [['car', 'Car'], ['expense_payment', 'Expense payment'], ['property', 'Property'], ['entertainment', 'Entertainment'], ['loan', 'Loan'], ['housing', 'Housing'], ['residual', 'Residual'], ['other', 'Other']];

/** WP03.13 */
export function FbtPanel({ canEdit }: { canEdit: boolean }) {
  const [years, setYears] = useState<any[]>([]);
  const [ye, setYe] = useState('');
  const [d, setD] = useState<any>(null);
  const [emps, setEmps] = useState<any[]>([]);
  const [plant, setPlant] = useState<any[]>([]);
  const [f, setF] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fbtYears().then((y) => { setYears(y); const cur = y.find((x: any) => String(x.yearEnd).slice(0, 10) >= new Date().toISOString().slice(0, 10)) || y[0]; if (cur) setYe(String(cur.yearEnd).slice(0, 10)); }).catch((e) => setErr(e?.message || String(e)));
    api.orgPeople().then((r: any) => setEmps(Array.isArray(r) ? r : r?.rows || [])).catch(() => {});
    api.plantList().then((r: any) => setPlant(Array.isArray(r) ? r : (r as any)?.rows || [])).catch(() => {});
  }, []);
  const load = () => ye && fbtCalculation(ye).then((x) => { setD(x); setErr(null); }).catch((e) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, [ye]); // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    try { await fbtSaveBenefit({ ...f, yearEnd: ye }); setF(null); await load(); } catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Panel title="Fringe Benefits Tax" blurb="The benefits the council provided to employees in the FBT year (1 April to 31 March), their taxable values, the gross-up, the FBT payable, each employee's reportable fringe benefits amount, and the figures for the annual return. The rates for each year are held with the year; confirm them against the ATO before lodging.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-3">
        <label htmlFor="fbt-year" className="lg-label">FBT year ending</label>
        <select id="fbt-year" value={ye} onChange={(e) => setYe(e.target.value)}>{years.map((y) => <option key={y.yearEnd} value={String(y.yearEnd).slice(0, 10)}>{fmtDate(y.yearEnd)}</option>)}</select>
        {ye && <a href={fbtReturnCsvUrl(ye)} className="lg-fs-md">Download the return figures as CSV</a>}
        {canEdit && <button type="button" className="lg-btn" onClick={() => setF({ benefitType: 'car', method: 'statutory', gstCreditable: true })}>+ Record a benefit</button>}
      </div>
      {d && (
        <div className="lg-flex lg-gap-4 lg-wrap lg-fs-base lg-mb-3">
          <span>Type 1 aggregate {fmtMoney(d.return.type1Aggregate)}</span><span>Type 2 aggregate {fmtMoney(d.return.type2Aggregate)}</span>
          <span>Taxable amount {fmtMoney(d.return.grossedUpTotal)}</span><b>FBT payable {fmtMoney(d.return.fbtPayable)}</b>
          <span>{d.return.employeesWithBenefits} employees</span>
        </div>
      )}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Employee</th><th className="lg-th--last">Benefit</th><th className="lg-th--last">Method</th><th className="lg-th--last">Taxable value</th><th className="lg-th--last">Gross-up</th><th className="lg-th--last">FBT</th><th className="lg-th--last"/></tr></thead>
        <tbody>
          {d && d.benefits.length === 0 && <tr><td colSpan={7} className="lg-td lg-empty">No benefits are recorded for this FBT year.</td></tr>}
          {d?.benefits.map((b: any) => (
            <tr key={b.id}><td className="lg-td">{b.employeeNumber} {b.employeeName}</td><td className="lg-td">{b.description}{b.plantNumber ? ` (${b.plantNumber})` : ''}{b.exempt ? `, exempt: ${b.exemptReason}` : ''}</td>
              <td className="lg-td">{b.method.replace('_', ' ')}</td><td className="lg-td">{fmtMoney(b.taxableValue)}</td><td className="lg-td">Type {b.grossUpType}</td><td className="lg-td">{fmtMoney(b.fbt)}</td>
              <td className="lg-td">{canEdit && <button type="button" className="lg-btn--sm" onClick={async () => { try { await fbtRemoveBenefit(b.id); await load(); } catch (e: any) { setErr(e?.message || String(e)); } }}>Remove</button>}</td></tr>
          ))}
        </tbody>
      </table>
      {d?.employees?.length > 0 && (
        <div className="lg-mt-3">
          <div className="lg-fw-600">Reportable fringe benefits amounts</div>
          <ul className="lg-fs-md">{d.employees.map((e: any) => <li key={e.employeeId}>{e.employeeNumber} {e.employeeName}: {fmtMoney(e.reportableFringeBenefitsAmount)}</li>)}</ul>
        </div>
      )}
      {f && (
        <div role="dialog" aria-label="Record a benefit" className="lg-p-3 lg-mt-3 lg-closing-panels__fbt-panel-box">
          <div className="lg-flex lg-gap-3 lg-wrap">
            <div><label className="lg-label" htmlFor="fb-emp">Employee</label>
              <select id="fb-emp" value={f.employeeId || ''} onChange={(e) => setF({ ...f, employeeId: e.target.value })}><option value="">Choose the employee</option>{emps.map((e: any) => <option key={e.id} value={e.id}>{e.employeeNumber} {e.name || `${e.firstName || ''} ${e.lastName || ''}`}</option>)}</select></div>
            <div><label className="lg-label" htmlFor="fb-type">Benefit</label>
              <select id="fb-type" value={f.benefitType} onChange={(e) => setF({ ...f, benefitType: e.target.value })}>{FBT_TYPES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            {f.benefitType === 'car' && <div><label className="lg-label" htmlFor="fb-method">Method</label>
              <select id="fb-method" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}><option value="statutory">Statutory formula</option><option value="operating_cost">Operating cost</option></select></div>}
            {f.benefitType === 'car' && <div><label className="lg-label" htmlFor="fb-plant">Vehicle</label>
              <select id="fb-plant" value={f.plantId || ''} onChange={(e) => setF({ ...f, plantId: e.target.value || null })}><option value="">Not from Plant</option>{plant.map((p: any) => <option key={p.id} value={p.id}>{p.plantNumber} {p.name}</option>)}</select></div>}
            <div className="lg-flex-1 lg-closing-panels__div-i5"><label className="lg-label" htmlFor="fb-desc">Description</label><input id="fb-desc" className="lg-filter-input" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
          </div>
          <div className="lg-flex lg-gap-3 lg-wrap lg-mt-2">
            {f.benefitType === 'car' && f.method === 'statutory' && <>
              <div><label className="lg-label" htmlFor="fb-base">Base value</label><input id="fb-base" type="number" className="lg-filter-input lg-closing-panels__fbt-panel-input" value={f.baseValue ?? ''} onChange={(e) => setF({ ...f, baseValue: e.target.value })} /></div>
              <div><label className="lg-label" htmlFor="fb-days">Days available for private use</label><input id="fb-days" type="number" className="lg-filter-input lg-closing-panels__fbt-panel-input-2" value={f.daysAvailable ?? ''} onChange={(e) => setF({ ...f, daysAvailable: e.target.value })} /></div>
            </>}
            {f.benefitType === 'car' && f.method === 'operating_cost' && <>
              <div><label className="lg-label" htmlFor="fb-op">Operating costs</label><input id="fb-op" type="number" className="lg-filter-input lg-closing-panels__fbt-panel-input" value={f.operatingCosts ?? ''} onChange={(e) => setF({ ...f, operatingCosts: e.target.value })} /></div>
              <div><label className="lg-label" htmlFor="fb-bus">Business use %</label><input id="fb-bus" type="number" className="lg-filter-input lg-closing-panels__fbt-panel-input-3" value={f.businessUsePercent ?? ''} onChange={(e) => setF({ ...f, businessUsePercent: e.target.value })} /></div>
            </>}
            {f.benefitType !== 'car' && <div><label className="lg-label" htmlFor="fb-val">Value of the benefit</label><input id="fb-val" type="number" className="lg-filter-input lg-closing-panels__fbt-panel-input" value={f.grossValue ?? ''} onChange={(e) => setF({ ...f, grossValue: e.target.value })} /></div>}
            <div><label className="lg-label" htmlFor="fb-contrib">Employee contribution</label><input id="fb-contrib" type="number" className="lg-filter-input lg-closing-panels__fbt-panel-input" value={f.employeeContribution ?? ''} onChange={(e) => setF({ ...f, employeeContribution: e.target.value })} /></div>
            <label className="lg-fs-md lg-closing-panels__fbt-panel-label"><input type="checkbox" checked={f.gstCreditable !== false} onChange={(e) => setF({ ...f, gstCreditable: e.target.checked })} /> The council claims a GST credit on it (type 1)</label>
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-3"><button type="button" className="lg-btn" onClick={save}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setF(null)}>Cancel</button></div>
        </div>
      )}
    </Panel>
  );
}

/** BR-E04: the general ledger, debtors and receipts as files for another finance system. */
export function LedgerExportsPanel() {
  const today = new Date().toISOString().slice(0, 10);
  const [d, setD] = useState<any>(null);
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [runs, setRuns] = useState<Record<string, any[]>>({});
  const [err, setErr] = useState<string | null>(null);
  const load = () => ledgerExportProfiles().then(async (x) => { setD(x); const r: Record<string, any[]> = {}; for (const p of x.profiles) r[p.code] = await ledgerExportRuns(p.code).catch(() => []); setRuns(r); }).catch((e) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, []);
  return (
    <Panel title="Exports for Another Finance System" blurb="The general ledger, the debtor master and the receipts, as files laid out for another finance system to import. Starting layouts are supplied for TechnologyOne; each must be matched to the council's own import template, and a layout says whether it has been. Every export is logged, and exporting the same file twice is recognised.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-3">
        <label htmlFor="lx-from" className="lg-label">From</label><DateInput id="lx-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <label htmlFor="lx-to" className="lg-label">To</label><DateInput id="lx-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Export</th><th className="lg-th--last">Layout</th><th className="lg-th--last">Last run</th><th className="lg-th--last"/></tr></thead>
        <tbody>
          {d && d.profiles.length === 0 && <tr><td colSpan={4} className="lg-td lg-empty">No export layouts are set up.</td></tr>}
          {d?.profiles.map((p: any) => (
            <tr key={p.code}>
              <td className="lg-td"><b>{p.name}</b><div className="lg-fs-sm lg-text-muted">{p.notes}</div></td>
              <td className="lg-td">{p.confirmed ? 'Matched to the council\'s template' : 'Not yet matched to the council\'s template'}</td>
              <td className="lg-td">{runs[p.code]?.[0] ? `${fmtDate(runs[p.code][0].runAt)}, ${runs[p.code][0].rows} rows` : 'Never'}</td>
              <td className="lg-td"><a href={ledgerExportFileUrl(p.code, p.kind === 'debtors' ? undefined : from, p.kind === 'debtors' ? undefined : to)} onClick={() => setTimeout(load, 1500)}>Download</a></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

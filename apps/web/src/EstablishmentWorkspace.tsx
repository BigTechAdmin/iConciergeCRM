import { useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { LeaveCalendar, LeaveTypesPanel, LeaveRequestFile } from './LeaveExtras';
import { fmtDate, fmtMoney, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { ScreenTabs, PanelHead, Explainer, TabBadge, Lead } from './ScreenTabs';
import { useConfirm } from './Dialog';
import { toCsv, downloadText } from './csv';
import { DateInput } from './DateInput';
import { OrgStructureEditor, LevelNamesPanel } from './OrgStructurePanels';
import { Drawer } from './Drawer';
import './styles/screens/batch4.css';

/* =============================================================================
 * THE ESTABLISHMENT, THE LEAVE REPORT, AND THE OTHER STRUCTURES.
 *
 * Three things a council asks for by name, each of which the API could already
 * answer and no screen asked:
 *
 *   ESTABLISHMENT — how many positions are funded, how many are filled, and
 *     what the difference is costing or saving. The first question in any
 *     organisational review and the number a general manager reports to
 *     council.
 *   LEAVE ANALYSIS BY STRUCTURE — what is owed, what is building up, what was
 *     taken, rolled up each part of the organisation. The owed figure is the
 *     employee-benefits provision in the financial statements, so it is an
 *     audited number and not a convenience.
 *   MORE THAN ONE STRUCTURE — cost centres, WHS zones, reporting groupings. A
 *     council runs several at once over the same people and the operational
 *     tree can express exactly one of them.
 *
 * ===================== WHY EACH ONE IS ITS OWN SCREEN =======================
 *
 * These were nearly built as three panels of one People screen, which is how
 * the screens this product has just finished un-stacking got that way. A
 * director opens the establishment to answer one question about their own
 * directorate; a payroll officer opens the leave analysis before a quarter end;
 * the structures screen is opened perhaps twice a year by whoever is building
 * one. Nothing is gained by putting all three in front of all three people, so
 * each is a tab of the module and the busier two are chunked again inside.
 *
 * ===================== HOURS AND HEADS AND FTE AND DOLLARS ==================
 *
 * Every figure here is reported in the unit somebody actually uses, side by
 * side rather than one standing in for the other. HEADS are what a manager
 * rosters and a payroll officer pays; FTE is what the budget is built from;
 * HOURS are what a leave balance is; DOLLARS are what the balance is worth at
 * today's rate. A screen that picks one of them is wrong for whoever wanted
 * another, which is why none of these tables is narrower than it looks.
 * ===========================================================================*/

const money = fmtMoney;
const hrs = (n: any) => n == null || Number(n) === 0 ? '—' : Number(n).toFixed(n % 1 ? 1 : 0) + 'h';
const fte = (n: any) => n == null ? '—' : Number(n).toFixed(2);
const today = () => new Date().toISOString().slice(0, 10);
const yearAgo = () => { const d = new Date(); d.setFullYear(d.getFullYear() - 1); return d.toISOString().slice(0, 10); };

/** Indentation depth from a flat list of units carrying parentId. */
function depths(units: Array<{ id: string; parentId?: string | null }>): Map<string, number> {
  const byId = new Map(units.map((u) => [u.id, u]));
  const out = new Map<string, number>();
  const walk = (id: string, guard = 0): number => {
    if (out.has(id)) return out.get(id)!;
    const u = byId.get(id);
    const p = u?.parentId;
    /* The guard is not defensive decoration. A unit whose parent chain loops —
       which a restructure done in the wrong order genuinely produces — would
       otherwise hang the browser rather than draw a slightly wrong indent. */
    const d = !p || !byId.has(p) || guard > 20 ? 0 : walk(p, guard + 1) + 1;
    out.set(id, d);
    return d;
  };
  for (const u of units) walk(u.id);
  return out;
}

function kpi(label: string, value: any, sub: string, tone?: 'warn') {
  return (
    <div className="lg-flex-1 lg-establishment-workspace__panel lg-establishment-workspace__div-i1" style={cssVars({ '--lg-establishment-workspace-i1-border': cssPx(`1px solid ${tone === 'warn' ? 'var(--lg-amber-200)' : 'var(--lg-line)'}`) })}>
      <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-establishment-workspace__text">{label}</div>
      <div className={`lg-fw-800 lg-mt-1 lg-tabular lg-establishment-workspace__text-2 ${(tone === 'warn') ? 'lg-establishment-workspace__div-i2--v1a' : 'lg-establishment-workspace__div-i2--v1b'}`}>{value}</div>
      <div className="lg-fs-sm lg-text-muted">{sub}</div>
    </div>
  );
}

/** The structure picker both reports share, so the two cannot disagree. */
function StructurePicker({ value, onChange, structures }: { value: string; onChange: (v: string) => void; structures: any[] }) {
  return (
    <label className="lg-fs-sm lg-fw-700 lg-establishment-workspace__structure-picker-label">
      Structure
      <select value={value} onChange={(e) => onChange(e.target.value)} className="lg-input lg-mb-0 lg-block lg-mt-1 lg-establishment-workspace__structure-picker-select">
        <option value="">Every unit, whichever structure it is in</option>
        {structures.map((s) => <option key={s.id} value={s.id}>{s.name}{s.isOperational ? ' (operational)' : ''}</option>)}
      </select>
    </label>
  );
}

export function EstablishmentWorkspace({ tab = 'establishment', canEdit = true, canApprove = false }:
  { tab?: string; canEdit?: boolean; canApprove?: boolean }) {
  const label = tab === 'leave' ? 'Leave' : 'Establishment';
  const [structures, setStructures] = useState<any[]>([]);
  useEffect(() => { api.orgStructures().then(setStructures).catch(() => setStructures([])); }, []);
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Organisation', label)} />
      <div className="lg-p-5">
        {tab === 'leave' && <LeaveScreen structures={structures} canEdit={canEdit} canApprove={canApprove} />}
        {tab !== 'leave' && <Establishment structures={structures} />}
      </div>
    </div>
  );
}

/* ============================================================ ESTABLISHMENT */
function Establishment({ structures }: { structures: any[] }) {
  const [asAt, setAsAt] = useState(today());
  const [structureId, setStructureId] = useState('');
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api.peopleEstablishment({ asAt, structureId: structureId || undefined })
      .then((d) => { if (live) { setData(d); setErr(null); setLoading(false); } })
      .catch((e) => { if (live) { setErr(String(e.message || e)); setLoading(false); } });
    return () => { live = false; };
  }, [asAt, structureId]);

  const units: any[] = data?.units || [];
  const d = useMemo(() => depths(units), [units]);
  const t = data?.total || {};

  function exportCsv() {
    const rows: any[][] = [['Unit', 'Code', 'Cost centre', 'Positions', 'Filled', 'Funded vacancies', 'Unfunded vacancies', 'FTE', 'Filled FTE', 'Funded FTE', 'Funded but empty FTE']];
    for (const u of units) rows.push([u.name, u.code, u.costCentre, u.positions, u.filled, u.fundedVacancies, u.unfundedVacancies, u.fte, u.filledFte, u.fundedFte, u.fundedButEmptyFte]);
    rows.push(['TOTAL (every active position)', '', '', t.positions, t.filled, t.fundedVacancies, t.unfundedVacancies, t.fte, t.filledFte, t.fundedFte, t.fundedButEmptyFte]);
    downloadText(`establishment-${asAt}.csv`, toCsv(rows));
  }

  if (err) return <div className="lg-err" role="alert">{err}</div>;

  return (
    <div>
      <div className="lg-flex lg-gap-4 lg-items-end lg-wrap lg-mb-4">
        <label className="lg-fs-sm lg-fw-700 lg-establishment-workspace__structure-picker-label">
          As at
          <DateInput type="date" value={asAt} onChange={(e) => setAsAt(e.target.value || today())}
            className="lg-input" wrapClassName="lg-date-input--fill lg-establishment-workspace__dateinput-wrap-i7" />
        </label>
        <StructurePicker value={structureId} onChange={setStructureId} structures={structures} />
        <div className="lg-ml-auto lg-flex lg-gap-2">
          <button className="lg-btn--ghost" onClick={exportCsv} disabled={units.length === 0}>Export (CSV)</button>
        </div>
      </div>

      <Explainer summary="Why vacant and unfunded are two separate columns" className="lg-establishment-workspace__explainer-i3">
        They answer different questions and a council acts on each differently. A <b>funded vacancy</b> is a
        seat to recruit to and a cost that will land. An <b>unfunded vacancy</b> is a seat held open against a
        saving — real, on the structure, and deliberately not being filled. Reported as one number, "11
        vacancies" tells a council to recruit to four posts it has already decided not to, and tells its
        finance director to expect a cost that is not coming.
        <br /><br />
        The date matters for the same reason: a position funded out of a one-year grant is establishment this
        year and not next, so next year's budget is built by asking this question about a future date.
      </Explainer>

      <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
        {kpi('Positions', t.positions ?? '—', `${t.filled ?? 0} filled`)}
        {kpi('Establishment FTE', fte(t.fte), `${fte(t.filledFte)} filled`)}
        {kpi('Funded FTE', fte(t.fundedFte), `at ${fmtDate(asAt)}`)}
        {kpi('Funded but empty', fte(t.fundedButEmptyFte), 'budget carrying empty seats', Number(t.fundedButEmptyFte) > 0 ? 'warn' : undefined)}
        {kpi('Funded vacancies', t.fundedVacancies ?? '—', 'to recruit to')}
        {kpi('Unfunded vacancies', t.unfundedVacancies ?? '—', 'held against a saving', Number(t.unfundedVacancies) > 0 ? 'warn' : undefined)}
      </div>

      {Number(t.fundedButEmptyFte) < 0 && (
        <div className="lg-err lg-mb-4" role="alert">
          There are {fte(Math.abs(Number(t.fundedButEmptyFte)))} more FTE filled than funded at this date. That is
          people being paid out of funding the establishment does not carry, which is a different and more
          urgent conversation than a vacancy.
        </div>
      )}
      {data?.note && <div className="lg-banner lg-mb-4" role="status">{data.note}</div>}

      <div className="lg-establishment-workspace__establishment-card">
        <div className="lg-fw-700 lg-fs-base lg-establishment-workspace__establishment-box">
          By part of the organisation
          <span className="lg-fw-400 lg-text-muted lg-fs-md lg-ml-2">
            every figure is this unit and everything under it, to any depth
          </span>
        </div>
        <div className="lg-establishment-workspace__establishment-box-2">
          <table className="lg-table">
            <thead>
              <tr>
                <th className="lg-th--last">Unit</th>
                <th className="lg-th--last lg-text-right" >Positions</th>
                <th className="lg-th--last lg-text-right" >Filled</th>
                <th className="lg-th--last lg-text-right" >Funded vac.</th>
                <th className="lg-th--last lg-text-right" >Unfunded vac.</th>
                <th className="lg-th--last lg-text-right" >FTE</th>
                <th className="lg-th--last lg-text-right" >Filled FTE</th>
                <th className="lg-th--last lg-text-right" >Funded FTE</th>
                <th className="lg-th--last lg-text-right" >Funded but empty</th>
              </tr>
            </thead>
            <tbody>
              {units.map((u) => (
                <tr key={u.id}>
                  <td className="lg-td lg-establishment-workspace__td-i4" style={cssVars({ '--lg-establishment-workspace-i4-padding-left': cssPx(14 + (d.get(u.id) || 0) * 16) })}>
                    <div className={`lg-fs-md ${((d.get(u.id) || 0) === 0) ? 'lg-establishment-workspace__div-i5--v1a' : 'lg-establishment-workspace__div-i5--v1b'}`}>{u.name}</div>
                    <div className="lg-fs-sm lg-text-muted">{u.code}{u.costCentre ? ` · cost centre ${u.costCentre}` : ''}</div>
                  </td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{u.positions}</td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{u.filled}</td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{u.fundedVacancies || '—'}</td>
                  <td className={`lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell ${(u.unfundedVacancies) ? 'lg-establishment-workspace__td-i6--v1a' : ''}`}>{u.unfundedVacancies || '—'}</td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{fte(u.fte)}</td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{fte(u.filledFte)}</td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{fte(u.fundedFte)}</td>
                  <td className="lg-td lg-text-right lg-fw-700 lg-tabular lg-establishment-workspace__establishment-cell">{fte(u.fundedButEmptyFte)}</td>
                </tr>
              ))}
              {!units.length && (
                <tr><td className="lg-td lg-text-muted" colSpan={9}>
                  {loading ? 'Loading…' : 'No active units in this structure. Build the structure on the Org Structure screen, then place positions into it.'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <p className="lg-fs-sm lg-text-muted lg-mt-3 lg-establishment-workspace__establishment-para">
        Rows cannot be added up to the totals above, and are not meant to be: each row already includes
        everything beneath it, so adding them would count a branch once for itself, once for its directorate
        and once for the executive.
      </p>
    </div>
  );
}

/* ==================================================================== LEAVE */
function LeaveScreen({ structures, canEdit, canApprove }: { structures: any[]; canEdit: boolean; canApprove: boolean }) {
  const [pending, setPending] = useState<number>(0);
  useEffect(() => {
    api.leaveRequests({ status: 'submitted' }).then((r) => setPending((r || []).length)).catch(() => {});
  }, []);
  return (
    <ScreenTabs remember="people.leave" tabs={[
      {
        key: 'analysis', label: 'Analysis',
        lead: 'What the council owes, what is building up, and what was actually taken — rolled up each part of the organisation.',
        render: () => <LeaveAnalysis structures={structures} />,
      },
      {
        key: 'requests', label: 'Requests', badge: <TabBadge n={pending} tone="warn" title={`${pending} awaiting a decision`} />,
        lead: 'Absences recorded against a balance. Approving one moves the balance; cancelling an approved one puts the hours back.',
        render: () => <LeaveRequests canEdit={canEdit} onCount={setPending} />,
      },
      { key: 'calendar', label: 'Team calendar', lead: 'Who is away, day by day, for a part of the organisation.', render: () => <LeaveCalendar /> },
      { key: 'file', label: 'Evidence and amendments', lead: 'Certificates attached to a request, and changes to leave already approved.', render: () => <LeaveRequestFile canEdit={canEdit} /> },
      { key: 'types', label: 'Leave types', lead: 'The award\'s leave types and the council\'s own, with who may take each.', render: () => <LeaveTypesPanel canApprove={canApprove} /> },
      {
        key: 'balances', label: 'Balances & accrual',
        lead: 'One person\'s balances and every movement behind them, and the monthly accrual that moves everybody at once.',
        render: () => <LeaveBalances canApprove={canApprove} />,
      },
      { key: 'lsl', label: 'Long service leave', lead: 'Long service leave calculated from service, the liability, and what is paid on termination.', render: () => <LongServiceLeave canEdit={canEdit} canApprove={canApprove} /> },
    ]} />
  );
}

/* WP08.11: long service leave calculated from service (migration 0406). */
function LongServiceLeave({ canEdit, canApprove }: { canEdit: boolean; canApprove: boolean }) {
  const [sch, setSch] = useState<any>(null); const [liab, setLiab] = useState<any>(null); const [pos, setPos] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const [prior, setPrior] = useState<{ years: string; employer: string }>({ years: '', employer: '' }); const [reason, setReason] = useState('resignation');
  const load = () => { api.lslGet('scheme').then(setSch).catch((e: any) => setErr(e.message)); api.lslGet('liability').then(setLiab).catch((e: any) => setErr(e.message)); };
  useEffect(() => { load(); }, []);
  const run = async (f: () => Promise<any>, ok: (r: any) => string) => { setErr(null); setMsg(null); try { const r = await f(); setMsg(ok(r)); load(); } catch (e: any) { setErr(e.message); } };
  const open = async (id: string) => { setErr(null); try { const p = await api.lslGet(id); setPos(p); setPrior({ years: String(p.priorServiceYears || ''), employer: p.priorEmployer || '' }); } catch (e: any) { setErr(e.message); } };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {msg && <div className="lg-text-success lg-mb-2">{msg}</div>}
      {sch && <div className="lg-flex lg-gap-3 lg-items-end lg-wrap lg-mb-3">
        <label className="lg-label">Scheme<input className="lg-input" value={sch.name} disabled={!canApprove} onChange={(e) => setSch({ ...sch, name: e.target.value })} /></label>
        <label className="lg-label">Weeks<input type="number" className="lg-input lg-establishment-workspace__w80" value={sch.entitlementWeeks} disabled={!canApprove} onChange={(e) => setSch({ ...sch, entitlementWeeks: e.target.value })} /></label>
        <label className="lg-label">after years<input type="number" className="lg-input lg-establishment-workspace__w80" value={sch.qualifyingYears} disabled={!canApprove} onChange={(e) => setSch({ ...sch, qualifyingYears: e.target.value })} /></label>
        <label className="lg-label">Pro rata on leaving after years<input type="number" className="lg-input lg-establishment-workspace__w80" value={sch.proRataAfterYears ?? ''} disabled={!canApprove} onChange={(e) => setSch({ ...sch, proRataAfterYears: e.target.value === '' ? null : e.target.value })} /></label>
        <label className="lg-label">Weekly hours if none recorded<input type="number" className="lg-input lg-establishment-workspace__w80" value={sch.defaultWeeklyHours} disabled={!canApprove} onChange={(e) => setSch({ ...sch, defaultWeeklyHours: e.target.value })} /></label>
        {canApprove && <button type="button" className="lg-btn" onClick={() => run(() => api.lslPut('scheme', sch), () => 'Scheme saved.')}>Save scheme</button>}
        {canApprove && <button type="button" className="lg-btn--ghost" onClick={() => run(() => api.lslPost('recognise', {}), (r) => `${r.employees} balance(s) brought up to their service, ${r.hours} hours.`)}>Recognise entitlements</button>}
      </div>}
      {liab && <table className="lg-table"><thead><tr><th className="lg-th">Employee</th><th className="lg-th">Years</th><th className="lg-th">Vested</th><th className="lg-th">Accrued hours</th><th className="lg-th">Taken</th><th className="lg-th">Liability hours</th></tr></thead>
        <tbody>{liab.rows.map((r: any) => <tr key={r.employeeId}><td className="lg-td"><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-establishment-workspace__long-service-leave-button" onClick={() => open(r.employeeId)}>{r.employeeNumber} {r.name}</button></td><td className="lg-td">{r.serviceYears}</td><td className="lg-td">{r.vested ? 'Yes' : 'No'}</td><td className="lg-td">{r.accruedHours}</td><td className="lg-td">{r.takenHours}</td><td className="lg-td">{r.liabilityHours}</td></tr>)}
          <tr className="lg-fw-700"><td className="lg-td" colSpan={5}>Total (vested {liab.totals.vestedHours}, not yet vested {liab.totals.unvestedHours})</td><td className="lg-td">{liab.totals.liabilityHours}</td></tr></tbody></table>}
      {pos && <div className="lg-p-4 lg-mt-3 lg-establishment-workspace__long-service-leave-card">
        <div className="lg-fw-700">{pos.employeeNumber} {pos.name}</div>
        <div className="lg-text-muted lg-fs-md">Started {fmtDate(pos.startDate)}{pos.priorServiceYears ? `, plus ${pos.priorServiceYears} years recognised${pos.priorEmployer ? ` from ${pos.priorEmployer}` : ''}` : ''}. {pos.serviceYears} years of service, {pos.accruedWeeks} weeks ({pos.accruedHours} hours) accrued, {pos.vested ? 'vested' : 'not yet vested'}. Balance {pos.balanceHours} hours. Payable on leaving now: {pos.payableOnTermination} hours.</div>
        {canEdit && <div className="lg-flex lg-gap-2 lg-items-end lg-mt-2">
          <label className="lg-label">Recognised prior service (years)<input type="number" className="lg-input lg-establishment-workspace__w90" value={prior.years} onChange={(e) => setPrior({ ...prior, years: e.target.value })} /></label>
          <label className="lg-label">From<input className="lg-input" value={prior.employer} onChange={(e) => setPrior({ ...prior, employer: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" onClick={() => run(() => api.lslPut(`${pos.employeeId}/prior-service`, { priorServiceYears: Number(prior.years || 0), priorEmployer: prior.employer }), () => 'Prior service recorded.').then(() => open(pos.employeeId))}>Save prior service</button>
        </div>}
        {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-mt-2">
          <label className="lg-label">Employment ended by<select className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)}>{['resignation', 'retirement', 'redundancy', 'death', 'end of contract', 'dismissal', 'misconduct'].map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
          <button type="button" className="lg-btn--ghost" onClick={() => run(() => api.lslPost(`${pos.employeeId}/termination`, { reason }), (r) => `${r.paidHours} hours paid out. ${r.why}`).then(() => open(pos.employeeId))}>Pay out on termination</button>
        </div>}
      </div>}
    </div>
  );
}

function LeaveAnalysis({ structures }: { structures: any[] }) {
  const [from, setFrom] = useState(yearAgo());
  const [to, setTo] = useState(today());
  const [excessive, setExcessive] = useState('304');
  const [structureId, setStructureId] = useState('');
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    const n = Number(excessive);
    api.peopleLeaveAnalysis({
      from, to, structureId: structureId || undefined,
      excessiveHours: Number.isFinite(n) && n > 0 ? n : undefined,
    }).then((dd) => { if (live) { setData(dd); setErr(null); setLoading(false); } })
      .catch((e) => { if (live) { setErr(String(e.message || e)); setLoading(false); } });
    return () => { live = false; };
  }, [from, to, excessive, structureId]);

  const units: any[] = data?.units || [];
  const d = useMemo(() => depths(units), [units]);
  const t = data?.total || {};

  function exportCsv() {
    const rows: any[][] = [['Unit', 'Code', 'Employees', 'Owed hours', 'Owed dollars', 'Owed hours per employee', `Over ${data?.excessiveHours}h annual leave`, 'Taken hours in period', 'Awaiting approval', 'Planned hours (not yet started)']];
    for (const u of units) rows.push([u.name, u.code, u.employees, u.owedHours, u.owedDollars, u.owedPerEmployee, u.excessiveCount, u.takenHours, u.awaitingApproval, u.plannedHours]);
    downloadText(`leave-analysis-${to}.csv`, toCsv(rows));
  }

  if (err) return <div className="lg-err" role="alert">{err}</div>;

  return (
    <div>
      <div className="lg-flex lg-gap-4 lg-items-end lg-wrap lg-mb-4">
        <label className="lg-fs-sm lg-fw-700 lg-establishment-workspace__structure-picker-label">Taken from
          <DateInput type="date" value={from} onChange={(e) => setFrom(e.target.value || yearAgo())} className="lg-input" wrapClassName="lg-date-input--fill lg-establishment-workspace__dateinput-wrap-i14" />
        </label>
        <label className="lg-fs-sm lg-fw-700 lg-establishment-workspace__structure-picker-label">to
          <DateInput type="date" value={to} onChange={(e) => setTo(e.target.value || today())} className="lg-input" wrapClassName="lg-date-input--fill lg-establishment-workspace__dateinput-wrap-i22" />
        </label>
        <label className="lg-fs-sm lg-fw-700 lg-establishment-workspace__structure-picker-label">Excessive above
          <input value={excessive} inputMode="numeric" onChange={(e) => setExcessive(e.target.value)} className="lg-input lg-mb-0 lg-block lg-mt-1 lg-establishment-workspace__w90" />
        </label>
        <StructurePicker value={structureId} onChange={setStructureId} structures={structures} />
        <div className="lg-ml-auto">
          <button className="lg-btn--ghost" onClick={exportCsv} disabled={units.length === 0}>Export (CSV)</button>
        </div>
      </div>

      <Explainer summary="What the owed figure is, and what it is not" className="lg-establishment-workspace__explainer-i3">
        It is the balance of the leave types a council pays out when somebody leaves, at <b>today's</b> hourly
        rate rather than the rate the hours were earned at. That is the right answer for a provision — the
        council will pay the balance at whatever the rate is then — and it is why the figure moves when an
        award increase lands, which surprises people and should.
        <br /><br />
        On-costs are <b>not</b> included: superannuation, leave loading and payroll tax are a council-level
        percentage applied in the notes to the financial statements, not a per-employee figure.
        {data?.excessiveHours ? <> The excessive threshold is set above and defaults to {data.excessiveHours} hours,
          which is eight weeks on a 38-hour week — where the Local Government (State) Award and most councils' own
          policies call annual leave excessive.</> : null}
      </Explainer>

      <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
        {kpi('Leave owed', hrs(t.owedHours), 'of the types paid out on termination')}
        {kpi('At today\'s rates', money(t.owedDollars), 'employee benefits provision')}
        {kpi('Taken in the period', hrs(t.takenHours), `${fmtDate(from)} to ${fmtDate(to)}`)}
        {kpi('Over the threshold', (units.reduce((a, u) => a + (u.parentId ? 0 : Number(u.excessiveCount) || 0), 0)) || '—',
          `more than ${data?.excessiveHours ?? 304}h annual leave`,
          units.some((u) => !u.parentId && u.excessiveCount) ? 'warn' : undefined)}
      </div>

      <div className="lg-mb-4 lg-establishment-workspace__establishment-card">
        <div className="lg-fw-700 lg-fs-base lg-establishment-workspace__establishment-box">
          By part of the organisation
          <span className="lg-fw-400 lg-text-muted lg-fs-md lg-ml-2">the same walk the establishment uses, so the two agree about who is where</span>
        </div>
        <div className="lg-establishment-workspace__establishment-box-2">
          <table className="lg-table">
            <thead>
              <tr>
                <th className="lg-th--last">Unit</th>
                <th className="lg-th--last lg-text-right" >People</th>
                <th className="lg-th--last lg-text-right" >Owed</th>
                <th className="lg-th--last lg-text-right" >Worth</th>
                <th className="lg-th--last lg-text-right" >Per person</th>
                <th className="lg-th--last lg-text-right" >Over threshold</th>
                <th className="lg-th--last lg-text-right" >Taken</th>
                <th className="lg-th--last lg-text-right" >Awaiting</th>
                <th className="lg-th--last lg-text-right" title="Approved or requested leave that has not started yet">Planned</th>
              </tr>
            </thead>
            <tbody>
              {units.map((u) => (
                <tr key={u.id}>
                  <td className="lg-td lg-establishment-workspace__td-i8" style={cssVars({ '--lg-establishment-workspace-i8-padding-left': cssPx(14 + (d.get(u.id) || 0) * 16) })}>
                    <div className={`lg-fs-md ${((d.get(u.id) || 0) === 0) ? 'lg-establishment-workspace__div-i9--v1a' : 'lg-establishment-workspace__div-i9--v1b'}`}>{u.name}</div>
                    <div className="lg-fs-sm lg-text-muted">{u.code}</div>
                  </td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{u.employees}</td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{hrs(u.owedHours)}</td>
                  <td className="lg-td lg-text-right lg-fw-700 lg-tabular lg-establishment-workspace__establishment-cell">{money(u.owedDollars)}</td>
                  <td className="lg-td lg-text-right lg-text-muted lg-tabular lg-establishment-workspace__establishment-cell">{u.owedPerEmployee ? `${u.owedPerEmployee}h` : '—'}</td>
                  <td className={`lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell ${(u.excessiveCount) ? 'lg-establishment-workspace__td-i10--v1a' : ''}`}>{u.excessiveCount || '—'}</td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{hrs(u.takenHours)}</td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{u.awaitingApproval || '—'}</td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{u.plannedHours ? hrs(u.plannedHours) : '—'}</td>
                </tr>
              ))}
              {!units.length && <tr><td className="lg-td lg-text-muted" colSpan={9}>{loading ? 'Loading…' : 'No active units in this structure.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {(data?.forecast || []).length > 0 && <div className="lg-mb-4 lg-establishment-workspace__establishment-card">
        <div className="lg-fw-700 lg-fs-base lg-establishment-workspace__establishment-box">Planned leave by team, month by month</div>
        <table className="lg-table">
          <thead><tr>{['Month', 'Team', 'Hours', 'Requests', 'Not yet approved'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{data.forecast.map((f: any, i: number) => <tr key={i}><td className="lg-td">{f.month}</td><td className="lg-td">{f.unit || 'No team'}</td><td className="lg-td lg-tabular lg-establishment-workspace__establishment-cell">{hrs(f.hours)}</td><td className="lg-td lg-tabular lg-establishment-workspace__establishment-cell">{f.requests}</td><td className="lg-td lg-tabular lg-establishment-workspace__establishment-cell">{f.notYetApproved || ''}</td></tr>)}</tbody>
        </table>
      </div>}

      <div className="lg-establishment-workspace__establishment-card">
        <div className="lg-fw-700 lg-fs-base lg-establishment-workspace__establishment-box">By leave type</div>
        <table className="lg-table">
          <thead>
            <tr>
              <th className="lg-th--last">Type</th>
              <th className="lg-th--last">Paid out on termination</th>
              <th className="lg-th--last lg-text-right" >People with a balance</th>
              <th className="lg-th--last lg-text-right" >Balance</th>
            </tr>
          </thead>
          <tbody>
            {(data?.byType || []).map((x: any) => (
              <tr key={x.code}>
                <td className="lg-td"><b>{x.name}</b> <span className="lg-text-muted lg-fs-sm">{x.code}</span></td>
                <td className={`lg-td lg-fs-md ${(x.isLiability) ? 'lg-establishment-workspace__td-i11--v1a' : 'lg-establishment-workspace__td-i11--v1b'}`}>{x.isLiability ? 'Yes — part of the provision' : 'No'}</td>
                <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{x.employees || '—'}</td>
                <td className="lg-td lg-text-right lg-fw-700 lg-tabular lg-establishment-workspace__establishment-cell">{hrs(x.balanceHours)}</td>
              </tr>
            ))}
            {!(data?.byType || []).length && <tr><td className="lg-td lg-text-muted" colSpan={4}>No leave types are active.</td></tr>}
          </tbody>
        </table>
      </div>
      {data?.note && <p className="lg-fs-sm lg-text-muted lg-mt-3 lg-establishment-workspace__establishment-para">{data.note}</p>}
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  submitted: 'Awaiting a decision', approved: 'Approved', taken: 'Taken',
  declined: 'Declined', cancelled: 'Cancelled', draft: 'Draft',
};

function LeaveRequests({ canEdit, onCount }: { canEdit: boolean; onCount: (n: number) => void }) {
  const [status, setStatus] = useState('submitted');
  const [rows, setRows] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /* The product's own dialog rather than window.prompt. A prompt is an
     unstyled box outside the page that cannot be validated and that a screen
     reader never meets, and the thing it collects here — the reason a person
     is told their leave was refused — is the only thing they will be told. */
  const confirm = useConfirm();

  const load = () => api.leaveRequests({ status: status || undefined }).then((r) => {
    setRows(r || []);
    if (status === 'submitted') onCount((r || []).length);
  }).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, [status]);

  async function act(r: any, kind: 'approve' | 'decline' | 'cancel') {
    let reason: string | null = '';
    const hours = Number(r.hours).toFixed(0);
    if (kind === 'approve') {
      const go = await confirm.ask({
        title: `Approve ${r.employeeName}'s leave?`,
        consequence: `${hours} hours come off their ${String(r.leaveTypeName || 'leave').toLowerCase()} balance now, `
          + 'as a movement rather than an edit, so the balance stays explainable.\n\n'
          + 'It can be cancelled afterwards, which puts the hours back as a second movement.',
        confirmLabel: 'Approve the leave',
      });
      if (go === null) return;
    } else {
      reason = await confirm.ask({
        title: kind === 'decline' ? `Decline ${r.employeeName}'s leave?` : `Cancel ${r.employeeName}'s approved leave?`,
        consequence: kind === 'decline'
          ? 'No balance moves. The reason is the only thing this person will be told, so it has to make sense to them.'
          : `${hours} hours go back onto the balance as their own movement, so a balance that went down and came back up can be explained.`,
        confirmLabel: kind === 'decline' ? 'Decline it' : 'Cancel the leave',
        danger: true,
        reason: {
          label: 'Reason',
          hint: kind === 'decline'
            ? 'Goes on the record the employee can see.'
            : 'Recorded against the movement that puts the hours back.',
          requiredMessage: 'A decision with nothing against it is one nobody can explain later. Write the reason.',
        },
      });
      if (reason === null) return;
    }
    setBusy(r.id); setErr(null); setMsg(null);
    try {
      if (kind === 'approve') { await api.leaveDecide(r.id, { approve: true }); setMsg(`Approved. ${Number(r.hours).toFixed(0)} hours have come off ${r.employeeName}'s ${String(r.leaveTypeName || '').toLowerCase()} balance.`); }
      else if (kind === 'decline') { await api.leaveDecide(r.id, { approve: false, reason }); setMsg('Declined, with the reason on the record. No balance has moved.'); }
      else { await api.leaveCancel(r.id, reason || undefined); setMsg(`Cancelled. ${Number(r.hours).toFixed(0)} hours are back on the balance.`); }
      load();
    } catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(null); }
  }

  return (
    <div>
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-4 lg-wrap">
        <label className="lg-fs-sm lg-fw-700 lg-establishment-workspace__structure-picker-label">Showing
          <select value={status} onChange={(e) => setStatus(e.target.value)} className="lg-input lg-mb-0 lg-block lg-mt-1 lg-establishment-workspace__structure-picker-select">
            <option value="submitted">Awaiting a decision</option>
            <option value="approved">Approved</option>
            <option value="declined">Declined</option>
            <option value="cancelled">Cancelled</option>
            <option value="">Everything</option>
          </select>
        </label>
        {canEdit && <button className="lg-btn lg-ml-auto" onClick={() => setAdding(true)}>+ Record leave</button>}
      </div>

      <div className="lg-establishment-workspace__establishment-card">
        <table className="lg-table">
          <thead>
            <tr>
              <th className="lg-th--last">Employee</th>
              <th className="lg-th--last">Type</th>
              <th className="lg-th--last">Dates</th>
              <th className="lg-th--last lg-text-right" >Hours</th>
              <th className="lg-th--last">Status</th>
              <th className="lg-th--last"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="lg-td">
                  <div className="lg-fw-600 lg-fs-md">{r.employeeName}</div>
                  <div className="lg-fs-sm lg-text-muted">{r.reference}{r.orgUnitName ? ` · ${r.orgUnitName}` : ''}</div>
                </td>
                <td className="lg-td lg-fs-md" >{r.leaveTypeName}</td>
                <td className="lg-td lg-fs-md" >{fmtDate(r.startDate)} → {fmtDate(r.endDate)}</td>
                <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{Number(r.hours).toFixed(0)}h</td>
                <td className="lg-td lg-fs-md" >
                  {STATUS_LABEL[r.status] || r.status}
                  {r.declineReason && <div className="lg-fs-sm lg-text-muted">{r.declineReason}</div>}
                </td>
                <td className="lg-td lg-text-right lg-nowrap" >
                  {canEdit && r.status === 'submitted' && (
                    <>
                      <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-establishment-workspace__leave-requests-button" disabled={busy === r.id} onClick={() => act(r, 'approve')}>Approve</button>{' '}
                      <button className="lg-pointer lg-fs-sm lg-fw-700 lg-establishment-workspace__leave-requests-button-2" disabled={busy === r.id} onClick={() => act(r, 'decline')}>Decline</button>
                    </>
                  )}
                  {canEdit && (r.status === 'approved' || r.status === 'taken') && (
                    <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-establishment-workspace__leave-requests-button" disabled={busy === r.id} onClick={() => act(r, 'cancel')}>Cancel</button>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td className="lg-td lg-text-muted" colSpan={6}>Nothing to show for this filter.</td></tr>}
          </tbody>
        </table>
      </div>
      {adding && <LeaveRequestModal onClose={() => setAdding(false)} onSaved={(m) => { setAdding(false); setMsg(m); load(); }} />}
      {confirm.node}
    </div>
  );
}

function LeaveRequestModal({ onClose, onSaved }: { onClose: () => void; onSaved: (msg: string) => void }) {
  const [people, setPeople] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [f, setF] = useState<any>({ employeeId: '', leaveTypeId: '', startDate: '', endDate: '', hours: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.orgPeople().then(setPeople).catch(() => {});
    api.leaveTypes().then(setTypes).catch(() => {});
  }, []);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));

  async function save() {
    setErr(null);
    if (!f.employeeId || !f.leaveTypeId) { setErr('Choose the person and the kind of leave.'); return; }
    if (!f.startDate || !f.endDate) { setErr('Enter the first and last day of the absence.'); return; }
    const h = Number(f.hours);
    if (!Number.isFinite(h) || h <= 0) { setErr('Enter the length in hours. A start and an end date are not a quantity — a part-timer\'s week and a full-timer\'s week are different numbers of hours over the same dates.'); return; }
    setBusy(true);
    try {
      await api.leaveSaveRequest({ ...f, hours: h });
      onSaved('Leave recorded. It is awaiting a decision, and no balance moves until it is approved.');
    } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }

  return (
    <div className="lg-flex lg-justify-center lg-items-start lg-establishment-workspace__leave-request-modal-layer" onClick={onClose}>
      <div className="lg-establishment-workspace__leave-request-modal-scroll" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-fs-lg lg-fw-800 lg-establishment-workspace__leave-request-modal-panel">Record leave</div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__structure-picker-label">Employee
            <select className="lg-input" value={f.employeeId} onChange={(e) => set('employeeId', e.target.value)}>
              <option value="">Choose…</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.employeeNumber}</option>)}
            </select>
          </label>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__structure-picker-label">Kind of leave
            <select className="lg-input" value={f.leaveTypeId} onChange={(e) => set('leaveTypeId', e.target.value)}>
              <option value="">Choose…</option>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <div className="lg-flex lg-gap-3">
            <label className="lg-flex-1 lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__structure-picker-label">First day<DateInput type="date" className="lg-input" value={f.startDate} onChange={(e) => set('startDate', e.target.value)} /></label>
            <label className="lg-flex-1 lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__structure-picker-label">Last day<DateInput type="date" className="lg-input" value={f.endDate} onChange={(e) => set('endDate', e.target.value)} /></label>
            <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__leave-request-modal-label">Hours<input className="lg-input" inputMode="decimal" value={f.hours} onChange={(e) => set('hours', e.target.value)} /></label>
          </div>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__structure-picker-label">Reason<input className="lg-input" value={f.reason} onChange={(e) => set('reason', e.target.value)} placeholder="optional" /></label>
          <button className="lg-btn lg-w-full" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Record it'}</button>
        </div>
      </div>
    </div>
  );
}

function LeaveBalances({ canApprove }: { canApprove: boolean }) {
  const [people, setPeople] = useState<any[]>([]);
  const [employeeId, setEmployeeId] = useState('');
  const [balances, setBalances] = useState<any[]>([]);
  const [movements, setMovements] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ kind: 'opening' | 'adjust'; row: any } | null>(null);
  const [accruing, setAccruing] = useState(false);
  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));

  useEffect(() => { api.orgPeople().then((p) => { setPeople(p); if (p[0]) setEmployeeId(p[0].id); }).catch((e) => setErr(String(e.message || e))); }, []);
  const load = () => {
    if (!employeeId) return;
    api.leaveBalances(employeeId).then(setBalances).catch((e) => setErr(String(e.message || e)));
    api.leaveMovements(employeeId).then(setMovements).catch(() => setMovements([]));
  };
  useEffect(() => { load(); }, [employeeId]);

  async function accrue() {
    setAccruing(true); setErr(null); setMsg(null);
    try { const r = await api.leaveAccrue(period); setMsg(r?.detail || 'Accrual run.'); load(); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setAccruing(false); }
  }

  const person = people.find((p) => p.id === employeeId);

  return (
    <div>
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}

      <div className="lg-flex lg-gap-3 lg-items-end lg-wrap lg-mb-4">
        <label className="lg-fs-sm lg-fw-700 lg-establishment-workspace__structure-picker-label">Employee
          <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} className="lg-input lg-mb-0 lg-block lg-mt-1 lg-establishment-workspace__structure-picker-select">
            {people.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.employeeNumber}</option>)}
          </select>
        </label>
        {canApprove && (
          <div className="lg-ml-auto lg-flex lg-gap-2 lg-items-end">
            <label className="lg-fs-sm lg-fw-700 lg-establishment-workspace__structure-picker-label">Accrue month
              <input value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="2026-10" className="lg-input lg-mb-0 lg-block lg-mt-1 lg-establishment-workspace__w110" />
            </label>
            <button className="lg-btn--ghost" disabled={accruing} onClick={accrue}>{accruing ? 'Accruing…' : 'Run the monthly accrual'}</button>
          </div>
        )}
      </div>

      {!canApprove && (
        <p className="lg-fs-md lg-mb-4 lg-establishment-workspace__leave-balances-para">
          Moving a balance by hand, and running the accrual, need the <b>payroll.approve</b> authority — the same bar
          as approving a pay run, because a balance is what the council pays out when somebody leaves.
        </p>
      )}

      <div className="lg-mb-4 lg-establishment-workspace__establishment-card">
        <div className="lg-fw-700 lg-fs-base lg-establishment-workspace__establishment-box">
          {person ? `${person.name}'s balances` : 'Balances'}
        </div>
        <table className="lg-table">
          <thead>
            <tr>
              <th className="lg-th--last">Type</th>
              <th className="lg-th--last lg-text-right" >Accrued</th>
              <th className="lg-th--last lg-text-right" >Taken</th>
              <th className="lg-th--last lg-text-right" >Balance</th>
              <th className="lg-th--last"></th>
            </tr>
          </thead>
          <tbody>
            {balances.map((b) => (
              <tr key={b.leaveTypeId}>
                <td className="lg-td"><b>{b.name}</b> <span className="lg-fs-sm lg-text-muted">{b.isLiability ? 'paid out on termination' : ''}</span></td>
                <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{hrs(b.accruedHours)}</td>
                <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{hrs(b.takenHours)}</td>
                <td className={`lg-td lg-text-right lg-fw-700 lg-tabular lg-establishment-workspace__establishment-cell ${(Number(b.balanceHours) < 0) ? 'lg-establishment-workspace__td-i12--v1a' : ''}`}>{Number(b.balanceHours).toFixed(1)}h</td>
                <td className="lg-td lg-text-right lg-nowrap" >
                  {canApprove && (
                    <>
                      <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-establishment-workspace__leave-requests-button" onClick={() => setEditing({ kind: 'opening', row: b })}>Opening</button>{' '}
                      <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-establishment-workspace__leave-requests-button" onClick={() => setEditing({ kind: 'adjust', row: b })}>Adjust</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {!balances.length && <tr><td className="lg-td lg-text-muted" colSpan={5}>No balances for this person yet. Record their opening balance from the cutover.</td></tr>}
          </tbody>
        </table>
      </div>

      <PanelHead title="Every movement behind those balances"
        lead="A balance with nothing behind it is the one a payroll officer cannot defend when the employee asks. Newest first." />
      <div className="lg-establishment-workspace__establishment-card">
        <table className="lg-table">
          <thead>
            <tr>
              <th className="lg-th--last">Date</th>
              <th className="lg-th--last">Type</th>
              <th className="lg-th--last">Movement</th>
              <th className="lg-th--last lg-text-right" >Hours</th>
              <th className="lg-th--last">Why</th>
            </tr>
          </thead>
          <tbody>
            {movements.slice(0, 60).map((m) => (
              <tr key={m.id}>
                <td className="lg-td lg-fs-md lg-nowrap" >{fmtDate(m.effectiveDate)}</td>
                <td className="lg-td lg-fs-md" >{m.leaveTypeCode}</td>
                <td className="lg-td lg-fs-md" >{m.movement}</td>
                <td className={`lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell ${(Number(m.hours) < 0) ? 'lg-establishment-workspace__td-i13--v1a' : 'lg-establishment-workspace__td-i13--v1b'}`}>{Number(m.hours) > 0 ? '+' : ''}{Number(m.hours).toFixed(2)}</td>
                <td className="lg-td lg-fs-sm" >{m.source}{m.note ? ` — ${m.note}` : ''}</td>
              </tr>
            ))}
            {!movements.length && <tr><td className="lg-td lg-text-muted" colSpan={5}>Nothing has moved this person's balances yet.</td></tr>}
          </tbody>
        </table>
      </div>

      {editing && (
        <BalanceMoveModal kind={editing.kind} row={editing.row} employeeId={employeeId}
          onClose={() => setEditing(null)}
          onSaved={(m) => { setEditing(null); setMsg(m); load(); }} />
      )}
    </div>
  );
}

function BalanceMoveModal({ kind, row, employeeId, onClose, onSaved }:
  { kind: 'opening' | 'adjust'; row: any; employeeId: string; onClose: () => void; onSaved: (m: string) => void }) {
  const [hours, setHours] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setErr(null);
    const h = Number(hours);
    if (!Number.isFinite(h) || (kind === 'adjust' && h === 0)) { setErr('Enter the number of hours.'); return; }
    if (kind === 'adjust' && !note.trim()) { setErr('An adjustment needs a reason. A balance that moved with nothing against it is the one nobody can defend.'); return; }
    setBusy(true);
    try {
      if (kind === 'opening') {
        await api.leaveOpening({ employeeId, leaveTypeId: row.leaveTypeId, hours: h, asAt: date, note: note.trim() || undefined });
        onSaved(`Opening balance of ${h} hours recorded for ${row.name}.`);
      } else {
        await api.leaveAdjust({ employeeId, leaveTypeId: row.leaveTypeId, hours: h, effectiveDate: date, note: note.trim() });
        onSaved(`${row.name} adjusted by ${h > 0 ? '+' : ''}${h} hours, with the reason on the record.`);
      }
    } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }

  return (
    <div className="lg-flex lg-justify-center lg-items-start lg-establishment-workspace__balance-move-modal-layer" onClick={onClose}>
      <div className="lg-establishment-workspace__balance-move-modal-scroll" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-fs-lg lg-fw-800 lg-establishment-workspace__leave-request-modal-panel">
          {kind === 'opening' ? 'Opening balance' : 'Adjust the balance'} — {row.name}
        </div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          <p className="lg-fs-md lg-mt-0 lg-establishment-workspace__balance-move-modal-para">
            {kind === 'opening'
              ? 'The figure the council came across with at cutover. It can be recorded once; a correction afterwards is an adjustment, so that the change is on the record rather than replacing the number the council started from.'
              : 'A correction, recorded as a movement rather than an edit. Positive adds hours, negative takes them away, and the reason is what makes the new figure defensible.'}
          </p>
          <div className="lg-flex lg-gap-3">
            <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__balance-move-modal-label">Hours<input className="lg-input" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} placeholder={kind === 'adjust' ? 'e.g. -7.6' : 'e.g. 152'} /></label>
            <label className="lg-flex-1 lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__structure-picker-label">Effective<DateInput type="date" className="lg-input" value={date} onChange={(e) => setDate(e.target.value)} /></label>
          </div>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__structure-picker-label">Reason{kind === 'adjust' ? <span className="lg-text-danger"> *</span> : ' (optional)'}
            <input className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button className="lg-btn lg-w-full" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Record it'}</button>
        </div>
      </div>
    </div>
  );
}

/* =============================================================== STRUCTURES
   Build 58 (Changes v18): the structures list, who is in them and which workflows use
   them are tabs of People & Payroll, Org Structure (OrganisationWorkspace), so there is
   one screen for the organisation's structures rather than two that overlapped. */
/* Build 53 (Changes v16): which structure each workflow follows. */
export function WorkflowStructures({ structures, canEdit }: { structures: any[]; canEdit: boolean }) {
  const [u, setU] = useState<{ operationalId: string | null; areas: any[] } | null>(null);
  const [msg, setMsg] = useState<{ t: string; bad?: boolean } | null>(null);
  useEffect(() => { api.orgStructureUsage().then(setU).catch((e: any) => setMsg({ t: e?.message || String(e), bad: true })); }, []);
  const live = structures.filter((s: any) => s.isActive !== false);
  const opName = live.find((s: any) => s.id === u?.operationalId)?.name || 'the operational structure';
  const save = async (key: string, structureId: string) => {
    setMsg(null);
    try { setU(await api.orgSaveStructureUsage({ key, structureId: structureId || null })); setMsg({ t: 'Saved. The workflow follows that structure from now on.' }); }
    catch (e: any) { setMsg({ t: e?.message || String(e), bad: true }); }
  };
  if (!u) return msg ? <div className="lg-err" role="alert">{msg.t}</div> : <div className="lg-text-muted">Loading…</div>;
  return (
    <div>
      {msg && <div className={msg.bad ? 'lg-err' : 'lg-banner lg-mb-3'} role={msg.bad ? 'alert' : 'status'}>{msg.t}</div>}
      <table className="lg-table lg-table--plain">
        <thead><tr><th>Workflow</th><th>What follows the structure</th><th>Structure</th></tr></thead>
        <tbody>{u.areas.map((a: any) => (
          <tr key={a.key}>
            <td className="lg-fw-600">{a.label}</td>
            <td className="lg-fs-sm lg-text-muted">{a.detail}</td>
            <td><select className="lg-input" aria-label={`Structure for ${a.label}`} disabled={!canEdit} title={canEdit ? undefined : 'Your role does not allow changing this.'} value={a.structureId || ''} onChange={(e) => save(a.key, e.target.value)}>
              <option value="">{opName} (operational)</option>
              {live.filter((s: any) => s.id !== u.operationalId).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select></td>
          </tr>))}</tbody>
      </table>
      <p className="lg-fs-sm lg-text-muted lg-mt-3">A structure chosen here needs a manager on each unit (Edit units) and the people placed in it (Who is in them). Somebody with no place in it is routed by their position, as before.</p>
    </div>
  );
}

export function StructureList({ structures, canEdit, onChanged }: { structures: any[]; canEdit: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState<any | null>(null);
  const [unitsOf, setUnitsOf] = useState<string | null>(null);
  const [levelsOf, setLevelsOf] = useState<any | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div>
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {/* Build 35: what a structure is for, and how one reaches a workflow. */}
      <Explainer summary="What a structure is for, and how to use one" className="lg-establishment-workspace__explainer-i3">
        A structure is a way of grouping the same people for one purpose: a cost-centre view, a project
        organisation, an emergency management roster, or the teams that answer service requests.
        <ol className="lg-structures-howto">
          <li><b>Build its units.</b> Press Edit units on the structure and add units at whatever levels it needs.</li>
          <li><b>Put people in it.</b> For the operational structure, people come from the positions they fill. For any other structure, place them on the Who is in them tab.</li>
          <li><b>Give each unit its manager.</b> In Edit units, choose the position that manages each unit. Escalation and approvals go to that manager, then up the units above it.</li>
          <li><b>Choose it for a workflow.</b> On the Which workflows use them tab, choose this structure for Service Requests (which unit each request type belongs to, escalation and who sees which requests) or for a kind of approval (requisitions, purchase orders, leave and the rest). A Service Requests team can also take its members from one of its units.</li>
        </ol>
      </Explainer>
      <Explainer summary="Why the operational structure is treated differently" className="lg-establishment-workspace__explainer-i3">
        Approvals, payroll and every position read the operational tree, so somebody's place in it comes from
        their <b>position</b>. A second way of saying where a person sits would be a second answer to "who
        approves this", and the day the two disagree is the day a purchase order is approved by somebody with
        no delegation. So the operational structure is shaped on the Positions screen; the others are built
        here. Payroll always follows the operational structure. Service Requests and each kind of approval follow
        it too, unless another structure is chosen for them on the Which workflows use them tab.
      </Explainer>
      {canEdit && <button className="lg-btn lg-mb-4" onClick={() => setEditing({})}>+ Add a structure</button>}
      <div className="lg-grid lg-gap-3">
        {structures.map((s) => (
          <div key={s.id} className="lg-establishment-workspace__structure-list-card">
            <div className="lg-flex lg-gap-3 lg-items-start lg-wrap">
              <div className="lg-flex-1 lg-establishment-workspace__div-i15">
                <div className="lg-fs-lg lg-fw-700">
                  {s.name}
                  {s.isOperational && <span className="lg-ml-2 lg-fs-xs lg-fw-700 lg-text-brand lg-establishment-workspace__structure-list-pill">Operational</span>}
                  {!s.isActive && <span className="lg-ml-2 lg-fs-sm lg-text-muted">not in use</span>}
                </div>
                <div className="lg-fs-sm lg-text-muted lg-mt-1">{s.code}</div>
                {s.purpose && <p className="lg-fs-md lg-establishment-workspace__structure-list-para">{s.purpose}</p>}
                {s.notes && <p className="lg-fs-sm lg-text-muted lg-establishment-workspace__structure-list-para-2">{s.notes}</p>}
                {/* Build 58: this structure's own level names, as its units use them. */}
                {Array.isArray(s.levelsInUse) && s.levelsInUse.length > 0 && <p className="lg-fs-sm lg-mt-1 lg-mb-0"><span className="lg-text-muted">Levels: </span>{s.levelsInUse.join(' › ')}</p>}
              </div>
              <div className="lg-text-right lg-establishment-workspace__div-i16">
                <div className="lg-fs-2xl lg-fw-800 lg-tabular lg-establishment-workspace__establishment-cell">{s.units}</div>
                <div className="lg-fs-sm lg-text-muted">unit{s.units === 1 ? '' : 's'}</div>
                <div className="lg-fs-base lg-fw-700 lg-mt-2 lg-tabular lg-establishment-workspace__establishment-cell">{s.isOperational ? '—' : s.placedEmployees}</div>
                <div className="lg-fs-sm lg-text-muted">{s.isOperational ? 'people come from positions' : 'people placed'}</div>
              </div>
              <div className="lg-structure-card__actions">
                {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setUnitsOf(s.id)}>Edit units</button>}
                {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setLevelsOf(s)}>Level names</button>}
                {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setEditing(s)}>Edit details</button>}
              </div>
            </div>
          </div>
        ))}
        {!structures.length && <div className="lg-text-muted lg-fs-md">No structures yet.</div>}
      </div>
      {unitsOf && <OrgStructureEditor structureId={unitsOf} onClose={() => setUnitsOf(null)} onChange={onChanged} />}
      {levelsOf && <StructureLevelsDrawer structure={levelsOf} onClose={() => setLevelsOf(null)} onSaved={() => { setLevelsOf(null); setMsg(`Level names for ${levelsOf.name} saved.`); onChanged(); }} />}
      {editing && <StructureEditor s={editing} onClose={() => setEditing(null)}
        onSaved={(m) => { setEditing(null); setMsg(m); onChanged(); }} />}
    </div>
  );
}

/* Build 58 (Changes v18): "The level names need to be definable and unique for each
   structure." Each structure keeps its own names, so a cost centre structure can call
   its levels Fund, Function and Program while the operational one says Directorate,
   Department and Section, and wherever a structure is shown (Cost Centres included)
   its own names are used. */
function StructureLevelsDrawer({ structure, onClose, onSaved }: { structure: any; onClose: () => void; onSaved: () => void }) {
  const [levels, setLevels] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.orgLevels(structure.id).then(setLevels).catch((e: any) => setErr(e?.message || String(e))); }, [structure.id]);
  return (
    <Drawer title={`Level names: ${structure.name}`} width={620} onClose={onClose}>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {structure.isOperational && <p className="lg-fs-sm lg-text-muted lg-mt-0">These are the operational structure's names, which Service Requests and payroll also show.</p>}
      {levels ? <LevelNamesPanel levels={levels} structureId={structure.id} onSaved={() => onSaved()} /> : !err && <div className="lg-text-muted">Loading…</div>}
    </Drawer>
  );
}

function StructureEditor({ s, onClose, onSaved }: { s: any; onClose: () => void; onSaved: (m: string) => void }) {
  const isNew = !s.id;
  const [f, setF] = useState<any>({ name: s.name || '', purpose: s.purpose || '', notes: s.notes || '', isActive: s.isActive !== false });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() {
    setErr(null);
    if (!f.name.trim()) { setErr('Give the structure a name.'); return; }
    setBusy(true);
    try {
      await api.orgSaveStructure({ id: s.id, name: f.name.trim(), purpose: f.purpose.trim() || undefined, notes: f.notes.trim() || undefined, isActive: f.isActive });
      onSaved(isNew
        ? `${f.name.trim()} created. Press Edit units on it to build its units, then place people into it on the Who is in them tab.`
        : `${f.name.trim()} saved.`);
    } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <div className="lg-flex lg-justify-center lg-items-start lg-establishment-workspace__structure-editor-layer" onClick={onClose}>
      <div className="lg-establishment-workspace__structure-editor-scroll" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-fs-lg lg-fw-800 lg-establishment-workspace__leave-request-modal-panel">{isNew ? 'Add a structure' : 'Edit structure'}</div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          {s.isOperational && <div className="lg-banner lg-mb-3 lg-establishment-workspace__structure-editor-panel" role="status">
            This is the operational structure. Its name and description can be changed here; what routes through it cannot.
          </div>}
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__structure-picker-label">Name<span className="lg-text-danger"> *</span><input className="lg-input" value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. WHS zones" /></label>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__structure-picker-label">What it is for
            <textarea className="lg-input lg-establishment-workspace__structure-editor-textarea" value={f.purpose} onChange={(e) => set('purpose', e.target.value)}
              placeholder="e.g. Wardens and first-aiders by building. Follows the depot and the works, not who reports to whom." />
          </label>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-establishment-workspace__structure-picker-label">Notes<input className="lg-input" value={f.notes} onChange={(e) => set('notes', e.target.value)} /></label>
          {!isNew && !s.isOperational && (
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-4">
              <input type="checkbox" checked={f.isActive} onChange={(e) => set('isActive', e.target.checked)} />
              <span>In use</span>
            </label>
          )}
          <button className="lg-btn lg-w-full" disabled={busy} onClick={save}>{busy ? 'Saving…' : (isNew ? 'Create it' : 'Save changes')}</button>
        </div>
      </div>
    </div>
  );
}

export function Placements({ structures, canEdit }: { structures: any[]; canEdit: boolean }) {
  const secondary = structures.filter((s) => !s.isOperational);
  const [structureId, setStructureId] = useState('');
  const [tree, setTree] = useState<any>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [people, setPeople] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState<any>({ employeeId: '', orgUnitId: '', portion: '1' });
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();

  useEffect(() => { if (!structureId && secondary[0]) setStructureId(secondary[0].id); }, [structures]);
  useEffect(() => { api.orgPeople().then(setPeople).catch(() => {}); }, []);
  const load = () => {
    if (!structureId) { setTree(null); setRows([]); return; }
    api.orgStructureTree(structureId).then(setTree).catch((e) => setErr(String(e.message || e)));
    api.orgStructurePlacements(structureId).then(setRows).catch(() => setRows([]));
  };
  useEffect(() => { load(); }, [structureId]);

  async function place() {
    setErr(null); setMsg(null);
    if (!f.employeeId || !f.orgUnitId) { setErr('Choose the person and the unit.'); return; }
    setBusy(true);
    try {
      const r = await api.orgPlace({ employeeId: f.employeeId, orgUnitId: f.orgUnitId, portion: Number(f.portion) });
      setMsg(r?.warning || 'Placed.');
      setF({ employeeId: '', orgUnitId: '', portion: '1' });
      load();
    } catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  }
  async function remove(r: any) {
    const go = await confirm.ask({
      title: `Take ${r.employeeName} out of ${r.orgUnitName}?`,
      consequence: 'This structure is for reporting and nothing routes through it, so nobody loses an approver or a '
        + 'pay destination. The structure\'s own figures change, and this person falls out of them until they are placed again.',
      confirmLabel: 'Remove the placement',
      danger: true,
    });
    if (go === null) return;
    setErr(null);
    try { await api.orgUnplace(r.id); setMsg(`${r.employeeName} removed from ${r.orgUnitName}.`); load(); }
    catch (e: any) { setErr(e.message || String(e)); }
  }

  if (!secondary.length) return (
    <Lead tone="plain" className="lg-establishment-workspace__lead-i17">
      There is only the operational structure, and people are not placed into that one — their place in it
      comes from their position, which is what approvals and payroll route through. Add a second structure on
      the previous tab (cost centres, WHS zones, a reporting grouping) and people can be placed into it here.
    </Lead>
  );

  const units: any[] = tree?.units || [];
  const d = depths(units);

  return (
    <div>
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}

      <label className="lg-fs-sm lg-fw-700 lg-inline-block lg-mb-4 lg-establishment-workspace__structure-picker-label">Structure
        <select value={structureId} onChange={(e) => setStructureId(e.target.value)} className="lg-input lg-mb-0 lg-block lg-mt-1 lg-establishment-workspace__structure-picker-select">
          {secondary.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>

      {tree && Number(tree.unplaced) > 0 && (
        <div className="lg-fs-md lg-mb-4 lg-establishment-workspace__leave-balances-para">
          {tree.unplaced} {tree.unplaced === 1 ? 'person is' : 'people are'} in no unit of this structure. A structure
          that covers most of the staff is not finished, and counting who is missing is the only honest way to say so.
        </div>
      )}

      <div className="lg-grid lg-gap-4 lg-items-start lg-establishment-workspace__div-i18">
        <div className="lg-establishment-workspace__establishment-card">
          <div className="lg-fw-700 lg-fs-base lg-establishment-workspace__placements-box">Units</div>
          <table className="lg-table">
            <thead><tr>
              <th className="lg-th--last">Unit</th>
              <th className="lg-th--last lg-text-right" >People</th>
              <th className="lg-th--last lg-text-right" >Share</th>
            </tr></thead>
            <tbody>
              {units.map((u) => (
                <tr key={u.id}>
                  <td className="lg-td lg-establishment-workspace__td-i19" style={cssVars({ '--lg-establishment-workspace-i19-padding-left': cssPx(14 + (d.get(u.id) || 0) * 14) })}>
                    <div className={`lg-fs-md ${((d.get(u.id) || 0) === 0) ? 'lg-establishment-workspace__div-i20--v1a' : 'lg-establishment-workspace__div-i20--v1b'}`}>{u.name}</div>
                    <div className="lg-fs-xs lg-text-muted">{u.code}{u.costCentre ? ` · ${u.costCentre}` : ''}</div>
                  </td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{u.people || '—'}</td>
                  <td className="lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell">{fte(u.fte)}</td>
                </tr>
              ))}
              {!units.length && <tr><td className="lg-td lg-text-muted" colSpan={3}>No units yet. Add them on the Org Structure screen and choose this structure.</td></tr>}
            </tbody>
          </table>
        </div>

        <div>
          {canEdit && units.length > 0 && (
            <div className="lg-mb-4 lg-establishment-workspace__structure-list-card">
              <PanelHead title="Place somebody"
                lead="A share of less than one is deliberate: a depot officer charged 60/40 across two cost centres is exactly what this structure exists to say." />
              <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
                <label className="lg-fs-sm lg-fw-700 lg-flex-1 lg-establishment-workspace__structure-picker-label lg-establishment-workspace__label-i21">Employee
                  <select value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })} className="lg-input lg-mb-0 lg-block lg-mt-1" >
                    <option value="">Choose…</option>
                    {people.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.employeeNumber}</option>)}
                  </select>
                </label>
                <label className="lg-fs-sm lg-fw-700 lg-flex-1 lg-establishment-workspace__structure-picker-label lg-establishment-workspace__label-i21">Unit
                  <select value={f.orgUnitId} onChange={(e) => setF({ ...f, orgUnitId: e.target.value })} className="lg-input lg-mb-0 lg-block lg-mt-1" >
                    <option value="">Choose…</option>
                    {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </label>
                <label className="lg-fs-sm lg-fw-700 lg-establishment-workspace__placements-label">Share
                  <input value={f.portion} onChange={(e) => setF({ ...f, portion: e.target.value })} className="lg-input lg-mb-0 lg-block lg-mt-1" />
                </label>
                <button className="lg-btn" disabled={busy} onClick={place}>{busy ? 'Placing…' : 'Place'}</button>
              </div>
            </div>
          )}

          <div className="lg-establishment-workspace__establishment-card">
            <div className="lg-fw-700 lg-fs-base lg-establishment-workspace__placements-box">Placements</div>
            <table className="lg-table">
              <thead><tr>
                <th className="lg-th--last">Employee</th>
                <th className="lg-th--last">Unit</th>
                <th className="lg-th--last lg-text-right" >Share</th>
                <th className="lg-th--last">From</th>
                <th className="lg-th--last"></th>
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="lg-td">
                      <div className="lg-fs-md lg-fw-600">{r.employeeName}</div>
                      <div className="lg-fs-sm lg-text-muted">{r.employeeNumber}</div>
                    </td>
                    <td className="lg-td lg-fs-md" >{r.orgUnitName}</td>
                    <td className={`lg-td lg-text-right lg-tabular lg-establishment-workspace__establishment-cell ${(Number(r.portion) < 1) ? 'lg-establishment-workspace__td-i23--v1a' : 'lg-establishment-workspace__td-i23--v1b'}`}>{Number(r.portion).toFixed(2)}</td>
                    <td className="lg-td lg-fs-md lg-nowrap" >{fmtDate(r.startDate)}{r.endDate ? ` → ${fmtDate(r.endDate)}` : ''}</td>
                    <td className="lg-td lg-text-right" >
                      {canEdit && <button className="lg-pointer lg-fs-sm lg-fw-700 lg-establishment-workspace__leave-requests-button-2" onClick={() => remove(r)}>Remove</button>}
                    </td>
                  </tr>
                ))}
                {!rows.length && <tr><td className="lg-td lg-text-muted" colSpan={5}>Nobody is placed in this structure yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      {confirm.node}
    </div>
  );
}


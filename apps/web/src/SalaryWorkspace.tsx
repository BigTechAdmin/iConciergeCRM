import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

export const SALARY_TABS = [{ key: 'rounds', label: 'Salary Reviews' }];

// Was `'$' + Number(n).toLocaleString()` with no fraction digits, on the three
// salary and pay screens: $95,000.50 printed as $95,000.5 and $1,234.567
// printed in full. See fmtMoney in ui.ts.
const money = fmtMoney;
function initials(name?: string) { return (name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '·'; }

const REASONS: Record<string, () => any> = {
  award_step: () => <StatusChip label="Award step" tone="good" />,
  merit: () => <StatusChip label="Merit" tone="progress" />,
  none: () => <StatusChip label="Top of band" tone="warning" />,
};

/**
 * `canSubmit` is separate from `canEdit`: submitting a salary round for approval
 * is gated by the API on `salary.submit` (SalaryController), while building and
 * editing a round only needs `people.edit`. This screen used to put the Submit
 * button behind `people.edit`, so it appeared for officers who could never use
 * it and answered 403.
 */
export function SalaryWorkspace({ tab = 'rounds', canEdit = true, canSubmit = true }: { tab?: string; canEdit?: boolean; canSubmit?: boolean }) {
  const label = SALARY_TABS.find((x) => x.key === tab)?.label || 'Salary Reviews';
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Salary', label)} />
      <Rounds canEdit={canEdit} canSubmit={canSubmit} />
    </div>
  );
}

// ============================================================ SALARY REVIEWS
function Rounds({ canEdit, canSubmit }: { canEdit: boolean; canSubmit: boolean }) {
  const [rounds, setRounds] = useState<any[]>([]);
  const [selId, setSelId] = useState<string | null>(null);
  const [round, setRound] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /* A refused WRITE gets its own red region. `msg` is the green role="status"
   * confirmation and `err` is the whole-screen load failure, so routing a
   * refused line edit or a refused submit into either one told the officer the
   * salary change had been saved when the API had turned it down. */
  const [writeErr, setWriteErr] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [creating, setCreating] = useState(false);

  const loadRounds = (keep?: string) => api.salaryRounds().then((rs) => {
    setRounds(rs); setLoaded(true);
    setSelId((cur) => keep || (cur && rs.some((r) => r.id === cur) ? cur : (rs[0]?.id || null)));
  }).catch((e) => { setErr(String(e.message || e)); setLoaded(true); });
  useEffect(() => { loadRounds(); }, []);
  const loadRound = () => { if (selId) api.salaryRound(selId).then(setRound).catch((e) => setErr(String(e.message || e))); else setRound(null); };
  useEffect(() => { setRound(null); loadRound(); }, [selId]);

  async function saveLine(lineId: string, patch: any) {
    setWriteErr(null);
    try { await api.salarySaveLine(selId!, lineId, patch); loadRound(); loadRounds(selId!); } catch (e: any) { setWriteErr(e.message || String(e)); }
  }
  async function submit() {
    setWriteErr(null);
    try { await api.salarySubmitRound(selId!); setMsg('Round submitted for approval.'); loadRound(); loadRounds(selId!); } catch (e: any) { setWriteErr(e.message || String(e)); }
  }

  if (err) return <div className="lg-err lg-m-4" role="alert">{err}</div>;
  if (loaded && rounds.length === 0) return (
    <div className="lg-p-5">
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}
      <div className="lg-p-8 lg-text-center lg-salary-workspace__rounds-card">
        <div className="lg-fs-lg lg-fw-700 lg-mb-2">No salary review rounds yet</div>
        <div className="lg-fs-md lg-text-muted lg-mb-4">Start a round with a budget pool — it seeds a proposal line for every active employee at their current salary.</div>
        {canEdit && <button className="lg-btn" onClick={() => setCreating(true)}>Start a salary review</button>}
      </div>
      {creating && <NewRoundModal onClose={() => setCreating(false)} onSaved={(id: string) => { setCreating(false); loadRounds(id); }} />}
    </div>
  );
  if (!round) return <div className="lg-p-5 lg-text-muted">Loading…</div>;

  const lines: any[] = round.lines || [];
  const awardCount = lines.filter((l) => l.reason === 'award_step').length;
  const meritCount = lines.filter((l) => l.reason === 'merit').length;
  const topCount = lines.filter((l) => Number(l.increase) === 0).length;
  const pool = Number(round.budgetPool) || 0;
  const used = Number(round.budgetUsed) || 0;
  const pct = pool > 0 ? Math.min(100, (used / pool) * 100) : 0;
  const over = used > pool;

  return (
    <div className="lg-p-5">
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}

      {/* header row: round name + selector + submit */}
      <div className="lg-flex lg-items-end lg-gap-4 lg-mb-4 lg-wrap">
        <div className="lg-flex-1 lg-salary-workspace__div-i1">
          <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-salary-workspace__rounds-text">Salary review</div>
          <div className="lg-fs-2xl lg-fw-800 lg-mt-1 lg-salary-workspace__rounds-text-2">{round.name}</div>
          <div className="lg-fs-md lg-text-muted lg-mt-1">
            {/* The effective date was printed straight out of the API as
                2026-09-26. Display only; the stored value is untouched. */}
            {round.orgUnitName ? `${round.orgUnitName} · ` : ''}Effective {fmtDate(round.effectiveOn)} · {round.lineCount} employee{round.lineCount === 1 ? '' : 's'}
            {round.status === 'submitted' ? <span className="lg-ml-2">{chipStatus('Submitted')}</span> : round.status === 'approved' ? <span className="lg-ml-2">{chipStatus('Approved')}</span> : null}
          </div>
        </div>
        {rounds.length > 1 && (
          <select value={selId || ''} onChange={(e) => setSelId(e.target.value)} className="lg-input lg-mb-0 lg-salary-workspace__rounds-select">
            {rounds.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        )}
        {canEdit && <button className="lg-btn--ghost" onClick={() => setCreating(true)}>+ New round</button>}
        {canSubmit && round.status === 'draft' && <button className="lg-btn" onClick={submit}>Submit round for approval</button>}
        {!canSubmit && round.status === 'draft' && <span className="lg-fs-md lg-salary-workspace__rounds-text-3">Submitting a round needs the <b>salary.submit</b> permission.</span>}
      </div>
      {creating && <NewRoundModal onClose={() => setCreating(false)} onSaved={(id: string) => { setCreating(false); loadRounds(id); }} />}

      {/* budget pool meter */}
      <div className="lg-mb-4 lg-salary-workspace__rounds-card-2">
        <div className="lg-flex lg-justify-between lg-items-baseline lg-mb-3">
          <span className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-salary-workspace__rounds-text">Budget pool</span>
          <span className="lg-fs-md lg-text-muted lg-tabular lg-salary-workspace__rounds-text-4">
            <b className={`lg-fs-lg ${(over) ? 'lg-salary-workspace__b-i2--v1a' : 'lg-salary-workspace__b-i2--v1b'}`}>{money(used)}</b> used of {money(pool)}
            <span className={`lg-ml-3 lg-fw-700 ${(over) ? 'lg-salary-workspace__span-i3--v1a' : 'lg-salary-workspace__span-i3--v1b'}`}>{money(round.remaining)} remaining</span>
          </span>
        </div>
        <div className="lg-salary-workspace__rounds-panel">
          <div className={`lg-salary-workspace__rounds-spacer lg-salary-workspace__div-i4 ${(over) ? 'lg-salary-workspace__div-i4--v1a' : 'lg-salary-workspace__div-i4--v1b'}`} style={cssVars({ '--lg-salary-workspace-i4-width': cssPx(`${pct}%`) })} />
        </div>
      </div>

      {/* KPI tiles */}
      <div className="lg-flex lg-gap-4 lg-mb-4">
        {kpi('Award step', awardCount, 'step increases')}
        {kpi('Merit', meritCount, 'merit increases')}
        {kpi('Top of band', topCount, 'no increase')}
        {kpi('Avg uplift', `${(Number(round.avgUpliftPct) || 0).toFixed(1)}%`, 'across the round')}
      </div>

      {/* proposed adjustments table */}
      <div className="lg-salary-workspace__rounds-card-3">
        <div className="lg-fw-700 lg-fs-base lg-salary-workspace__rounds-box">Proposed adjustments</div>
        <table className="lg-table">
          <thead>
            <tr>
              <th className="lg-th--last">Employee</th>
              <th className="lg-th--last">Grade</th>
              <th className="lg-th--last lg-text-right" >Current salary</th>
              <th className="lg-th--last lg-text-center" >New step</th>
              <th className="lg-th--last lg-text-right" >Increase</th>
              <th className="lg-th--last lg-text-right" >New salary</th>
              <th className="lg-th--last">Reason</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td className="lg-td">
                  <div className="lg-flex lg-items-center lg-gap-3">
                    <div className="lg-salary-workspace__div-i5">{initials(l.employeeName)}</div>
                    <div className="lg-salary-workspace__div-i1">
                      <div className="lg-fw-600 lg-fs-md">{l.employeeName || 'Unknown'}</div>
                      <div className="lg-fs-sm lg-text-muted">{l.positionTitle || l.employeeNumber || ''}</div>
                    </div>
                  </div>
                </td>
                <td className="lg-td">{l.grade || '—'}</td>
                <td className="lg-td lg-text-right lg-tabular lg-salary-workspace__rounds-text-4">{money(l.currentSalary)}</td>
                <td className="lg-td lg-text-center lg-tabular lg-salary-workspace__rounds-text-4">
                  {canEdit && round.status === 'draft'
                    ? <InlineNum value={l.proposedStep} onSave={(v) => saveLine(l.id, { proposedStep: v })} width={48} />
                    : (l.proposedStep ?? '—')}
                </td>
                <td className="lg-td lg-text-right lg-tabular lg-salary-workspace__rounds-text-4">
                  {canEdit && round.status === 'draft'
                    ? <InlineNum value={l.increase} onSave={(v) => saveLine(l.id, { increase: v })} width={90} green />
                    : <span className={`lg-fw-700 ${(Number(l.increase) > 0) ? 'lg-salary-workspace__span-i6--v1a' : 'lg-salary-workspace__span-i6--v1b'}`}>{Number(l.increase) > 0 ? '+' + money(l.increase) : money(0)}</span>}
                </td>
                <td className="lg-td lg-text-right lg-tabular lg-salary-workspace__rounds-text-4">
                  {canEdit && round.status === 'draft'
                    ? <InlineNum value={l.proposedSalary} onSave={(v) => saveLine(l.id, { proposedSalary: v })} width={100} />
                    : money(l.proposedSalary)}
                </td>
                <td className="lg-td">{(REASONS[l.reason] || REASONS.none)()}</td>
              </tr>
            ))}
            {lines.length === 0 && <tr><td className="lg-td lg-text-muted" colSpan={7}>No proposed adjustments yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function InlineNum({ value, onSave, width, green }: { value: any; onSave: (v: number) => void; width: number; green?: boolean }) {
  const [v, setV] = useState<string>(value == null ? '' : String(value));
  useEffect(() => { setV(value == null ? '' : String(value)); }, [value]);
  const commit = () => { const n = Number(v); if (!isNaN(n) && n !== Number(value)) onSave(n); };
  return (
    <input value={v} onChange={(e) => setV(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      className={`lg-text-right lg-fs-md lg-tabular lg-salary-workspace__inline-num-input lg-salary-workspace__input-i7 ${(green) ? 'lg-salary-workspace__input-i7--v1a' : 'lg-salary-workspace__input-i7--v1b'}`} style={cssVars({ '--lg-salary-workspace-i7-width': cssPx(width) })} />
  );
}

function NewRoundModal({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const [name, setName] = useState('');
  const [effectiveOn, setEff] = useState('');
  const [budgetPool, setPool] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    if (!name.trim()) { setErr('Give the round a name.'); return; }
    setBusy(true); setErr(null);
    try { const r = await api.salaryCreateRound({ name: name.trim(), effectiveOn: effectiveOn || undefined, budgetPool: Number(budgetPool) || 0 }); onSaved(r.id); }
    catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <div className="lg-flex lg-justify-center lg-items-start lg-salary-workspace__new-round-modal-layer" onClick={onClose}>
      <div className="lg-salary-workspace__new-round-modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-fs-lg lg-fw-800 lg-salary-workspace__new-round-modal-panel-2">New salary review round</div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          <label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-salary-workspace__new-round-modal-label">Round name<input className="lg-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. FY27 salary review" /></label>
          <label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-salary-workspace__new-round-modal-label">Effective from<DateInput type="date" className="lg-input" value={effectiveOn} onChange={(e) => setEff(e.target.value)} /></label>
          <label className="lg-block lg-fs-sm lg-fw-700 lg-mb-1 lg-salary-workspace__new-round-modal-label">Budget pool ($)<input type="number" className="lg-input" value={budgetPool} onChange={(e) => setPool(e.target.value)} placeholder="0" /></label>
          <div className="lg-fs-sm lg-text-muted lg-mb-4">A proposal line is created for every active employee at their current salary — you then set each increase.</div>
          <button className="lg-btn lg-w-full" disabled={busy} onClick={save}>{busy ? 'Creating…' : 'Create round'}</button>
        </div>
      </div>
    </div>
  );
}

/* One tone, because that is all this ever had: a band or step label, stated. */
function chipStatus(t: string) { return <StatusChip label={t} tone="progress" />; }
function kpi(label: string, value: any, sub: string) {
  return <div className="lg-flex-1 lg-salary-workspace__card"><div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-salary-workspace__rounds-text">{label}</div><div className="lg-fw-800 lg-mt-1 lg-fs-2xl lg-tabular lg-salary-workspace__text">{value}</div><div className="lg-fs-sm lg-text-muted">{sub}</div></div>;
}

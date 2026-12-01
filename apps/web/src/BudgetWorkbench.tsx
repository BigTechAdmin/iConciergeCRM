import { useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { fmtMoney } from './ui';
import { DateInput } from './DateInput';
import { AccountCode4 } from './AccountCode4';
import { useSegmentNames } from './GlSetup';
import './styles/screens/budget51.css';

/* =============================================================================
 * BUDGET WORKSHEET, REVIEWS, SETTINGS AND THE QUARTERLY BUDGET REVIEW
 * STATEMENT (build 51, Changes v14)
 *
 *   Start a budget   when a year has no version yet, the screen says so and
 *                    offers the three ways to start: from General Ledger,
 *                    Budgets; from last year's actuals; or empty.
 *   Worksheet        the budget across the year's own General Ledger periods,
 *                    at the parts of the account number that are switched on,
 *                    with subtotals and totals that follow the switches. A row
 *                    that is one budget line is edited where it is.
 *   Reviews          quarterly (or monthly, or annual) review rounds: the
 *                    variations in each, every cost centre's review submitted
 *                    up the council's approval chain (or to a nominated person),
 *                    the Responsible Accounting Officer's statement, the
 *                    council's resolution and the Quarterly Budget Review
 *                    Statement, ready to print or save as PDF.
 *   Settings         the parts of the account number budgeted at, the approval
 *                    chain, and which statement line each account reports on.
 * ========================================================================== */
/* Build 52: the parts are named the way this council names them (GL Setup). */
function useSegLabels(): Record<string, string> { const n = useSegmentNames(); return { costCentre: n.costCentre, account: n.account, project: n.project, subProject: n.subProject }; }
const money0 = (n: number) => (Math.abs(n) < 0.5 ? '-' : n < 0 ? `(${Math.round(-n).toLocaleString('en-AU')})` : Math.round(n).toLocaleString('en-AU'));
const STEP_STATUS: Record<string, string> = { waiting: 'Waiting', pending: 'With the approver', approved: 'Approved', declined: 'Declined', skipped: 'Not needed' };
const SUB_STATUS: Record<string, string> = { submitted: 'In approval', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn' };
const ROUND_STATUS: Record<string, string> = { open: 'Open', closed: 'Closed to changes', reported: 'Reported to council', resolved: 'Resolved by council' };

function useMsg() {
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const go = async (fn: () => Promise<any>, done?: (r: any) => void) => { setErr(null); setMsg(null); try { const r = await fn(); done?.(r); return r; } catch (e: any) { setErr(e?.message || String(e)); return null; } };
  const show = <>{err && <div className="lg-err" role="alert">{err}</div>}{msg && <div className="lg-budget-prep__ok-box" role="status">{msg}</div>}</>;
  return { go, setMsg, setErr, show };
}

/* ---- when a year has no budget yet ------------------------------------------------- */
export function BudgetStart({ year, years, canEdit, onCreated }: { year: any; years: any[]; canEdit: boolean; onCreated: (id: string) => void }) {
  const { go, show } = useMsg();
  const prev = years.find((y) => y.code < (year?.code || '')) || null;
  const [code, setCode] = useState('ORIG');
  const [uplift, setUplift] = useState('0');
  if (!year) return null;
  const create = (how: 'ledger' | 'actuals' | 'empty') => go(() => api.budCreateVersion({ financialYearId: year.id, code, name: `Original budget ${year.code}`, kind: 'adopted', inflatePercent: Number(uplift) || 0,
    fromLedgerBudgetYearId: how === 'ledger' ? year.id : undefined, fromActualsYearId: how === 'actuals' ? prev?.id : undefined }), (r) => onCreated(r.id));
  return (
    <section className="lg-bud51__start" aria-labelledby="bud51-start-h">
      <h3 id="bud51-start-h" className="lg-budget-prep__panel-h3">There is no budget for {year.code} yet</h3>
      <p className="lg-fs-md">A budget is kept as a version. Start the original budget for this year one of three ways; every line can be changed afterwards, and a review round is opened on it each quarter.</p>
      {show}
      {canEdit ? <>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Version code<input className="lg-input" value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <label className="lg-label">Uplift by %<input type="number" className="lg-input" value={uplift} onChange={(e) => setUplift(e.target.value)} /></label>
        </div>
        <div className="lg-bud51__start-options">
          <button type="button" className="lg-bud51__start-card" onClick={() => create('ledger')}><b>From the ledger budget</b><span>The amounts already in the ledger budget for {year.code} (brought across from a previous system, or an earlier budget sent to the ledger), one line per account, with their periods.</span></button>
          <button type="button" className="lg-bud51__start-card" onClick={() => create('actuals')} disabled={!prev}><b>From last year's actuals</b><span>{prev ? `What was posted in ${prev.code}, by cost centre, account and project, with the uplift above.` : 'There is no earlier year to copy from.'}</span></button>
          <button type="button" className="lg-bud51__start-card" onClick={() => create('empty')}><b>Start empty</b><span>A version with no lines, to build line by line on the Worksheet or Lines tab.</span></button>
        </div>
      </> : <p className="lg-text-muted lg-fs-md">Finance starts the budget for the year (finance.edit). Once it has, your cost centres show here.</p>}
    </section>
  );
}

/* ---- the worksheet ------------------------------------------------------------------- */
export function BudgetWorksheet({ versionId, onChanged }: { versionId: string; onChanged: () => void }) {
  const SEG_LABEL = useSegLabels();
  const { go, setMsg, show } = useMsg();
  const [segs, setSegs] = useState<Record<string, boolean> | null>(null);
  const [w, setW] = useState<any>(null);
  const [edit, setEdit] = useState<{ lineId: string; months: string[] } | null>(null);
  useEffect(() => { api.budSettings().then((s) => setSegs({ costCentre: s.useCostCentre, account: s.useAccount, project: s.useProject, subProject: s.useSubProject })).catch(() => setSegs({ costCentre: true, account: true, project: true, subProject: true })); }, []);
  const load = () => segs && go(async () => setW(await api.budWorksheet(versionId, segs)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [versionId, JSON.stringify(segs)]);
  /* Rows and their subtotals, in order: a subtotal follows the last row of its group. */
  const body = useMemo(() => {
    if (!w) return [] as any[];
    const out: any[] = [];
    const subBy = new Map<string, any>(w.subtotals.map((s: any) => [s.key, s]));
    const depth = w.order.length;
    for (let i = 0; i < w.rows.length; i++) {
      const r = w.rows[i];
      for (let d = 1; d < depth; d++) {
        const k = r.parts.slice(0, d).map((p: any) => p.code).join('-');
        const prev = i > 0 ? w.rows[i - 1].parts.slice(0, d).map((p: any) => p.code).join('-') : null;
        if (k !== prev) out.push({ kind: 'head', depth: d, part: r.parts[d - 1], seg: w.order[d - 1], key: `h${k}` });
      }
      out.push({ kind: 'row', row: r, key: r.key });
      for (let d = depth - 1; d >= 1; d--) {
        const k = r.parts.slice(0, d).map((p: any) => p.code).join('-');
        const next = i + 1 < w.rows.length ? w.rows[i + 1].parts.slice(0, d).map((p: any) => p.code).join('-') : null;
        if (k !== next) out.push({ kind: 'sub', depth: d, sub: subBy.get(k), seg: w.order[d - 1], key: `s${k}` });
      }
    }
    return out;
  }, [w]);
  const save = () => edit && go(() => api.budSaveLinePeriods(edit.lineId, { months: edit.months, netCost: true }), () => { setEdit(null); setMsg('Saved. The line\'s year is the total of its periods.'); load(); onChanged(); });
  if (!segs) return <div className="lg-text-muted">Loading…</div>;
  return (
    <section className="lg-budget-prep__panel-box-section">
      <h3 className="lg-budget-prep__panel-h3">Worksheet</h3>
      <div className="lg-text-muted lg-fs-md lg-mb-2">The budget across this year's General Ledger periods{w?.periodSource === 'calendar' ? ' (this year has no periods in the ledger yet, so calendar months are shown)' : ''}. Choose the parts of the account number to budget at: rows, subtotals and totals follow what is switched on. Amounts are a net cost, so income shows in brackets.</div>
      <fieldset className="lg-bud51__segs"><legend className="lg-fw-700">Budget at</legend>
        {(['costCentre', 'account', 'project', 'subProject'] as const).map((k) => <label key={k} className="lg-flex lg-items-center lg-gap-1">
          <input type="checkbox" checked={!!segs[k]} disabled={k === 'subProject' && !segs.project} onChange={(e) => setSegs({ ...segs, [k]: e.target.checked, ...(k === 'project' && !e.target.checked ? { subProject: false } : {}) })} /> {SEG_LABEL[k]}</label>)}
      </fieldset>
      {show}
      {w && <div className="lg-gridwrap lg-bud51__wrap"><table className="lg-table lg-bud51__ws">
        <thead><tr>{w.order.map((s: string) => <th key={s} className="lg-th">{SEG_LABEL[s]}</th>)}{w.periodLabels.map((p: string, i: number) => <th key={i} className="lg-th lg-bud51__num" title={w.periods[i] ? `${w.periods[i].startDate} to ${w.periods[i].endDate}` : ''}>{p}</th>)}<th className="lg-th lg-bud51__num">Year</th><th className="lg-th"></th></tr></thead>
        <tbody>
          {body.map((b) => b.kind === 'head' ? <tr key={b.key} className={`lg-bud51__head lg-bud51__head--${b.depth}`}><td className="lg-td" colSpan={w.order.length + 14}>{SEG_LABEL[b.seg]} {b.part.code} {b.part.name}</td></tr>
            : b.kind === 'sub' ? <tr key={b.key} className={`lg-bud51__sub lg-bud51__sub--${b.depth}`}><td className="lg-td" colSpan={w.order.length}>{b.sub?.code} {b.sub?.name} subtotal</td>{(b.sub?.months || []).map((m: number, i: number) => <td key={i} className="lg-td lg-bud51__num">{money0(m)}</td>)}<td className="lg-td lg-bud51__num">{money0(b.sub?.total || 0)}</td><td className="lg-td"></td></tr>
            : edit && edit.lineId === b.row.lineId ? <tr key={b.key} className="lg-bud51__editing">{b.row.parts.map((p: any, i: number) => <td key={i} className="lg-td"><span className="lg-bud50__mono">{p.code}</span> <span className="lg-text-muted">{p.name}</span></td>)}
                {edit.months.map((m, i) => <td key={i} className="lg-td"><input aria-label={`${w.periodLabels[i]} amount`} type="number" className="lg-input lg-bud51__cell" value={m} onChange={(e) => { const x = [...edit.months]; x[i] = e.target.value; setEdit({ ...edit, months: x }); }} /></td>)}
                <td className="lg-td lg-bud51__num">{money0(edit.months.reduce((t, x) => t + (Number(x) || 0), 0))}</td>
                <td className="lg-td lg-nowrap"><button type="button" className="lg-btn" onClick={save}>Save</button> <button type="button" className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button></td></tr>
            : <tr key={b.key}>{b.row.parts.map((p: any, i: number) => <td key={i} className="lg-td">{/* the parts above are named in their group heading; the row names its own last part */}<span className="lg-bud50__mono">{p.code}</span>{i === b.row.parts.length - 1 && <> <span className="lg-text-muted">{p.name}</span></>}</td>)}
                {b.row.months.map((m: number, i: number) => <td key={i} className="lg-td lg-bud51__num">{money0(m)}</td>)}<td className="lg-td lg-bud51__num lg-fw-700">{money0(b.row.total)}</td>
                <td className="lg-td">{b.row.editable ? <button type="button" className="lg-btn--ghost" onClick={() => setEdit({ lineId: b.row.lineId, months: b.row.months.map((x: number) => String(x)) })}>Edit</button> : <span className="lg-fs-xs lg-text-muted" title={b.row.why || ''}>{b.row.lines > 1 ? `${b.row.lines} lines` : ''}</span>}</td></tr>)}
          {!w.rows.length && <tr><td className="lg-td lg-text-muted" colSpan={w.order.length + 14}>No lines yet. Add them on the Lines tab.</td></tr>}
        </tbody>
        <tfoot>
          {([['Operating income', w.totals.income, -1], ['Operating expenditure', w.totals.expense, 1], ['Net operating cost', w.totals.netCost, 1], ['Capital expenditure', w.totals.capital, 1]] as Array<[string, any, number]>).map(([l, t, k]) =>
            <tr key={l} className="lg-bud51__tot"><td className="lg-td" colSpan={w.order.length}>{l}</td>{t.months.map((m: number, i: number) => <td key={i} className="lg-td lg-bud51__num">{money0(k * m)}</td>)}<td className="lg-td lg-bud51__num">{money0(k * t.total)}</td><td className="lg-td"></td></tr>)}
        </tfoot>
      </table></div>}
    </section>
  );
}

/* ---- review rounds ------------------------------------------------------------------- */
export function BudgetReviewRounds({ version, canApprove, canEdit, onChanged }: { version: any; canApprove: boolean; canEdit: boolean; onChanged: () => void }) {
  const { go, setMsg, show } = useMsg();
  const [rounds, setRounds] = useState<any[] | null>(null);
  const [rid, setRid] = useState('');
  const [r, setR] = useState<any>(null);
  const [nr, setNr] = useState<any>(null);
  const [vf, setVf] = useState<any>(null);
  const [sub, setSub] = useState<any>(null);
  const [people, setPeople] = useState<any[]>([]);
  const [rao, setRao] = useState<any>(null);
  const load = () => go(async () => { const l = await api.budRounds(version.id); setRounds(l); if (!l.some((x: any) => x.id === rid)) setRid(l[l.length - 1]?.id || ''); });
  const loadR = () => rid ? go(async () => setR(await api.budRound(rid))) : setR(null);
  useEffect(() => { load(); api.orgPeople().then(setPeople).catch(() => setPeople([])); /* eslint-disable-next-line */ }, [version.id]);
  useEffect(() => { loadR(); setVf(null); setSub(null); setRao(null); /* eslint-disable-next-line */ }, [rid]);
  const ccs: Array<{ id: string; label: string }> = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of version.lines || []) if (l.costCentreId) m.set(l.costCentreId, `${l.costCentre || ''}`);
    for (const v of r?.variations || []) m.set(v.costCentreId, `${v.costCentre} ${v.costCentreName}`);
    for (const s of r?.submissions || []) m.set(s.costCentreId, `${s.costCentre} ${s.costCentreName}`);
    return [...m.entries()].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [version.id, r]);
  const preview = async (ccId: string, nominee: string) => { const c = await api.budRoundChain(rid, ccId, nominee || undefined).catch((e: any) => ({ error: e.message })); setSub((s: any) => ({ ...s, ccId, nominee, chain: c })); };
  if (version.round && version.round !== 'budget') return <div className="lg-text-muted lg-mt-3">A forecast is compared with the budget; reviews are of a budget version.</div>;
  return (
    <section className="lg-budget-prep__panel-box-section">
      <h3 className="lg-budget-prep__panel-h3">Budget reviews</h3>
      <div className="lg-text-muted lg-fs-md lg-mb-2">Each quarter (or month) Finance opens a review of this budget. Managers add the variations their cost centres need, then submit the cost centre's review: it goes up the approval chain set in Budget Settings (by default the unit's manager, then the head of the directorate, who approves last), or first to a person they nominate. The budget changes when the last step approves. The Quarterly Budget Review Statement is then printed for the council.</div>
      {show}
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
        <label className="lg-label">Review<select className="lg-input" value={rid} onChange={(e) => setRid(e.target.value)}>{!rounds?.length && <option value="">No reviews yet</option>}{(rounds || []).map((x) => <option key={x.id} value={x.id}>{x.reference} {x.name} ({ROUND_STATUS[x.status]})</option>)}</select></label>
        {canApprove && <button type="button" className="lg-btn--ghost" onClick={() => setNr({ reviewKind: 'quarterly', quarter: String(Math.min(4, (rounds?.filter((x) => x.reviewKind === 'quarterly').length || 0) + 1)), periodNo: '', name: '', closesOn: '' })}>Open a review</button>}
      </div>
      {nr && <div className="lg-budget-prep__panel-box-box">
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Kind<select className="lg-input" value={nr.reviewKind} onChange={(e) => setNr({ ...nr, reviewKind: e.target.value })}><option value="quarterly">Quarterly</option><option value="monthly">Monthly</option><option value="annual">Annual</option></select></label>
          {nr.reviewKind === 'quarterly' && <label className="lg-label">Quarter<select className="lg-input" value={nr.quarter} onChange={(e) => setNr({ ...nr, quarter: e.target.value })}>{[1, 2, 3, 4].map((q) => <option key={q} value={q}>Q{q}</option>)}</select></label>}
          {nr.reviewKind === 'monthly' && <label className="lg-label">Period<select className="lg-input" value={nr.periodNo} onChange={(e) => setNr({ ...nr, periodNo: e.target.value })}><option value="">Choose</option>{(version.periodLabels || []).map((p: string, i: number) => <option key={i} value={i + 1}>{i + 1}. {p}</option>)}</select></label>}
          <label className="lg-label">Name (optional)<input className="lg-input" value={nr.name} onChange={(e) => setNr({ ...nr, name: e.target.value })} /></label>
          <div className="lg-label">Managers submit by<DateInput className="lg-input" value={nr.closesOn} onChange={(e) => setNr({ ...nr, closesOn: e.target.value })} /></div>
        </div>
        <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.budCreateRound(version.id, nr), (x) => { setNr(null); setMsg(`${x.reference} ${x.name} is open.`); load(); setRid(x.id); })}>Open the review</button><button type="button" className="lg-btn--ghost" onClick={() => setNr(null)}>Cancel</button></div>
      </div>}
      {r && <>
        <div className="lg-bud51__roundbar">
          <div><b>{r.reference} {r.name}</b> <span className={`lg-bud51__pill lg-bud51__pill--${r.status}`}>{ROUND_STATUS[r.status]}</span>{r.closesOn && <span className="lg-text-muted lg-fs-sm"> Submit by {r.closesOn}</span>}{r.resolutionRef && <span className="lg-fs-sm"> Resolution {r.resolutionRef}{r.resolutionDate ? ` (${r.resolutionDate})` : ''}</span>}</div>
          <div className="lg-flex lg-gap-2 lg-wrap">
            <a className="lg-btn" href={api.budQbrsUrl(r.id)} target="_blank" rel="noreferrer">Quarterly Budget Review Statement (print or PDF)</a>
            {canApprove && <button type="button" className="lg-btn--ghost" onClick={() => setRao({ raoPosition: r.raoPosition || 'satisfactory', raoStatement: r.raoStatement || '', raoRecommendations: r.raoRecommendations || '', raoSignedBy: r.raoSignedBy || '', raoSignedAt: r.raoSignedAt || '', resolutionRef: r.resolutionRef || '', resolutionDate: r.resolutionDate || '', status: r.status })}>Statement, resolution and status</button>}
          </div>
        </div>
        {rao && <div className="lg-budget-prep__panel-box-box">
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
            <label className="lg-label">Responsible Accounting Officer finds the position<select className="lg-input" value={rao.raoPosition} onChange={(e) => setRao({ ...rao, raoPosition: e.target.value })}><option value="satisfactory">Satisfactory</option><option value="unsatisfactory">Unsatisfactory</option></select></label>
            <label className="lg-label">Signed by<input className="lg-input" value={rao.raoSignedBy} onChange={(e) => setRao({ ...rao, raoSignedBy: e.target.value })} /></label>
            <div className="lg-label">Signed on<DateInput className="lg-input" value={rao.raoSignedAt} onChange={(e) => setRao({ ...rao, raoSignedAt: e.target.value })} /></div>
            <label className="lg-label">Status<select className="lg-input" value={rao.status} onChange={(e) => setRao({ ...rao, status: e.target.value })}>{Object.entries(ROUND_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="lg-label">Council resolution<input className="lg-input" value={rao.resolutionRef} placeholder="Minute or resolution number" onChange={(e) => setRao({ ...rao, resolutionRef: e.target.value })} /></label>
            <div className="lg-label">Resolved on<DateInput className="lg-input" value={rao.resolutionDate} onChange={(e) => setRao({ ...rao, resolutionDate: e.target.value })} /></div>
          </div>
          <label className="lg-label lg-mt-2">Statement (leave blank for the standard wording)<textarea className="lg-input" rows={3} value={rao.raoStatement} onChange={(e) => setRao({ ...rao, raoStatement: e.target.value })} /></label>
          {rao.raoPosition === 'unsatisfactory' && <label className="lg-label lg-mt-2">Recommendations for remedial action<textarea className="lg-input" rows={3} value={rao.raoRecommendations} onChange={(e) => setRao({ ...rao, raoRecommendations: e.target.value })} /></label>}
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.budUpdateRound(r.id, rao), (x) => { setR(x); setRao(null); setMsg('Saved.'); load(); })}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setRao(null)}>Cancel</button></div>
        </div>}

        <h4 className="lg-bud51__h4">Variations in this review</h4>
        {canEdit && r.status === 'open' && !vf && <button type="button" className="lg-btn--ghost" onClick={() => setVf({ lineId: '', accountString: '', amount: '', reason: '', comment: '' })}>Add a variation</button>}
        {vf && <div className="lg-budget-prep__panel-box-box">
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
            <label className="lg-label">Budget line<select className="lg-input" value={vf.lineId} onChange={(e) => setVf({ ...vf, lineId: e.target.value })}>
              <option value="">A new line (give the account number)</option>
              {(version.lines || []).map((l: any) => <option key={l.id} value={l.id}>{l.accountString} {l.accountName}{l.description ? `, ${l.description}` : ''} ({fmtMoney(l.amount)})</option>)}</select></label>
            {!vf.lineId && <div className="lg-label">Account number<AccountCode4 label="Variation" value={vf.accountString} onChange={(x) => setVf({ ...vf, accountString: x })} /></div>}
            <label className="lg-label">Change (+ more, - less)<input type="number" className="lg-input" value={vf.amount} onChange={(e) => setVf({ ...vf, amount: e.target.value })} /></label>
          </div>
          <label className="lg-label lg-mt-2">Why the budget needs to change<textarea className="lg-input" value={vf.reason} onChange={(e) => setVf({ ...vf, reason: e.target.value })} /></label>
          <label className="lg-label lg-mt-2">Comment for the council report (optional)<input className="lg-input" value={vf.comment} onChange={(e) => setVf({ ...vf, comment: e.target.value })} /></label>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.budRoundVariation(r.id, { ...vf, lineId: vf.lineId || undefined, accountString: vf.lineId ? undefined : vf.accountString }), (x) => { setVf(null); setMsg(`${x.reference} is in the review. ${x.note || ''}`); loadR(); load(); })}>Add to the review</button><button type="button" className="lg-btn--ghost" onClick={() => setVf(null)}>Cancel</button></div>
        </div>}
        <div className="lg-gridwrap"><table className="lg-table"><thead><tr><th className="lg-th">Reference</th><th className="lg-th">Cost centre</th><th className="lg-th">Account</th><th className="lg-th lg-bud51__num">Change</th><th className="lg-th">Fav / (unfav)</th><th className="lg-th">Why</th><th className="lg-th">Asked by</th><th className="lg-th">Status</th><th className="lg-th"></th></tr></thead>
          <tbody>{r.variations.map((v: any) => <tr key={v.id}><td className="lg-td">{v.reference}</td><td className="lg-td">{v.costCentre} {v.costCentreName}</td><td className="lg-td"><span className="lg-bud50__mono">{v.accountString}</span> <span className="lg-text-muted">{v.accountName}</span></td>
            <td className="lg-td lg-bud51__num">{fmtMoney(v.amount)}</td><td className="lg-td">{v.favourable ? 'Favourable' : '(Unfavourable)'}</td><td className="lg-td">{v.reason}{v.comment ? <div className="lg-fs-xs lg-text-muted">{v.comment}</div> : null}</td><td className="lg-td">{v.requestedBy}</td>
            <td className="lg-td">{v.status === 'pending' ? 'In the review' : v.status === 'approved' ? 'Approved, in the budget' : v.status}</td>
            <td className="lg-td">{canEdit && v.status === 'pending' && r.status === 'open' && <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.budWithdrawVariation(v.id), () => { loadR(); load(); })}>Take out</button>}</td></tr>)}
            {!r.variations.length && <tr><td className="lg-td lg-text-muted" colSpan={9}>No variations have been added to this review.</td></tr>}</tbody></table></div>

        <h4 className="lg-bud51__h4">Each cost centre's review</h4>
        <div className="lg-gridwrap"><table className="lg-table"><thead><tr><th className="lg-th">Cost centre</th><th className="lg-th">Status</th><th className="lg-th">Approval chain</th><th className="lg-th">Submitted</th><th className="lg-th"></th></tr></thead>
          <tbody>{ccs.map((c) => { const s = r.submissions.find((x: any) => x.costCentreId === c.id); return <tr key={c.id}><td className="lg-td">{s ? `${s.costCentre} ${s.costCentreName}` : c.label}</td><td className="lg-td">{s ? SUB_STATUS[s.status] : 'Not submitted'}</td>
            <td className="lg-td">{s ? <ol className="lg-bud51__chain">{s.steps.filter((t: any) => t.status !== 'skipped' || s.status !== 'submitted').map((t: any) => <li key={t.stepNo} className={`lg-bud51__step lg-bud51__step--${t.status}`}>{t.label}{t.position ? `: ${t.position}` : ''}{t.holder ? ` (${t.holder})` : ''} <span className="lg-fs-xs">{STEP_STATUS[t.status]}{t.approvalReference ? `, ${t.approvalReference}` : ''}</span></li>)}</ol> : <span className="lg-text-muted lg-fs-sm">Goes up the chain when submitted</span>}</td>
            <td className="lg-td lg-fs-sm">{s ? `${s.submittedBy || ''} ${new Date(s.submittedAt).toLocaleDateString('en-AU')}` : ''}</td>
            <td className="lg-td">{canEdit && r.status === 'open' && (!s || ['declined', 'withdrawn'].includes(s.status)) && <button type="button" className="lg-btn--ghost" onClick={() => { setSub({ ccId: c.id, nominee: '', comment: '', chain: null }); preview(c.id, ''); }}>Submit for approval</button>}</td></tr>; })}
            {!ccs.length && <tr><td className="lg-td lg-text-muted" colSpan={5}>No cost centres have lines in this budget yet.</td></tr>}</tbody></table></div>
        {sub && <div className="lg-budget-prep__panel-box-box" aria-live="polite">
          <div className="lg-fw-700">Submit the review for {ccs.find((c) => c.id === sub.ccId)?.label}</div>
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
            <label className="lg-label">Send first to (optional)<select className="lg-input" value={sub.nominee} onChange={(e) => preview(sub.ccId, e.target.value)}><option value="">Nobody in particular: follow the chain</option>{people.map((p: any) => <option key={p.id} value={p.id}>{p.name || `${p.firstName} ${p.lastName}`}{p.positionTitle ? ` (${p.positionTitle})` : ''}</option>)}</select></label>
            <label className="lg-label">Comment for the approvers<input className="lg-input" value={sub.comment} onChange={(e) => setSub({ ...sub, comment: e.target.value })} /></label>
          </div>
          {sub.chain?.error && <div className="lg-err" role="alert">{sub.chain.error}</div>}
          {sub.chain?.steps && <><div className="lg-fs-md lg-mt-2">It goes to, in order:</div><ol className="lg-bud51__chain">{sub.chain.steps.map((t: any) => <li key={t.stepNo}>{t.label}{t.position ? `: ${t.position}` : ''}{t.holder ? ` (${t.holder})` : ''}{t.stepNo === sub.chain.steps.length ? ', final approval' : ''}</li>)}</ol>
            {!sub.chain.steps.length && <div className="lg-err" role="alert">Nobody could be found to approve it.</div>}
            {sub.chain.notes.map((n: string, i: number) => <div key={i} className="lg-fs-sm lg-text-muted">{n}</div>)}</>}
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.budSubmitRound(r.id, sub.ccId, { nomineeEmployeeId: sub.nominee || null, comment: sub.comment }), (x) => { setSub(null); setMsg(`Submitted: ${x.variations} variation${x.variations === 1 ? '' : 's'}, net ${fmtMoney(x.net)}. Step 1 is in Approvals as ${x.approvalReference}.`); loadR(); load(); onChanged(); })}>Submit</button><button type="button" className="lg-btn--ghost" onClick={() => setSub(null)}>Cancel</button></div>
        </div>}
      </>}
    </section>
  );
}

/* ---- settings --------------------------------------------------------------------- */
export function BudgetSettingsPanel() {
  const SEG_LABEL = useSegLabels();
  const { go, setMsg, show } = useMsg();
  const [s, setS] = useState<any>(null);
  const [positions, setPositions] = useState<any[]>([]);
  const [people, setPeople] = useState<any[]>([]);
  const [map, setMap] = useState<any>(null);
  useEffect(() => { go(async () => setS(await api.budSettings())); api.orgPositions().then(setPositions).catch(() => setPositions([])); api.orgPeople().then(setPeople).catch(() => setPeople([])); api.budQbrsLines().then(setMap).catch(() => setMap(null)); /* eslint-disable-next-line */ }, []);
  if (!s) return <section className="lg-budget-prep__panel-box-section">{show}<div className="lg-text-muted">Loading…</div></section>;
  const steps: any[] = s.steps;
  const setStep = (i: number, p: any) => setS({ ...s, steps: steps.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const move = (i: number, d: number) => { const x = [...steps]; const [a] = x.splice(i, 1); x.splice(i + d, 0, a); setS({ ...s, steps: x }); };
  return (
    <section className="lg-budget-prep__panel-box-section">
      <h3 className="lg-budget-prep__panel-h3">Budget settings</h3>
      {show}
      <fieldset className="lg-bud51__segs"><legend className="lg-fw-700">Budget at these parts of the account number</legend>
        {([['useCostCentre', SEG_LABEL.costCentre], ['useAccount', SEG_LABEL.account], ['useProject', SEG_LABEL.project], ['useSubProject', SEG_LABEL.subProject]] as Array<[string, string]>).map(([k, l]) =>
          <label key={k} className="lg-flex lg-items-center lg-gap-1"><input type="checkbox" checked={!!s[k]} onChange={(e) => setS({ ...s, [k]: e.target.checked })} /> {l}</label>)}
      </fieldset>
      <div className="lg-fs-sm lg-text-muted">The worksheet opens at these; each person can switch parts on or off for their own view. A part switched off is added together in every row, subtotal and total.</div>

      <h4 className="lg-bud51__h4">Approval chain for budget reviews</h4>
      <div className="lg-fs-md lg-text-muted lg-mb-2">Each cost centre's review goes through these steps in order. The last step is the final approval. A step nobody fills, or that is the person submitting, is skipped.</div>
      <ol className="lg-bud51__stepedit">{steps.map((x, i) => <li key={x.id || i} className={x.isActive === false ? 'lg-bud51__off' : ''}>
        <select className="lg-input" aria-label={`Step ${i + 1}`} value={x.rule} onChange={(e) => setStep(i, { rule: e.target.value, label: '' })}>{s.rules.map((r: any) => <option key={r.code} value={r.code}>{r.label}</option>)}</select>
        {x.rule === 'position' && <select className="lg-input" aria-label="Position" value={x.positionId || ''} onChange={(e) => setStep(i, { positionId: e.target.value })}><option value="">Choose a position</option>{positions.map((p: any) => <option key={p.id} value={p.id}>{p.title}{p.holderName ? ` (${p.holderName})` : ''}</option>)}</select>}
        {x.rule === 'person' && <select className="lg-input" aria-label="Person" value={x.employeeId || ''} onChange={(e) => setStep(i, { employeeId: e.target.value })}><option value="">Choose a person</option>{people.map((p: any) => <option key={p.id} value={p.id}>{p.name || `${p.firstName} ${p.lastName}`}</option>)}</select>}
        <input className="lg-input" aria-label="Label" placeholder="Label (optional)" value={x.label || ''} onChange={(e) => setStep(i, { label: e.target.value })} />
        <label className="lg-flex lg-items-center lg-gap-1 lg-fs-sm"><input type="checkbox" checked={x.isActive !== false} onChange={(e) => setStep(i, { isActive: e.target.checked })} /> In use</label>
        <button type="button" className="lg-btn--ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">Up</button>
        <button type="button" className="lg-btn--ghost" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down">Down</button>
        {i === steps.filter((y) => y.isActive !== false).length - 1 && x.isActive !== false && <span className="lg-bud51__pill lg-bud51__pill--resolved">Final approval</span>}
      </li>)}</ol>
      <button type="button" className="lg-btn--ghost" onClick={() => setS({ ...s, steps: [...steps, { rule: 'next_up', label: '', isActive: true }] })}>Add a step</button>
      <label className="lg-flex lg-items-center lg-gap-2 lg-mt-3"><input type="checkbox" checked={!!s.allowNominee} onChange={(e) => setS({ ...s, allowNominee: e.target.checked })} /> A manager may send their review first to a person they nominate (it then carries on up the chain)</label>
      <div className="lg-flex lg-gap-2 lg-wrap lg-mt-3">
        <label className="lg-label">Responsible Accounting Officer<input className="lg-input" value={s.raoName || ''} onChange={(e) => setS({ ...s, raoName: e.target.value })} /></label>
        <label className="lg-label">Their title on the statement<input className="lg-input" value={s.raoTitle || ''} onChange={(e) => setS({ ...s, raoTitle: e.target.value })} /></label>
      </div>
      <button type="button" className="lg-btn lg-mt-3" onClick={() => go(() => api.budSaveSettings({ ...s, steps: s.steps }), (x) => { setS(x); setMsg('Budget settings saved.'); })}>Save budget settings</button>

      <h4 className="lg-bud51__h4">Where each account is reported in the Quarterly Budget Review Statement</h4>
      <div className="lg-fs-md lg-text-muted lg-mb-2">Each income and expense account is reported on one line of the statement. It starts from the account's nature; change any that should be reported elsewhere, or not at all.</div>
      {map && <div className="lg-gridwrap"><table className="lg-table"><thead><tr><th className="lg-th">Account</th><th className="lg-th">Fund</th><th className="lg-th">Statement line</th></tr></thead>
        <tbody>{map.accounts.map((a: any) => <tr key={a.id}><td className="lg-td">{a.code} {a.name}</td><td className="lg-td">{a.fund}</td>
          <td className="lg-td"><select className="lg-input" aria-label={`Statement line for ${a.code}`} value={a.set ? a.line : ''} onChange={(e) => go(() => api.budSaveQbrsLine(a.id, e.target.value || null), async () => setMap(await api.budQbrsLines()))}>
            <option value="">From its nature: {a.lineLabel}</option>{(a.type === 'income' ? map.lines.income : map.lines.expense).map((l: any) => <option key={l.code} value={l.code}>{l.label}</option>)}<option value="not_reported">Not reported (a heading or a pool)</option></select></td></tr>)}</tbody></table></div>}
    </section>
  );
}

/* ---- Budget vs actual and My Budgets (build 52, Changes v15) ---------------------
   The same model as Budget Preparation: the year's version, its periods, the
   parts of the account number that are switched on, with subtotals and totals
   that follow them, and the same scope. Year to date to a period, the year's
   budget, what is committed and what is left, and the variance. */
export function BudgetActualView({ mine = false, onOpenLine }: { mine?: boolean; onOpenLine?: (row: any, financialYearId: string) => void }) {
  const SEG_LABEL = useSegLabels();
  const { go, show } = useMsg();
  const [years, setYears] = useState<any[]>([]);
  const [fy, setFy] = useState('');
  const [vid, setVid] = useState('');
  const [toPeriod, setToPeriod] = useState('');
  const [segs, setSegs] = useState<Record<string, boolean> | null>(null);
  const [d, setD] = useState<any>(null);
  useEffect(() => { go(async () => { const y = await api.budYears(); setYears(y); setFy((y.find((x: any) => x.isCurrent) || y[0])?.id || '');
    const s = await api.budSettings().catch(() => null); setSegs({ costCentre: s ? s.useCostCentre : true, account: true, project: s ? s.useProject : false, subProject: s ? s.useSubProject : false }); });
    /* eslint-disable-next-line */ }, []);
  const load = () => fy && segs && go(async () => setD(await api.budActuals({ financialYearId: fy, versionId: vid || undefined, toPeriod: toPeriod || undefined, ...segs }, mine)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [fy, vid, toPeriod, JSON.stringify(segs)]);
  const body = useMemo(() => {
    if (!d) return [] as any[];
    const out: any[] = []; const subBy = new Map<string, any>(d.subtotals.map((x: any) => [x.key, x])); const depth = d.order.length;
    for (let i = 0; i < d.rows.length; i++) {
      const r = d.rows[i];
      for (let k = 1; k < depth; k++) { const key = r.parts.slice(0, k).map((p: any) => p.code).join('-'); const prev = i > 0 ? d.rows[i - 1].parts.slice(0, k).map((p: any) => p.code).join('-') : null; if (key !== prev) out.push({ kind: 'head', depth: k, part: r.parts[k - 1], seg: d.order[k - 1], key: `h${key}` }); }
      out.push({ kind: 'row', row: r, key: r.key });
      for (let k = depth - 1; k >= 1; k--) { const key = r.parts.slice(0, k).map((p: any) => p.code).join('-'); const next = i + 1 < d.rows.length ? d.rows[i + 1].parts.slice(0, k).map((p: any) => p.code).join('-') : null; if (key !== next) out.push({ kind: 'sub', depth: k, sub: subBy.get(key), seg: d.order[k - 1], key: `s${key}` }); }
    }
    return out;
  }, [d]);
  const cols = (x: any) => <>
    <td className="lg-td lg-bud51__num">{money0(x.budgetYtd)}</td><td className="lg-td lg-bud51__num">{money0(x.actual)}</td>
    <td className={`lg-td lg-bud51__num ${x.variance < 0 ? 'lg-bud52__unfav' : x.variance > 0 ? 'lg-bud52__fav' : ''}`}>{money0(x.variance)}</td>
    <td className="lg-td lg-bud51__num">{money0(x.annual)}</td><td className="lg-td lg-bud51__num">{money0(x.committed)}</td>
    <td className={`lg-td lg-bud51__num ${x.available < 0 ? 'lg-bud52__unfav' : ''}`}>{money0(x.available)}</td>
    <td className="lg-td lg-bud51__num">{x.usedPct == null ? '' : `${Math.round(x.usedPct)}%`}</td></>;
  if (!segs) return <section className="lg-budget-prep__panel-box-section">{show}</section>;
  const nCols = (d?.order.length || 1) + 7;
  return (
    <section className="lg-budget-prep__panel-box-section">
      {show}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Financial year<select className="lg-input" value={fy} onChange={(e) => { setFy(e.target.value); setVid(''); setToPeriod(''); }}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select></label>
        <label className="lg-label">Budget version<select className="lg-input" value={vid || d?.version?.id || ''} onChange={(e) => setVid(e.target.value)}>{!(d?.versions || []).length && <option value="">No budget yet</option>}{(d?.versions || []).map((v: any) => <option key={v.id} value={v.id}>{v.code} {v.name}{v.pushed ? ' (in the ledger)' : ''}</option>)}</select></label>
        <label className="lg-label">To the end of<select className="lg-input" value={toPeriod || String(d?.toPeriod || '')} onChange={(e) => setToPeriod(e.target.value)}>{(d?.periodLabels || []).map((p: string, i: number) => <option key={i} value={i + 1}>{i + 1}. {p}</option>)}</select></label>
      </div>
      <fieldset className="lg-bud51__segs"><legend className="lg-fw-700">Show by</legend>
        {(['costCentre', 'account', 'project', 'subProject'] as const).map((k) => <label key={k} className="lg-flex lg-items-center lg-gap-1">
          <input type="checkbox" checked={!!segs[k]} disabled={k === 'subProject' && !segs.project} onChange={(e) => setSegs({ ...segs, [k]: e.target.checked, ...(k === 'project' && !e.target.checked ? { subProject: false } : {}) })} /> {SEG_LABEL[k]}</label>)}
      </fieldset>
      {d && <>
        <div className="lg-fs-md lg-text-muted lg-mb-2">{d.version ? `${d.version.name}, ` : 'No budget version for this year yet, so the budget columns are empty. '}year to date to {d.asAt}{mine ? (d.mine ? ', the cost centres you are responsible for and those under them' : ', every cost centre (you are not responsible for any)') : d.scope === 'mine' ? ', the cost centres you are responsible for' : ''}. Amounts are a net cost: income is in brackets, and a positive variance is favourable.</div>
        <div className="lg-gridwrap lg-bud51__wrap"><table className="lg-table lg-bud51__ws">
          <thead><tr>{d.order.map((x: string) => <th key={x} className="lg-th">{SEG_LABEL[x]}</th>)}<th className="lg-th lg-bud51__num">Budget to date</th><th className="lg-th lg-bud51__num">Actual to date</th><th className="lg-th lg-bud51__num">Variance</th><th className="lg-th lg-bud51__num">Year budget</th><th className="lg-th lg-bud51__num">Committed</th><th className="lg-th lg-bud51__num">Left</th><th className="lg-th lg-bud51__num">Used</th></tr></thead>
          <tbody>
            {body.map((b) => b.kind === 'head' ? <tr key={b.key} className={`lg-bud51__head lg-bud51__head--${b.depth}`}><td className="lg-td" colSpan={nCols}>{SEG_LABEL[b.seg]} {b.part.code} {b.part.name}</td></tr>
              : b.kind === 'sub' ? <tr key={b.key} className={`lg-bud51__sub lg-bud51__sub--${b.depth}`}><td className="lg-td" colSpan={d.order.length}>{b.sub?.code} {b.sub?.name} subtotal</td>{b.sub && cols(b.sub)}</tr>
              : <tr key={b.key} className={onOpenLine && b.row.accountId ? 'lg-pointer' : ''} onClick={() => onOpenLine && b.row.accountId && onOpenLine(b.row, d.financialYearId)}>{b.row.parts.map((p: any, i: number) => <td key={i} className="lg-td"><span className="lg-bud50__mono">{p.code}</span>{i === b.row.parts.length - 1 && <> <span className="lg-text-muted">{p.name}</span></>}</td>)}{cols(b.row)}</tr>)}
            {!d.rows.length && <tr><td className="lg-td lg-text-muted" colSpan={nCols}>Nothing budgeted or posted for this year yet.</td></tr>}
          </tbody>
          <tfoot>{([['Operating income', d.totals.income, -1], ['Operating expenditure', d.totals.expense, 1], ['Net operating cost', d.totals.netCost, 1], ['Capital expenditure', d.totals.capital, 1]] as Array<[string, any, number]>).map(([l, t, k]) =>
            <tr key={l} className="lg-bud51__tot"><td className="lg-td" colSpan={d.order.length}>{l}</td>{cols({ ...t, budgetYtd: k * t.budgetYtd, actual: k * t.actual, annual: k * t.annual, committed: k * t.committed, available: k * t.available, variance: k * t.variance })}</tr>)}</tfoot>
        </table></div>
      </>}
    </section>
  );
}

/* ---- Quarterly reviews across the budget (replaces the old account-based QBRS) ---------- */
export function QuarterlyReviewsHub({ onOpenBudget }: { onOpenBudget?: () => void }) {
  const { go, show } = useMsg();
  const [years, setYears] = useState<any[]>([]);
  const [fy, setFy] = useState('');
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { go(async () => { const y = await api.budYears(); setYears(y); setFy((y.find((x: any) => x.isCurrent) || y[0])?.id || ''); }); /* eslint-disable-next-line */ }, []);
  useEffect(() => { if (fy) go(async () => { const vs = (await api.budVersions(fy)).filter((v: any) => v.round === 'budget'); const out: any[] = []; for (const v of vs) for (const r of await api.budRounds(v.id)) out.push({ ...r, version: v }); setRows(out); }); /* eslint-disable-next-line */ }, [fy]);
  return (
    <section className="lg-budget-prep__panel-box-section">
      <h3 className="lg-budget-prep__panel-h3">Quarterly Budget Review Statements</h3>
      <p className="lg-fs-md lg-text-muted">Every quarterly (or monthly) review of this year's budget, from Budget Preparation, Quarterly reviews, with its statement in the Office of Local Government's layout. Reviews are opened, and variations added and approved, in Budget Preparation.</p>
      {show}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Financial year<select className="lg-input" value={fy} onChange={(e) => setFy(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select></label>
        {onOpenBudget && <button type="button" className="lg-btn--ghost" onClick={onOpenBudget}>Open Budget Preparation</button>}
      </div>
      <table className="lg-table lg-mt-3"><thead><tr><th className="lg-th">Review</th><th className="lg-th">Budget</th><th className="lg-th">Status</th><th className="lg-th">Variations</th><th className="lg-th">Cost centres approved</th><th className="lg-th">Resolution</th><th className="lg-th"></th></tr></thead>
        <tbody>{(rows || []).map((r) => <tr key={r.id}><td className="lg-td">{r.reference} {r.name}</td><td className="lg-td">{r.version.code} {r.version.name}</td><td className="lg-td">{ROUND_STATUS[r.status]}</td><td className="lg-td">{r.variations}</td><td className="lg-td">{r.approved} of {r.submissions}</td><td className="lg-td">{r.resolutionRef || ''}</td>
          <td className="lg-td"><a className="lg-btn--ghost" href={api.budQbrsUrl(r.id)} target="_blank" rel="noreferrer">Statement (print or PDF)</a></td></tr>)}
          {rows && !rows.length && <tr><td className="lg-td lg-text-muted" colSpan={7}>No review has been opened on this year's budget yet. Open one in Budget Preparation, Quarterly reviews.</td></tr>}</tbody></table>
    </section>
  );
}

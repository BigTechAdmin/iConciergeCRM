import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtMoney } from './ui';
import { AccountCode4 } from './AccountCode4';
import './styles/screens/account-code4.css';

/* =============================================================================
 * BUDGET REVIEWS, RESPONSIBILITY AND THE REPORT FOR COUNCIL (build 50, Changes v13)
 *
 *   Reviews and variations  a manager or team leader asks for a change to their
 *                           budget at a monthly, quarterly or annual review. It
 *                           goes, by the Org Structure, to the manager of the
 *                           unit the cost centre belongs to, and nothing changes
 *                           until it is approved in Approvals.
 *   Responsibility          Finance links each cost centre to its Org Structure
 *                           unit (whose managers then prepare and watch it) and
 *                           names the officer responsible.
 *   Budget report           every line by Cost Centre, Natural Account and
 *                           Project, with subtotals, the twelve months, the
 *                           year, approved variations, the actual to date and
 *                           what is committed; printable for the business paper.
 * ========================================================================== */
const STATUS: Record<string, string> = { pending: 'Waiting for approval', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn' };

export function BudgetVariations({ version, canApprove, onChanged }: { version: any; canApprove: boolean; onChanged: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => api.budVariations(version.id).then(setRows).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [version.id]);
  const send = async () => {
    setErr(null); setMsg(null);
    try {
      const r = await api.budRequestVariation(version.id, { ...f, lineId: f.lineId || undefined, accountString: f.lineId ? undefined : f.accountString });
      setMsg(`Variation ${r.reference} for ${r.accountString} is in Approvals as ${r.approvalReference}${r.approverPosition ? `, with ${r.approverPosition}` : ''}. The budget changes when it is approved.${r.note ? ` ${r.note}` : ''}`);
      setF(null); load(); onChanged();
    } catch (e: any) { setErr(e.message); }
  };
  if (version.round && version.round !== 'budget') return <div className="lg-text-muted lg-mt-3">A forecast is compared with the budget; variations are asked for on a budget version.</div>;
  return (
    <section className="lg-budget-prep__panel-box-section">
      <h3 className="lg-budget-prep__panel-h3">Reviews and variations</h3>
      <div className="lg-text-muted lg-fs-md lg-mb-2">At a monthly, quarterly or annual review, ask for a change to a budget line. It goes to the manager of the Org Structure unit the cost centre belongs to (or the next level up when that is you), and the line changes only when it is approved.{canApprove ? ' As Finance you see every variation.' : ''}</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {msg && <div className="lg-budget-prep__ok-box" role="status">{msg}</div>}
      {!f && <button type="button" className="lg-btn--ghost" onClick={() => setF({ reviewKind: 'quarterly', reviewPeriod: '', amount: '', reason: '', lineId: '', accountString: '' })}>Ask for a variation</button>}
      {f && <div className="lg-budget-prep__panel-box-box">
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Budget line<select className="lg-input" value={f.lineId} onChange={(e) => setF({ ...f, lineId: e.target.value })}>
            <option value="">A new line (give the account number)</option>
            {(version.lines || []).map((l: any) => <option key={l.id} value={l.id}>{l.accountString} {l.accountName}{l.description ? `, ${l.description}` : ''} ({fmtMoney(l.amount)})</option>)}
          </select></label>
          {!f.lineId && <div className="lg-label">Account number<AccountCode4 label="Variation" value={f.accountString} onChange={(x) => setF({ ...f, accountString: x })} /></div>}
          <label className="lg-label">Review<select className="lg-input" value={f.reviewKind} onChange={(e) => setF({ ...f, reviewKind: e.target.value })}><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="annual">Annual</option></select></label>
          <label className="lg-label">Month, quarter or year<input className="lg-input" value={f.reviewPeriod} placeholder="Q2, October, 2026-27" onChange={(e) => setF({ ...f, reviewPeriod: e.target.value })} /></label>
          <label className="lg-label">Change (+ or -)<input type="number" className="lg-input" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
        </div>
        <label className="lg-label lg-mt-2">Why the budget needs to change<textarea className="lg-input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
        <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={send}>Send for approval</button><button type="button" className="lg-btn--ghost" onClick={() => setF(null)}>Cancel</button></div>
      </div>}
      <table className="lg-table lg-mt-3"><thead><tr><th className="lg-th">Reference</th><th className="lg-th">Review</th><th className="lg-th">Account</th><th className="lg-th">Change</th><th className="lg-th">Why</th><th className="lg-th">Asked by</th><th className="lg-th">Goes to</th><th className="lg-th">Status</th></tr></thead>
        <tbody>{(rows || []).map((r) => <tr key={r.id}><td className="lg-td">{r.reference}</td><td className="lg-td">{r.reviewKind} ({r.reviewPeriod})</td>
          <td className="lg-td"><span className="lg-bud50__mono">{r.accountString}</span> <span className="lg-text-muted">{r.accountName}</span></td><td className="lg-td">{fmtMoney(r.amount)}</td>
          <td className="lg-td">{r.reason}</td><td className="lg-td">{r.requestedBy}</td><td className="lg-td">{r.approverPosition || 'Your manager'}{r.approvalReference ? ` (${r.approvalReference})` : ''}</td><td className="lg-td">{STATUS[r.status] || r.status}</td></tr>)}
          {rows && !rows.length && <tr><td className="lg-td lg-text-muted" colSpan={8}>No variations have been asked for on this version.</td></tr>}</tbody></table>
    </section>
  );
}

export function BudgetResponsibility({ onChanged }: { onChanged: () => void }) {
  const [ccs, setCcs] = useState<any[]>([]);
  const [units, setUnits] = useState<any[]>([]);
  const [officers, setOfficers] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = async () => { try { setCcs(await api.budHierarchy()); } catch (e: any) { setErr(e.message); } };
  useEffect(() => { load(); api.orgUnits().then(setUnits).catch(() => setUnits([])); api.budOfficers().then(setOfficers).catch(() => setOfficers([])); }, []);
  const save = async (id: string, dto: any, what: string) => { setErr(null); setMsg(null); try { await api.budSaveHierarchy(id, dto); setMsg(what); await load(); onChanged(); } catch (e: any) { setErr(e.message); } };
  return (
    <section className="lg-budget-prep__panel-box-section">
      <h3 className="lg-budget-prep__panel-h3">Who is responsible for each cost centre</h3>
      <div className="lg-text-muted lg-fs-md lg-mb-2">Link each cost centre to its unit in the Org Structure. The unit's manager, and every manager above it, then prepares and watches that budget, and variations go to them for approval. The officer named here also prepares it.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {msg && <div className="lg-budget-prep__ok-box" role="status">{msg}</div>}
      <table className="lg-table"><thead><tr><th className="lg-th">Cost centre</th><th className="lg-th">Org Structure unit</th><th className="lg-th">Its manager</th><th className="lg-th">Responsible officer</th><th className="lg-th">Level</th></tr></thead>
        <tbody>{ccs.map((c) => <tr key={c.id}>
          <td className="lg-td"><span className="lg-bud50__mono">{c.code}</span> {c.name}{c.legacyCode ? <span className="lg-text-muted lg-fs-sm"> (was {c.legacyCode})</span> : null}</td>
          <td className="lg-td"><select className="lg-input" aria-label={`Org Structure unit for ${c.code} ${c.name}`} value={c.orgUnitId || ''} onChange={(e) => save(c.id, { orgUnitId: e.target.value || null }, `${c.code} ${c.name} linked.`)}>
            <option value="">Not linked</option>{units.map((u: any) => <option key={u.id} value={u.id}>{u.name}{u.code ? ` (${u.code})` : ''}</option>)}</select></td>
          <td className="lg-td">{c.unitManager || <span className="lg-text-muted">None</span>}</td>
          <td className="lg-td"><select className="lg-input" aria-label={`Responsible officer for ${c.code} ${c.name}`} value={c.responsibleUserId || ''} onChange={(e) => save(c.id, { responsibleUserId: e.target.value || null }, `${c.code} ${c.name} updated.`)}>
            <option value="">Nobody named</option>{officers.map((o: any) => <option key={o.id} value={o.id}>{o.displayName}</option>)}</select></td>
          <td className="lg-td"><select className="lg-input" aria-label={`Level of ${c.code} ${c.name}`} value={c.level || 'cost_centre'} onChange={(e) => save(c.id, { level: e.target.value }, `${c.code} ${c.name} updated.`)}>
            <option value="directorate">Directorate</option><option value="service_area">Service area</option><option value="cost_centre">Cost centre</option></select></td>
        </tr>)}</tbody></table>
    </section>
  );
}

export function CouncilBudgetReport({ versionId }: { versionId: string }) {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setR(null); api.budCouncilReport(versionId).then(setR).catch((e: any) => setErr(e.message)); }, [versionId]);
  if (err) return <div className="lg-err" role="alert">{err}</div>;
  if (!r) return <div className="lg-text-muted lg-mt-3">Preparing the report…</div>;
  const m = (n: number) => (Math.abs(n) < 0.005 ? '-' : fmtMoney(n));
  const cells = (t: any) => <>{t.months.map((x: number, i: number) => <td key={i}>{m(x)}</td>)}<td className="lg-fw-700">{m(t.total)}</td><td>{m(t.variations)}</td><td>{m(t.actual)}</td><td>{m(t.committed)}</td></>;
  const head = (a: string, b: string) => <tr><th className="lg-bud50__l">{a}</th><th className="lg-bud50__l">{b}</th>{r.monthLabels.map((x: string) => <th key={x}>{x}</th>)}<th>Year</th><th>Variations</th><th>Actual to date</th><th>Committed</th></tr>;
  return (
    <section className="lg-budget-prep__panel-box-section">
      <div className="lg-flex lg-gap-2 lg-items-center lg-wrap">
        <h3 className="lg-budget-prep__panel-h3">{r.version.name} ({r.version.code}), {r.version.financialYear}</h3>
        <a className="lg-btn" href={api.budCouncilReportUrl(versionId)} target="_blank" rel="noreferrer">Print for the council meeting</a>
      </div>
      <div className="lg-text-muted lg-fs-md">Accounts are {r.format}. A subtotal is a net cost: income counts against expense.{r.scope === 'mine' ? ' Showing the cost centres you are responsible for.' : ''}</div>
      <div className="lg-bud50__report"><table>
        <thead>{head('', 'Summary')}</thead>
        <tbody>
          <tr className="lg-bud50__sub"><td className="lg-bud50__l" colSpan={2}>Operating income</td>{cells(r.totals.income)}</tr>
          <tr className="lg-bud50__sub"><td className="lg-bud50__l" colSpan={2}>Operating expenditure</td>{cells(r.totals.expense)}</tr>
          <tr className="lg-bud50__sub"><td className="lg-bud50__l" colSpan={2}>Net operating cost</td>{cells(r.totals.net)}</tr>
          <tr className="lg-bud50__sub"><td className="lg-bud50__l" colSpan={2}>Capital expenditure</td>{cells(r.totals.capital)}</tr>
        </tbody>
      </table></div>
      <div className="lg-bud50__report"><table>
        <thead>{head('Account', 'Description')}</thead>
        <tbody>{r.costCentres.map((g: any) => [
          <tr key={`h${g.costCentre}`} className="lg-bud50__cc"><td colSpan={18}>{g.costCentre} {g.costCentreName}{g.orgUnit ? ` (${g.orgUnit})` : ''}</td></tr>,
          ...g.accounts.flatMap((a: any) => [
            ...a.rows.map((row: any, i: number) => <tr key={`${g.costCentre}${a.accountCode}${i}`}><td className="lg-bud50__l lg-bud50__mono">{row.accountString}</td><td className="lg-bud50__l">{row.description || row.accountName}{row.projectName ? ` · ${row.projectName}${row.subProjectName ? `, ${row.subProjectName}` : ''}` : ''}</td>{cells(row)}</tr>),
            ...(a.rows.length > 1 ? [<tr key={`s${g.costCentre}${a.accountCode}`}><td className="lg-bud50__l" colSpan={2}><i>{a.accountCode} {a.accountName} subtotal</i></td>{cells(a.subtotal)}</tr>] : []),
          ]),
          <tr key={`t${g.costCentre}`} className="lg-bud50__sub"><td className="lg-bud50__l" colSpan={2}>{g.costCentre} {g.costCentreName}, net cost</td>{cells(g.subtotal)}</tr>,
        ])}
        {!r.costCentres.length && <tr><td className="lg-bud50__l" colSpan={18}>This version has no lines yet.</td></tr>}</tbody>
      </table></div>
      {r.projects.length > 0 && <div className="lg-bud50__report"><table>
        <thead>{head('Project', 'Name')}</thead>
        <tbody>{r.projects.map((p: any) => [
          <tr key={p.projectCode} className="lg-bud50__sub"><td className="lg-bud50__l lg-bud50__mono">{p.projectCode}</td><td className="lg-bud50__l">{p.projectName}</td>{cells(p.subtotal)}</tr>,
          ...p.subProjects.map((s: any) => <tr key={p.projectCode + s.subProjectCode}><td className="lg-bud50__l lg-bud50__mono">{p.projectCode}-{s.subProjectCode}</td><td className="lg-bud50__l">{s.subProjectName}</td>{cells(s.subtotal)}</tr>),
        ])}</tbody>
      </table></div>}
    </section>
  );
}

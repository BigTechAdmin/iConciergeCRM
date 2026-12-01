import { useEffect, useState } from 'react';
import { ipr } from './api';
import { DateInput } from './DateInput';
import { downloadText } from './csv';
import { fmtMoney } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';

/* =============================================================================
 * INTEGRATED PLANNING AND REPORTING (ML-26)
 *
 * The Community Strategic Plan (outcomes and strategies), the Delivery Program
 * (principal activities) and the Operational Plan (actions with owners, due
 * dates, budgets and measures), traced one to the other, and progress reported
 * each period for the six-monthly report and the annual report.
 * ===========================================================================*/
const errOf = (e: any) => String(e?.message || e || 'That did not work.');
const KINDS: Array<[string, string]> = [['csp', 'Community Strategic Plan'], ['delivery', 'Delivery Program'], ['operational', 'Operational Plan'], ['council_plan', 'Council Plan (Victoria)']];
const KIND_LABEL = Object.fromEntries(KINDS);
const LEVEL_LABEL: Record<string, string> = { outcome: 'Outcome', strategy: 'Strategy', activity: 'Principal activity', action: 'Action' };
const STATUSES: Array<[string, string]> = [['not_started', 'Not started'], ['on_track', 'On track'], ['at_risk', 'At risk'], ['behind', 'Behind'], ['completed', 'Completed'], ['deferred', 'Deferred'], ['discontinued', 'Discontinued']];

export function IntegratedPlanning({ canEdit }: { canEdit: boolean }) {
  const [plans, setPlans] = useState<any[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [form, setForm] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => ipr.plans().then((p) => { setPlans(p); setSel((s) => s || p[0]?.id || null); }).catch((e) => { setErr(errOf(e)); setPlans([]); });
  useEffect(() => { load(); }, []);
  const save = async () => { setErr(null); try { const r = await ipr.savePlan(form); setForm(null); await load(); setSel(r.id); } catch (e) { setErr(errOf(e)); } };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Council Meetings', 'Integrated Planning & Reporting')} />
      <div className="lg-p-5">
        <div className="lg-fs-md lg-text-muted lg-mb-4">The Community Strategic Plan, the Delivery Program and the Operational Plan, each action traced to the outcome it serves, with progress reported every period for the six-monthly progress report and the annual report.</div>
        {err && <div className="lg-err" role="alert">{err}</div>}
        <div className="lg-flex lg-gap-2 lg-wrap lg-mb-4">
          {(plans || []).map((p) => (
            <button key={p.id} type="button" className={sel === p.id ? 'lg-btn' : 'lg-btn lg-btn--ghost'} aria-pressed={sel === p.id} onClick={() => setSel(p.id)}>{KIND_LABEL[p.kind]} {p.startsYear}{p.endsYear !== p.startsYear ? ` to ${p.endsYear}` : ''}</button>
          ))}
          {canEdit && !form && <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setForm({ kind: 'csp', title: '', startsYear: new Date().getFullYear(), endsYear: new Date().getFullYear() + 10, status: 'draft' })}>+ New plan</button>}
        </div>
        {plans && !plans.length && !form && <div className="lg-fs-md">No plans yet. Start with the Community Strategic Plan, then the Delivery Program and this year's Operational Plan.</div>}
        {form && (
          <div className="lg-rx-form lg-mb-4">
            <label className="lg-label">Kind<select className="lg-input" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="lg-label">Title<input className="lg-input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
            <label className="lg-label">First year<input className="lg-input" inputMode="numeric" value={form.startsYear} onChange={(e) => setForm({ ...form, startsYear: e.target.value })} /></label>
            <label className="lg-label">Last year<input className="lg-input" inputMode="numeric" value={form.endsYear} onChange={(e) => setForm({ ...form, endsYear: e.target.value })} /></label>
            <label className="lg-label">Status<select className="lg-input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}><option value="draft">Draft</option><option value="exhibited">On exhibition</option><option value="adopted">Adopted</option><option value="superseded">Superseded</option></select></label>
            {form.status === 'adopted' && <label className="lg-label">Adopted on<DateInput type="date" className="lg-input" value={form.adoptedOn || ''} onChange={(e) => setForm({ ...form, adoptedOn: e.target.value })} /></label>}
            {form.status === 'adopted' && <label className="lg-label">Resolution<input className="lg-input" value={form.adoptedResolution || ''} onChange={(e) => setForm({ ...form, adoptedResolution: e.target.value })} /></label>}
            <div className="lg-rx-form__wide lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={save}>Save</button><button type="button" className="lg-btn lg-btn--ghost" onClick={() => setForm(null)}>Cancel</button></div>
          </div>
        )}
        {sel && <PlanView key={sel} id={sel} canEdit={canEdit} onEdit={(p) => setForm(p)} />}
      </div>
    </div>
  );
}

function PlanView({ id, canEdit, onEdit }: { id: string; canEdit: boolean; onEdit: (p: any) => void }) {
  const [p, setP] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [item, setItem] = useState<any | null>(null);
  const [parents, setParents] = useState<any[]>([]);
  const [measureFor, setMeasureFor] = useState<any | null>(null);
  const [periodForm, setPeriodForm] = useState<any | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const load = () => ipr.plan(id).then((x) => { setP(x); setPeriod((s) => s || x.periods[x.periods.length - 1]?.id || null); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, [id]);
  useEffect(() => { if (item?.level) ipr.parents(item.level).then(setParents).catch(() => setParents([])); }, [item?.level]);
  const act = async (fn: () => Promise<any>) => { setErr(null); try { await fn(); await load(); return true; } catch (e) { setErr(errOf(e)); return false; } };
  if (!p) return <div className="lg-fs-md">{err || 'Loading…'}</div>;
  const byParent = (pid: string | null) => p.items.filter((i: any) => (i.parentId || null) === pid || (pid === null && i.parentId && !p.items.some((x: any) => x.id === i.parentId)));
  const roots = byParent(null);
  const row = (i: any, depth: number): any => (
    <div key={i.id}>
      <div className={`lg-ipr-row lg-ipr-row--d${Math.min(depth, 3)}`}>
        <div className="lg-flex-1">
          <div className="lg-fs-md"><b>{i.code}</b> {i.title} <span className="lg-text-muted lg-fs-sm">{LEVEL_LABEL[i.level]}{i.parentCode && !p.items.some((x: any) => x.id === i.parentId) ? `, under ${i.parentCode} ${i.parentTitle}` : ''}</span></div>
          {(i.responsiblePosition || i.dueOn || i.budget != null) && <div className="lg-fs-sm lg-text-muted">{[i.responsiblePosition, i.dueOn ? `due ${new Date(i.dueOn + 'T00:00:00').toLocaleDateString('en-AU')}` : null, i.budget != null ? fmtMoney(i.budget) : null].filter(Boolean).join(' · ')}</div>}
          {i.measures.map((m: any) => <div key={m.id} className="lg-fs-sm">Measure: {m.name}{m.target != null ? `, target ${m.direction === 'at_most' ? 'at most ' : m.direction === 'exactly' ? '' : 'at least '}${m.target}${m.unit ? ` ${m.unit}` : ''}` : ''}{m.lgprfCode ? ` (LGPRF ${m.lgprfCode})` : ''}</div>)}
          {i.latest && <div className="lg-fs-sm">Latest ({i.latest.period}): {STATUSES.find(([k]) => k === i.latest.status)?.[1]}{i.latest.percentComplete != null ? `, ${i.latest.percentComplete}%` : ''}{i.latest.comment ? `. ${i.latest.comment}` : ''}</div>}
        </div>
        {canEdit && <div className="lg-flex lg-gap-2">
          <button type="button" className="lg-btn--sm" onClick={() => setItem({ ...i })}>Edit</button>
          {(i.level === 'action' || i.level === 'activity') && <button type="button" className="lg-btn--sm" onClick={() => setMeasureFor({ itemId: i.id, name: '', direction: 'at_least' })}>+ Measure</button>}
        </div>}
      </div>
      {p.items.filter((x: any) => x.parentId === i.id).map((x: any) => row(x, depth + 1))}
    </div>
  );
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-group-head">{p.title}</div>
      <div className="lg-fs-md lg-mb-3">{KIND_LABEL[p.kind]}, {p.startsYear}{p.endsYear !== p.startsYear ? ` to ${p.endsYear}` : ''}. {p.status === 'adopted' ? `Adopted ${p.adoptedOn ? new Date(p.adoptedOn + 'T00:00:00').toLocaleDateString('en-AU') : ''}${p.adoptedResolution ? ` (${p.adoptedResolution})` : ''}.` : p.status === 'exhibited' ? 'On exhibition.' : p.status === 'superseded' ? 'Superseded.' : 'Draft.'}
        {canEdit && <button type="button" className="lg-btn--sm lg-ml-3" onClick={() => onEdit({ ...p })}>Edit the plan</button>}</div>
      {!p.items.length && <div className="lg-fs-md lg-text-muted">Nothing in this plan yet.</div>}
      {roots.map((i: any) => row(i, 0))}
      {canEdit && !item && <div className="lg-flex lg-gap-2 lg-mt-3">{p.levels.map((l: string) => <button key={l} type="button" className="lg-btn lg-btn--ghost" onClick={() => setItem({ level: l, code: '', title: '' })}>+ {LEVEL_LABEL[l]}</button>)}</div>}
      {item && (
        <div className="lg-rx-form lg-mt-3">
          <div className="lg-rx-form__wide lg-fw-600">{item.id ? 'Change' : 'Add'} {LEVEL_LABEL[item.level].toLowerCase()}</div>
          {item.level !== 'outcome' && <label className="lg-label lg-rx-form__wide">Sits under<select className="lg-input" value={item.parentId || ''} onChange={(e) => setItem({ ...item, parentId: e.target.value || null })}><option value="">Choose</option>{parents.map((x) => <option key={x.id} value={x.id}>{x.code} {x.title} ({x.plan})</option>)}</select></label>}
          <label className="lg-label">Code<input className="lg-input" value={item.code} placeholder="1.2.3" onChange={(e) => setItem({ ...item, code: e.target.value })} /></label>
          <label className="lg-label">Title<input className="lg-input" value={item.title} onChange={(e) => setItem({ ...item, title: e.target.value })} /></label>
          {(item.level === 'action' || item.level === 'activity') && <>
            <label className="lg-label">Responsible position<input className="lg-input" value={item.responsiblePosition || ''} onChange={(e) => setItem({ ...item, responsiblePosition: e.target.value })} /></label>
            <label className="lg-label">Due<DateInput type="date" className="lg-input" value={item.dueOn || ''} onChange={(e) => setItem({ ...item, dueOn: e.target.value })} /></label>
            <label className="lg-label">Budget ($)<input className="lg-input" inputMode="decimal" value={item.budget ?? ''} onChange={(e) => setItem({ ...item, budget: e.target.value })} /></label>
          </>}
          <label className="lg-label lg-rx-form__wide">Description<input className="lg-input" value={item.description || ''} onChange={(e) => setItem({ ...item, description: e.target.value })} /></label>
          <div className="lg-rx-form__wide lg-flex lg-gap-2">
            <button type="button" className="lg-btn" onClick={async () => { if (await act(() => ipr.saveItem(id, item))) setItem(null); }}>Save</button>
            {item.id && <button type="button" className="lg-btn lg-btn--ghost" onClick={async () => { if (await act(() => ipr.deleteItem(item.id))) setItem(null); }}>Remove</button>}
            <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setItem(null)}>Cancel</button>
          </div>
        </div>
      )}
      {measureFor && (
        <div className="lg-rx-form lg-mt-3">
          <label className="lg-label">Measure<input className="lg-input" value={measureFor.name} placeholder="For example Kilometres of road resealed" onChange={(e) => setMeasureFor({ ...measureFor, name: e.target.value })} /></label>
          <label className="lg-label">Unit<input className="lg-input" value={measureFor.unit || ''} onChange={(e) => setMeasureFor({ ...measureFor, unit: e.target.value })} /></label>
          <label className="lg-label">Target<input className="lg-input" inputMode="decimal" value={measureFor.target ?? ''} onChange={(e) => setMeasureFor({ ...measureFor, target: e.target.value })} /></label>
          <label className="lg-label">Met when the result is<select className="lg-input" value={measureFor.direction} onChange={(e) => setMeasureFor({ ...measureFor, direction: e.target.value })}><option value="at_least">at least the target</option><option value="at_most">at most the target</option><option value="exactly">exactly the target</option></select></label>
          <label className="lg-label">LGPRF indicator (Victoria)<input className="lg-input" value={measureFor.lgprfCode || ''} onChange={(e) => setMeasureFor({ ...measureFor, lgprfCode: e.target.value })} /></label>
          <div className="lg-rx-form__wide lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={async () => { if (await act(() => ipr.saveMeasure(measureFor.itemId, measureFor))) setMeasureFor(null); }}>Save</button><button type="button" className="lg-btn lg-btn--ghost" onClick={() => setMeasureFor(null)}>Cancel</button></div>
        </div>
      )}
      {(p.kind === 'operational' || p.kind === 'delivery') && (
        <div className="lg-mt-5">
          <div className="lg-group-head">Progress reporting</div>
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-center lg-mb-3">
            {p.periods.map((pe: any) => <button key={pe.id} type="button" className={period === pe.id ? 'lg-btn' : 'lg-btn lg-btn--ghost'} aria-pressed={period === pe.id} onClick={() => setPeriod(pe.id)}>{pe.label}{pe.closedAt ? ' (closed)' : ''}</button>)}
            {canEdit && !periodForm && <button type="button" className="lg-btn lg-btn--ghost" onClick={() => setPeriodForm({ label: '', kind: 'six_monthly' })}>+ Reporting period</button>}
          </div>
          {periodForm && (
            <div className="lg-rx-form lg-mb-3">
              <label className="lg-label">Name<input className="lg-input" value={periodForm.label} placeholder="July to December 2026" onChange={(e) => setPeriodForm({ ...periodForm, label: e.target.value })} /></label>
              <label className="lg-label">Kind<select className="lg-input" value={periodForm.kind} onChange={(e) => setPeriodForm({ ...periodForm, kind: e.target.value })}><option value="six_monthly">Six-monthly</option><option value="quarterly">Quarterly</option><option value="annual">Annual</option></select></label>
              <label className="lg-label">From<DateInput type="date" className="lg-input" value={periodForm.startsOn || ''} onChange={(e) => setPeriodForm({ ...periodForm, startsOn: e.target.value })} /></label>
              <label className="lg-label">To<DateInput type="date" className="lg-input" value={periodForm.endsOn || ''} onChange={(e) => setPeriodForm({ ...periodForm, endsOn: e.target.value })} /></label>
              <div className="lg-rx-form__wide lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={async () => { if (await act(() => ipr.savePeriod(id, periodForm))) setPeriodForm(null); }}>Save</button><button type="button" className="lg-btn lg-btn--ghost" onClick={() => setPeriodForm(null)}>Cancel</button></div>
            </div>
          )}
          {period && <ProgressReport planId={id} periodId={period} canEdit={canEdit} onChanged={load} />}
        </div>
      )}
    </div>
  );
}

function ProgressReport({ planId, periodId, canEdit, onChanged }: { planId: string; periodId: string; canEdit: boolean; onChanged: () => void }) {
  const [r, setR] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<Record<string, any>>({});
  const load = () => ipr.report(planId, periodId).then(setR).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, [planId, periodId]);
  const save = async (row: any) => {
    setErr(null);
    try {
      const e = edit[row.id];
      await ipr.saveProgress(periodId, row.id, e);
      for (const m of row.measures) if (e[`m:${m.id}`] != null && e[`m:${m.id}`] !== '') await ipr.saveActual(periodId, m.id, { actual: e[`m:${m.id}`] });
      setEdit((x) => { const y = { ...x }; delete y[row.id]; return y; }); await load(); onChanged();
    } catch (e) { setErr(errOf(e)); }
  };
  const close = async () => { setErr(null); try { await ipr.closePeriod(periodId); await load(); onChanged(); } catch (e) { setErr(errOf(e)); } };
  const csv = async () => { setErr(null); try { const x = await ipr.report(planId, periodId, 'csv'); downloadText(x.fileName, x.csv); } catch (e) { setErr(errOf(e)); } };
  if (!r) return <div className="lg-fs-md">{err || 'Loading…'}</div>;
  const s = r.summary;
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-md lg-mb-2">{r.period}{r.closed ? ', closed' : ''}. {s.completed} completed, {s.on_track} on track, {s.at_risk} at risk, {s.behind} behind, {s.not_started} not started, {s.deferred + s.discontinued} deferred or discontinued{s.not_reported ? `, ${s.not_reported} not reported` : ''}. Measures: {r.measuresMet} met, {r.measuresNotMet} not met, {r.measuresNotReported} without a result.</div>
      <div className="lg-flex lg-gap-2 lg-mb-3">
        <button type="button" className="lg-btn lg-btn--ghost" onClick={csv}>Download the progress report (CSV)</button>
        {canEdit && !r.closed && <button type="button" className="lg-btn lg-btn--ghost" onClick={close}>Close the period</button>}
      </div>
      <table className="lg-rx-table"><thead><tr><th>Action</th><th>Traced to</th><th>Status</th><th>Per cent</th><th>Comment</th><th>Measures</th><th></th></tr></thead>
        <tbody>{r.rows.map((row: any) => {
          const e = edit[row.id];
          return (
            <tr key={row.id}>
              <td><b>{row.code}</b> {row.title}{row.owner ? <div className="lg-fs-sm lg-text-muted">{row.owner}</div> : null}</td>
              <td className="lg-fs-sm">{[row.outcome, row.strategy, row.activity].filter(Boolean).join(' > ')}</td>
              <td>{e ? <select className="lg-input" aria-label={`Status of ${row.code}`} value={e.status} onChange={(ev) => setEdit({ ...edit, [row.id]: { ...e, status: ev.target.value } })}>{STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select> : row.statusLabel}</td>
              <td>{e ? <input className="lg-input" aria-label={`Per cent complete of ${row.code}`} inputMode="numeric" value={e.percentComplete ?? ''} onChange={(ev) => setEdit({ ...edit, [row.id]: { ...e, percentComplete: ev.target.value } })} /> : row.percentComplete != null ? `${row.percentComplete}%` : ''}</td>
              <td>{e ? <input className="lg-input" aria-label={`Comment on ${row.code}`} value={e.comment || ''} onChange={(ev) => setEdit({ ...edit, [row.id]: { ...e, comment: ev.target.value } })} /> : row.comment}</td>
              <td className="lg-fs-sm">{row.measures.map((m: any) => <div key={m.id}>{m.name}: {e ? <input className="lg-input" aria-label={`Result for ${m.name}`} inputMode="decimal" value={e[`m:${m.id}`] ?? m.actual ?? ''} onChange={(ev) => setEdit({ ...edit, [row.id]: { ...e, [`m:${m.id}`]: ev.target.value } })} /> : <>{m.actual ?? 'no result'}{m.target != null ? ` of ${m.target}` : ''}{m.met === true ? ', met' : m.met === false ? ', not met' : ''}</>}</div>)}</td>
              <td>{canEdit && !r.closed && (e
                ? <div className="lg-flex lg-gap-2"><button type="button" className="lg-btn--sm" onClick={() => save(row)}>Save</button><button type="button" className="lg-btn--sm" onClick={() => setEdit((x) => { const y = { ...x }; delete y[row.id]; return y; })}>Cancel</button></div>
                : <button type="button" className="lg-btn--sm" onClick={() => setEdit({ ...edit, [row.id]: { status: row.status || 'on_track', percentComplete: row.percentComplete, comment: row.comment || '' } })}>Report</button>)}</td>
            </tr>
          );
        })}</tbody></table>
    </div>
  );
}

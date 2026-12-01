import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { PURPLE, fmtDate, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useDialogForm, RequiredMark } from './Dialog';
import { Drawer } from './Drawer';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';

/* =============================================================================
 * THE CONTRIBUTIONS WORKS SCHEDULE — the staff screens.
 *
 * Three things on these screens are not cosmetic:
 *
 *   THE SCHEDULE IS SHOWN BY YEAR, ACROSS THE PLANS. A council does not ask
 *   "what is in the open space plan"; it asks "what are we building in 2027/28
 *   and can we afford it". Until this screen existed the only way to answer
 *   that was to open each plan and add the years up by hand, which is how a
 *   council ends up with two works programmed for one year and the money for
 *   one of them.
 *
 *   EVERY PLAN CARRIES ITS POSITION, AND THE SHORTFALL IS COMPUTED. A screen
 *   that showed a balance and a works list side by side left an officer to
 *   subtract one from the other in their head, and a plan four million short
 *   looked like a plan with two million in the bank. The shortfall is against
 *   money held PLUS money levied and not yet paid, because a plan waiting on
 *   consents is not a plan that cannot be delivered.
 *
 *   A WORK THAT HAS SLIPPED SHOWS BOTH YEARS. The original programme year and
 *   the current one, with the council's reason beside them, because "that park
 *   was in the 2019 schedule and it is still in the 2026 schedule" is the
 *   sentence a council is read out at a public meeting, and a screen that held
 *   only the latest intention could not answer it.
 * ===========================================================================*/

const WORK_STATUS: Array<[string, string]> = [
  ['planned', 'Planned'],
  ['programmed', 'Programmed'],
  ['commenced', 'Commenced'],
  ['in_progress', 'In progress'],
  ['completed', 'Completed'],
  ['deferred', 'Deferred'],
  ['abandoned', 'Not proceeding'],
];
const statusLabel = (s?: string | null) => (WORK_STATUS.find((x) => x[0] === s) || [, s || '—'])[1];
const statusTone = (s?: string | null) =>
  (s === 'completed' ? 'good' : s === 'commenced' || s === 'in_progress' ? 'progress'
    : s === 'deferred' ? 'warning' : s === 'abandoned' ? 'neutral' : 'waiting') as any;

const WIK_STATUS: Array<[string, string]> = [
  ['offered', 'Offered'],
  ['agreed', 'Agreed'],
  ['delivered', 'Delivered'],
  ['accepted', 'Accepted'],
  ['declined', 'Declined'],
  ['withdrawn', 'Withdrawn'],
];
const wikLabel = (s?: string | null) => (WIK_STATUS.find((x) => x[0] === s) || [, s || '—'])[1];

const today = () => new Date().toISOString().slice(0, 10);

// ===========================================================================
// THE WORKS SCHEDULE
// ===========================================================================
export function WorksSchedule({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [year, setYear] = useState('');
  const [planId, setPlanId] = useState('');
  const [openOnly, setOpenOnly] = useState(true);
  const [edit, setEdit] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    api.contribWorksSchedule({
      year: year || undefined, planId: planId || undefined, open: openOnly ? 'true' : undefined,
    }).then((r) => { setD(r); setErr(null); })
      .catch((e: any) => { setD(null); setErr(e?.message || String(e)); });
  }, [key, year, planId, openOnly]);

  if (err) return <div className="lg-err" role="alert">The works schedule could not be loaded. {err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;

  const cols: GridCol[] = [
    {
      key: 'currentYear', label: 'Year', width: 120,
      render: (r) => (r.currentYear
        ? <span>
          <b>{r.currentYear}</b>
          {r.revisedYear ? <span className="lg-text-warning" title={r.revisedReason || ''}> was {r.programmeYear}</span> : null}
        </span>
        : <StatusChip label="no year" tone="warning" />),
      value: (r) => r.currentYear || 'zzzz',
    },
    { key: 'planCode', label: 'Plan', width: 110 },
    { key: 'workRef', label: 'Work reference', width: 130, render: (r) => r.workRef || '—' },
    { key: 'description', label: 'Work' },
    { key: 'category', label: 'Category', width: 140, render: (r) => r.category || '—' },
    {
      key: 'contributionFunded', label: 'Contributions', align: 'right', width: 130,
      render: (r) => fmtMoney(r.contributionFunded), value: (r) => Number(r.contributionFunded),
    },
    {
      key: 'apportionmentPct', label: 'Share', align: 'right', width: 90,
      render: (r) => (r.apportionmentPct ? `${Number(r.apportionmentPct)}%` : <span className="lg-text-muted">—</span>),
      value: (r) => Number(r.apportionmentPct || 0),
    },
    {
      key: 'spentToDate', label: 'Spent', align: 'right', width: 120,
      render: (r) => (Number(r.spentToDate) > 0 || Number(r.deliveredInKind) > 0
        ? <span>{fmtMoney(r.spentToDate)}
          {Number(r.deliveredInKind) > 0 ? <span className="lg-text-muted" title="Delivered by a developer as works in kind"> +{fmtMoney(r.deliveredInKind)} in kind</span> : null}
        </span>
        : <span className="lg-text-muted">—</span>),
      value: (r) => Number(r.spentToDate),
    },
    {
      key: 'status', label: 'Status', width: 140,
      render: (r) => <StatusChip label={statusLabel(r.status)} tone={statusTone(r.status)} />,
      value: (r) => r.status,
    },
  ];
  const actions: GridAction[] = canEdit ? [{ label: 'Open', onClick: (r) => setEdit(r) }] : [];
  const years = [...new Set((d.byYear || []).map((y: any) => y.year))].filter((y) => y !== 'No year programmed');

  return (
    <div>
      {flashRegion}
      <Lead>
        What the council has committed itself to building, in the year its own adopted plan programmes it for, across
        every plan. The <b>share</b> is how much of each work the contributions carry: a road upgrade that also serves
        the existing town is not wholly a call on the plan, and the adopted plan says the split.
      </Lead>
      <div className="lg-works-schedule-panels__info-box">{d.note}</div>

      {/* ---- WHERE EACH PLAN STANDS ------------------------------------- */}
      <Block title="Where each plan stands">
        {(d.plans || []).map((p: any) => (
          <div key={p.id} className={`lg-works-schedule-panels__panel ${(Number(p.shortfall) > 0) ? 'lg-works-schedule-panels__div-i1--v1a' : ''}`}>
            <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap">
              <b className="lg-fs-md">{p.code}</b>
              <span className="lg-fs-md">{p.name}</span>
              {Number(p.shortfall) > 0 && <StatusChip label={`short ${fmtMoney(p.shortfall)}`} tone="bad" />}
              {p.heldNote && <StatusChip label="money held" tone="warning" />}
            </div>
            <div className="lg-flex lg-gap-6 lg-wrap lg-mt-2">
              <Stat label="Held" v={fmtMoney(p.held)} />
              <Stat label="Levied, not yet paid" v={fmtMoney(p.outstanding)} />
              <Stat label="Committed to works" v={fmtMoney(p.committed)} />
              <Stat label="Can fund" v={fmtMoney(p.fundable)} />
              {Number(p.deliveredInKind) > 0 && <Stat label="Delivered in kind" v={fmtMoney(p.deliveredInKind)} />}
              <Stat label="Works open" v={`${p.worksOpen ?? 0} of ${(p.worksOpen ?? 0) + (p.worksCompleted ?? 0)}`} />
            </div>
            {p.shortfallNote && <div className="lg-works-schedule-panels__warn-box">{p.shortfallNote}</div>}
            {p.heldNote && <div className="lg-works-schedule-panels__warn-box">{p.heldNote}</div>}
          </div>
        ))}
      </Block>

      {/* ---- THE PROGRAMME BY YEAR -------------------------------------- */}
      <Block title="The programme, by year">
        {(d.byYear || []).length === 0 && <div className="lg-text-muted lg-fs-md">Nothing in the schedule.</div>}
        {(d.byYear || []).map((y: any) => (
          <div key={y.year} className="lg-flex lg-gap-3 lg-items-center lg-fs-md lg-works-schedule-panels__works-schedule-box">
            <span className={`lg-works-schedule-panels__works-schedule-text ${(y.year === 'No year programmed') ? 'lg-works-schedule-panels__span-i2--v1a' : 'lg-works-schedule-panels__span-i2--v1b'}`}>{y.year}</span>
            <span className="lg-text-muted lg-works-schedule-panels__works-schedule-text-2">{y.works} work{y.works === 1 ? '' : 's'}</span>
            <span className="lg-text-right lg-works-schedule-panels__works-schedule-text-3">{fmtMoney(y.contributionFunded)}</span>
            <span className="lg-text-muted lg-fs-md">from contributions, of {fmtMoney(y.estimatedCost)} estimated</span>
          </div>
        ))}
        {Number(d.withoutYear) > 0 && (
          <div className="lg-works-schedule-panels__warn-box">
            <b>{d.withoutYear} work{Number(d.withoutYear) === 1 ? ' has' : 's have'} no programme year</b>, so they are
            in no year of the schedule and are in no year total. A works schedule is a programme: a work with no year
            is a work nobody has committed to a time for.
          </div>
        )}
        {Number(d.slipped) > 0 && (
          <div className="lg-works-schedule-panels__info-box">
            <b>{d.slipped} work{Number(d.slipped) === 1 ? ' has' : 's have'} been re-programmed</b> from the year the
            plan originally gave them. Both years are shown on the row with the council's reason, because that pair is
            what a council is asked about at a public meeting.
          </div>
        )}
      </Block>

      <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-works-schedule-panels__works-schedule-box-2">
        <select aria-label="Filter by year" className="lg-input lg-mb-0 lg-works-schedule-panels__works-schedule-select"
          value={year} onChange={(e) => setYear(e.target.value)}>
          <option value="">Every year</option>
          {years.map((y: any) => <option key={y} value={y}>{y}</option>)}
        </select>
        <select aria-label="Filter by plan" className="lg-input lg-mb-0 lg-works-schedule-panels__works-schedule-select-2"
          value={planId} onChange={(e) => setPlanId(e.target.value)}>
          <option value="">Every plan</option>
          {(d.plans || []).map((p: any) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
        </select>
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />
          Only works still to be done
        </label>
      </div>

      <DataGrid gridId="contrib:schedule" columns={cols} rows={d.works} error={err} actions={actions}
        empty={emptyState('Nothing in the works schedule.',
          'A works schedule is what the council adopted after exhibiting the plan. Key it from the plan: each work with the year the plan programmes it for, the share the contributions carry, and the nexus. Without a schedule the plan holds money with nothing recorded against it, which is the question a council is least able to answer.')} />

      {edit && <WorkEditor w={edit} onClose={() => setEdit(null)}
        onSaved={(m) => { setEdit(null); setKey((k) => k + 1); setFlash(m); }} />}
    </div>
  );
}

function WorkEditor({ w, onClose, onSaved }: { w: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({
    id: w.id, workRef: w.workRef || '', description: w.description || '', category: w.category || '',
    estimatedCost: w.estimatedCost ?? '', contributionFunded: w.contributionFunded ?? '',
    otherFunding: w.otherFunding ?? '', actualCost: w.actualCost ?? '',
    programmeYear: w.programmeYear || '', apportionmentPct: w.apportionmentPct ?? '',
    nexus: w.nexus || '', status: w.status || 'planned', priority: w.priority ?? '',
    commencedOn: (w.commencedOn || '').slice(0, 10), completedOn: (w.completedOn || '').slice(0, 10),
  });
  const [reprogram, setReprogram] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try {
      const dto = reprogram ? f : { ...f, revisedYear: undefined, revisedReason: undefined };
      const r: any = await api.contribSaveWork(w.planId, dto);
      onSaved(r.note || 'Saved.');
    } catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title={w.workRef ? `${w.workRef} · ${w.description}` : w.description} width={700} onClose={onClose}
      subtitle={<span className="lg-ml-3 lg-fs-md">{w.planCode} · {statusLabel(w.status)}</span>}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}

      {w.revisedYear && (
        <div className="lg-works-schedule-panels__warn-box">
          <b>Re-programmed from {w.programmeYear} to {w.revisedYear}</b>
          {w.revisedByName ? ` by ${w.revisedByName}` : ''}: {w.revisedReason}
        </div>
      )}

      <label className="lg-block lg-works-schedule-panels__lbl" htmlFor={form.id('description')}>The work<RequiredMark /></label>
      <input {...form.require('description', 'The work', f.description)} className="lg-input" value={f.description}
        onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} />
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-works-schedule-panels__works-schedule-text"><label className="lg-block lg-works-schedule-panels__lbl">Reference</label>
          <input className="lg-input" value={f.workRef} placeholder="as the plan numbers it"
            onChange={(e) => setF((s: any) => ({ ...s, workRef: e.target.value }))} /></div>
        <div className="lg-works-schedule-panels__work-editor-box"><label className="lg-block lg-works-schedule-panels__lbl">Category</label>
          <input className="lg-input" value={f.category} placeholder="Roads, Open space, Drainage"
            onChange={(e) => setF((s: any) => ({ ...s, category: e.target.value }))} /></div>
        <div className="lg-works-schedule-panels__works-schedule-select"><label className="lg-block lg-works-schedule-panels__lbl">Programme year</label>
          <input className="lg-input" value={f.programmeYear} placeholder="2027/28"
            onChange={(e) => setF((s: any) => ({ ...s, programmeYear: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        The year is written as a financial year and is checked, because a schedule whose years are typed as "next
        year", "27/28" and "FY28" cannot be sorted, totalled by year, or compared with the schedule the council
        adopted three years ago.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-works-schedule-panels__works-schedule-select"><label className="lg-block lg-works-schedule-panels__lbl">Estimated cost</label>
          <input type="number" min={0} step="0.01" className="lg-input" value={f.estimatedCost}
            onChange={(e) => setF((s: any) => ({ ...s, estimatedCost: e.target.value }))} /></div>
        <div className="lg-works-schedule-panels__work-editor-box-2"><label className="lg-block lg-works-schedule-panels__lbl">Contributions carry</label>
          <input type="number" min={0} step="0.01" className="lg-input" value={f.contributionFunded}
            onChange={(e) => setF((s: any) => ({ ...s, contributionFunded: e.target.value }))} /></div>
        <div className="lg-works-schedule-panels__works-schedule-select"><label className="lg-block lg-works-schedule-panels__lbl">Other funding</label>
          <input type="number" min={0} step="0.01" className="lg-input" value={f.otherFunding}
            onChange={(e) => setF((s: any) => ({ ...s, otherFunding: e.target.value }))} /></div>
        <div className="lg-works-schedule-panels__works-schedule-text-3"><label className="lg-block lg-works-schedule-panels__lbl">Share (%)</label>
          <input type="number" min={1} max={100} className="lg-input" value={f.apportionmentPct}
            onChange={(e) => setF((s: any) => ({ ...s, apportionmentPct: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        <b>Contributions carry</b> is the figure the plan is committed to and is what the shortfall is worked out
        against. The share is the plan's own apportionment, and both are the adopted plan's rather than this
        product's.
      </div>

      <label className="lg-block lg-works-schedule-panels__lbl">The nexus</label>
      <textarea className="lg-input lg-works-schedule-panels__work-editor-textarea" value={f.nexus}
        placeholder="Why this work relates to the development the plan covers, in the plan's own words"
        onChange={(e) => setF((s: any) => ({ ...s, nexus: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-works-schedule-panels__work-editor-box-3">
        The sentence a developer, an objector and a court all ask for. It ships empty on every work that already
        existed, because inventing it would be inventing the basis of somebody's plan.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-works-schedule-panels__work-editor-box"><label className="lg-block lg-works-schedule-panels__lbl">Status</label>
          <select className="lg-input" value={f.status} onChange={(e) => setF((s: any) => ({ ...s, status: e.target.value }))}>
            {WORK_STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-works-schedule-panels__works-schedule-select"><label className="lg-block lg-works-schedule-panels__lbl">Commenced</label>
          <DateInput type="date" className="lg-input" value={f.commencedOn}
            onChange={(e) => setF((s: any) => ({ ...s, commencedOn: e.target.value }))} /></div>
        <div className="lg-works-schedule-panels__works-schedule-select"><label className="lg-block lg-works-schedule-panels__lbl">Completed</label>
          <DateInput type="date" className="lg-input" value={f.completedOn}
            onChange={(e) => setF((s: any) => ({ ...s, completedOn: e.target.value }))} /></div>
        <div className="lg-works-schedule-panels__works-schedule-text-3"><label className="lg-block lg-works-schedule-panels__lbl">Priority</label>
          <input type="number" min={1} className="lg-input" value={f.priority}
            onChange={(e) => setF((s: any) => ({ ...s, priority: e.target.value }))} /></div>
      </div>

      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-4">
        <input type="checkbox" checked={reprogram} onChange={(e) => setReprogram(e.target.checked)} />
        Re-programme this work to a different year
      </label>
      {reprogram && (
        <>
          <div className="lg-works-schedule-panels__warn-box">
            The year the plan originally programmed it for is <b>kept</b>. A work moving from one year to the next is
            the thing a council is asked about most often about its contributions plan, and overwriting the year
            loses it, so this records the new year, the reason, and your name.
          </div>
          <div className="lg-flex lg-gap-3 lg-wrap">
            <div className="lg-works-schedule-panels__works-schedule-select"><label className="lg-block lg-works-schedule-panels__lbl" htmlFor={form.id('revisedYear')}>New year<RequiredMark /></label>
              <input {...form.require('revisedYear', 'New year', f.revisedYear)} className="lg-input" value={f.revisedYear || ''}
                placeholder="2029/30"
                onChange={(e) => setF((s: any) => ({ ...s, revisedYear: e.target.value }))} /></div>
          </div>
          <label className="lg-block lg-works-schedule-panels__lbl" htmlFor={form.id('revisedReason')}>Why<RequiredMark /></label>
          <textarea {...form.require('revisedReason', 'Why', f.revisedReason)} className="lg-input lg-works-schedule-panels__work-editor-textarea-2"
            value={f.revisedReason || ''}
            placeholder="In the council's own words. It is read out when somebody asks why the park is still not built."
            onChange={(e) => setF((s: any) => ({ ...s, revisedReason: e.target.value }))} />
        </>
      )}
    </Drawer>
  );
}

// ===========================================================================
// WORKS IN KIND
// ===========================================================================
export function WorksInKind({ canEdit, canDecide }: { canEdit: boolean; canDecide: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [plans, setPlans] = useState<any[]>([]);
  const [status, setStatus] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [open, setOpen] = useState<any>(null);
  const [offering, setOffering] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    api.contribWorksInKind(status ? { status } : {}).then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
    api.contribPlans().then(setPlans).catch(() => setPlans([]));
  }, [status, key]);
  const done = (m: string) => { setOpen(null); setOffering(false); setFlash(m); setKey((k) => k + 1); };

  const cols: GridCol[] = [
    { key: 'wikNumber', label: 'Reference', width: 110, render: (r) => <b className="lg-text-brand">{r.wikNumber}</b> },
    { key: 'planCode', label: 'Plan', width: 110 },
    { key: 'description', label: 'What the developer builds' },
    { key: 'workDescription', label: 'The work it delivers', width: 220, render: (r) => r.workDescription || <span className="lg-text-warning">none named</span>, value: (r) => r.workDescription || '' },
    {
      key: 'offeredValue', label: 'Offered', align: 'right', width: 120,
      render: (r) => fmtMoney(r.offeredValue), value: (r) => Number(r.offeredValue),
    },
    {
      key: 'agreedValue', label: 'Agreed', align: 'right', width: 120,
      render: (r) => (r.agreedValue !== null && r.agreedValue !== undefined ? fmtMoney(r.agreedValue) : <span className="lg-text-muted">—</span>),
      value: (r) => Number(r.agreedValue || 0),
    },
    {
      key: 'acceptedValue', label: 'Certified', align: 'right', width: 120,
      render: (r) => (r.acceptedValue !== null && r.acceptedValue !== undefined ? fmtMoney(r.acceptedValue) : <span className="lg-text-muted">—</span>),
      value: (r) => Number(r.acceptedValue || 0),
    },
    {
      key: 'status', label: 'Status', width: 130,
      render: (r) => <StatusChip label={wikLabel(r.status)}
        tone={r.status === 'accepted' ? 'good' : r.status === 'agreed' ? 'progress'
          : r.status === 'offered' ? 'waiting' : r.status === 'declined' ? 'bad' : 'neutral'} />,
      value: (r) => r.status,
    },
  ];
  const actions: GridAction[] = [{ label: 'Open', onClick: (r) => setOpen(r) }];

  return (
    <div>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        A developer builds the work the plan was going to build, and the council credits it against the contribution.
        <b> This is not a waiver.</b> A waiver says the council decided not to collect; this says the council got what
        it was collecting for, so the plan&rsquo;s works are one closer to done and the council&rsquo;s income is lower
        by the value it certified. Recorded as a waiver, which was the only way before this build, the council&rsquo;s
        own figures said it had given the money away.
      </Lead>
      <div className="lg-works-schedule-panels__info-box">
        <b>The value is agreed twice, and certified a third time.</b> What the developer says the work is worth, what
        the council agrees, and what the council certifies on delivery are routinely three different numbers, and it
        is the third that credits the levy.
      </div>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by status" className="lg-input lg-mb-0 lg-works-schedule-panels__work-editor-box"
          value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Every one</option>
          {WIK_STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </div>
      <DataGrid gridId="contrib:wik" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canEdit ? 'Record an offer' : undefined} onCreate={canEdit ? () => setOffering(true) : undefined}
        empty={emptyState('No works in kind.',
          'A developer who offers to build a work instead of paying for it is doing what the plan wanted. Record the offer here rather than waiving the contribution: a waiver says the council gave the money away, and this says it got the work.')} />
      {offering && <OfferWik plans={plans} onClose={() => setOffering(false)} onSaved={done} />}
      {open && <WikDrawer k={open} canDecide={canDecide} onClose={() => setOpen(null)} onSaved={done} />}
    </div>
  );
}

function OfferWik({ plans, onClose, onSaved }: { plans: any[]; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({});
  const [works, setWorks] = useState<any[]>([]);
  const [levies, setLevies] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  useEffect(() => {
    if (!f.planId) { setWorks([]); setLevies([]); return; }
    api.contribWorks(f.planId).then(setWorks).catch(() => setWorks([]));
    api.contribLevies({ planId: f.planId, status: 'outstanding' }).then((r: any) => setLevies(Array.isArray(r) ? r : (r?.rows || []))).catch(() => setLevies([]));
  }, [f.planId]);
  async function save() {
    setErr(null);
    try { const r: any = await api.contribWikOffer(f.planId, f); onSaved(`${r.wikNumber}: ${r.note}`); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Record a works-in-kind offer" width={660} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-works-schedule-panels__info-box">
        Recording the offer agrees nothing. Accepting works instead of money is a decision about whether the work the
        developer proposes is the work the plan wanted, built to the standard the plan assumed, and worth what they
        say it is: all three are the council&rsquo;s to judge, and agreeing is a separate permission.
      </div>
      <label className="lg-block lg-works-schedule-panels__lbl" htmlFor={form.id('planId')}>Which plan<RequiredMark /></label>
      <select {...form.require('planId', 'Which plan', f.planId)} className="lg-input" value={f.planId || ''}
        onChange={(e) => setF((s: any) => ({ ...s, planId: e.target.value, workId: '', levyId: '' }))}>
        <option value="">Choose a plan</option>
        {plans.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
      </select>
      <label className="lg-block lg-works-schedule-panels__lbl" htmlFor={form.id('description')}>What the developer is offering to build<RequiredMark /></label>
      <textarea {...form.require('description', 'What the developer is offering to build', f.description)}
        className="lg-input lg-works-schedule-panels__work-editor-textarea" value={f.description || ''}
        onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} />
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-works-schedule-panels__work-editor-box-2"><label className="lg-block lg-works-schedule-panels__lbl" htmlFor={form.id('offeredValue')}>What they say it is worth<RequiredMark /></label>
          <input {...form.require('offeredValue', 'What they say it is worth', f.offeredValue)} type="number" min={1} step="0.01"
            className="lg-input" value={f.offeredValue || ''}
            onChange={(e) => setF((s: any) => ({ ...s, offeredValue: e.target.value }))} /></div>
        <div className="lg-works-schedule-panels__offer-wik-box"><label className="lg-block lg-works-schedule-panels__lbl">Who offered it</label>
          <input className="lg-input" value={f.offeredByName || ''}
            onChange={(e) => setF((s: any) => ({ ...s, offeredByName: e.target.value }))} /></div>
      </div>
      <label className="lg-block lg-works-schedule-panels__lbl">The work in the schedule it would deliver</label>
      <select className="lg-input" value={f.workId || ''} disabled={!f.planId}
        onChange={(e) => setF((s: any) => ({ ...s, workId: e.target.value }))}>
        <option value="">Not decided yet</option>
        {works.filter((w) => w.status !== 'completed' && w.status !== 'abandoned')
          .map((w) => <option key={w.id} value={w.id}>{w.workRef ? `${w.workRef} · ` : ''}{w.description}</option>)}
      </select>
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-works-schedule-panels__work-editor-box-3">
        Required before the council can agree it. A work in kind that delivers nothing on the schedule is a gift, and
        crediting a levy against one reduces the council&rsquo;s income for nothing.
      </div>
      <label className="lg-block lg-works-schedule-panels__lbl">The contribution it would be credited against</label>
      <select className="lg-input" value={f.levyId || ''} disabled={!f.planId}
        onChange={(e) => setF((s: any) => ({ ...s, levyId: e.target.value }))}>
        <option value="">None yet</option>
        {levies.map((l: any) => <option key={l.id} value={l.id}>{fmtMoney(l.amount)} · levied {fmtDate(l.leviedDate)}{l.applicationNumber ? ` · ${l.applicationNumber}` : ''}</option>)}
      </select>
      <div className="lg-fs-md lg-text-muted lg-works-schedule-panels__work-editor-box-3">
        Only unpaid contributions of this plan are offered. A contribution already paid cannot be credited with a
        work: that would be a refund and a fresh levy, and both belong on the ledger.
      </div>
      <label className="lg-block lg-works-schedule-panels__lbl">Note</label>
      <textarea className="lg-input lg-works-schedule-panels__offer-wik-textarea" value={f.notes || ''}
        onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
    </Drawer>
  );
}

function WikDrawer({ k, canDecide, onClose, onSaved }: {
  k: any; canDecide: boolean; onClose: () => void; onSaved: (m: string) => void;
}) {
  const [works, setWorks] = useState<any[]>([]);
  const [act, setAct] = useState<string | null>(null);
  const [f, setF] = useState<any>({ workId: k.workId || '', deliveredOn: today() });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.contribWorks(k.planId).then(setWorks).catch(() => setWorks([])); }, [k.planId]);
  async function run(fn: () => Promise<any>) {
    setBusy(true); setErr(null);
    try { const r: any = await fn(); onSaved(r.note || 'Saved.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  }
  return (
    <Drawer title={`${k.wikNumber} · ${k.planCode}`} width={700} onClose={onClose}
      subtitle={<span className="lg-ml-3 lg-fs-md">{wikLabel(k.status)}</span>}
      headerActions={<>
        {canDecide && k.status === 'offered' && <button className="lg-works-schedule-panels__hdr-btn" onClick={() => setAct('agree')}>Agree it</button>}
        {canDecide && k.status === 'offered' && <button className="lg-works-schedule-panels__hdr-btn" onClick={() => setAct('decline')}>Decline it</button>}
        {canDecide && ['agreed', 'delivered'].includes(k.status) && <button className="lg-works-schedule-panels__hdr-btn" onClick={() => setAct('accept')}>Certify the delivery</button>}
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Field label="What the developer builds">{k.description}</Field>
      <Field label="The work it delivers">{k.workDescription || <span className="lg-text-warning">none named yet</span>}</Field>
      <Field label="Offered">{fmtMoney(k.offeredValue)}{k.offeredByName ? <span className="lg-text-muted"> · by {k.offeredByName}</span> : null}</Field>
      {k.agreedValue !== null && k.agreedValue !== undefined && (
        <Field label="Agreed">{fmtMoney(k.agreedValue)}{k.agreedByName ? <span className="lg-text-muted"> · by {k.agreedByName} on {fmtDate(k.agreedAt)}</span> : null}</Field>
      )}
      {k.acceptedValue !== null && k.acceptedValue !== undefined && (
        <Field label="Certified on delivery">{fmtMoney(k.acceptedValue)}
          <span className="lg-text-muted"> · delivered {fmtDate(k.deliveredOn)}, accepted by {k.acceptedByName}</span>
        </Field>
      )}
      {k.levyAmount && (
        <Field label="Credited against">{fmtMoney(k.levyAmount)} levied · {k.levyStatus}</Field>
      )}
      {k.declinedReason && <Field label="Declined because">{k.declinedReason}</Field>}
      {k.notes && <Field label="Note">{k.notes}</Field>}

      {k.status === 'accepted' && (
        <div className="lg-works-schedule-panels__info-box">
          The work is recorded as complete and cost the council nothing. The contribution was <b>satisfied in
          works</b> rather than waived, which is why the plan&rsquo;s income is lower by the certified value and its
          committed works are one fewer.
        </div>
      )}

      {act === 'agree' && (
        <div className="lg-mt-4 lg-works-schedule-panels__panel">
          <label className="lg-block lg-works-schedule-panels__lbl">The work in the schedule this delivers</label>
          <select className="lg-input" value={f.workId}
            onChange={(e) => setF((s: any) => ({ ...s, workId: e.target.value }))}>
            <option value="">Choose a work</option>
            {works.filter((w) => w.status !== 'completed' && w.status !== 'abandoned')
              .map((w) => <option key={w.id} value={w.id}>{w.workRef ? `${w.workRef} · ` : ''}{w.description}</option>)}
          </select>
          <label className="lg-block lg-works-schedule-panels__lbl">The value the council agrees</label>
          <input type="number" min={1} step="0.01" className="lg-input lg-works-schedule-panels__work-editor-box" value={f.agreedValue || ''}
            onChange={(e) => setF((s: any) => ({ ...s, agreedValue: e.target.value }))} />
          <div className="lg-fs-md lg-text-muted lg-mb-2 lg-works-schedule-panels__work-editor-box-3">
            Almost never the value offered. It is the figure the levy is credited by when the work is delivered and
            certified, which is a later act: a work agreed and never built would otherwise have reduced the
            council&rsquo;s income for nothing.
          </div>
          <button className="lg-btn" disabled={busy}
            onClick={() => ((f.workId && f.agreedValue)
              ? run(() => api.contribWikAgree(k.id, { workId: f.workId, agreedValue: f.agreedValue, notes: f.notes }))
              : setErr('Choose the work this delivers and the value the council agrees. A work in kind that delivers nothing on the schedule is a gift.'))}>
            {busy ? 'Saving…' : 'Agree it'}
          </button>
        </div>
      )}
      {act === 'decline' && (
        <div className="lg-mt-4 lg-works-schedule-panels__panel">
          <label className="lg-block lg-works-schedule-panels__lbl">Why the council is saying no</label>
          <textarea className="lg-input lg-works-schedule-panels__work-editor-textarea" value={f.reason || ''}
            placeholder="The developer offered to build something and is being told no. The reason is what they act on."
            onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
          <button className="lg-btn" disabled={busy}
            onClick={() => (f.reason
              ? run(() => api.contribWikDecline(k.id, { reason: f.reason }))
              : setErr('Write the reason. The developer offered to build something and is being told no.'))}>
            {busy ? 'Saving…' : 'Decline it'}
          </button>
        </div>
      )}
      {act === 'accept' && (
        <div className="lg-mt-4 lg-works-schedule-panels__panel">
          <div className="lg-fs-md lg-text-muted lg-mb-2">
            This is the act that <b>credits the contribution</b>. The value certified is often not the agreed figure,
            because a work can be finished under the estimate or built to a different standard.
          </div>
          <div className="lg-flex lg-gap-3 lg-wrap">
            <div className="lg-works-schedule-panels__work-editor-box-2"><label className="lg-block lg-works-schedule-panels__lbl">Value certified</label>
              <input type="number" min={1} step="0.01" className="lg-input" value={f.acceptedValue || ''}
                onChange={(e) => setF((s: any) => ({ ...s, acceptedValue: e.target.value }))} /></div>
            <div className="lg-works-schedule-panels__wik-drawer-box"><label className="lg-block lg-works-schedule-panels__lbl">Delivered on</label>
              <DateInput type="date" className="lg-input" value={f.deliveredOn}
                onChange={(e) => setF((s: any) => ({ ...s, deliveredOn: e.target.value }))} /></div>
          </div>
          <button className="lg-btn" disabled={busy}
            onClick={() => ((f.acceptedValue && f.deliveredOn)
              ? run(() => api.contribWikAccept(k.id, { acceptedValue: f.acceptedValue, deliveredOn: f.deliveredOn, notes: f.notes }))
              : setErr('Give the value the council certifies and the date the work was delivered.'))}>
            {busy ? 'Saving…' : 'Certify the delivery'}
          </button>
        </div>
      )}
    </Drawer>
  );
}

// ===========================================================================
// CONTRIBUTIONS SETTINGS
// ===========================================================================
export function ContributionsSettings({ canConfig }: { canConfig: boolean }) {
  const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const form = useDialogForm();
  useEffect(() => { api.contribSettings().then(setF).catch((e: any) => setErr(e?.message || String(e))); }, []);
  if (err && !f) return <div className="lg-err" role="alert">The contributions settings could not be loaded. {err}</div>;
  if (!f) return <div className="lg-text-muted">Loading…</div>;
  async function save() {
    setErr(null);
    try { const r: any = await api.contribSaveSettings(f); setF((s: any) => ({ ...s, ...r })); setFlash(r.note || 'Saved.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  const set = (k: string) => (e: any) => setF((s: any) => ({ ...s, [k]: e.target.value }));
  return (
    <div className="lg-works-schedule-panels__contributions-settings-box">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        Three figures and two pieces of wording, all of them your council&rsquo;s. There is no statutory
        works-schedule format, no prescribed programme horizon and no prescribed apportionment method: a plan is made
        by the council after exhibition, and what is in the schedule is what that plan says.
      </Lead>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-works-schedule-panels__contributions-settings-box-2"><label className="lg-block lg-works-schedule-panels__lbl">Ask about money held longer than (years)</label>
          <input type="number" min={1} className="lg-input" disabled={!canConfig}
            value={f.fundsHeldWarnYears ?? ''} onChange={set('fundsHeldWarnYears')} /></div>
        <div className="lg-works-schedule-panels__contributions-settings-box-2"><label className="lg-block lg-works-schedule-panels__lbl">Programme horizon (years)</label>
          <input type="number" min={1} className="lg-input" disabled={!canConfig}
            value={f.programmeHorizonYears ?? ''} onChange={set('programmeHorizonYears')} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-2">
        There is no statutory period for either. What there is, is a question a council cannot answer well after five
        or six years &mdash; money collected for a purpose and not spent on it &mdash; and a figure it can set for
        itself so the worklist starts asking.
      </div>
      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-4">
        <input type="checkbox" disabled={!canConfig} checked={f.warnOnShortfall !== false}
          onChange={(e) => setF((s: any) => ({ ...s, warnOnShortfall: e.target.checked }))} />
        Report a plan whose schedule commits more than it can fund
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        On by default. A plan that cannot be delivered as written is not an error in this product: it is a decision
        the council has to take, either to re-programme the works, to fund the difference from somewhere else, or to
        amend the plan. What it should not be is a surprise when a developer asks.
      </div>
      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-3">
        <input type="checkbox" disabled={!canConfig} checked={f.portalContributions !== false}
          onChange={(e) => setF((s: any) => ({ ...s, portalContributions: e.target.checked }))} />
        Let a developer see the plan&rsquo;s works schedule against their own consent
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        On by default. It is the money they paid, and the works schedule is in a plan the council adopted after public
        exhibition. A council that showed only the amount would be asking for money and declining to say what for.
      </div>

      <div className="lg-mt-4 lg-works-schedule-panels__info-box">
        <b>The wording is not ours to write.</b> What a council says about money it holds on trust, in its annual
        report and to a developer, is the council&rsquo;s own statement. Both ship blank.
      </div>
      <label className="lg-block lg-works-schedule-panels__lbl">Wording on the contributions statement</label>
      <textarea className="lg-input lg-works-schedule-panels__work-editor-textarea" disabled={!canConfig} value={f.statementWording || ''}
        onChange={set('statementWording')} />
      <label className="lg-block lg-works-schedule-panels__lbl">Wording shown to a developer in the app</label>
      <textarea className="lg-input lg-works-schedule-panels__work-editor-textarea" disabled={!canConfig} value={f.portalWording || ''}
        onChange={set('portalWording')} />
      {canConfig && <div className="lg-mt-4">{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save settings</button></div>}
    </div>
  );
}

// ===========================================================================
function Stat({ label, v, color }: { label: string; v: any; color?: string }) {
  return <div><div className="lg-fs-xl lg-fw-800 lg-works-schedule-panels__div-i3" style={cssVars({ '--lg-works-schedule-panels-i3-color': cssPx(color || PURPLE) })}>{v}</div><div className="lg-fs-sm lg-text-muted">{label}</div></div>;
}
function Field({ label, children }: { label: string; children: any }) {
  return (
    <div className="lg-flex lg-gap-3 lg-fs-md lg-works-schedule-panels__field-box">
      <span className="lg-text-muted lg-shrink-0 lg-works-schedule-panels__field-text">{label}</span>
      <span className="lg-flex-1 lg-works-schedule-panels__span-i4">{children}</span>
    </div>
  );
}
function Block({ title, children }: { title: string; children: any }) {
  return <div className="lg-mt-4">
    <div className="lg-fw-700 lg-text-brand lg-works-schedule-panels__block-box">{title}</div>
    {children}
  </div>;
}

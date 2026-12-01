import { useEffect, useState } from 'react';
import { api } from './api';
import { BRAND, fmtDate, fmtMoney, StatusChip, type StatusTone, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, emptyState } from './DataGrid';
import { LettersModal, NewStarterPanel } from './HrLetters';
import { DateInput } from './DateInput';
import './styles/screens/batch1.css';

export const RECRUITMENT_TABS = [
  { key: 'requisitions', label: 'Recruitment' },
  { key: 'onboarding', label: 'Onboarding' },
];

// Was `'$' + Number(n).toLocaleString()` with no fraction digits, on the three
// salary and pay screens: $95,000.50 printed as $95,000.5 and $1,234.567
// printed in full. See fmtMoney in ui.ts.
const money = fmtMoney;

const STAGES: { key: string; label: string }[] = [
  { key: 'applied', label: 'Applied' },
  { key: 'screening', label: 'Screening' },
  { key: 'interview', label: 'Interview' },
  { key: 'offer', label: 'Offer' },
  { key: 'hired', label: 'Hired' },
  { key: 'rejected', label: 'Rejected' },
];
/* A CANDIDATE'S STAGE, which is a pipeline and not a verdict. This is the one
 * place on the screen where naming the tone is the honest thing: the six stages
 * had six different colours here (teal, amber, blue, PURPLE, green, red — the
 * only purple chip anywhere in the product), and a reader cannot be expected to
 * learn a colour per stage. Applied is a wait, the three middle stages are work
 * in progress, and only the last two are an outcome. */
const STAGE_TONE: Record<string, StatusTone> = {
  applied: 'waiting', screening: 'progress', interview: 'progress', offer: 'progress',
  hired: 'good', rejected: 'bad',
};
const stageChip = (s: string) => (
  <StatusChip label={STAGES.find((x) => x.key === s)?.label || s} tone={STAGE_TONE[s] || 'neutral'} />
);
/* A REQUISITION'S status: `filled` is the one word statusTone cannot be asked
 * about, because a filled position is this module's "done" and nothing else's. */
const reqStatus = (s: string) => <StatusChip status={s} label={s} tone={s === 'filled' ? 'good' : undefined} />;

/* A RATING THAT WAS ONLY EVER A COLOUR, AT 2.2:1.
 *
 * Five stars, the scored ones gold (#e0a400, 2.22:1 on white) and the rest a
 * pale grey (#d7dbe0, 1.39:1). The score was carried by the boundary between
 * two colours that a sighted reader can barely separate and a screen reader
 * cannot see at all, with the number itself hidden in a `title` — which never
 * reaches a touch device, a keyboard user, or anybody not hovering.
 *
 * WCAG 1.4.11 asks 3:1 of a graphic that carries information, so both colours
 * are darkened to clear it, and the number is now ALSO written out beside the
 * stars rather than being the tooltip's secret. The stars become decoration
 * sitting next to the fact, which is what they always should have been, and the
 * whole thing is announced once as "4 out of 5" instead of as ten identical
 * star characters. */
function Stars({ rating }: { rating: any }) {
  const r = Number(rating) || 0;
  return (
    <span className="lg-inline-flex lg-items-baseline lg-gap-1">
      <span aria-hidden className="lg-fs-md lg-recruitment-workspace__text-amber-700-5-tracked">
        {'★'.repeat(r)}<span className="lg-recruitment-workspace__text-bd">{'★'.repeat(Math.max(0, 5 - r))}</span>
      </span>
      <span className="lg-fs-sm lg-text-muted">{r} out of 5</span>
    </span>
  );
}

export function RecruitmentWorkspace({ tab = 'requisitions', canEdit = true }: { tab?: string; canEdit?: boolean }) {
  const [t, setT] = useState(tab);
  useEffect(() => setT(tab), [tab]);
  const label = RECRUITMENT_TABS.find((x) => x.key === t)?.label || 'Recruitment';
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Recruitment', label)} />
      {t === 'requisitions' && <Requisitions canEdit={canEdit} />}
      {t === 'onboarding' && <Onboarding canEdit={canEdit} />}
    </div>
  );
}

// ============================================================ REQUISITIONS
function Requisitions({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [detail, setDetail] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  /* Swallowed before, so a refused or failed load printed "No job requisitions
     yet" over a council that is in the middle of hiring. DataGrid's `error`
     puts the server's own message where the rows would have been. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.recruitRequisitions().then((r) => { setRows(r); setLoadErr(null); }).catch((e: any) => { setRows([]); setLoadErr(String(e?.message || e)); });
  useEffect(() => { load(); }, []);

  const openRoles = rows.filter((r) => r.status === 'open').length;
  const totalApps = rows.reduce((s, r) => s + (Number(r.applicationCount) || 0), 0);
  const newApps = rows.reduce((s, r) => s + (Number(r.newCount) || 0), 0);

  const cols = [
    { key: 'reference', label: 'Reference', width: 90 },
    { key: 'title', label: 'Role' },
    { key: 'grade', label: 'Grade', render: (r: any) => r.grade || '—' },
    { key: 'employmentType', label: 'Type', render: (r: any) => <span className="lg-capitalize">{(r.employmentType || '').replace('_', ' ') || '—'}</span> },
    { key: 'status', label: 'Status', render: (r: any) => reqStatus(r.status) },
    {
      key: 'applicationCount', label: 'Applicants', align: 'right' as const, render: (r: any) => (
        <span className="lg-inline-flex lg-items-center lg-gap-2 lg-justify-end">
          <b>{r.applicationCount}</b>{Number(r.newCount) > 0 && <StatusChip label={<>{r.newCount} new</>} tone="progress" />}
        </span>
      ),
    },
  ];

  return (
    <div className="lg-p-5">
      <div className="lg-flex lg-gap-4 lg-mb-4">
        {kpi('Open roles', openRoles, 'currently advertised')}
        {kpi('Applicants', totalApps, 'across all roles')}
        {kpi('New', newApps, 'awaiting screening')}
      </div>
      <DataGrid gridId="recruit:requisitions" columns={cols as any} rows={rows} error={loadErr} onRowClick={(r) => setDetail(r.id)}
        createLabel={canEdit ? 'New requisition' : undefined} onCreate={canEdit ? () => setCreating(true) : undefined} empty={emptyState('No job requisitions yet.', 'A job requisition is a manager asking to fill a position, and it is what a recruitment round is run against. Raise one with New requisition above; an approved requisition then moves into Onboarding.')} />
      {detail && <PipelineDrawer id={detail} canEdit={canEdit} onClose={() => setDetail(null)} onChanged={load} />}
      {creating && <RequisitionModal onClose={() => setCreating(false)} onSaved={() => { setCreating(false); load(); }} />}
    </div>
  );
}

function RequisitionModal({ initial, onClose, onSaved }: { initial?: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(() => initial
    ? { id: initial.id, title: initial.title || '', grade: initial.grade || '', employmentType: initial.employmentType || 'permanent', salaryMin: initial.salaryMin || '', salaryMax: initial.salaryMax || '', summary: initial.summary || '', closesOn: initial.closesOn || '', status: initial.status || 'open' }
    : { title: '', grade: '', employmentType: 'permanent', salaryMin: '', salaryMax: '', summary: '', closesOn: '', status: 'open' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    if (!f.title.trim()) { setErr('Enter a role title.'); return; }
    setBusy(true); setErr(null);
    try { await api.recruitSaveRequisition({ ...f, salaryMin: f.salaryMin === '' ? null : Number(f.salaryMin), salaryMax: f.salaryMax === '' ? null : Number(f.salaryMax) }); onSaved(); }
    catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <div className="lg-flex lg-justify-end lg-recruitment-workspace__box-fixed-bg-shade" onClick={onClose}>
      <div className="lg-recruitment-workspace__box-w460-max-w" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-flex lg-justify-between lg-items-center lg-recruitment-workspace__box-sticky-bg-brand">
          <div className="lg-fs-lg lg-fw-800">{initial ? 'Edit requisition' : 'New requisition'}</div>
          <button onClick={onClose} className="lg-text-white lg-pointer lg-fw-700 lg-fs-sm lg-recruitment-workspace__btn-bg-shade-borderless">Close</button>
        </div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Role title<input className="lg-input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Payroll Officer" /></label>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Grade<input className="lg-input" value={f.grade} onChange={(e) => setF({ ...f, grade: e.target.value })} placeholder="Grade 6" /></label></div>
            <div className="lg-flex-1"><label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Employment type
              <select className="lg-input" value={f.employmentType} onChange={(e) => setF({ ...f, employmentType: e.target.value })}>
                {['permanent', 'temporary', 'casual', 'contract'].map((t) => <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>)}
              </select>
            </label></div>
          </div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Salary from ($)<input type="number" className="lg-input" value={f.salaryMin} onChange={(e) => setF({ ...f, salaryMin: e.target.value })} /></label></div>
            <div className="lg-flex-1"><label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Salary to ($)<input type="number" className="lg-input" value={f.salaryMax} onChange={(e) => setF({ ...f, salaryMax: e.target.value })} /></label></div>
          </div>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Summary<textarea className="lg-input lg-recruitment-workspace__textarea-min-h80" value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} placeholder="Short role summary for the careers page" /></label>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Closes on<DateInput type="date" className="lg-input" value={f.closesOn} onChange={(e) => setF({ ...f, closesOn: e.target.value })} /></label></div>
            <div className="lg-flex-1"><label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Status
              <select className="lg-input" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
                {['draft', 'open', 'closed', 'filled'].map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
              </select>
            </label></div>
          </div>
          <button className="lg-btn lg-w-full lg-mt-2" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save requisition'}</button>
        </div>
      </div>
    </div>
  );
}

function PipelineDrawer({ id, canEdit, onClose, onChanged }: { id: string; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
  const [actErr, setActErr] = useState<string | null>(null);
  const [req, setReq] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [addCand, setAddCand] = useState(false);
  const [letters, setLetters] = useState<{ id: string; name: string } | null>(null);
  /* A swallowed load left this drawer on "Loading…" for ever, which reads as a
     slow network rather than a refusal. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.recruitRequisition(id).then((r) => { setReq(r); setLoadErr(null); }).catch((e: any) => { setReq(null); setLoadErr(String(e?.message || e)); });
  useEffect(() => { setReq(null); setLoadErr(null); load(); }, [id]);

  async function move(appId: string, stage: string) {
    setBusy(appId);
    try { await api.recruitMoveStage(appId, stage); await load(); onChanged(); }
    catch (e: any) { setActErr(e?.message || String(e)); } finally { setBusy(null); }
  }

  return (
    <div className="lg-flex lg-justify-end lg-recruitment-workspace__box-fixed-bg-shade-2" onClick={onClose}>
      {actErr && <div className="lg-err" role="alert">{actErr}</div>}
      <div className="lg-recruitment-workspace__box-w820-max-w" onClick={(e) => e.stopPropagation()}>
        {loadErr ? <div className="lg-p-6"><div className="lg-err" role="alert">{loadErr}</div></div>
          : !req ? <div className="lg-p-6 lg-text-muted">Loading…</div> : (
          <>
            <div className="lg-text-white lg-recruitment-workspace__box-bg-brand-padded">
              <div className="lg-flex lg-justify-between lg-items-start">
                <div>
                  <div className="lg-fs-sm lg-fw-700 lg-uppercase lg-recruitment-workspace__box-tinted-tracked">{req.reference}</div>
                  <div className="lg-fs-2xl lg-fw-800 lg-mt-1">{req.title}</div>
                  <div className="lg-fs-md lg-mt-1 lg-recruitment-workspace__box-tinted">
                    {[req.unit, req.grade, (req.employmentType || '').replace('_', ' ')].filter(Boolean).join(' · ')}
                    {(req.salaryMin || req.salaryMax) ? ` · ${money(req.salaryMin)}–${money(req.salaryMax)}` : ''}
                  </div>
                </div>
                <div className="lg-flex lg-gap-2">
                  {canEdit && <button className="lg-btn--ghost lg-text-white lg-recruitment-workspace__btn-bg-shade-bordered" onClick={() => setEditing(true)}>Edit</button>}
                  {canEdit && <button className="lg-btn--ghost lg-text-white lg-recruitment-workspace__btn-bg-shade-bordered" onClick={() => setAddCand(true)}>+ Candidate</button>}
                  <button className="lg-btn--ghost lg-text-white lg-recruitment-workspace__btn-bg-shade-bordered" onClick={onClose}>Close</button>
                </div>
              </div>
              {req.summary && <div className="lg-fs-md lg-mt-3 lg-recruitment-workspace__box-max-w640-tinted">{req.summary}</div>}
            </div>

            {editing && <RequisitionModal initial={req} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load(); onChanged(); }} />}
            {addCand && <AddCandidateForm requisitionId={id} onClose={() => setAddCand(false)} onSaved={() => { setAddCand(false); load(); onChanged(); }} />}
            {letters && <LettersModal application={letters} canEdit={canEdit} onClose={() => { setLetters(null); load(); onChanged(); }} />}

            <div className="lg-p-5">
              <div className="lg-fs-md lg-text-muted lg-mb-3">{req.applications.length} applicant{req.applications.length === 1 ? '' : 's'} in the pipeline</div>
              <div className="lg-grid lg-gap-3 lg-recruitment-workspace__box-scroll lg-recruitment-workspace__div-i1">
                {STAGES.map((st) => {
                  const items = req.applications.filter((a: any) => a.stage === st.key);
                  return (
                    <div key={st.key} className="lg-flex lg-col lg-recruitment-workspace__box-min-h120-bg-white">
                      <div className="lg-flex lg-items-center lg-justify-between lg-recruitment-workspace__box-rule-bottom-padded">
                        <span className="lg-fs-sm lg-fw-700 lg-recruitment-workspace__label-blue-750">{st.label}</span>
                        <span className="lg-fs-xs lg-fw-700 lg-text-muted">{items.length}</span>
                      </div>
                      <div className="lg-p-2 lg-flex lg-col lg-gap-2 lg-flex-1">
                        {items.length === 0 && <div className="lg-fs-xs lg-text-muted lg-text-center lg-recruitment-workspace__box-padded">—</div>}
                        {items.map((a: any) => (
                          <div key={a.id} className="lg-recruitment-workspace__box-bg-grey-25-bordered">
                            <div className="lg-fs-md lg-fw-700 lg-text-ink">{a.name}</div>
                            <div className="lg-mt-1"><Stars rating={a.rating} /></div>
                            {a.email && <div className="lg-fs-xs lg-text-muted lg-mt-1 lg-nowrap lg-recruitment-workspace__box-clip-ellipsis" title={a.email}>{a.email}</div>}
                            {canEdit && (
                              <select
                                value={a.stage}
                                disabled={busy === a.id}
                                onChange={(e) => move(a.id, e.target.value)}
                                className="lg-mt-2 lg-w-full lg-fs-sm lg-pointer lg-recruitment-workspace__select-bg-white-bordered"
                              >
                                {STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                              </select>
                            )}
                            {!canEdit && <div className="lg-mt-2">{stageChip(a.stage)}</div>}
                            {['interview', 'offer', 'hired'].includes(a.stage) && (
                              <button type="button" className="lg-btn--ghost lg-mt-2 lg-w-full lg-fs-sm lg-recruitment-workspace__btn-padded" onClick={() => setLetters({ id: a.id, name: a.name })}>Letters</button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ============================================================ ONBOARDING
const PHASES: { key: string; label: string }[] = [
  { key: 'before', label: 'Before day one' },
  { key: 'day_one', label: 'Day one' },
  { key: 'first_week', label: 'First week' },
];

function Onboarding({ canEdit }: { canEdit: boolean }) {
  const [cases, setCases] = useState<any[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  /* "No onboarding cases yet" for a refused read is a false statement about the
     council, not a description of what went wrong. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = (keep?: string) => api.onboardingCases().then((c) => { setCases(c); setLoadErr(null); setSel((s) => keep || s || c[0]?.id || null); }).catch((e: any) => { setCases([]); setLoadErr(String(e?.message || e)); });
  useEffect(() => { load(); }, []);

  return (
    <div className="lg-grid lg-gap-5 lg-p-5 lg-items-start lg-recruitment-workspace__div-i2">
      <div className="lg-flex lg-col lg-gap-3">
        <div className="lg-flex lg-items-center">
          <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-recruitment-workspace__box-tracked">New starters</div>
          {canEdit && <button className="lg-btn lg-ml-auto lg-fs-md lg-recruitment-workspace__btn-padded-2" onClick={() => setStarting(true)}>+ Start onboarding</button>}
        </div>
        {starting && <StartOnboardModal onClose={() => setStarting(false)} onSaved={(id: string) => { setStarting(false); load(id); }} />}
        {loadErr && <div className="lg-err" role="alert">The onboarding cases could not be read, so none are listed below. {loadErr}</div>}
        {!loadErr && cases.length === 0 && <div className="lg-p-5 lg-text-muted lg-fs-md lg-recruitment-workspace__box-bg-white-bordered">No onboarding cases yet.</div>}
        {cases.map((c) => {
          const active = c.id === sel;
          return (
            <div key={c.id} onClick={() => setSel(c.id)} className="lg-pointer lg-recruitment-workspace__box-bg-white-rounded lg-recruitment-workspace__div-i3" style={cssVars({ '--lg-recruitment-workspace-i3-border': cssPx(`${active ? 2 : 1}px solid ${active ? BRAND : 'var(--lg-line)'}`) })}>
              <div className="lg-flex lg-items-center lg-gap-3">
                <div className={`lg-recruitment-workspace__div-i5 ${((active)) ? 'lg-recruitment-workspace__div-i5--v1a' : 'lg-recruitment-workspace__div-i5--v1b'}`}>{initials(c.employeeName)}</div>
                <div className="lg-flex-1 lg-recruitment-workspace__div-i4">
                  <div className="lg-fw-700 lg-fs-base">{c.employeeName || 'New starter'}</div>
                  <div className="lg-fs-sm lg-text-muted">{c.positionTitle || '—'}{c.employeeNumber ? ` · ${c.employeeNumber}` : ''}</div>
                </div>
                <StatusChip label={<>{c.percent}%</>} tone="progress" />
              </div>
              <Progress percent={c.percent} />
              <div className="lg-fs-sm lg-text-muted lg-mt-2 lg-flex lg-justify-between">
                <span>{c.doneTasks}/{c.totalTasks} tasks done</span>
                <span>{c.startsOn ? `Starts ${fmtDate(c.startsOn)}` : ''}</span>
              </div>
            </div>
          );
        })}
      </div>
      {sel ? <Checklist id={sel} canEdit={canEdit} onChanged={load} /> : <div className="lg-p-6 lg-text-muted lg-recruitment-workspace__box-bg-white-bordered">Select a new starter to see their induction checklist.</div>}
    </div>
  );
}

function Checklist({ id, canEdit, onChanged }: { id: string; canEdit: boolean; onChanged: () => void }) {
  const [actErr, setActErr] = useState<string | null>(null);
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /* Same shape: a swallowed load left the checklist panel on "Loading…". */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.onboardingCase(id).then((r) => { setData(r); setLoadErr(null); }).catch((e: any) => { setData(null); setLoadErr(String(e?.message || e)); });
  useEffect(() => { setData(null); setLoadErr(null); load(); }, [id]);

  async function setTask(taskId: string, status: string) {
    setBusy(taskId);
    try { await api.onboardingSetTask(taskId, status); await load(); onChanged(); }
    catch (e: any) { setActErr(e?.message || String(e)); } finally { setBusy(null); }
  }

  if (loadErr) return <div className="lg-p-6 lg-recruitment-workspace__box-bg-white-bordered"><div className="lg-err" role="alert">{loadErr}</div></div>;
  if (!data) return <div className="lg-p-6 lg-text-muted lg-recruitment-workspace__box-bg-white-bordered">Loading…</div>;

  return (
    <div className="lg-flex lg-col lg-gap-4">
      {actErr && <div className="lg-err" role="alert">{actErr}</div>}
      <div className="lg-recruitment-workspace__box-bg-white-bordered-2">
        <div className="lg-flex lg-items-center lg-justify-between">
          <div>
            <div className="lg-fs-xl lg-fw-800">{data.employeeName}</div>
            <div className="lg-fs-md lg-text-muted lg-mt-1">{data.positionTitle || '—'}{data.startsOn ? ` · starts ${fmtDate(data.startsOn)}` : ''}</div>
          </div>
          <div className="lg-text-right">
            <div className="lg-fw-800 lg-text-brand lg-recruitment-workspace__box-tracked-fs26">{data.percent}%</div>
            <div className="lg-fs-sm lg-text-muted">{data.doneTasks}/{data.totalTasks} complete</div>
          </div>
        </div>
        <Progress percent={data.percent} />
      </div>

      {PHASES.map((ph) => {
        const tasks = (data.phases?.[ph.key] || []);
        if (!tasks.length) return null;
        const done = tasks.filter((t: any) => t.status === 'done').length;
        return (
          <div key={ph.key} className="lg-recruitment-workspace__box-bg-white-bordered-3">
            <div className="lg-flex lg-items-center lg-justify-between lg-recruitment-workspace__box-bg-brand-wash-rule-bottom">
              <span className="lg-fw-700 lg-fs-base">{ph.label}</span>
              <span className="lg-fs-sm lg-text-muted">{done}/{tasks.length} done</span>
            </div>
            {tasks.map((t: any) => (
              <div key={t.id} className="lg-flex lg-items-start lg-gap-3 lg-recruitment-workspace__box-rule-bottom-padded-2">
                {/* ---- THE WORDS GO IN `aria-label`, NOT IN `title` ----------
                    A `title` reaches assistive technology as the DESCRIPTION,
                    not as the name. Measured on the running build, the
                    accessible name of a completed step's circle was the tick
                    itself and an in-progress one was the bullet, so a screen
                    reader announced "check mark" and a voice-control user had
                    no name to speak. The name now says what pressing it does
                    AND which step it is about, because the tick is the only
                    thing distinguishing four identical circles down the page.
                    The glyph is decoration and is hidden.
                    WCAG 1.1.1 (A), 4.1.2 (A), 2.5.3 (A). */}
                <button
                  onClick={() => canEdit && setTask(t.id, t.status === 'done' ? 'todo' : 'done')}
                  disabled={!canEdit || busy === t.id}
                  aria-label={t.status === 'done' ? `Mark ${t.title} as to-do` : `Mark ${t.title} done`}
                  title={t.status === 'done' ? 'Mark as to-do' : 'Mark done'}
                  className={`lg-mt-0 lg-recruitment-workspace__check lg-recruitment-workspace__check--${t.status === 'done' ? 'done' : t.status === 'doing' ? 'doing' : 'todo'}${canEdit ? ' lg-pointer' : ' lg-recruitment-workspace__check--static'}`}
                >
                  <span aria-hidden="true">{t.status === 'done' ? '✓' : t.status === 'doing' ? '•' : ''}</span>
                </button>
                <div className="lg-flex-1 lg-recruitment-workspace__div-i4">
                  <div className={`lg-fs-base lg-fw-600 ${(t.status === 'done') ? 'lg-recruitment-workspace__div-i6--v1a' : 'lg-recruitment-workspace__div-i6--v1b'}`}>{t.title}</div>
                  {t.detail && <div className="lg-fs-sm lg-text-muted lg-mt-1">{t.detail}</div>}
                  <div className="lg-fs-xs lg-text-muted lg-mt-1 lg-flex lg-gap-3">
                    {t.assignedTo && <span>Owner: {t.assignedTo}</span>}
                    {t.status === 'done' && t.completedAt && <span className="lg-fw-600 lg-recruitment-workspace__text-teal-750">Done</span>}
                  </div>
                </div>
                {canEdit && t.status !== 'done' && (
                  <div className="lg-flex lg-gap-2">
                    <button className={`lg-recruitment-workspace__button-i8 ${((t.status === 'doing')) ? 'lg-recruitment-workspace__button-i8--v1a' : 'lg-recruitment-workspace__button-i8--v1b'}`} onClick={() => setTask(t.id, t.status === 'doing' ? 'todo' : 'doing')} disabled={busy === t.id}>In progress</button>
                    <button className="lg-btn" onClick={() => setTask(t.id, 'done')} disabled={busy === t.id}>Done</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      })}
      <NewStarterPanel caseId={id} canEdit={canEdit} />
    </div>
  );
}

function AddCandidateForm({ requisitionId, onClose, onSaved }: { requisitionId: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ firstName: '', lastName: '', email: '', phone: '', stage: 'applied' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    if (!f.firstName.trim() || !f.lastName.trim()) { setErr('Enter the candidate name.'); return; }
    setBusy(true); setErr(null);
    try { await api.recruitAddApplication({ requisitionId, ...f }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <div className="lg-flex lg-justify-center lg-items-start lg-recruitment-workspace__box-fixed-bg-shade-3" onClick={onClose}>
      <div className="lg-recruitment-workspace__box-w420-max-w" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-fs-lg lg-fw-800 lg-recruitment-workspace__box-bg-brand-padded-2">Add a candidate</div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">First name<input className="lg-input" value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></label></div>
            <div className="lg-flex-1"><label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Last name<input className="lg-input" value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></label></div>
          </div>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Email<input className="lg-input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Phone<input className="lg-input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Starting stage
            <select className="lg-input" value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value })}>
              {['applied', 'screening', 'interview', 'offer'].map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
            </select>
          </label>
          <button className="lg-btn lg-w-full lg-mt-2" disabled={busy} onClick={save}>{busy ? 'Adding…' : 'Add candidate'}</button>
        </div>
      </div>
    </div>
  );
}

function StartOnboardModal({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const [people, setPeople] = useState<any[]>([]);
  const [positions, setPositions] = useState<any[]>([]);
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [employeeId, setEmployeeId] = useState('');
  const [startsOn, setStartsOn] = useState('');
  // new-starter fields
  const [ns, setNs] = useState<any>({ firstName: '', lastName: '', employeeNumber: '', email: '', phone: '', positionId: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /* Both pickers were swallowed. An empty "New starter" list reads as a council
     with no employees, and an empty position list lets a new starter be created
     with no position at all, which is then what gets written. */
  const [pickErr, setPickErr] = useState<string | null>(null);
  useEffect(() => {
    const fail = (e: any) => setPickErr(String(e?.message || e));
    api.orgPeople().then(setPeople).catch(fail);
    api.orgPositionPicker().then(setPositions).catch(fail);
  }, []);
  const setF = (k: string, v: any) => setNs((p: any) => ({ ...p, [k]: v }));

  async function save() {
    setErr(null);
    if (mode === 'existing') {
      if (!employeeId) { setErr('Choose the new starter, or switch to “New person”.'); return; }
    } else {
      if (!ns.firstName.trim() || !ns.lastName.trim()) { setErr('Enter the new starter\'s first and last name.'); return; }
    }
    setBusy(true);
    try {
      const payload: any = { startsOn: startsOn || undefined };
      if (mode === 'existing') payload.employeeId = employeeId;
      else payload.newStarter = { firstName: ns.firstName.trim(), lastName: ns.lastName.trim(), employeeNumber: ns.employeeNumber.trim() || undefined, email: ns.email.trim() || undefined, phone: ns.phone.trim() || undefined, positionId: ns.positionId || undefined, startDate: startsOn || undefined };
      const r = await api.onboardingCreateCase(payload);
      onSaved(r.id);
    } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <div className="lg-flex lg-justify-center lg-items-start lg-recruitment-workspace__box-fixed-bg-shade-4" onClick={onClose}>
      <div className="lg-recruitment-workspace__box-w440-max-w" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-fs-lg lg-fw-800 lg-recruitment-workspace__box-bg-brand-padded-2">Start onboarding</div>
        <div className="lg-flex lg-recruitment-workspace__box-rule-bottom">
          <button className={`lg-recruitment-workspace__button-i9 ${((mode === 'existing')) ? 'lg-recruitment-workspace__button-i9--v1a' : 'lg-recruitment-workspace__button-i9--v1b'}`} onClick={() => { setMode('existing'); setErr(null); }}>Existing employee</button>
          <button className={`lg-recruitment-workspace__button-i9 ${((mode === 'new')) ? 'lg-recruitment-workspace__button-i10--v1a' : 'lg-recruitment-workspace__button-i10--v1b'}`} onClick={() => { setMode('new'); setErr(null); }}>New person</button>
        </div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          {pickErr && <div className="lg-err lg-mb-3" role="alert">The employee and position lists could not be read, so the pickers below are empty rather than showing none. Do not start an onboarding case until they load. {pickErr}</div>}
          {mode === 'existing' ? (
            <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">New starter
              <select className="lg-input" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
                <option value="">— Select —</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeNumber}){p.positionTitle ? ` · ${p.positionTitle}` : ''}</option>)}
              </select>
            </label>
          ) : (
            <>
              <div className="lg-flex lg-gap-3">
                <label className="lg-flex-1 lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">First name<span className="lg-text-danger"> *</span><input className="lg-input" value={ns.firstName} onChange={(e) => setF('firstName', e.target.value)} /></label>
                <label className="lg-flex-1 lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Last name<span className="lg-text-danger"> *</span><input className="lg-input" value={ns.lastName} onChange={(e) => setF('lastName', e.target.value)} /></label>
              </div>
              <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Position
                <select className="lg-input" value={ns.positionId} onChange={(e) => setF('positionId', e.target.value)}>
                  <option value="">— Assign later —</option>
                  {positions.map((p) => <option key={p.id} value={p.id}>{p.title}{p.positionNumber ? ` (${p.positionNumber})` : ''}</option>)}
                </select>
              </label>
              <div className="lg-flex lg-gap-3">
                <label className="lg-flex-1 lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Employee no.<input className="lg-input" placeholder="auto" value={ns.employeeNumber} onChange={(e) => setF('employeeNumber', e.target.value)} /></label>
                <label className="lg-flex-1 lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Phone<input className="lg-input" value={ns.phone} onChange={(e) => setF('phone', e.target.value)} /></label>
              </div>
              <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Email<input className="lg-input" value={ns.email} onChange={(e) => setF('email', e.target.value)} /></label>
            </>
          )}
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-recruitment-workspace__label-blue-750">Start date<DateInput type="date" className="lg-input" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></label>
          <div className="lg-fs-sm lg-text-muted lg-mb-4">{mode === 'new' ? 'Creates the employee record, then seeds' : 'Seeds'} the induction checklist from your council's onboarding templates.</div>
          <button className="lg-btn lg-w-full" disabled={busy} onClick={save}>{busy ? 'Starting…' : 'Start onboarding'}</button>
        </div>
      </div>
    </div>
  );
}

function kpi(label: string, value: any, sub: string) {
  return <div className="lg-flex-1 lg-recruitment-workspace__box-bg-white-bordered-4"><div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-recruitment-workspace__box-tracked">{label}</div><div className="lg-fw-800 lg-mt-1 lg-recruitment-workspace__box-tracked-fs26">{value}</div><div className="lg-fs-sm lg-text-muted">{sub}</div></div>;
}
function Progress({ percent }: { percent: number }) {
  return <div className="lg-mt-3 lg-recruitment-workspace__box-h8-bg-page"><div className="lg-recruitment-workspace__box-h-bg-brand lg-recruitment-workspace__div-i7" style={cssVars({ '--lg-recruitment-workspace-i7-width': cssPx(`${Math.max(0, Math.min(100, percent))}%`) })} /></div>;
}
function initials(name?: string) { return (name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '·'; }

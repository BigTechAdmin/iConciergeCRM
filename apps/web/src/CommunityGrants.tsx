import { useEffect, useMemo, useState } from 'react';
import { cgrantApi } from './api';
import { fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, type StatusTone } from './ui';
import { DataGrid, GridCol, GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { DateInput } from './DateInput';
import { FileDocuments } from './FileDocuments';
import './styles/screens/itsm.css';

/* =============================================================================
 * COMMUNITY GRANTS (build 42): the grants the council GIVES, under Community
 * Engagement. Grant Rounds (programs, rounds, criteria, panels), Grant
 * Applications (eligibility and assigning assessors), Grant Assessment
 * (moderation, ranking, recommendation and the decision) and Grant Funding
 * (agreements, milestone payments, reports, acquittals, refunds and the
 * reconciliation). Assessors score in My Workspace, Grant Assessments. Grants the
 * council RECEIVES stay in Financials, Grants, and a grant given here is
 * recorded there too, so the register holds both.
 * ===========================================================================*/

const err = (e: any) => String(e?.message || e);
const toneOfRound = (s: string): StatusTone => (s === 'open' ? 'good' : s === 'draft' ? 'neutral' : s === 'cancelled' ? 'bad' : s === 'scheduled' ? 'waiting' : 'progress');
const toneOfApp = (s: string): StatusTone => (['approved', 'awarded', 'completed', 'eligible', 'recommended'].includes(s) ? 'good' : ['ineligible', 'declined', 'not_recommended', 'withdrawn'].includes(s) ? 'bad' : s === 'draft' ? 'neutral' : 'progress');
type Can = (p: string) => boolean;
const AWARD: Record<string, string> = { offered: 'Offered', accepted: 'Accepted', active: 'Being paid', acquitted: 'Acquitted', closed: 'Closed', cancelled: 'Cancelled' };
const REPORT: Record<string, string> = { submitted: 'waiting for review', accepted: 'accepted', returned: 'returned to the organisation' };
const REC: Record<string, string> = { fund: 'In full', partial: 'In part', not_fund: 'Not recommended' };
/* The round a screen opens on: the first at the stage that screen is for, else the newest. */
const pickRound = (rs: any[], stages: string[]) => (stages.map((st) => rs.find((r) => r.status === st)).find(Boolean) || rs[0])?.id || '';

function useLookups() {
  const [lk, setLk] = useState<any>(null);
  useEffect(() => { cgrantApi.lookups().then(setLk).catch(() => setLk({ users: [], meetings: [], templates: [], forms: [], programs: [], orgTypes: [], documentTypes: {} })); }, []);
  return lk;
}

// ============================================================================ ROUNDS
export function GrantRounds({ can }: { can: Can }) {
  const lk = useLookups();
  const admin = can('community.grants');
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [programs, setPrograms] = useState<any[]>([]); const [rounds, setRounds] = useState<any[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const load = () => Promise.all([cgrantApi.programs(), cgrantApi.rounds()]).then(([p, r]) => { setPrograms(p); setRounds(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const addProgram = async () => {
    const name = await confirm.ask({ title: 'New grant program', consequence: 'A program is the standing scheme, such as Community Grants. Rounds are opened within it.', confirmLabel: 'Create program', reason: { label: 'Program name' } });
    if (name) cgrantApi.saveProgram({ name }).then(() => { setFlash('Program created.'); load(); }).catch((e) => setProblem(err(e)));
  };
  const pcols: GridCol[] = [{ key: 'name', label: 'Program' }, { key: 'code', label: 'Code' }, { key: 'expenseAccountCode', label: 'Expense account' }, { key: 'rounds', label: 'Rounds', align: 'right' }, { key: 'isActive', label: 'In use', render: (r: any) => (r.isActive ? 'Yes' : 'No') }];
  const rcols: GridCol[] = [
    { key: 'name', label: 'Round' }, { key: 'program', label: 'Program' },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={r.statusLabel} tone={toneOfRound(r.status)} />, value: (r: any) => r.statusLabel },
    { key: 'opensAt', label: 'Opens', render: (r: any) => fmtDateTime(r.opensAt) }, { key: 'closesAt', label: 'Closes', render: (r: any) => fmtDateTime(r.closesAt) },
    { key: 'access', label: 'Open to' }, { key: 'totalBudget', label: 'Budget', align: 'right', render: (r: any) => fmtMoney(r.totalBudget) },
    { key: 'committed', label: 'Committed', align: 'right', render: (r: any) => fmtMoney(r.committed) }, { key: 'available', label: 'Available', align: 'right', render: (r: any) => fmtMoney(r.available) },
    { key: 'applications', label: 'Applications', align: 'right' },
  ];
  return (
    <div>{flashRegion}{confirm.node}
      {!admin && <p className="lg-fs-md lg-text-muted">You can see the grant programs and rounds. Setting them up needs the Manage community grants permission.</p>}
      <h3 className="lg-fs-md">Programs</h3>
      <DataGrid gridId="cgrant:programs" columns={pcols} rows={programs} error={problem}
        actions={[{ label: 'Rename', hide: () => !admin, onClick: (r: any) => confirm.ask({ title: `Rename ${r.name}?`, consequence: 'The program keeps its code and rounds.', confirmLabel: 'Save', reason: { label: 'Program name', initial: r.name } }).then((n) => { if (n) cgrantApi.saveProgram({ id: r.id, name: n, expenseAccountCode: r.expenseAccountCode }).then(load).catch((e) => setProblem(err(e))); }) }]}
        createLabel={admin ? 'New program' : undefined} onCreate={admin ? addProgram : undefined} empty="No grant program is set up yet. Add the council's standing scheme first, then open a round in it." />
      <h3 className="lg-fs-md lg-mt-3">Rounds</h3>
      <DataGrid gridId="cgrant:rounds" columns={rcols} rows={rounds} error={problem} onRowClick={(r) => cgrantApi.round(r.id).then(setOpen).catch((e) => setProblem(err(e)))}
        createLabel={admin && programs.length ? 'New round' : undefined} onCreate={admin ? () => setOpen({ programId: programs[0]?.id, access: 'public', scoreMax: 10, spreadFlagPct: 20, acquittalMonths: 12, approvalRoute: 'delegate', eligibility: {}, categories: [], criteria: [], panel: [], invites: [] }) : undefined}
        empty="No grant round has been set up. A round is one call for applications, with its dates, budget and criteria." />
      {open && <RoundDrawer initial={open} lk={lk} admin={admin} programs={programs} onClose={() => setOpen(null)} onSaved={(r) => { setFlash('Round saved.'); load(); setOpen(r); }} />}
    </div>
  );
}

function RoundDrawer({ initial, lk, admin, programs, onClose, onSaved }: { initial: any; lk: any; admin: boolean; programs: any[]; onClose: () => void; onSaved: (r: any) => void }) {
  const form = useDialogForm();
  const confirm = useConfirm();
  const [d, setD] = useState<any>({ ...initial, opensAt: initial.opensAt ? String(initial.opensAt).slice(0, 16) : '', closesAt: initial.closesAt ? String(initial.closesAt).slice(0, 16) : '', assessmentDue: initial.assessmentDue ? String(initial.assessmentDue).slice(0, 10) : '' });
  const [busy, setBusy] = useState(false);
  const [orgQ, setOrgQ] = useState(''); const [orgHits, setOrgHits] = useState<any[]>([]);
  const set = (k: string, v: any) => setD((x: any) => ({ ...x, [k]: v }));
  const setE = (k: string, v: any) => setD((x: any) => ({ ...x, eligibility: { ...(x.eligibility || {}), [k]: v } }));
  const docs: Record<string, string> = lk?.documentTypes || {};
  const save = async () => {
    setBusy(true);
    try {
      const r = await cgrantApi.saveRound({ ...d, opensAt: d.opensAt ? new Date(d.opensAt).toISOString() : null, closesAt: d.closesAt ? new Date(d.closesAt).toISOString() : null });
      if (d.id || r.id) {
        const id = d.id || r.id;
        await cgrantApi.panel(id, (d.panel || []).map((m: any) => ({ userId: m.userId, role: m.role })));
        if (d.access === 'invited') await cgrantApi.invites(id, (d.invites || []).map((o: any) => o.id));
        onSaved(await cgrantApi.round(id));
      }
    } catch (e) { form.fail(err(e)); } finally { setBusy(false); }
  };
  const act = async (action: string, label: string) => {
    const ok = await confirm.ask({ title: `${label}?`, consequence: action === 'publish' ? 'The round opens and closes by its own dates from now on.' : action === 'cancel' ? 'Applicants can no longer apply, and nothing is decided.' : 'The round moves on.', confirmLabel: label, danger: action === 'cancel' });
    if (ok !== null) cgrantApi.roundAction(d.id, action).then(onSaved).catch((e) => form.fail(err(e)));
  };
  const ro = !admin;
  return (
    <Drawer title={d.id ? `${d.name} (${d.statusLabel})` : 'New grant round'} onClose={onClose} width={860} guided={false}
      footer={admin ? <><button type="button" className="lg-btn--ghost" onClick={onClose}>Close</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving.' : 'Save round'}</button></> : undefined}>
      {form.banner}{confirm.node}
      {d.id && admin && <div className="lg-itsm__row lg-mb-3">
        {d.status === 'draft' && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => act('publish', 'Publish the round')}>Publish</button>}
        {d.status === 'closed' && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => act('assess', 'Start assessment')}>Start assessment</button>}
        {d.status === 'decided' && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => act('finalise', 'Finalise the round')}>Finalise</button>}
        {!['decided', 'finalised', 'cancelled'].includes(d.status) && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => act('cancel', 'Cancel the round')}>Cancel the round</button>}
      </div>}
      <div className="lg-itsm__form">
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('name')}>Round name<RequiredMark /></label><input {...form.require('name', 'A name', d.name)} readOnly={ro} className="lg-input" value={d.name || ''} onChange={(e) => set('name', e.target.value)} /></div>
        {!d.id && <div><label className="lg-label" htmlFor={form.id('prog')}>Program</label><select id={form.id('prog')} className="lg-input" value={d.programId || ''} onChange={(e) => set('programId', e.target.value)}>{programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
        <div><label className="lg-label" htmlFor={form.id('acc')}>Open to</label><select id={form.id('acc')} disabled={ro} className="lg-input" value={d.access} onChange={(e) => set('access', e.target.value)}><option value="public">Anyone (in the app)</option><option value="invited">Invited organisations only</option><option value="internal">Internal (staff enter applications)</option></select></div>
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('desc')}>What the round is for (applicants see this)</label><textarea id={form.id('desc')} readOnly={ro} className="lg-input" rows={3} value={d.description || ''} onChange={(e) => set('description', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('o')}>Opens</label><input id={form.id('o')} type="datetime-local" readOnly={ro} className="lg-input" value={d.opensAt} onChange={(e) => set('opensAt', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('c')}>Closes</label><input id={form.id('c')} type="datetime-local" readOnly={ro} className="lg-input" value={d.closesAt} onChange={(e) => set('closesAt', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('b')}>Total budget</label><input id={form.id('b')} type="number" readOnly={ro} className="lg-input" value={d.totalBudget ?? ''} onChange={(e) => set('totalBudget', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('min')}>Smallest request</label><input id={form.id('min')} type="number" readOnly={ro} className="lg-input" value={d.minRequest ?? ''} onChange={(e) => set('minRequest', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('max')}>Largest request</label><input id={form.id('max')} type="number" readOnly={ro} className="lg-input" value={d.maxRequest ?? ''} onChange={(e) => set('maxRequest', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('f')}>Application form (Form Builder, shown to residents)</label><select id={form.id('f')} disabled={ro} className="lg-input" value={d.formKey || ''} onChange={(e) => set('formKey', e.target.value || null)}><option value="">None (only the standard questions)</option>{(lk?.forms || []).map((f: any) => <option key={f.key} value={f.key}>{f.name}</option>)}</select></div>
        <div><label className="lg-label" htmlFor={form.id('ar')}>Decided by</label><select id={form.id('ar')} disabled={ro} className="lg-input" value={d.approvalRoute} onChange={(e) => set('approvalRoute', e.target.value)}><option value="delegate">A delegate (Approve community grants)</option><option value="council">Council resolution</option></select></div>
        <div><label className="lg-label" htmlFor={form.id('sm')}>Each criterion scored out of</label><input id={form.id('sm')} type="number" readOnly={ro} className="lg-input" value={d.scoreMax ?? 10} onChange={(e) => set('scoreMax', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('sp')}>Flag when assessors differ by more than (percentage points)</label><input id={form.id('sp')} type="number" readOnly={ro} className="lg-input" value={d.spreadFlagPct ?? 20} onChange={(e) => set('spreadFlagPct', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('ad')}>Assessments due</label><DateInput id={form.id('ad')} value={d.assessmentDue || ''} onChange={(e) => set('assessmentDue', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('aq')}>Acquittal due (months after the project ends)</label><input id={form.id('aq')} type="number" readOnly={ro} className="lg-input" value={d.acquittalMonths ?? 12} onChange={(e) => set('acquittalMonths', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('tp')}>Funding agreement template</label><select id={form.id('tp')} disabled={ro} className="lg-input" value={d.agreementTemplateId || ''} onChange={(e) => set('agreementTemplateId', e.target.value || null)}><option value="">The standard community grant agreement</option>{(lk?.templates || []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
      </div>

      <div className="lg-itsm__section"><h3>Eligibility (applicants are told before they start)</h3>
        <div className="lg-itsm__row">
          {[['requireAbn', 'Needs a valid ABN'], ['requireIncorporation', 'Must be incorporated'], ['inLgaOnly', 'Must be in the council\'s area'], ['noOverdueAcquittals', 'No overdue acquittals']].map(([k, l]) => (
            <label key={k} className="lg-fs-md"><input type="checkbox" disabled={ro} checked={!!d.eligibility?.[k]} onChange={(e) => setE(k, e.target.checked)} /> {l}</label>))}
        </div>
        <p className="lg-fs-sm lg-text-muted lg-mt-2">Kinds of organisation (none ticked means any):</p>
        <div className="lg-itsm__row">{(lk?.orgTypes || []).map((t: string) => <label key={t} className="lg-fs-md"><input type="checkbox" disabled={ro} checked={(d.eligibility?.orgTypes || []).includes(t)} onChange={(e) => setE('orgTypes', e.target.checked ? [...(d.eligibility?.orgTypes || []), t] : (d.eligibility?.orgTypes || []).filter((x: string) => x !== t))} /> {t.replace('_', ' ')}</label>)}</div>
        <p className="lg-fs-sm lg-text-muted lg-mt-2">Documents every application must attach:</p>
        <div className="lg-itsm__row">{Object.entries(docs).filter(([k]) => !['receipt', 'report'].includes(k)).map(([k, l]) => <label key={k} className="lg-fs-md"><input type="checkbox" disabled={ro} checked={(d.eligibility?.requiredDocuments || []).includes(k)} onChange={(e) => setE('requiredDocuments', e.target.checked ? [...(d.eligibility?.requiredDocuments || []), k] : (d.eligibility?.requiredDocuments || []).filter((x: string) => x !== k))} /> {l}</label>)}</div>
      </div>

      <ListEditor title="Categories and their budgets" rows={d.categories || []} ro={ro} onChange={(v) => set('categories', v)} fields={[['name', 'Category', 'text'], ['budget', 'Budget', 'number']]} blank={{ name: '', budget: 0 }} />
      <ListEditor title="Assessment criteria and their weights" rows={d.criteria || []} ro={ro} onChange={(v) => set('criteria', v)} fields={[['name', 'Criterion', 'text'], ['weight', 'Weight', 'number'], ['description', 'Guidance for assessors', 'text']]} blank={{ name: '', weight: 1, description: '' }} />

      <div className="lg-itsm__section"><h3>The panel</h3>
        <ul className="lg-itsm__list">{(d.panel || []).map((m: any) => <li key={m.userId}>{m.name || (lk?.users || []).find((u: any) => u.id === m.userId)?.name} ({m.role === 'chair' ? 'chair' : 'assessor'})
          {admin && <> <button type="button" className="lg-itsm__link-btn" onClick={() => set('panel', d.panel.map((x: any) => ({ ...x, role: x.userId === m.userId ? (x.role === 'chair' ? 'assessor' : 'chair') : (x.role === 'chair' && m.role !== 'chair' ? 'assessor' : x.role) })))}>{m.role === 'chair' ? 'Make assessor' : 'Make chair'}</button> <button type="button" className="lg-itsm__link-btn" onClick={() => set('panel', d.panel.filter((x: any) => x.userId !== m.userId))}>Remove</button></>}</li>)}</ul>
        {admin && <select aria-label="Add a panel member" className="lg-input" value="" onChange={(e) => { if (e.target.value) set('panel', [...(d.panel || []), { userId: e.target.value, role: 'assessor', name: (lk?.users || []).find((u: any) => u.id === e.target.value)?.name }]); }}>
          <option value="">Add a panel member</option>{(lk?.users || []).filter((u: any) => !(d.panel || []).some((m: any) => m.userId === u.id)).map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}
      </div>

      {d.access === 'invited' && <div className="lg-itsm__section"><h3>Invited organisations</h3>
        <ul className="lg-itsm__list">{(d.invites || []).map((o: any) => <li key={o.id}>{o.name}{admin && <> <button type="button" className="lg-itsm__link-btn" onClick={() => set('invites', d.invites.filter((x: any) => x.id !== o.id))}>Remove</button></>}</li>)}</ul>
        {admin && <div className="lg-itsm__row"><input aria-label="Find an organisation" className="lg-input" value={orgQ} onChange={(e) => setOrgQ(e.target.value)} placeholder="Organisation name or ABN" />
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => cgrantApi.organisations(orgQ).then(setOrgHits).catch((e) => form.fail(err(e)))}>Find</button></div>}
        <ul className="lg-itsm__list">{orgHits.map((o) => <li key={o.id}>{o.name} <button type="button" className="lg-itsm__link-btn" onClick={() => set('invites', [...(d.invites || []).filter((x: any) => x.id !== o.id), o])}>Invite</button></li>)}</ul>
      </div>}
    </Drawer>
  );
}

function ListEditor({ title, rows, ro, onChange, fields, blank }: { title: string; rows: any[]; ro: boolean; onChange: (v: any[]) => void; fields: Array<[string, string, string]>; blank: any }) {
  return (
    <div className="lg-itsm__section"><h3>{title}</h3>
      {!rows.length && <p className="lg-fs-md lg-text-muted">None yet.</p>}
      {rows.map((r, i) => (
        <div key={r.id || i} className="lg-itsm__row lg-mb-1">
          {fields.map(([k, l, t]) => <input key={k} aria-label={l} placeholder={l} type={t} readOnly={ro} className="lg-input" value={r[k] ?? ''} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))} />)}
          {!ro && <button type="button" className="lg-itsm__link-btn" onClick={() => onChange(rows.filter((_, j) => j !== i))}>Remove</button>}
        </div>))}
      {!ro && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => onChange([...rows, { ...blank }])}>Add</button>}
    </div>
  );
}

// ============================================================================ APPLICATIONS
export function GrantApplications({ can }: { can: Can }) {
  const lk = useLookups();
  const { setFlash, flashRegion } = useFlash();
  const [rounds, setRounds] = useState<any[]>([]); const [roundId, setRoundId] = useState('');
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null); const [picked, setPicked] = useState<string[]>([]);
  const [assignTo, setAssignTo] = useState<string[]>([]); const [due, setDue] = useState(''); const [round, setRound] = useState<any>(null);
  useEffect(() => { cgrantApi.rounds().then((r) => { setRounds(r); setRoundId(pickRound(r, ['assessing', 'closed', 'open'])); }).catch((e) => setProblem(err(e))); }, []);
  const load = () => { if (roundId) { cgrantApi.applications({ roundId }).then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e))); cgrantApi.round(roundId).then(setRound).catch(() => setRound(null)); } };
  useEffect(() => { load(); }, [roundId]);
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' }, { key: 'organisation', label: 'Organisation' }, { key: 'projectTitle', label: 'Project' }, { key: 'category', label: 'Category' },
    { key: 'amountRequested', label: 'Asked for', align: 'right', render: (r: any) => fmtMoney(r.amountRequested) },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={r.statusLabel} tone={toneOfApp(r.status)} />, value: (r: any) => r.statusLabel },
    { key: 'scored', label: 'Scored', render: (r: any) => `${r.scored} of ${r.assessors}` }, { key: 'averageScore', label: 'Average %', align: 'right' },
    { key: 'submittedAt', label: 'Submitted', render: (r: any) => fmtDateTime(r.submittedAt) },
  ];
  const doAssign = () => cgrantApi.assign({ applicationIds: picked, userIds: assignTo, dueDate: due || undefined }).then((r) => { setFlash(`${r.assigned} assessment${r.assigned === 1 ? '' : 's'} given out. Each assessor has been told.`); setPicked([]); load(); }).catch((e) => setProblem(err(e)));
  const noAssign = !picked.length || !assignTo.length;
  return (
    <div>{flashRegion}
      <div className="lg-itsm__filters"><label>Round<select className="lg-input" value={roundId} onChange={(e) => setRoundId(e.target.value)}>{rounds.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.statusLabel})</option>)}</select></label></div>
      {can('community.edit') && round && <div className="lg-itsm__card lg-mb-3"><h3>Give ticked applications to assessors</h3>
        <div className="lg-itsm__row">{(round.panel || []).map((m: any) => <label key={m.userId} className="lg-fs-md"><input type="checkbox" checked={assignTo.includes(m.userId)} onChange={(e) => setAssignTo(e.target.checked ? [...assignTo, m.userId] : assignTo.filter((x) => x !== m.userId))} /> {m.name}{m.role === 'chair' ? ' (chair)' : ''}</label>)}
          {!(round.panel || []).length && <span className="lg-fs-md lg-text-muted">The round has no panel yet. Add one under Grant Rounds.</span>}</div>
        <div className="lg-itsm__row lg-mt-2"><label className="lg-fs-md">Due <DateInput aria-label="Due" value={due} onChange={(e) => setDue(e.target.value)} /></label>
          <button type="button" className="lg-btn--ghost lg-btn--sm" title={noAssign ? 'Tick applications and assessors first.' : undefined} disabled={noAssign} onClick={doAssign}>Give {picked.length} to {assignTo.length} assessor{assignTo.length === 1 ? '' : 's'}</button></div>
      </div>}
      <DataGrid gridId="cgrant:applications" columns={cols} rows={rows} error={problem} onRowClick={(r) => setOpen(r.id)}
        selection={{ selected: picked, onChange: setPicked, rowLabel: (r: any) => r.reference, noun: 'application', nounPlural: 'applications' }}
        empty="No application has been submitted to this round yet. Applications arrive from the resident app once the round opens." />
      {open && <ApplicationDrawer id={open} can={can} lk={lk} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

function ApplicationDrawer({ id, can, lk, onClose, onChanged }: { id: string; can: Can; lk: any; onClose: () => void; onChanged: () => void }) {
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [a, setA] = useState<any>(null); const [hist, setHist] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const load = () => { cgrantApi.application(id).then(setA).catch((e) => setProblem(err(e))); cgrantApi.scoreHistory(id).then(setHist).catch(() => setHist([])); };
  useEffect(() => { load(); }, [id]);
  const decide = async (eligible: boolean) => {
    const note = await confirm.ask({ title: eligible ? 'Confirm it is eligible?' : 'Mark it not eligible?', consequence: eligible ? (a.precheck?.eligible ? 'The system check found nothing against it.' : `The system check found: ${(a.precheck?.reasons || []).join(' ')} Say why it is eligible anyway.`) : 'The applicant is told the reason you give.', confirmLabel: eligible ? 'Eligible' : 'Not eligible', danger: !eligible, reason: { label: 'Note', required: !eligible || !a.precheck?.eligible } });
    if (note !== null) cgrantApi.eligibility(id, { eligible, note }).then((x) => { setA(x); setFlash('Recorded.'); onChanged(); }).catch((e) => setProblem(err(e)));
  };
  if (!a) return <Drawer title="Grant application" onClose={onClose}>{problem ? <div className="lg-err" role="alert">{problem}</div> : <p className="lg-text-muted">Loading.</p>}</Drawer>;
  void lk;
  return (
    <Drawer title={`${a.reference}: ${a.projectTitle}`} subtitle={`${a.organisation}. ${a.statusLabel}`} onClose={onClose} width={860} guided={false}>
      {flashRegion}{confirm.node}{problem && <div className="lg-err" role="alert">{problem}</div>}
      <dl className="lg-itsm__facts">
        <div><dt>Round</dt><dd>{a.program}, {a.round}</dd></div><div><dt>Category</dt><dd>{a.category || 'None'}</dd></div><div><dt>Asked for</dt><dd>{fmtMoney(a.amountRequested)}</dd></div>
        <div><dt>Organisation</dt><dd>{a.organisation} ({String(a.orgType || '').replace('_', ' ')})</dd></div><div><dt>ABN and incorporation</dt><dd>{[a.abn, a.incorporationNumber].filter(Boolean).join(', ') || 'None given'}</dd></div>
        <div><dt>Project dates</dt><dd>{fmtDate(a.projectStart)} to {fmtDate(a.projectEnd)}</dd></div>
        <div><dt>System eligibility check</dt><dd>{a.precheck?.eligible ? 'Nothing against it' : (a.precheck?.reasons || []).join(' ')}</dd></div>
        {a.averageScore != null && <div><dt>Average score</dt><dd>{a.averageScore}%{a.spreadFlagged ? ` (assessors differ by ${a.spread} points)` : ''}</dd></div>}
        {a.moderatedScore != null && <div><dt>Moderated score</dt><dd>{a.moderatedScore}%: {a.moderationReason}</dd></div>}
        {a.decision && <div><dt>Decision</dt><dd>{a.decision}{a.resolutionRef ? `, resolution ${a.resolutionRef}` : ''}</dd></div>}
      </dl>
      {a.summary && <p className="lg-itsm__note lg-mt-3">{a.summary}</p>}
      {can('community.edit') && ['submitted', 'eligible', 'ineligible'].includes(a.status) && <div className="lg-itsm__row lg-mt-2">
        <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => decide(true)}>Eligible</button>
        <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => decide(false)}>Not eligible</button></div>}
      <div className="lg-itsm__section"><h3>Answers</h3>
        {Object.keys(a.answers || {}).length ? <dl className="lg-itsm__facts">{Object.entries(a.answers).map(([k, v]) => <div key={k}><dt>{k.replace(/_/g, ' ')}</dt><dd>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></div>)}</dl> : <p className="lg-fs-md lg-text-muted">No answers to the round's form.</p>}
      </div>
      <div className="lg-itsm__section"><h3>Documents</h3><FileDocuments register="grant_application" recordId={a.id} canEdit={can('community.edit')} title={null} /></div>
      <div className="lg-itsm__section"><h3>Assessors</h3>
        <ul className="lg-itsm__list">{(a.assignments || []).map((s: any) => <li key={s.id}>{s.assessor}: {s.status === 'conflict' ? `declared a conflict (${s.conflictNote}) and is excluded` : s.status === 'scored' ? `scored ${s.weightedScore}%` : s.status === 'declared' ? 'scoring' : 'not started'}{s.dueDate ? `, due ${fmtDate(s.dueDate)}` : ''}</li>)}
          {!(a.assignments || []).length && <li>Not given to an assessor yet.</li>}</ul>
      </div>
      <div className="lg-itsm__section"><h3>Every score and change</h3>
        <ul className="lg-itsm__list">{hist.map((h, i) => <li key={i}>{fmtDateTime(h.changedAt)} {h.assessor}, {h.criterion}: {h.oldScore == null ? '' : `${h.oldScore} to `}{h.newScore}{h.comment ? `. ${h.comment}` : ''}</li>)}{!hist.length && <li>No scores yet.</li>}</ul>
      </div>
      <div className="lg-itsm__section"><h3>History</h3><ul className="lg-itsm__list">{(a.events || []).map((e: any) => <li key={e.id}>{fmtDateTime(e.createdAt)} {e.by ? `${e.by}: ` : ''}{e.note}</li>)}</ul></div>
    </Drawer>
  );
}

// ============================================================================ ASSESSMENT (moderation and decision)
export function GrantAssessment({ can }: { can: Can }) {
  const lk = useLookups();
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [rounds, setRounds] = useState<any[]>([]); const [roundId, setRoundId] = useState('');
  const [m, setM] = useState<any>(null); const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [route, setRoute] = useState<'delegate' | 'council'>('delegate'); const [meeting, setMeeting] = useState(''); const [resolution, setResolution] = useState('');
  useEffect(() => { cgrantApi.rounds().then((r) => { const x = r.filter((y: any) => ['assessing', 'decided', 'finalised', 'closed'].includes(y.status)); setRounds(x); setRoundId(pickRound(x, ['assessing'])); }).catch((e) => setProblem(err(e))); }, []);
  const load = () => { if (roundId) cgrantApi.moderation(roundId).then((x) => { setM(x); setRoute(x.round.approvalRoute); setProblem(null); }).catch((e) => { setM(null); setProblem(err(e)); }); };
  useEffect(() => { load(); }, [roundId]);
  const moderate = async (a: any) => {
    const score = await confirm.ask({ title: `Moderated score for ${a.reference}`, consequence: `The assessors average ${a.averageScore ?? 'nothing yet'}%. Type the moderated percentage, or leave it empty to clear it. The next question asks why.`, confirmLabel: 'Next', reason: { label: 'Moderated score (%)', type: 'number', required: false, initial: a.moderatedScore ?? '' } });
    if (score === null) return;
    const why = await confirm.ask({ title: 'Why?', consequence: 'Kept with the scores, for the audit.', confirmLabel: 'Record', reason: { label: 'Reason' } });
    if (why !== null) cgrantApi.moderate(a.id, { moderatedScore: score === '' ? null : Number(score), reason: why }).then(() => { setFlash('Moderated.'); load(); }).catch((e) => setProblem(err(e)));
  };
  const recommend = async (a: any, rec: string) => {
    let amt: string | null = null; let note: string | null = '';
    if (rec === 'partial') { amt = await confirm.ask({ title: `Part funding for ${a.reference}`, consequence: `They asked for ${fmtMoney(a.amountRequested)}.`, confirmLabel: 'Next', reason: { label: 'Amount', type: 'number' } }); if (amt === null) return; }
    if (rec !== 'fund') { note = await confirm.ask({ title: 'Why?', consequence: 'For the decision maker and the applicant.', confirmLabel: 'Recommend', reason: { label: 'Reason' } }); if (note === null) return; }
    cgrantApi.recommend(a.id, { recommendation: rec, amount: amt ? Number(amt) : undefined, note }).then(() => { setFlash('Recommendation recorded.'); load(); }).catch((e) => setProblem(err(e)));
  };
  const decide = async () => {
    const ok = await confirm.ask({ title: 'Approve the ranked list as recommended?', consequence: `Every application is decided as recommended: ${m.applications.filter((a: any) => a.recommendation && a.recommendation !== 'not_fund').length} funded, ${fmtMoney(m.budget.recommended)} of the ${fmtMoney(m.budget.total)} budget. Approved applications become award offers.`, confirmLabel: 'Approve the list' });
    if (ok === null) return;
    (route === 'council' ? cgrantApi.resolution(roundId, { govMeetingId: meeting, resolutionRef: resolution }) : cgrantApi.approve(roundId, {}))
      .then((r) => { setFlash(`Decided. ${r.approved} award offer${r.approved === 1 ? '' : 's'} made; set their terms under Grant Funding.`); load(); }).catch((e) => setProblem(err(e)));
  };
  const noCouncil = route === 'council' && (!meeting || !resolution.trim());
  const cols: GridCol[] = m ? [
    { key: 'position', label: 'Rank', align: 'right' }, { key: 'reference', label: 'Reference' }, { key: 'organisation', label: 'Organisation' },
    { key: 'amountRequested', label: 'Asked for', align: 'right', render: (r: any) => fmtMoney(r.amountRequested) },
    ...m.applications.reduce((acc: string[], a: any) => { for (const s of a.assessors) if (!acc.includes(s.assessor)) acc.push(s.assessor); return acc; }, []).map((name: string) => ({
      key: `as:${name}`, label: name, align: 'right' as const, render: (r: any) => { const s = r.assessors.find((x: any) => x.assessor === name); return !s ? '' : s.status === 'conflict' ? 'Conflict' : s.weightedScore != null ? `${s.weightedScore}%` : 'Not yet'; } })),
    { key: 'averageScore', label: 'Average %', align: 'right' },
    { key: 'spread', label: 'Spread', render: (r: any) => (r.spreadFlagged ? <StatusChip label={`${r.spread} points`} tone="warning" /> : r.spread ?? '') },
    { key: 'moderatedScore', label: 'Moderated %', align: 'right' },
    { key: 'recommendation', label: 'Recommendation', render: (r: any) => (r.recommendation ? `${REC[r.recommendation] || r.recommendation}${r.recommendedAmount ? `, ${fmtMoney(r.recommendedAmount)}` : ''}` : '') },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={r.statusLabel} tone={toneOfApp(r.status)} />, value: (r: any) => r.statusLabel },
  ] : [];
  const actions: GridAction[] = [
    { label: 'Open', onClick: (r: any) => setOpen(r.id) },
    { label: 'Moderate', onClick: moderate, hide: (r: any) => !['assessed', 'recommended', 'not_recommended', 'in_assessment'].includes(r.status) },
    { label: 'Recommend in full', onClick: (r: any) => recommend(r, 'fund'), hide: (r: any) => !['assessed', 'recommended', 'not_recommended'].includes(r.status) },
    { label: 'Recommend in part', onClick: (r: any) => recommend(r, 'partial'), hide: (r: any) => !['assessed', 'recommended', 'not_recommended'].includes(r.status) },
    { label: 'Do not recommend', onClick: (r: any) => recommend(r, 'not_fund'), hide: (r: any) => !['assessed', 'recommended', 'not_recommended'].includes(r.status) },
  ];
  return (
    <div>{flashRegion}{confirm.node}
      <div className="lg-itsm__filters"><label>Round<select className="lg-input" value={roundId} onChange={(e) => setRoundId(e.target.value)}>{rounds.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.statusLabel})</option>)}</select></label></div>
      <p className="lg-fs-md lg-text-muted">For the panel chair: every assessor's score side by side. A spread above the round's threshold is flagged; moderate it with a reason. Assessors with a conflict are left out of every figure.</p>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {m && <>
        <div className="lg-itsm__tiles">
          <div className="lg-itsm__tile"><b>{fmtMoney(m.budget.total)}</b><span>Budget</span></div>
          <div className="lg-itsm__tile"><b>{fmtMoney(m.budget.recommended)}</b><span>Recommended</span></div>
          <div className="lg-itsm__tile"><b>{fmtMoney(m.budget.remaining)}</b><span>{m.budget.over ? 'Over the budget' : 'Left'}</span></div>
          {m.budget.byCategory.map((c: any) => <div key={c.id} className="lg-itsm__tile"><b>{fmtMoney(c.recommended)}</b><span>{c.name}, of {fmtMoney(c.budget)}{c.over ? ' (over)' : ''}</span></div>)}
        </div>
        <DataGrid gridId="cgrant:moderation" columns={cols} rows={m.applications} error={null} actions={actions} onRowClick={(r) => setOpen(r.id)}
          empty="No application in this round has reached assessment yet. Give eligible applications to assessors under Grant Applications." />
        {m.round.status === 'assessing' && <div className="lg-itsm__card lg-mt-3"><h3>The decision</h3>
          <div className="lg-itsm__row">
            <label className="lg-fs-md"><input type="radio" checked={route === 'delegate'} onChange={() => setRoute('delegate')} /> By a delegate</label>
            <label className="lg-fs-md"><input type="radio" checked={route === 'council'} onChange={() => setRoute('council')} /> By council resolution</label>
            {route === 'council' && <><select aria-label="Council meeting" className="lg-input" value={meeting} onChange={(e) => setMeeting(e.target.value)}><option value="">Choose the meeting</option>{(lk?.meetings || []).map((g: any) => <option key={g.id} value={g.id}>{g.reference} {g.title} {fmtDate(g.meetingDate)}</option>)}</select>
              <input aria-label="Resolution number" className="lg-input" placeholder="Resolution number" value={resolution} onChange={(e) => setResolution(e.target.value)} /></>}
            {((route === 'delegate' && can('community.grantapprove')) || (route === 'council' && can('community.grants'))) && <button type="button" className="lg-btn" title={noCouncil ? 'Choose the meeting and give the resolution number.' : undefined} disabled={noCouncil} onClick={decide}>Approve the ranked list</button>}
            {route === 'delegate' && !can('community.grantapprove') && <span className="lg-fs-md lg-text-muted">The delegate (Approve community grants) makes this decision.</span>}
          </div></div>}
      </>}
      {open && <ApplicationDrawer id={open} can={can} lk={lk} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

// ============================================================================ FUNDING
export function GrantFunding({ can }: { can: Can }) {
  const [rounds, setRounds] = useState<any[]>([]); const [roundId, setRoundId] = useState('');
  const [rows, setRows] = useState<any[]>([]); const [budget, setBudget] = useState<any>(null); const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  useEffect(() => { cgrantApi.rounds().then((r) => { setRounds(r); const d = r.find((x: any) => ['decided', 'finalised'].includes(x.status)) || r[0]; if (d) setRoundId(d.id); }).catch((e) => setProblem(err(e))); }, []);
  const load = () => { if (!roundId) return; cgrantApi.awards({ roundId }).then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e))); cgrantApi.budget(roundId).then(setBudget).catch(() => setBudget(null)); };
  useEffect(() => { load(); }, [roundId]);
  const journal = () => cgrantApi.journalText(roundId).then((t) => { const u = URL.createObjectURL(new Blob([t], { type: 'text/csv' })); const a = document.createElement('a'); a.href = u; a.download = 'community-grants-journal.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(u), 3000); setFlash('Journal downloaded.'); }).catch((e) => setProblem(err(e)));
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' }, { key: 'organisation', label: 'Organisation' }, { key: 'projectTitle', label: 'Project' },
    { key: 'amount', label: 'Awarded', align: 'right', render: (r: any) => fmtMoney(r.amount) }, { key: 'paid', label: 'Paid', align: 'right', render: (r: any) => fmtMoney(r.paid) },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={AWARD[r.status] || r.status} tone={r.status === 'cancelled' ? 'bad' : r.status === 'offered' ? 'waiting' : 'good'} />, value: (r: any) => AWARD[r.status] || r.status },
    { key: 'acquittalDue', label: 'Acquittal due', render: (r: any) => <span>{fmtDate(r.acquittalDue)}{r.acquittalOverdue ? <> <StatusChip label="Overdue" tone="bad" /></> : null}</span> },
    { key: 'reportsToReview', label: 'Reports to review', align: 'right' },
  ];
  return (
    <div>{flashRegion}
      <div className="lg-itsm__filters"><label>Round<select className="lg-input" value={roundId} onChange={(e) => setRoundId(e.target.value)}>{rounds.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.statusLabel})</option>)}</select></label>
        <button type="button" className="lg-btn--ghost" onClick={journal}>Download the journal for the finance system</button></div>
      {budget && <div className="lg-itsm__tiles">
        <div className="lg-itsm__tile"><b>{fmtMoney(budget.totalBudget)}</b><span>Budget</span></div>
        <div className="lg-itsm__tile"><b>{fmtMoney(budget.committed)}</b><span>Committed</span></div>
        <div className="lg-itsm__tile"><b>{fmtMoney(budget.available)}</b><span>Available</span></div>
        <div className="lg-itsm__tile"><b>{fmtMoney(budget.paid)}</b><span>Paid</span></div>
        <div className="lg-itsm__tile"><b>{fmtMoney(budget.refundsRaised)}</b><span>Refunds raised</span></div>
        <div className="lg-itsm__tile"><b>{budget.reconciles ? 'Yes' : 'No'}</b><span>Agrees with the Grants register and the bills</span></div>
      </div>}
      <DataGrid gridId="cgrant:awards" columns={cols} rows={rows} error={problem} onRowClick={(r) => setOpen(r.id)}
        empty="No award has been made in this round yet. Awards are offered when the ranked list is approved under Grant Assessment." />
      {open && <AwardDrawer id={open} can={can} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

function AwardDrawer({ id, can, onClose, onChanged }: { id: string; can: Can; onClose: () => void; onChanged: () => void }) {
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [w, setW] = useState<any>(null); const [problem, setProblem] = useState<string | null>(null);
  const [ms, setMs] = useState<any[]>([]); const [conditions, setConditions] = useState(''); const [acq, setAcq] = useState('');
  const [preview, setPreview] = useState<string>('');
  const load = () => cgrantApi.award(id).then((x) => { setW(x); setMs(x.milestones.length ? x.milestones.map((m: any) => ({ ...m, dueDate: m.dueDate ? String(m.dueDate).slice(0, 10) : '' })) : [{ name: 'On signing the agreement', amount: x.amount, dueDate: '', requiresReport: false }]); setConditions(x.conditions || ''); setAcq(x.acquittalDue ? String(x.acquittalDue).slice(0, 10) : ''); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, [id]);
  const run = (p: Promise<any>, msg: string) => p.then((x) => { if (x && x.id) setW(x); else load(); setFlash(msg); onChanged(); }).catch((e) => setProblem(err(e)));
  const total = useMemo(() => ms.reduce((t, m) => t + Number(m.amount || 0), 0), [ms]);
  if (!w) return <Drawer title="Grant award" onClose={onClose}>{problem ? <div className="lg-err" role="alert">{problem}</div> : <p className="lg-text-muted">Loading.</p>}</Drawer>;
  const fixed = !!w.agreementIssuedAt;
  const review = async (r: any, decision: string) => {
    const note = await confirm.ask({ title: decision === 'accept' ? `Accept the ${r.kind}?` : `Return the ${r.kind}?`, consequence: decision === 'accept' && r.kind === 'acquittal' ? `Paid ${fmtMoney(w.paid)}; they say they spent ${fmtMoney(r.amountSpent)}. Any money not spent is invoiced back to the organisation.` : decision === 'accept' ? 'The organisation is told.' : 'Say what is missing; the organisation can send it again.', confirmLabel: decision === 'accept' ? 'Accept' : 'Return', reason: { label: 'Note', required: decision !== 'accept' } });
    if (note !== null) run(cgrantApi.review(r.id, { decision, note }), decision === 'accept' ? 'Accepted.' : 'Returned to the organisation.');
  };
  const wrongTotal = Math.abs(total - w.amount) > 0.009;
  return (
    <Drawer title={`${w.reference}: ${w.organisation}`} subtitle={`${w.projectTitle}. ${AWARD[w.status] || w.status}`} onClose={onClose} width={860} guided={false}>
      {flashRegion}{confirm.node}{problem && <div className="lg-err" role="alert">{problem}</div>}
      <dl className="lg-itsm__facts">
        <div><dt>Awarded</dt><dd>{fmtMoney(w.amount)}</dd></div><div><dt>Paid</dt><dd>{fmtMoney(w.paid)}</dd></div><div><dt>Still to pay</dt><dd>{fmtMoney(w.remaining)}</dd></div>
        <div><dt>Application</dt><dd>{w.applicationReference}</dd></div><div><dt>In the Grants register</dt><dd>{w.grantReference || 'When the agreement is issued'}</dd></div>
        <div><dt>Agreement</dt><dd>{w.agreementAcceptedAt ? `Accepted ${fmtDateTime(w.agreementAcceptedAt)}` : w.agreementIssuedAt ? `Issued ${fmtDateTime(w.agreementIssuedAt)}, waiting for the organisation` : 'Not issued'}</dd></div>
      </dl>
      <div className="lg-itsm__section"><h3>Payments</h3>
        {ms.map((m, i) => (
          <div key={m.id || i} className="lg-itsm__row lg-mb-1">
            <input aria-label="Payment" className="lg-input" readOnly={fixed} value={m.name} onChange={(e) => setMs(ms.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <input aria-label="Amount" type="number" className="lg-input" readOnly={fixed} value={m.amount} onChange={(e) => setMs(ms.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
            <DateInput aria-label="On or after" value={m.dueDate || ''} onChange={(e) => setMs(ms.map((x, j) => (j === i ? { ...x, dueDate: e.target.value } : x)))} />
            <label className="lg-fs-md"><input type="checkbox" disabled={fixed} checked={!!m.requiresReport} onChange={(e) => setMs(ms.map((x, j) => (j === i ? { ...x, requiresReport: e.target.checked } : x)))} /> After a progress report</label>
            {m.status === 'paid' ? <span className="lg-fs-md">Paid on bill {m.billNumber}, {fmtDate(m.paidAt)}</span>
              : fixed && can('community.grantpay') && ['accepted', 'active'].includes(w.status) && m.id ? <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => run(cgrantApi.pay(m.id), `${m.name} paid through Accounts Payable.`)}>Pay</button>
              : !fixed ? <button type="button" className="lg-itsm__link-btn" onClick={() => setMs(ms.filter((_, j) => j !== i))}>Remove</button> : null}
          </div>))}
        {!fixed && <>
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setMs([...ms, { name: '', amount: 0, dueDate: '', requiresReport: false }])}>Add a payment</button>
          <p className="lg-fs-md lg-mt-2">The payments add up to {fmtMoney(total)}{wrongTotal ? `, not the ${fmtMoney(w.amount)} awarded` : ''}.</p>
          <div className="lg-itsm__form lg-mt-2">
            <div className="lg-itsm__wide"><label className="lg-label" htmlFor="cg-cond">Conditions</label><textarea id="cg-cond" className="lg-input" rows={3} value={conditions} onChange={(e) => setConditions(e.target.value)} /></div>
            <div><label className="lg-label" htmlFor="cg-acq">Acquittal due</label><DateInput id="cg-acq" value={acq} onChange={(e) => setAcq(e.target.value)} /></div>
          </div>
          <div className="lg-itsm__row lg-mt-2">
            <button type="button" className="lg-btn--ghost" title={wrongTotal ? 'The payments must add up to the award.' : undefined} disabled={wrongTotal} onClick={() => run(cgrantApi.terms(id, { milestones: ms, conditions, acquittalDue: acq || undefined }), 'Terms saved.')}>Save the terms</button>
            <button type="button" className="lg-btn" title={wrongTotal ? 'The payments must add up to the award.' : undefined} disabled={wrongTotal} onClick={() => cgrantApi.terms(id, { milestones: ms, conditions, acquittalDue: acq || undefined }).then(() => run(cgrantApi.issue(id), 'Agreement issued. The organisation can accept it in the app.'))}>Issue the funding agreement</button>
          </div>
        </>}
      </div>
      {fixed && <div className="lg-itsm__section"><h3>The agreement</h3>
        <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => cgrantApi.agreementText(id).then(setPreview).catch((e) => setProblem(err(e)))}>Show the agreement</button>
        {preview && <iframe title="Funding agreement" className="lg-itsm__map" sandbox="" srcDoc={preview} />}
      </div>}
      <div className="lg-itsm__section"><h3>Reports and acquittal</h3>
        <ul className="lg-itsm__list">{w.reports.map((r: any) => <li key={r.id}><b>{r.kind === 'acquittal' ? 'Acquittal' : 'Progress report'}</b>, {fmtDateTime(r.submittedAt)}: {REPORT[r.status] || r.status}{r.amountSpent != null ? `. Spent ${fmtMoney(r.amountSpent)}` : ''}{r.unspentAmount ? `. Unspent ${fmtMoney(r.unspentAmount)}` : ''}{r.refundInvoiceNumber ? `, refund invoice ${r.refundInvoiceNumber}` : ''}
          <div className="lg-itsm__note">{r.body}</div>
          {r.status === 'submitted' && can('community.edit') && <div className="lg-itsm__row lg-mt-1"><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => review(r, 'accept')}>Accept</button><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => review(r, 'return')}>Return</button></div>}</li>)}
          {!w.reports.length && <li>No report yet. The organisation sends reports and the acquittal from the app.</li>}</ul>
        <h3 className="lg-mt-2">Documents</h3><FileDocuments register="grant_application" recordId={w.applicationId} canEdit={can('community.edit')} title={null} />
      </div>
      {can('community.grants') && w.paid === 0 && w.status !== 'cancelled' && <button type="button" className="lg-btn--ghost lg-mt-3" onClick={() => confirm.ask({ title: 'Cancel the award?', consequence: 'Nothing has been paid. The grant in the register is cancelled too.', confirmLabel: 'Cancel the award', danger: true, reason: { label: 'Why' } }).then((r) => { if (r) run(cgrantApi.cancelAward(id, r), 'Award cancelled.'); })}>Cancel the award</button>}
    </Drawer>
  );
}

// ============================================================================ MY WORKSPACE: the assessor
export function MyGrantAssessments() {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => cgrantApi.mine().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' }, { key: 'organisation', label: 'Organisation' }, { key: 'projectTitle', label: 'Project' }, { key: 'round', label: 'Round' },
    { key: 'dueDate', label: 'Due', render: (r: any) => <span>{fmtDate(r.dueDate)}{r.overdue ? <> <StatusChip label="Overdue" tone="bad" /></> : null}</span> },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={r.status === 'scored' ? `Submitted (${r.weightedScore}%)` : r.status === 'conflict' ? 'Conflict declared' : r.status === 'declared' ? 'Scoring' : 'Declare first'} tone={r.status === 'scored' ? 'good' : r.status === 'conflict' ? 'neutral' : 'progress'} />, value: (r: any) => r.status },
  ];
  return (
    <div>
      <p className="lg-fs-md lg-text-muted">Grant applications given to you to assess. Declare any conflict of interest first; with a conflict you cannot open or score the application.</p>
      <DataGrid gridId="me:grant-assessments" columns={cols} rows={rows} error={problem} onRowClick={(r) => setOpen(r.id)}
        empty="No grant application has been given to you to assess. When a panel chair gives you one, it appears here." />
      {open && <AssessDrawer id={open} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

function AssessDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [s, setS] = useState<any>(null); const [problem, setProblem] = useState<string | null>(null);
  const [scores, setScores] = useState<Record<string, { score: string; comment: string }>>({}); const [overall, setOverall] = useState('');
  const take = (x: any) => { setS(x); const m: any = {}; for (const sc of x.scores || []) m[sc.criterionId] = { score: String(sc.score), comment: sc.comment || '' }; setScores(m); setOverall(x.overallComment || ''); };
  useEffect(() => { cgrantApi.open(id).then(take).catch((e) => setProblem(err(e))); }, [id]);
  const declare = async (conflict: boolean) => {
    let note: string | null = '';
    if (conflict) { note = await confirm.ask({ title: 'Declare a conflict of interest?', consequence: 'You will not be able to open or score this application, and you are left out of its figures.', confirmLabel: 'Declare the conflict', danger: true, reason: { label: 'Describe the conflict briefly' } }); if (note === null) return; }
    cgrantApi.declare(id, { conflict, note }).then((x) => { take(x); setFlash(conflict ? 'Conflict recorded. The application is closed to you.' : 'Declared. You can now read and score it.'); onChanged(); }).catch((e) => setProblem(err(e)));
  };
  const save = (submit: boolean) => cgrantApi.score(id, { scores: Object.entries(scores).filter(([, v]) => v.score !== '').map(([criterionId, v]) => ({ criterionId, score: Number(v.score), comment: v.comment })), overallComment: overall, submit })
    .then((x) => { take(x); setFlash(submit ? 'Scores submitted.' : 'Saved.'); onChanged(); }).catch((e) => setProblem(err(e)));
  const download = (doc: any) => cgrantApi.documentBlob(id, doc.id).then((b) => { const u = URL.createObjectURL(b); const a = document.createElement('a'); a.href = u; a.download = doc.fileName; a.click(); setTimeout(() => URL.revokeObjectURL(u), 3000); }).catch((e) => setProblem(err(e)));
  if (!s) return <Drawer title="Grant assessment" onClose={onClose}>{problem ? <div className="lg-err" role="alert">{problem}</div> : <p className="lg-text-muted">Loading.</p>}</Drawer>;
  const app = s.application;
  return (
    <Drawer title={`${s.reference}: ${s.projectTitle}`} subtitle={`${s.organisation}. ${s.round}`} onClose={onClose} width={860} guided={false}>
      {flashRegion}{confirm.node}{problem && <div className="lg-err" role="alert">{problem}</div>}
      {s.status === 'assigned' && <div className="lg-itsm__card"><h3>Conflict of interest</h3>
        <p className="lg-fs-md">Before you read this application: do you, a close relative or an associate have an interest in {s.organisation} or its project, or anything else that could reasonably be seen to affect your assessment?</p>
        <div className="lg-itsm__row"><button type="button" className="lg-btn" onClick={() => declare(false)}>I have no conflict</button><button type="button" className="lg-btn--ghost" onClick={() => declare(true)}>I have a conflict</button></div></div>}
      {s.status === 'conflict' && <p className="lg-itsm__warn">You declared a conflict of interest ({s.conflictNote}), so this application is closed to you.</p>}
      {app && <>
        <dl className="lg-itsm__facts">
          <div><dt>Asked for</dt><dd>{fmtMoney(app.amountRequested)}</dd></div><div><dt>Category</dt><dd>{app.category || 'None'}</dd></div><div><dt>Project dates</dt><dd>{fmtDate(app.projectStart)} to {fmtDate(app.projectEnd)}</dd></div>
        </dl>
        {app.summary && <p className="lg-itsm__note lg-mt-2">{app.summary}</p>}
        <div className="lg-itsm__section"><h3>Answers</h3>{Object.keys(app.answers || {}).length ? <dl className="lg-itsm__facts">{Object.entries(app.answers).map(([k, v]) => <div key={k}><dt>{k.replace(/_/g, ' ')}</dt><dd>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></div>)}</dl> : <p className="lg-fs-md lg-text-muted">No answers to the round's form.</p>}</div>
        <div className="lg-itsm__section"><h3>Documents</h3><ul className="lg-itsm__list">{(app.documents || []).map((d: any) => <li key={d.id}>{d.docTypeLabel}: <button type="button" className="lg-itsm__link-btn" onClick={() => download(d)}>{d.fileName}</button></li>)}{!(app.documents || []).length && <li>No documents.</li>}</ul></div>
        <div className="lg-itsm__section"><h3>Your scores (each out of {s.scoreMax})</h3>
          {(s.criteria || []).map((k: any) => (
            <div key={k.id} className="lg-mb-3"><label className="lg-label" htmlFor={`cg-${k.id}`}>{k.name} (weight {k.weight})</label>{k.description && <p className="lg-fs-sm lg-text-muted">{k.description}</p>}
              <div className="lg-itsm__row"><input id={`cg-${k.id}`} type="number" min={0} max={s.scoreMax} className="lg-input" value={scores[k.id]?.score ?? ''} onChange={(e) => setScores({ ...scores, [k.id]: { score: e.target.value, comment: scores[k.id]?.comment || '' } })} />
                <input aria-label={`Comment on ${k.name}`} className="lg-input" placeholder="Comment" value={scores[k.id]?.comment ?? ''} onChange={(e) => setScores({ ...scores, [k.id]: { score: scores[k.id]?.score ?? '', comment: e.target.value } })} /></div></div>))}
          <label className="lg-label" htmlFor="cg-overall">Overall comment</label><textarea id="cg-overall" className="lg-input" rows={3} value={overall} onChange={(e) => setOverall(e.target.value)} />
          <div className="lg-itsm__row lg-mt-2"><button type="button" className="lg-btn--ghost" onClick={() => save(false)}>Save</button><button type="button" className="lg-btn" onClick={() => save(true)}>{s.status === 'scored' ? 'Resubmit my scores' : 'Submit my scores'}</button>
            {s.weightedScore != null && <span className="lg-fs-md">Your weighted score: {s.weightedScore}%</span>}</div>
        </div>
      </>}
    </Drawer>
  );
}

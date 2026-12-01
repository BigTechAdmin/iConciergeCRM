import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { itsmApi } from './api';
import { fmtDate, fmtDateTime, useFlash, StatusChip, type StatusTone } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { DateInput } from './DateInput';
import { PasswordInput } from './PasswordInput';
/* readCsvFile, not file.text(): an SCCM or Intune export saved from Excel is often not UTF-8. */
import { readCsvFile, encodingNotice } from './csv-encoding.mjs';
import './styles/screens/itsm.css';

/* =============================================================================
 * IT SERVICE MANAGEMENT (build 41): the IT team's workspace.
 *
 * Dashboard, the five record types (incidents, service requests, problems,
 * changes, releases), the change calendar, the IT asset register (CMDB), the
 * catalogue, software installations and the settings. Every dashboard figure
 * opens the list it counts, filtered the same way on the server, so a tile and
 * its list always agree. Requesters use the IT help panel in My Workspace.
 * ===========================================================================*/

export const ITSM_TABS: Array<{ key: string; label: string }> = [
  { key: 'dashboard', label: 'IT Dashboard' },
  { key: 'incidents', label: 'Incidents' },
  { key: 'requests', label: 'Service Requests' },
  { key: 'problems', label: 'Problems' },
  { key: 'changes', label: 'Changes' },
  { key: 'calendar', label: 'Change Calendar' },
  { key: 'releases', label: 'Releases' },
  { key: 'assets', label: 'IT Assets' },
  { key: 'catalogue', label: 'Service Catalogue' },
  { key: 'provisioning', label: 'Software Installations' },
  { key: 'settings', label: 'IT Settings' },
];
const TYPE_OF_TAB: Record<string, string> = { incidents: 'incident', requests: 'service_request', problems: 'problem', changes: 'change', releases: 'release' };
const TYPE_LABEL: Record<string, string> = { incident: 'Incident', service_request: 'Service request', problem: 'Problem', change: 'Change', release: 'Release' };
const PRIORITY: Record<number, string> = { 1: 'P1 Critical', 2: 'P2 High', 3: 'P3 Medium', 4: 'P4 Low' };
const LEVELS = [{ v: 1, l: 'High' }, { v: 2, l: 'Medium' }, { v: 3, l: 'Low' }];
const err = (e: any) => String(e?.message || e);
const toneOf = (r: any): StatusTone => (r.isFinal ? 'neutral' : r.isResolved ? 'good' : r.paused ? 'waiting' : r.status === 'new' || r.status === 'draft' ? 'warning' : 'progress');
const hrsMins = (m: number) => `${Math.floor((m || 0) / 60)}h ${(m || 0) % 60}m`;

type Ctx = { lk: any; can: (p: string) => boolean; reloadLookups: () => void };
const ItsmCtx = createContext<Ctx>({ lk: null, can: () => false, reloadLookups: () => undefined });

export function ItsmWorkspace({ tab = 'dashboard', can }: { tab?: string; can: (p: string) => boolean }) {
  const [lk, setLk] = useState<any>(null);
  const [lkErr, setLkErr] = useState<string | null>(null);
  const loadLk = () => itsmApi.lookups().then((x) => { setLk(x); setLkErr(null); }).catch((e) => setLkErr(err(e)));
  useEffect(() => { loadLk(); }, []);
  const label = ITSM_TABS.find((x) => x.key === tab)?.label || 'IT Dashboard';
  return (
    <ItsmCtx.Provider value={{ lk, can, reloadLookups: loadLk }}>
      <div className="lg-app">
        <ScreenTitleBar {...moduleHeader('IT Service Management', label)} />
        <div className="lg-p-5">
          {lkErr && <div className="lg-err" role="alert">The IT lists could not be loaded. {lkErr}</div>}
          {tab === 'dashboard' && <Dashboard />}
          {TYPE_OF_TAB[tab] && <RecordList key={tab} recordType={TYPE_OF_TAB[tab]} />}
          {tab === 'calendar' && <ChangeCalendar />}
          {tab === 'assets' && <Assets />}
          {tab === 'catalogue' && <Catalogue />}
          {tab === 'provisioning' && <Provisioning />}
          {tab === 'settings' && <Settings />}
        </div>
      </div>
    </ItsmCtx.Provider>
  );
}

// ============================================================================ DASHBOARD
function Dashboard() {
  const [d, setD] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ title: string; filter: any } | null>(null);
  useEffect(() => { itsmApi.dashboard().then(setD).catch((e) => setProblem(err(e))); }, []);
  if (problem) return <div className="lg-err" role="alert">The IT dashboard could not be loaded. {problem}</div>;
  if (!d) return <p className="lg-text-muted">Loading the IT dashboard.</p>;
  if (drill) return <div><button type="button" className="lg-btn--ghost lg-mb-3" onClick={() => setDrill(null)}>Back to the dashboard</button><h2 className="lg-fs-md">{drill.title}</h2><RecordList fixed={drill.filter} /></div>;
  const tile = (key: string, title: string, value: any, filter?: any, sub?: string) => (
    <button key={key} type="button" className="lg-itsm__tile" onClick={() => filter && setDrill({ title, filter })} aria-label={`${title}: ${value}. Open the list.`}>
      <b>{value ?? '0'}</b><span>{title}{sub ? `. ${sub}` : ''}</span>
    </button>
  );
  const pct = (p: any) => (p == null ? 'None yet' : `${p}%`);
  return (
    <div>
      <div className="lg-itsm__tiles">
        {tile('open', 'Open incidents', d.openIncidents.count, d.openIncidents.filter)}
        {d.byPriority.map((p: any) => tile(`p${p.priority}`, `Open ${p.label}`, p.count, p.filter))}
        {tile('sla', 'Service level met', pct(d.slaCompliance.pct), d.slaCompliance.breachedFilter, `${d.slaCompliance.breached} of ${d.slaCompliance.resolved} missed`)}
        {tile('fcr', 'Resolved at first contact', pct(d.firstContact.pct), { recordType: 'incident', closed: 'true' })}
        {tile('reopen', 'Reopened', pct(d.reopenRate.pct), d.reopenRate.filter, `${d.reopenRate.reopened} incidents`)}
        {tile('problems', 'Open problems', d.problemsOpen.count, d.problemsOpen.filter)}
        {tile('chg', 'Changes successful', pct(d.changeSuccess.pct), { recordType: 'change', pirOutcome: 'successful' }, `${d.changeSuccess.reviewed} reviewed`)}
        {tile('warranty', 'Warranties ending in 90 days', d.warrantyExpiring)}
      </div>
      <div className="lg-itsm__cards">
        <Card title="Open incidents by team" rows={d.byGroup.map((g: any) => ({ label: g.name, value: g.n, onClick: () => setDrill({ title: `Open incidents: ${g.name}`, filter: g.filter }) }))} />
        <Card title="Age of open incidents" rows={d.ageing.map((a: any) => ({ label: a.label, value: a.count, onClick: () => setDrill({ title: `Open incidents ${a.label.toLowerCase()} old`, filter: a.filter }) }))} />
        <Card title="Missed service levels by reason" rows={d.breaches.map((b: any) => ({ label: b.label, value: b.n, onClick: () => setDrill({ title: `Missed: ${b.label}`, filter: b.filter }) }))} />
        <Card title="Top categories (90 days)" rows={d.topCategories.map((k: any) => ({ label: k.name, value: k.n, onClick: () => setDrill({ title: `Category: ${k.name}`, filter: k.filter }) }))} />
        <Card title="Changes by status" rows={d.changes.map((x: any) => ({ label: x.label, value: x.n, onClick: () => setDrill({ title: `Changes: ${x.label}`, filter: x.filter }) }))} />
        <Card title="Open changes by risk" rows={d.changeRisks.map((x: any) => ({ label: x.risk, value: x.n, onClick: () => setDrill({ title: `Open ${x.risk} risk changes`, filter: x.filter }) }))} />
        <Card title="Open work per team member" rows={d.demand.map((x: any) => ({ label: `${x.name} (${x.members} member${x.members === 1 ? '' : 's'})`, value: x.perMember ?? x.open, onClick: () => setDrill({ title: `Open work: ${x.name}`, filter: x.filter }) }))} />
        <Card title="Effort by team (90 days)" rows={d.effortByGroup.map((x: any) => ({ label: x.name, value: hrsMins(x.minutes) }))} />
        <Card title="Effort by person (90 days)" rows={d.effortByPerson.map((x: any) => ({ label: x.name, value: hrsMins(x.minutes) }))} />
        <Card title="IT assets by lifecycle" rows={d.assets.map((x: any) => ({ label: x.status.replace('_', ' '), value: `${x.n}` }))} />
        <div className="lg-itsm__card">
          <h3>Incidents opened and resolved (12 weeks)</h3>
          <table className="lg-table lg-table--plain"><thead><tr><th>Week of</th><th>Opened</th><th>Resolved</th></tr></thead>
            <tbody>{d.trend.map((t: any) => <tr key={t.label}><td>{t.label}</td><td>{t.opened}</td><td>{t.resolved}</td></tr>)}</tbody></table>
        </div>
      </div>
    </div>
  );
}
function Card({ title, rows }: { title: string; rows: Array<{ label: string; value: any; onClick?: () => void }> }) {
  return (
    <div className="lg-itsm__card">
      <h3>{title}</h3>
      {!rows.length ? <p className="lg-text-muted lg-fs-md">Nothing to show yet.</p> : (
        <table className="lg-table lg-table--plain"><tbody>
          {rows.map((r, i) => <tr key={i}><td>{r.onClick ? <button type="button" className="lg-itsm__link-btn" onClick={r.onClick}>{r.label}</button> : r.label}</td><td className="lg-text-right">{r.value}</td></tr>)}
        </tbody></table>
      )}
    </div>
  );
}

// ============================================================================ RECORD LIST
function RecordList({ recordType, fixed }: { recordType?: string; fixed?: any }) {
  const { lk } = useContext(ItsmCtx);
  const [rows, setRows] = useState<any[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [f, setF] = useState<any>({ open: 'true' });
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [reload, setReload] = useState(0);
  const q = useMemo(() => (fixed ? { ...fixed } : { ...f, recordType }), [fixed, f, recordType]);
  useEffect(() => { itsmApi.records(q).then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e))); }, [q, reload]);
  const statuses = (lk?.statuses || []).filter((s: any) => s.recordType === recordType);
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' },
    { key: 'title', label: 'Title' },
    ...(recordType ? [] : [{ key: 'recordType', label: 'Type', render: (r: any) => TYPE_LABEL[r.recordType] }]),
    { key: 'priority', label: 'Priority', render: (r: any) => (recordType === 'change' || recordType === 'release' ? (r.risk ? `${r.risk} risk` : '') : PRIORITY[r.priority]), value: (r: any) => r.priority },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={r.statusLabel} tone={toneOf(r)} />, value: (r: any) => r.statusLabel },
    { key: 'group', label: 'Team' }, { key: 'assignee', label: 'Assigned to' }, { key: 'requester', label: 'Requester' }, { key: 'category', label: 'Category' },
    ...(recordType === 'change' ? [{ key: 'windowStart', label: 'Window', render: (r: any) => (r.windowStart ? `${fmtDateTime(r.windowStart)} to ${fmtDateTime(r.windowEnd)}` : 'Not set') }] : []),
    ...(recordType === 'change' || recordType === 'release' ? [] : [{ key: 'resolutionDue', label: 'Resolve by', render: (r: any) => (r.resolutionDue ? <span>{fmtDateTime(r.resolutionDue)}{r.resolutionBreached ? <> <StatusChip label="Missed" tone="bad" /></> : null}</span> : '') }]),
    { key: 'createdAt', label: 'Logged', render: (r: any) => fmtDateTime(r.createdAt) },
  ];
  return (
    <div>
      {!fixed && (
        <div className="lg-itsm__filters">
          <label>Show<select className="lg-input" value={f.open === 'true' ? 'open' : f.closed === 'true' ? 'closed' : 'all'} onChange={(e) => setF({ ...f, open: e.target.value === 'open' ? 'true' : undefined, closed: e.target.value === 'closed' ? 'true' : undefined })}>
            <option value="open">Open</option><option value="closed">Resolved and closed</option><option value="all">All</option></select></label>
          <label>Status<select className="lg-input" value={f.status || ''} onChange={(e) => setF({ ...f, status: e.target.value || undefined })}><option value="">Any</option>{statuses.map((s: any) => <option key={s.code} value={s.code}>{s.label}</option>)}</select></label>
          {recordType !== 'change' && recordType !== 'release' && <label>Priority<select className="lg-input" value={f.priority || ''} onChange={(e) => setF({ ...f, priority: e.target.value || undefined })}><option value="">Any</option>{[1, 2, 3, 4].map((p) => <option key={p} value={p}>{PRIORITY[p]}</option>)}</select></label>}
          <label>Team<select className="lg-input" value={f.groupId || ''} onChange={(e) => setF({ ...f, groupId: e.target.value || undefined })}><option value="">Any</option>{(lk?.teams || []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Search<input className="lg-input" value={f.search || ''} onChange={(e) => setF({ ...f, search: e.target.value || undefined })} placeholder="Reference, title or words" /></label>
        </div>
      )}
      <DataGrid gridId={`itsm:${recordType || 'drill'}`} columns={cols} rows={rows} error={problem} onRowClick={(r) => setOpen(r.id)}
        createLabel={recordType ? `New ${TYPE_LABEL[recordType].toLowerCase()}` : undefined} onCreate={recordType ? () => setCreating(true) : undefined}
        empty={`No ${recordType ? TYPE_LABEL[recordType].toLowerCase() + 's' : 'records'} match these filters. Change the filters, or log a new one.`} />
      {creating && recordType && <RecordForm recordType={recordType} onClose={() => setCreating(false)} onSaved={(id) => { setCreating(false); setReload((x) => x + 1); setOpen(id); }} />}
      {open && <RecordDrawer id={open} onClose={() => setOpen(null)} onChanged={() => setReload((x) => x + 1)} onOpen={setOpen} />}
    </div>
  );
}

// ============================================================================ NEW RECORD
function RecordForm({ recordType, onClose, onSaved, preset }: { recordType: string; onClose: () => void; onSaved: (id: string) => void; preset?: any }) {
  const { lk } = useContext(ItsmCtx);
  const form = useDialogForm();
  const [d, setD] = useState<any>({ impact: 3, urgency: 3, changeType: 'normal', risk: 'medium', channel: 'phone', ...(preset || {}) });
  const [busy, setBusy] = useState(false);
  const [clash, setClash] = useState<any[]>([]);
  const set = (k: string, v: any) => setD((x: any) => ({ ...x, [k]: v }));
  useEffect(() => {
    if (recordType !== 'change' || !d.windowStart || !d.windowEnd) { setClash([]); return; }
    itsmApi.clashes(null, d.windowStart, d.windowEnd).then(setClash).catch(() => setClash([]));
  }, [recordType, d.windowStart, d.windowEnd]);
  const save = async () => {
    setBusy(true);
    try { const r = await itsmApi.create({ ...d, recordType }); onSaved(r.id); } catch (e) { form.fail(err(e)); } finally { setBusy(false); }
  };
  const cats = (lk?.categories || []).filter((c: any) => !c.recordType || c.recordType === recordType);
  return (
    <Drawer title={`New ${TYPE_LABEL[recordType].toLowerCase()}`} onClose={onClose}
      footer={<><button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving.' : 'Save'}</button></>}>
      {form.banner}
      <div className="lg-itsm__form">
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('title')}>Title<RequiredMark /></label>
          <input {...form.require('title', 'A title', d.title)} className="lg-input" value={d.title || ''} onChange={(e) => set('title', e.target.value)} /></div>
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('description')}>Description</label>
          <textarea id={form.id('description')} className="lg-input" rows={4} value={d.description || ''} onChange={(e) => set('description', e.target.value)} /></div>
        <Select label="Category" value={d.categoryId} onChange={(v) => set('categoryId', v)} options={cats.map((c: any) => [c.id, c.name])} />
        <Select label="Requester" value={d.requesterUserId} onChange={(v) => set('requesterUserId', v)} options={(lk?.users || []).map((u: any) => [u.id, u.name])} empty="Me" />
        {recordType !== 'change' && recordType !== 'release' && <>
          <Select label="Impact" value={d.impact} onChange={(v) => set('impact', Number(v))} options={LEVELS.map((x) => [x.v, x.l])} />
          <Select label="Urgency" value={d.urgency} onChange={(v) => set('urgency', Number(v))} options={LEVELS.map((x) => [x.v, x.l])} />
          <Select label="How it came in" value={d.channel} onChange={(v) => set('channel', v)} options={[['phone', 'Phone'], ['email', 'Email'], ['walk_up', 'Walk up'], ['monitoring', 'Monitoring alert'], ['staff', 'IT staff']]} />
          <Select label="Team (leave blank to route by the rules)" value={d.groupId} onChange={(v) => set('groupId', v)} options={(lk?.teams || []).map((t: any) => [t.id, t.name])} />
          <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('location')}>Location</label><input id={form.id('location')} className="lg-input" value={d.location || ''} onChange={(e) => set('location', e.target.value)} /></div>
        </>}
        {recordType === 'incident' && <label className="lg-itsm__wide lg-fs-md"><input type="checkbox" checked={!!d.isMajor} onChange={(e) => set('isMajor', e.target.checked)} /> Major incident (others can be linked to it and close with it)</label>}
        {recordType === 'change' && <>
          <Select label="Change type" value={d.changeType} onChange={(v) => set('changeType', v)} options={[['standard', 'Standard (approved in advance)'], ['normal', 'Normal (CAB approval)'], ['emergency', 'Emergency (CAB approval, fast)']]} />
          <Select label="Risk" value={d.risk} onChange={(v) => set('risk', v)} options={[['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]} />
          <div><label className="lg-label" htmlFor={form.id('ws')}>Window starts</label><input id={form.id('ws')} type="datetime-local" className="lg-input" value={d.windowStart || ''} onChange={(e) => set('windowStart', e.target.value)} /></div>
          <div><label className="lg-label" htmlFor={form.id('we')}>Window ends</label><input id={form.id('we')} type="datetime-local" className="lg-input" value={d.windowEnd || ''} onChange={(e) => set('windowEnd', e.target.value)} /></div>
          {clash.length > 0 && <div className="lg-itsm__wide lg-itsm__warn" role="status">This window overlaps {clash.map((c) => c.reference).join(', ')}. Check the change calendar before going ahead.</div>}
          {[['riskAssessment', 'Risk assessment'], ['implementationPlan', 'Implementation plan'], ['backoutPlan', 'Back-out plan'], ['testPlan', 'Test plan']].map(([k, l]) => (
            <div key={k} className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id(k)}>{l}</label><textarea id={form.id(k)} className="lg-input" rows={3} value={d[k] || ''} onChange={(e) => set(k, e.target.value)} /></div>))}
        </>}
        {recordType === 'release' && <>
          <div><label className="lg-label" htmlFor={form.id('ps')}>Planned start</label><DateInput id={form.id('ps')} value={d.plannedStart || ''} onChange={(e) => set('plannedStart', e.target.value)} /></div>
          <div><label className="lg-label" htmlFor={form.id('pe')}>Planned end</label><DateInput id={form.id('pe')} value={d.plannedEnd || ''} onChange={(e) => set('plannedEnd', e.target.value)} /></div>
        </>}
        {recordType === 'problem' && <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('wa')}>Workaround</label><textarea id={form.id('wa')} className="lg-input" rows={3} value={d.workaround || ''} onChange={(e) => set('workaround', e.target.value)} /></div>}
      </div>
    </Drawer>
  );
}

function Select({ label, value, onChange, options, empty = 'None' }: { label: string; value: any; onChange: (v: string) => void; options: Array<[any, string]>; empty?: string }) {
  const id = useMemo(() => `itsm-sel-${Math.random().toString(36).slice(2)}`, []);
  return (
    <div><label className="lg-label" htmlFor={id}>{label}</label>
      <select id={id} className="lg-input" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{empty}</option>{options.map(([v, l]) => <option key={String(v)} value={v}>{l}</option>)}
      </select></div>
  );
}

// ============================================================================ RECORD DRAWER
function RecordDrawer({ id, onClose, onChanged, onOpen }: { id: string; onClose: () => void; onChanged: () => void; onOpen: (id: string) => void }) {
  const { lk, can } = useContext(ItsmCtx);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [r, setR] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [comment, setComment] = useState(''); const [internal, setInternal] = useState(true); const [mention, setMention] = useState('');
  const [task, setTask] = useState(''); const [minutes, setMinutes] = useState(''); const [linkRef, setLinkRef] = useState(''); const [linkRel, setLinkRel] = useState('related');
  const [kb, setKb] = useState<any[]>([]); const [edit, setEdit] = useState<any>({});
  const load = () => itsmApi.record(id).then((x) => { setR(x); setEdit({}); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, [id]);
  useEffect(() => { if (r?.title && r.recordType !== 'change' && r.recordType !== 'release') itsmApi.suggest(`${r.title} ${r.description || ''}`).then(setKb).catch(() => setKb([])); }, [r?.id]);
  const run = async (fn: () => Promise<any>, msg: string) => { try { const x = await fn(); if (x && x.id) setR(x); else await load(); setFlash(msg); onChanged(); } catch (e) { setProblem(err(e)); } };
  if (!r) return <Drawer title="IT record" onClose={onClose}>{problem ? <div className="lg-err" role="alert">{problem}</div> : <p className="lg-text-muted">Loading.</p>}</Drawer>;
  const editable = can('itsm.edit');
  const st = r.statusInfo || {};
  const move = async (to: any) => {
    const target = (lk?.statuses || []).find((s: any) => s.recordType === r.recordType && s.code === to.code) || {};
    const body: any = { status: to.code };
    if (target.isResolved && ['incident', 'problem', 'service_request'].includes(r.recordType)) {
      const notes = await confirm.ask({ title: `Mark ${r.reference} ${to.label.toLowerCase()}?`, consequence: 'Write how it was resolved. The requester is told.', confirmLabel: to.label, reason: { label: 'How it was resolved', initial: r.resolutionNotes || '' } });
      if (notes === null) return; body.resolutionNotes = notes;
      if ((r.responseBreached || r.resolutionBreached || (r.resolutionDue && new Date(r.resolutionDue) < new Date())) && !r.breachReasonCode && (lk?.breachReasons || []).length) {
        const code = await confirm.ask({ title: 'This record missed its service level', consequence: `Type the code of the reason: ${(lk.breachReasons || []).map((b: any) => `${b.code} (${b.label})`).join(', ')}. Leave it empty if the council does not require one.`, confirmLabel: 'Carry on', reason: { label: 'Breach reason code', required: false } });
        if (code === null) return; if (code) body.breachReasonCode = code;
      }
    } else if ((st.isFinal || st.isResolved) && !target.isFinal && !target.isResolved) {
      const why = await confirm.ask({ title: `Reopen ${r.reference}?`, consequence: 'The record goes back into the queue and the reopen is counted.', confirmLabel: 'Reopen', reason: { label: 'Why it is being reopened' } });
      if (why === null) return; body.reason = why;
    } else if (['cancelled', 'rejected'].includes(to.code)) {
      const why = await confirm.ask({ title: `${to.label}: ${r.reference}?`, consequence: 'This closes the record.', confirmLabel: to.label, danger: true, reason: { label: 'Why' } });
      if (why === null) return; body.reason = why;
    }
    await run(() => itsmApi.status(r.id, body), `${r.reference} is now ${to.label.toLowerCase()}.`);
  };
  const reopen = async () => {
    const why = await confirm.ask({ title: `Reopen ${r.reference}?`, consequence: 'The record goes back to work and the reopen is counted.', confirmLabel: 'Reopen', reason: { label: 'Why it is being reopened' } });
    if (why !== null) await run(() => itsmApi.reopen(r.id, why), `${r.reference} reopened.`);
  };
  const override = async () => {
    const code = await confirm.ask({ title: 'Move outside the allowed moves?', consequence: `Statuses: ${(lk?.statuses || []).filter((s: any) => s.recordType === r.recordType).map((s: any) => s.code).join(', ')}. Type the status code; the next question asks why.`, confirmLabel: 'Next', reason: { label: 'Status code' } });
    if (code === null) return;
    const why = await confirm.ask({ title: 'Why is the record being moved this way?', consequence: 'The reason is kept in the history.', confirmLabel: 'Move it', reason: { label: 'Reason' } });
    if (why === null) return;
    await run(() => itsmApi.status(r.id, { status: code, override: true, overrideReason: why, resolutionNotes: r.resolutionNotes || why }), 'Moved.');
  };
  const saveEdit = () => run(() => itsmApi.update(r.id, edit), 'Saved.');
  const setPriority = async () => {
    const p = await confirm.ask({ title: 'Set the priority by hand?', consequence: 'Type 1, 2, 3 or 4. The service level targets are worked out again.', confirmLabel: 'Next', reason: { label: 'Priority', type: 'number', initial: String(r.priority) } });
    if (p === null) return;
    const why = await confirm.ask({ title: 'Why?', consequence: 'Kept in the history.', confirmLabel: 'Set priority', reason: { label: 'Reason' } });
    if (why === null) return;
    await run(() => itsmApi.update(r.id, { priority: Number(p), priorityReason: why }), 'Priority changed.');
  };
  const addLink = async () => {
    const found = await itsmApi.records({ search: linkRef.trim(), limit: 5 });
    const other = found.find((x: any) => x.reference.toLowerCase() === linkRef.trim().toLowerCase()) || found[0];
    if (!other) { setProblem(`No record matches ${linkRef}.`); return; }
    await run(() => itsmApi.link(r.id, { otherId: other.id, relationship: linkRel }), `Linked to ${other.reference}.`); setLinkRef('');
  };
  const removeLink = async (l: any) => {
    const why = await confirm.ask({ title: `Remove the link to ${l.otherReference}?`, consequence: 'The link is kept in the history as removed.', confirmLabel: 'Remove link', danger: true, reason: { label: 'Why' } });
    if (why !== null) await run(() => itsmApi.unlink(r.id, l.id, why), 'Link removed.');
  };
  const isChange = r.recordType === 'change';
  const noComment = !comment.trim(); const noTask = !task.trim(); const noMinutes = !(Number(minutes) > 0); const noLinkRef = !linkRef.trim();
  const editKeys = Object.keys(edit).length === 0;
  const field = (k: string, label: string, rows = 3) => (
    <div className="lg-itsm__wide" key={k}><label className="lg-label" htmlFor={`itsm-${k}`}>{label}</label>
      <textarea id={`itsm-${k}`} className="lg-input" rows={rows} readOnly={!editable} value={edit[k] ?? r[k] ?? ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></div>
  );
  return (
    <Drawer title={`${r.reference}: ${r.title}`} subtitle={`${TYPE_LABEL[r.recordType]}. ${r.statusLabel}`} onClose={onClose} width={820} guided={false}>
      {flashRegion}{confirm.node}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <dl className="lg-itsm__facts">
        <div><dt>Status</dt><dd><StatusChip label={r.statusLabel} tone={toneOf(r)} /></dd></div>
        {!isChange && r.recordType !== 'release' && <div><dt>Priority</dt><dd>{PRIORITY[r.priority]} {editable && <button type="button" className="lg-itsm__link-btn" onClick={setPriority}>Change</button>}</dd></div>}
        {isChange && <div><dt>Change type and risk</dt><dd>{r.changeType}, {r.risk} risk</dd></div>}
        <div><dt>Team</dt><dd>{r.group || 'None'}</dd></div>
        <div><dt>Assigned to</dt><dd>{r.assignee || 'Nobody yet'}</dd></div>
        <div><dt>Requester</dt><dd>{r.requester}</dd></div>
        <div><dt>Category</dt><dd>{r.category || 'None'}</dd></div>
        {r.responseDue && <div><dt>Respond by</dt><dd>{fmtDateTime(r.responseDue)}{r.responseBreached ? ' (missed)' : r.respondedAt ? ' (met)' : ''}</dd></div>}
        {r.resolutionDue && <div><dt>Resolve by</dt><dd>{fmtDateTime(r.resolutionDue)}{r.resolutionBreached ? ' (missed)' : ''}{r.paused ? ' (clock paused)' : ''}</dd></div>}
        {r.approvalState && <div><dt>Approval</dt><dd>{r.approvalState}</dd></div>}
        {r.parentReference && <div><dt>Part of</dt><dd><button type="button" className="lg-itsm__link-btn" onClick={() => onOpen(r.parentId)}>{r.parentReference}</button></dd></div>}
        {r.catalogueItem && <div><dt>Ordered</dt><dd>{r.catalogueItem}</dd></div>}
        <div><dt>Effort</dt><dd>{hrsMins(r.effortMinutes)}</dd></div>
      </dl>
      {r.description && <p className="lg-itsm__note lg-mt-3">{r.description}</p>}

      {editable && (
        <div className="lg-itsm__section"><h3>Move it on</h3>
          <div className="lg-itsm__row">
            {(r.allowedMoves || []).map((m: any) => <button key={m.code} type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => move(m)}>{m.label}</button>)}
            {can('itsm.reopen') && (st.isFinal || st.isResolved) && r.recordType !== 'change' && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={reopen}>Reopen</button>}
            {can('itsm.admin') && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={override}>Move outside the allowed moves</button>}
          </div>
          <div className="lg-itsm__row lg-mt-2">
            <select aria-label="Team" className="lg-input" value={edit.groupId ?? r.groupId ?? ''} onChange={(e) => setEdit({ ...edit, groupId: e.target.value })}><option value="">No team</option>{(lk?.teams || []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
            <select aria-label="Assigned to" className="lg-input" value={edit.assigneeUserId ?? r.assigneeUserId ?? ''} onChange={(e) => setEdit({ ...edit, assigneeUserId: e.target.value })}><option value="">Nobody</option>{(lk?.users || []).map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
            <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => run(() => itsmApi.assign(r.id, { groupId: edit.groupId ?? r.groupId, assigneeUserId: edit.assigneeUserId ?? r.assigneeUserId ?? null }), 'Assigned.')}>Assign</button>
            <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => run(() => itsmApi.assign(r.id, { groupId: edit.groupId ?? r.groupId, assigneeUserId: null, auto: true }), 'Given to the next available member.')}>Assign by the team's method</button>
            <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => run(() => itsmApi.watch(r.id, true), 'You are watching this record.')}>Watch</button>
            <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => run(() => itsmApi.watch(r.id, false), 'You have stopped watching this record.')}>Stop watching</button>
          </div>
        </div>
      )}

      {r.approvals.length > 0 && (
        <div className="lg-itsm__section"><h3>Approvals</h3>
          <ul className="lg-itsm__list">{r.approvals.map((a: any) => <li key={a.id}>Step {a.step} ({a.rule.replace('_', ' ')}, {a.mode === 'all' ? 'all must approve' : 'any one'}): {a.approver}. <StatusChip label={a.status} tone={a.status === 'approved' ? 'good' : a.status === 'rejected' ? 'bad' : a.status === 'pending' ? 'waiting' : 'neutral'} />{a.decidedBy ? ` by ${a.decidedBy} ${fmtDateTime(a.decidedAt)}` : ''}{a.note ? `: ${a.note}` : ''}</li>)}</ul>
        </div>
      )}

      {(isChange || r.recordType === 'problem' || r.recordType === 'release' || (st.isResolved || st.isFinal)) && (
        <div className="lg-itsm__section"><h3>{isChange ? 'Plan, window and review' : r.recordType === 'problem' ? 'Investigation' : r.recordType === 'release' ? 'Dates' : 'Resolution'}</h3>
          <div className="lg-itsm__form">
            {isChange && <>
              <div><label className="lg-label" htmlFor="itsm-ws">Window starts</label><input id="itsm-ws" type="datetime-local" className="lg-input" readOnly={!editable} value={edit.windowStart ?? (r.windowStart ? String(r.windowStart).slice(0, 16) : '')} onChange={(e) => setEdit({ ...edit, windowStart: e.target.value })} /></div>
              <div><label className="lg-label" htmlFor="itsm-we">Window ends</label><input id="itsm-we" type="datetime-local" className="lg-input" readOnly={!editable} value={edit.windowEnd ?? (r.windowEnd ? String(r.windowEnd).slice(0, 16) : '')} onChange={(e) => setEdit({ ...edit, windowEnd: e.target.value })} /></div>
              {field('riskAssessment', 'Risk assessment')}{field('implementationPlan', 'Implementation plan')}{field('backoutPlan', 'Back-out plan')}{field('testPlan', 'Test plan')}
              <Select label="Post-implementation review outcome" value={edit.pirOutcome ?? r.pirOutcome} onChange={(v) => setEdit({ ...edit, pirOutcome: v })} options={[['successful', 'Successful'], ['partially_successful', 'Partly successful'], ['failed', 'Failed'], ['backed_out', 'Backed out']]} />
              {field('pirNotes', 'Review notes', 2)}
            </>}
            {r.recordType === 'problem' && <>{field('rootCause', 'Root cause')}{field('workaround', 'Workaround')}
              <label className="lg-fs-md"><input type="checkbox" disabled={!editable} checked={edit.knownError ?? r.knownError} onChange={(e) => setEdit({ ...edit, knownError: e.target.checked })} /> Known error</label></>}
            {r.recordType === 'release' && <>
              <div><label className="lg-label" htmlFor="itsm-ps">Planned start</label><DateInput id="itsm-ps" value={edit.plannedStart ?? (r.plannedStart ? String(r.plannedStart).slice(0, 10) : '')} onChange={(e) => setEdit({ ...edit, plannedStart: e.target.value })} /></div>
              <div><label className="lg-label" htmlFor="itsm-pe">Planned end</label><DateInput id="itsm-pe" value={edit.plannedEnd ?? (r.plannedEnd ? String(r.plannedEnd).slice(0, 10) : '')} onChange={(e) => setEdit({ ...edit, plannedEnd: e.target.value })} /></div></>}
            {!isChange && r.recordType !== 'release' && field('resolutionNotes', 'Resolution notes')}
          </div>
          {editable && <button type="button" className="lg-btn lg-mt-2" title={editKeys ? 'Change something first.' : undefined} disabled={editKeys} onClick={saveEdit}>Save changes</button>}
        </div>
      )}

      {r.recordType === 'incident' && editable && (
        <div className="lg-itsm__section"><h3>Major incident and supplier</h3>
          <div className="lg-itsm__row">
            <label className="lg-fs-md"><input type="checkbox" checked={edit.isMajor ?? r.isMajor} onChange={(e) => setEdit({ ...edit, isMajor: e.target.checked })} /> Major incident</label>
            <select aria-label="Supplier" className="lg-input" value={edit.supplierId ?? r.supplierId ?? ''} onChange={(e) => setEdit({ ...edit, supplierId: e.target.value || null })}><option value="">No supplier</option>{(lk?.suppliers || []).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            <input aria-label="Supplier reference" className="lg-input" placeholder="Supplier's reference" value={edit.supplierReference ?? r.supplierReference ?? ''} onChange={(e) => setEdit({ ...edit, supplierReference: e.target.value })} />
            {r.supplierId && !r.supplierRespondedAt && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => run(() => itsmApi.update(r.id, { supplierResponded: true }), 'Supplier response recorded.')}>The supplier has responded</button>}
            <button type="button" className="lg-btn--ghost lg-btn--sm" title={editKeys ? 'Change something first.' : undefined} disabled={editKeys} onClick={saveEdit}>Save</button>
          </div>
          {r.children.length > 0 && <><p className="lg-fs-md lg-mt-2">Linked incidents (they are resolved with this one and each requester is told):</p>
            <ul className="lg-itsm__list">{r.children.map((k: any) => <li key={k.id}><button type="button" className="lg-itsm__link-btn" onClick={() => onOpen(k.id)}>{k.reference}</button> {k.title}, {k.requester}. {k.status}</li>)}</ul></>}
        </div>
      )}

      {kb.length > 0 && editable && (
        <div className="lg-itsm__section"><h3>Knowledge that may help</h3>
          <ul className="lg-itsm__list">{kb.map((a) => <li key={a.id}><b>{a.articleNumber} {a.title}</b> {a.summary}
            <div className="lg-itsm__row lg-mt-1"><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => run(() => itsmApi.linkArticle(r.id, { articleId: a.id }), 'Article linked.')}>Link</button>
              <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => run(() => itsmApi.linkArticle(r.id, { articleId: a.id, asSolution: true }), 'Used as the solution.')}>Use as the solution</button></div></li>)}</ul>
        </div>
      )}
      {r.knowledge.length > 0 && <div className="lg-itsm__section"><h3>Linked articles</h3><ul className="lg-itsm__list">{r.knowledge.map((a: any) => <li key={a.id}>{a.articleNumber} {a.title}{a.usedAsSolution ? ' (the solution)' : ''}</li>)}</ul></div>}

      <div className="lg-itsm__section"><h3>Tasks</h3>
        {r.tasks.length === 0 ? <p className="lg-text-muted lg-fs-md">No tasks.</p> : (
          <ul className="lg-itsm__list">{r.tasks.map((t: any) => <li key={t.id}>Stage {t.stage}: {t.title} <StatusChip label={t.status} tone={t.status === 'done' ? 'good' : t.status === 'waiting' ? 'neutral' : t.status === 'cancelled' ? 'neutral' : 'progress'} /> {t.owner || t.group || ''}{t.dueDate ? `, due ${fmtDate(t.dueDate)}` : ''}
            {editable && t.status === 'open' && <> <button type="button" className="lg-itsm__link-btn" onClick={() => run(() => itsmApi.setTask(r.id, t.id, { status: 'done' }), 'Task done.')}>Done</button></>}</li>)}</ul>)}
        {editable && <div className="lg-itsm__row lg-mt-2"><input aria-label="New task" className="lg-input" value={task} onChange={(e) => setTask(e.target.value)} placeholder="A task for this record" />
          <button type="button" className="lg-btn--ghost lg-btn--sm" title={noTask ? 'Type the task first.' : undefined} disabled={noTask} onClick={() => run(() => itsmApi.addTask(r.id, { title: task }), 'Task added.').then(() => setTask(''))}>Add task</button></div>}
      </div>

      {editable && (
        <div className="lg-itsm__section"><h3>Links and configuration items</h3>
          <ul className="lg-itsm__list">{r.links.map((l: any) => <li key={l.id}>{l.label} <button type="button" className="lg-itsm__link-btn" onClick={() => onOpen(l.otherId)}>{l.otherReference}</button> {l.otherTitle} ({l.otherStatus}) <button type="button" className="lg-itsm__link-btn" onClick={() => removeLink(l)}>Remove</button></li>)}
            {r.cis.map((c: any) => <li key={c.id}>Affects {c.ciNumber} {c.name} ({c.class})</li>)}</ul>
          <div className="lg-itsm__row lg-mt-2">
            <select aria-label="Relationship" className="lg-input" value={linkRel} onChange={(e) => setLinkRel(e.target.value)}>
              <option value="related">Related to</option><option value="duplicate_of">Duplicate of</option><option value="caused_by">Caused by problem</option><option value="fixed_by">Fixed by change</option><option value="released_in">Released in</option></select>
            <input aria-label="Reference of the other record" className="lg-input" value={linkRef} onChange={(e) => setLinkRef(e.target.value)} placeholder="INC-00012" />
            <button type="button" className="lg-btn--ghost lg-btn--sm" title={noLinkRef ? 'Type the other record\'s reference first.' : undefined} disabled={noLinkRef} onClick={addLink}>Link</button>
          </div>
        </div>
      )}

      <div className="lg-itsm__section"><h3>Conversation</h3>
        <ul className="lg-itsm__list">{r.comments.map((c: any) => <li key={c.id}><div className={c.isInternal ? 'lg-itsm__internal' : 'lg-itsm__public'}><b>{c.author}</b> {fmtDateTime(c.createdAt)}{c.isInternal ? ' (internal note)' : ' (the requester sees this)'}<div className="lg-itsm__note">{c.body}</div></div></li>)}</ul>
        <textarea aria-label="Comment" className="lg-input lg-mt-2" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
        <div className="lg-itsm__row lg-mt-2">
          {editable && <label className="lg-fs-md"><input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal note</label>}
          {editable && internal && <select aria-label="Mention a colleague" className="lg-input" value={mention} onChange={(e) => setMention(e.target.value)}><option value="">Mention nobody</option>{(lk?.users || []).map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}
          <button type="button" className="lg-btn--ghost lg-btn--sm" title={noComment ? 'Write the comment first.' : undefined} disabled={noComment}
            onClick={() => run(() => itsmApi.comment(r.id, { body: comment, isInternal: internal, mentions: mention ? [mention] : [] }), 'Comment added.').then(() => { setComment(''); setMention(''); })}>Add comment</button>
        </div>
      </div>

      {editable && (
        <div className="lg-itsm__section"><h3>Time</h3>
          <ul className="lg-itsm__list">{r.time.map((t: any) => <li key={t.id}>{fmtDate(t.workDate)} {t.by}: {t.minutes} minutes{t.note ? `, ${t.note}` : ''}</li>)}</ul>
          <div className="lg-itsm__row lg-mt-2"><input aria-label="Minutes" type="number" min={1} className="lg-input" value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="Minutes" />
            <button type="button" className="lg-btn--ghost lg-btn--sm" title={noMinutes ? 'Type the minutes first.' : undefined} disabled={noMinutes} onClick={() => run(() => itsmApi.logTime(r.id, { minutes: Number(minutes) }), 'Time recorded.').then(() => setMinutes(''))}>Record time</button></div>
        </div>
      )}

      {r.provisioning.length > 0 && <div className="lg-itsm__section"><h3>Software installation</h3><ul className="lg-itsm__list">{r.provisioning.map((p: any) => <li key={p.id}>{p.software} on {p.device || 'the device'}: {p.status} through {p.target}{p.lastError ? `. ${p.lastError}` : ''}</li>)}</ul></div>}

      <div className="lg-itsm__section"><h3>History</h3>
        <ul className="lg-itsm__list">{r.history.map((h: any) => <li key={h.id}>{fmtDateTime(h.createdAt)} {h.by ? `${h.by}: ` : ''}{h.note}</li>)}</ul>
      </div>
    </Drawer>
  );
}

// ============================================================================ CHANGE CALENDAR
function ChangeCalendar() {
  const [d, setD] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => itsmApi.calendar().then(setD).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  if (problem) return <div className="lg-err" role="alert">The change calendar could not be loaded. {problem}</div>;
  if (!d) return <p className="lg-text-muted">Loading the change calendar.</p>;
  const days = new Map<string, any[]>();
  for (const c of d.changes) { const k = String(c.windowStart).slice(0, 10); days.set(k, [...(days.get(k) || []), c]); }
  return (
    <div>
      <p className="lg-fs-md lg-text-muted">Changes with a window from {fmtDate(d.from)} to {fmtDate(d.to)}. A change whose window overlaps another is flagged, and flagged again when they touch the same configuration item.</p>
      {!d.changes.length && <p className="lg-text-muted">No change has a window in this period.</p>}
      {[...days.entries()].map(([day, list]) => (
        <div key={day} className="lg-itsm__cal-day"><h4>{fmtDate(day)}</h4>
          <ul className="lg-itsm__list">{list.map((c: any) => <li key={c.id}><button type="button" className="lg-itsm__link-btn" onClick={() => setOpen(c.id)}>{c.reference}</button> {c.title}. {fmtDateTime(c.windowStart)} to {fmtDateTime(c.windowEnd)}. {c.changeType}, {c.risk} risk. <StatusChip label={c.statusLabel} tone="progress" />
            {c.clashes.length > 0 && <div className="lg-itsm__warn lg-mt-1">Overlaps {c.clashes.map((x: any) => `${x.reference}${x.sameCi ? ' (same configuration item)' : ''}`).join(', ')}</div>}</li>)}</ul>
        </div>
      ))}
      {open && <RecordDrawer id={open} onClose={() => setOpen(null)} onChanged={load} onOpen={setOpen} />}
    </div>
  );
}

// ============================================================================ ASSETS (CMDB)
function Assets() {
  const { lk, can } = useContext(ItsmCtx);
  const [rows, setRows] = useState<any[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [f, setF] = useState<any>({});
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<any | null>(null);
  const [importing, setImporting] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => { itsmApi.cis(f).then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e))); }, [f, reload]);
  const cols: GridCol[] = [
    { key: 'ciNumber', label: 'Reference' }, { key: 'name', label: 'Name' }, { key: 'class', label: 'Class' },
    { key: 'status', label: 'Lifecycle', render: (r: any) => <StatusChip label={r.status.replace('_', ' ')} tone={r.status === 'deployed' ? 'good' : r.status === 'in_repair' ? 'warning' : r.status === 'retired' || r.status === 'disposed' ? 'neutral' : 'progress'} />, value: (r: any) => r.status },
    { key: 'serialNumber', label: 'Serial number' }, { key: 'assignedTo', label: 'Used by' }, { key: 'owner', label: 'Owner' },
    { key: 'warrantyExpires', label: 'Warranty ends', render: (r: any) => fmtDate(r.warrantyExpires) }, { key: 'fixedAssetNumber', label: 'Fixed asset' }, { key: 'openRecords', label: 'Open records', align: 'right' },
  ];
  const assets = can('itsm.assets');
  return (
    <div>
      <div className="lg-itsm__filters">
        <label>Class<select className="lg-input" value={f.classId || ''} onChange={(e) => setF({ ...f, classId: e.target.value || undefined })}><option value="">Any</option>{(lk?.classes || []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Lifecycle<select className="lg-input" value={f.status || ''} onChange={(e) => setF({ ...f, status: e.target.value || undefined })}><option value="">Any</option>{['on_order', 'in_stock', 'deployed', 'in_repair', 'retired', 'disposed'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select></label>
        <label>Warranty ending within<select className="lg-input" value={f.warrantyDays || ''} onChange={(e) => setF({ ...f, warrantyDays: e.target.value || undefined })}><option value="">Any time</option><option value="30">30 days</option><option value="90">90 days</option></select></label>
        <label>Search<input className="lg-input" value={f.search || ''} onChange={(e) => setF({ ...f, search: e.target.value || undefined })} placeholder="Name, serial or tag" /></label>
        {assets && <button type="button" className="lg-btn--ghost" onClick={() => setImporting(true)}>Import from SCCM, Intune or a CSV</button>}
      </div>
      <DataGrid gridId="itsm:cmdb" columns={cols} rows={rows} error={problem} onRowClick={(r) => setOpen(r.id)}
        createLabel={assets ? 'New configuration item' : undefined} onCreate={assets ? () => setEditing({}) : undefined}
        empty="No IT asset matches. Add one, or import the council's devices from an SCCM or Intune export." />
      {editing && <CiForm initial={editing} onClose={() => setEditing(null)} onSaved={(id) => { setEditing(null); setReload((x) => x + 1); setOpen(id); }} />}
      {open && <CiDrawer id={open} onClose={() => setOpen(null)} onEdit={(c) => { setOpen(null); setEditing(c); }} onChanged={() => setReload((x) => x + 1)} onOpen={setOpen} />}
      {importing && <ImportDrawer onClose={() => setImporting(false)} onDone={() => setReload((x) => x + 1)} />}
    </div>
  );
}

function CiForm({ initial, onClose, onSaved }: { initial: any; onClose: () => void; onSaved: (id: string) => void }) {
  const { lk } = useContext(ItsmCtx);
  const form = useDialogForm();
  const [d, setD] = useState<any>({ criticality: 'medium', ...initial, attributes: initial.attributes || {} });
  const [busy, setBusy] = useState(false);
  const [assetQ, setAssetQ] = useState(''); const [assetHits, setAssetHits] = useState<any[]>([]);
  const set = (k: string, v: any) => setD((x: any) => ({ ...x, [k]: v }));
  const cls = (lk?.classes || []).find((c: any) => c.id === d.classId);
  const save = async () => { setBusy(true); try { const r = await itsmApi.saveCi(d); onSaved(r.id); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } };
  const fromAsset = async (a: any) => { if (!d.classId) { form.fail('Choose the class first.', 'classId'); return; } setBusy(true); try { const r = await itsmApi.fromFixedAsset({ fixedAssetId: a.id, classId: d.classId, serialNumber: d.serialNumber }); onSaved(r.id); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } };
  const text = (k: string, l: string, type = 'text') => <div key={k}><label className="lg-label" htmlFor={form.id(k)}>{l}</label><input id={form.id(k)} type={type} className="lg-input" value={d[k] ?? ''} onChange={(e) => set(k, e.target.value)} /></div>;
  return (
    <Drawer title={d.id ? `Edit ${d.ci_number || d.ciNumber || 'configuration item'}` : 'New configuration item'} onClose={onClose}
      footer={<><button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving.' : 'Save'}</button></>}>
      {form.banner}
      <div className="lg-itsm__form">
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label><input {...form.require('name', 'A name', d.name)} className="lg-input" value={d.name || ''} onChange={(e) => set('name', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('classId')}>Class<RequiredMark /></label>
          <select {...form.require('classId', 'A class', d.classId)} className="lg-input" value={d.classId || ''} onChange={(e) => set('classId', e.target.value)}><option value="">Choose</option>{(lk?.classes || []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <Select label="Criticality" value={d.criticality} onChange={(v) => set('criticality', v || 'medium')} options={[['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['critical', 'Critical']]} />
        {text('serialNumber', 'Serial number')}{text('assetTag', 'Asset tag')}{text('manufacturer', 'Manufacturer')}{text('model', 'Model')}{text('deviceName', 'Device name (as SCCM and Intune know it)')}{text('entraDeviceId', 'Entra device ID')}
        <Select label="Owner" value={d.ownerUserId} onChange={(v) => set('ownerUserId', v)} options={(lk?.users || []).map((u: any) => [u.id, u.name])} />
        <Select label="Used by" value={d.assignedUserId} onChange={(v) => set('assignedUserId', v)} options={(lk?.users || []).map((u: any) => [u.id, u.name])} />
        {text('location', 'Location')}{text('cost', 'Cost', 'number')}
        <div><label className="lg-label" htmlFor={form.id('pd')}>Purchased</label><DateInput id={form.id('pd')} value={d.purchaseDate || ''} onChange={(e) => set('purchaseDate', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('we')}>Warranty ends</label><DateInput id={form.id('we')} value={d.warrantyExpires || ''} onChange={(e) => set('warrantyExpires', e.target.value)} /></div>
        <Select label="Supplier" value={d.supplierId} onChange={(v) => set('supplierId', v)} options={(lk?.suppliers || []).map((s: any) => [s.id, s.name])} />
        <Select label="Contract" value={d.contractId} onChange={(v) => set('contractId', v)} options={(lk?.contracts || []).filter((c: any) => !d.supplierId || c.supplierId === d.supplierId).map((c: any) => [c.id, c.name])} />
        {cls?.kind === 'licence' && text('licenceEntitlements', 'Licences owned', 'number')}
        {(cls?.attributes || []).map((a: any) => (
          <div key={a.key}><label className="lg-label" htmlFor={form.id(`a-${a.key}`)}>{a.label}</label>
            {a.type === 'choice' ? <select id={form.id(`a-${a.key}`)} className="lg-input" value={d.attributes[a.key] ?? ''} onChange={(e) => set('attributes', { ...d.attributes, [a.key]: e.target.value })}><option value="">None</option>{(a.options || []).map((o: string) => <option key={o} value={o}>{o}</option>)}</select>
              : a.type === 'yesno' ? <input id={form.id(`a-${a.key}`)} type="checkbox" checked={!!d.attributes[a.key]} onChange={(e) => set('attributes', { ...d.attributes, [a.key]: e.target.checked })} />
              : <input id={form.id(`a-${a.key}`)} type={a.type === 'number' ? 'number' : a.type === 'date' ? 'date' : 'text'} className="lg-input" value={d.attributes[a.key] ?? ''} onChange={(e) => set('attributes', { ...d.attributes, [a.key]: e.target.value })} />}
          </div>))}
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('notes')}>Notes</label><textarea id={form.id('notes')} className="lg-input" rows={3} value={d.notes || ''} onChange={(e) => set('notes', e.target.value)} /></div>
      </div>
      {!d.id && (
        <div className="lg-itsm__section"><h3>Or make it from a fixed asset</h3>
          <p className="lg-fs-md lg-text-muted">The fixed asset register keeps the cost and depreciation; the configuration item points at it.</p>
          <div className="lg-itsm__row"><input aria-label="Find a fixed asset" className="lg-input" value={assetQ} onChange={(e) => setAssetQ(e.target.value)} placeholder="Asset number or name" />
            <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => itsmApi.fixedAssets(assetQ).then(setAssetHits).catch((e) => form.fail(err(e)))}>Find</button></div>
          <ul className="lg-itsm__list">{assetHits.map((a) => <li key={a.id}>{a.assetNumber} {a.name} <button type="button" className="lg-itsm__link-btn" onClick={() => fromAsset(a)}>Use this asset</button></li>)}</ul>
        </div>
      )}
    </Drawer>
  );
}

function CiDrawer({ id, onClose, onEdit, onChanged, onOpen }: { id: string; onClose: () => void; onEdit: (c: any) => void; onChanged: () => void; onOpen: (id: string) => void }) {
  const { can } = useContext(ItsmCtx);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [c, setC] = useState<any>(null); const [g, setG] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [rel, setRel] = useState({ kind: 'runs_on', other: '' });
  const [hits, setHits] = useState<any[]>([]);
  const load = () => Promise.all([itsmApi.ci(id), itsmApi.graph(id)]).then(([a, b]) => { setC(a); setG(b); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, [id]);
  const run = async (fn: () => Promise<any>, msg: string) => { try { await fn(); await load(); setFlash(msg); onChanged(); } catch (e) { setProblem(err(e)); } };
  if (!c) return <Drawer title="Configuration item" onClose={onClose}>{problem ? <div className="lg-err" role="alert">{problem}</div> : <p className="lg-text-muted">Loading.</p>}</Drawer>;
  const assets = can('itsm.assets');
  const lifecycle = async (m: any) => {
    let note: string | null = '';
    if (['retired', 'disposed'].includes(m.code)) { note = await confirm.ask({ title: `${m.label}: ${c.ci_number}?`, consequence: 'Say why. If other items depend on it you are asked to confirm.', confirmLabel: m.label, danger: true, reason: { label: 'Why' } }); if (note === null) return; }
    try { await itsmApi.ciStatus(c.id, { status: m.code, note }); await load(); setFlash(`Now ${m.label.toLowerCase()}.`); onChanged(); }
    catch (e: any) {
      if (/Confirm/.test(err(e))) {
        const ok = await confirm.ask({ title: 'Other items depend on this', consequence: err(e), confirmLabel: `${m.label} anyway`, danger: true });
        if (ok !== null) await run(() => itsmApi.ciStatus(c.id, { status: m.code, note, confirmDependants: true }), `Now ${m.label.toLowerCase()}.`);
      } else setProblem(err(e));
    }
  };
  const noOther = !rel.other;
  return (
    <Drawer title={`${c.ci_number}: ${c.name}`} subtitle={`${c.class_name}. ${c.statusLabel}`} onClose={onClose} width={820} guided={false}
      headerActions={assets ? <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => onEdit({ id: c.id, ciNumber: c.ci_number, name: c.name, classId: c.class_id, serialNumber: c.serial_number, assetTag: c.asset_tag, manufacturer: c.manufacturer, model: c.model, location: c.location, ownerUserId: c.owner_user_id, assignedUserId: c.assigned_user_id, attributes: c.attributes, cost: c.cost, purchaseDate: c.purchase_date ? String(c.purchase_date).slice(0, 10) : '', poId: c.po_id, apInvoiceId: c.ap_invoice_id, fixedAssetId: c.fixed_asset_id, supplierId: c.supplier_id, contractId: c.contract_id, warrantyExpires: c.warranty_expires ? String(c.warranty_expires).slice(0, 10) : '', licenceEntitlements: c.licence_entitlements, criticality: c.criticality, deviceName: c.device_name, entraDeviceId: c.entra_device_id, notes: c.notes })}>Edit</button> : undefined}>
      {flashRegion}{confirm.node}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <dl className="lg-itsm__facts">
        <div><dt>Serial number</dt><dd>{c.serial_number || 'None'}</dd></div><div><dt>Used by</dt><dd>{c.assigned_to || 'Nobody'}</dd></div><div><dt>Owner</dt><dd>{c.owner || 'None'}</dd></div>
        <div><dt>Model</dt><dd>{[c.manufacturer, c.model].filter(Boolean).join(' ') || 'None'}</dd></div><div><dt>Warranty ends</dt><dd>{fmtDate(c.warranty_expires) || 'None'}</dd></div><div><dt>Criticality</dt><dd>{c.criticality}</dd></div>
        <div><dt>Fixed asset</dt><dd>{c.fixed_asset_number ? `${c.fixed_asset_number} ${c.fixed_asset_name}` : 'Not capitalised'}</dd></div><div><dt>Purchase order and invoice</dt><dd>{[c.po_number, c.invoice_number].filter(Boolean).join(', ') || 'None'}</dd></div>
        <div><dt>Supplier and contract</dt><dd>{[c.supplier_name, c.contract_number].filter(Boolean).join(', ') || 'None'}</dd></div>
        {c.licence && <div><dt>Licences</dt><dd>{c.licence.used} used of {c.licence.entitlements ?? 'unlimited'}{c.licence.overAllocated ? ' (over allocated)' : ''}</dd></div>}
      </dl>
      {assets && <div className="lg-itsm__section"><h3>Lifecycle</h3><div className="lg-itsm__row">{c.allowedMoves.map((m: any) => <button key={m.code} type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => lifecycle(m)}>{m.label}</button>)}</div></div>}
      <div className="lg-itsm__section"><h3>Dependency map</h3>
        {g && <DependencyMap g={g} onOpen={onOpen} />}
        {g && <p className="lg-fs-md lg-mt-2">If this fails: {g.impact.affected.length} item{g.impact.affected.length === 1 ? '' : 's'} affected, {g.impact.users} people using them, {g.impact.services.length} catalogue service{g.impact.services.length === 1 ? '' : 's'} ({g.impact.services.map((s: any) => s.name).join(', ') || 'none'}), {g.impact.openRecords.length} open record{g.impact.openRecords.length === 1 ? '' : 's'}.</p>}
        <ul className="lg-itsm__list">{c.relations.map((x: any) => <li key={x.id}>{x.label} <button type="button" className="lg-itsm__link-btn" onClick={() => onOpen(x.otherId)}>{x.otherNumber}</button> {x.otherName}{assets && <> <button type="button" className="lg-itsm__link-btn" onClick={() => run(() => itsmApi.unrelate(c.id, x.id), 'Relationship removed.')}>Remove</button></>}</li>)}</ul>
        {assets && <div className="lg-itsm__row lg-mt-2">
          <select aria-label="Relationship" className="lg-input" value={rel.kind} onChange={(e) => setRel({ ...rel, kind: e.target.value })}><option value="runs_on">Runs on</option><option value="depends_on">Depends on</option><option value="connected_to">Connected to</option><option value="used_by">Used by</option><option value="installed_on">Installed on</option></select>
          <input aria-label="Find the other item" className="lg-input" placeholder="Find the other item" onChange={(e) => e.target.value.length > 1 ? itsmApi.cis({ search: e.target.value, limit: 10 }).then(setHits).catch(() => setHits([])) : setHits([])} />
          <select aria-label="The other item" className="lg-input" value={rel.other} onChange={(e) => setRel({ ...rel, other: e.target.value })}><option value="">Choose</option>{hits.filter((h) => h.id !== c.id).map((h) => <option key={h.id} value={h.id}>{h.ciNumber} {h.name}</option>)}</select>
          <button type="button" className="lg-btn--ghost lg-btn--sm" title={noOther ? 'Choose the other item first.' : undefined} disabled={noOther} onClick={() => run(() => itsmApi.relate(c.id, { kind: rel.kind, otherId: rel.other }), 'Related.')}>Add relationship</button>
        </div>}
      </div>
      <div className="lg-itsm__section"><h3>Records</h3><ul className="lg-itsm__list">{c.records.map((x: any) => <li key={x.id}>{x.reference} {x.title}. {x.status}</li>)}{!c.records.length && <li>No IT record names this item.</li>}</ul></div>
      <div className="lg-itsm__section"><h3>History</h3><ul className="lg-itsm__list">{c.events.map((e: any, i: number) => <li key={i}>{fmtDateTime(e.at)} {e.by ? `${e.by}: ` : ''}{e.note || e.kind}{e.to ? ` (${e.from || 'new'} to ${e.to})` : ''}</li>)}</ul></div>
    </Drawer>
  );
}

/** A simple radial picture: the item in the middle, its neighbours around it. Every node is a button. */
function DependencyMap({ g, onOpen }: { g: any; onOpen: (id: string) => void }) {
  const W = 760, H = 420, cx = W / 2, cy = H / 2;
  const others = g.nodes.filter((n: any) => n.id !== g.centre);
  const pos = new Map<string, { x: number; y: number }>([[g.centre, { x: cx, y: cy }]]);
  others.forEach((n: any, i: number) => { const a = (2 * Math.PI * i) / Math.max(1, others.length); const rad = others.length > 10 ? 170 : 140; pos.set(n.id, { x: cx + rad * Math.cos(a), y: cy + rad * Math.sin(a) }); });
  return (
    <svg className="lg-itsm__map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Dependency map: ${g.nodes.length} items and ${g.edges.length} relationships`}>
      {g.edges.map((e: any) => { const a = pos.get(e.from), b = pos.get(e.to); if (!a || !b) return null; return <g key={e.id}><line className="lg-itsm__map-edge" x1={a.x} y1={a.y} x2={b.x} y2={b.y} /><text className="lg-itsm__map-kind" x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 4}>{e.label}</text></g>; })}
      {g.nodes.map((n: any) => { const p = pos.get(n.id)!; return (
        <g key={n.id} role="button" tabIndex={0} aria-label={`${n.ciNumber} ${n.name}`} onClick={() => n.id !== g.centre && onOpen(n.id)} onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && n.id !== g.centre) onOpen(n.id); }}>
          <circle className={`lg-itsm__map-node${n.id === g.centre ? ' lg-itsm__map-node--centre' : ''}${n.openRecords ? ' lg-itsm__map-node--open' : ''}`} cx={p.x} cy={p.y} r={n.id === g.centre ? 30 : 22} />
          <text className="lg-itsm__map-label" x={p.x} y={p.y + 4}>{n.ciNumber}</text>
          <text className="lg-itsm__map-kind" x={p.x} y={p.y + (n.id === g.centre ? 44 : 36)}>{String(n.name).slice(0, 24)}</text>
        </g>); })}
    </svg>
  );
}

function ImportDrawer({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { lk } = useContext(ItsmCtx);
  const form = useDialogForm();
  const [csv, setCsv] = useState(''); const [name, setName] = useState('');
  const [source, setSource] = useState('csv'); const [classId, setClassId] = useState('');
  const [res, setRes] = useState<any>(null); const [busy, setBusy] = useState(false); const [enc, setEnc] = useState<string>('');
  const go = async (dryRun: boolean) => { setBusy(true); try { const r = await itsmApi.importCis({ csv, source, classId: classId || undefined, dryRun }); setRes(r); if (!dryRun) onDone(); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } };
  const noFile = !csv;
  return (
    <Drawer title="Import IT assets" onClose={onClose} footer={<><button type="button" className="lg-btn--ghost" onClick={onClose}>Close</button>
      <button type="button" className="lg-btn--ghost" title={noFile ? 'Choose a file first.' : busy ? 'Working.' : undefined} disabled={noFile || busy} onClick={() => go(true)}>Preview</button>
      <button type="button" className="lg-btn" title={noFile ? 'Choose a file first.' : busy ? 'Working.' : undefined} disabled={noFile || busy} onClick={() => go(false)}>Import</button></>}>
      {form.banner}
      <p className="lg-fs-md">Export the devices from Microsoft Configuration Manager (a device collection, exported to CSV), from Microsoft Intune (Devices, All devices, Export), or use your own spreadsheet saved as CSV. Rows are matched on serial number, so importing the same file again updates rather than duplicates. Nothing is deleted. Preview first: it changes nothing.</p>
      <div className="lg-itsm__form">
        <Select label="Where the file came from" value={source} onChange={(v) => setSource(v || 'csv')} options={[['csv', 'The council\'s own CSV'], ['sccm', 'Configuration Manager (SCCM) export'], ['intune', 'Intune export']]} empty="The council's own CSV" />
        <Select label="Class when the file does not say" value={classId} onChange={setClassId} options={(lk?.classes || []).filter((c: any) => c.kind === 'hardware').map((c: any) => [c.id, c.name])} empty="Laptop" />
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('file')}>File</label>
          <input id={form.id('file')} type="file" accept=".csv,text/csv" onChange={async (e) => { const fl = e.target.files?.[0]; if (!fl) return; setName(fl.name); const got = await readCsvFile(fl); setCsv(got.text); setEnc(encodingNotice(got) || ''); setRes(null); }} /> {name}{enc && <span className="lg-fs-sm lg-text-muted"> {enc}</span>}</div>
      </div>
      {res && <div className="lg-itsm__section" role="status"><h3>{res.dryRun ? 'Preview: nothing has changed yet' : 'Imported'}</h3>
        <p className="lg-fs-md">{res.rows} rows. {res.added} {res.dryRun ? 'would be added' : 'added'}, {res.updated} {res.dryRun ? 'would be updated' : 'updated'}, {res.skipped} skipped.</p>
        {res.unmatchedUsers.length > 0 && <p className="lg-fs-md">People not matched to a sign in (the device is kept, with nobody using it): {res.unmatchedUsers.slice(0, 20).join(', ')}{res.unmatchedUsers.length > 20 ? ' and more' : ''}.</p>}
        {res.errors.length > 0 && <ul className="lg-itsm__list">{res.errors.slice(0, 50).map((e: any, i: number) => <li key={i}>Row {e.row}: {e.message}</li>)}</ul>}</div>}
    </Drawer>
  );
}

// ============================================================================ CATALOGUE
function Catalogue() {
  return (
    <div>
      <p className="lg-fs-md lg-text-muted">What staff can order from IT in My Workspace. Each item can ask its own questions (a Form Builder form), needs the approvals you set (a named person, a role, the requester's line manager, the asset owner or the licence owner; each step any one or all), and runs its fulfilment tasks in stages. Software items install through Configuration Manager or Intune when that is switched on.</p>
      <ConfigTable kind="services" title="Services" fields={[['code', 'Code', 'text', true], ['name', 'Name', 'text', true], ['description', 'Description', 'textarea'], ['sortOrder', 'Order', 'number'], ['isActive', 'In use', 'bool']]} />
      <ConfigTable kind="items" title="Items" fields={[['serviceId', 'Service', 'service', true], ['code', 'Code', 'text', true], ['name', 'Name', 'text', true], ['description', 'Description', 'textarea'], ['itemType', 'Kind', ['standard', 'software']], ['formKey', 'Questions (Form Builder form)', 'form'], ['categoryId', 'Category', 'category'], ['groupId', 'Team', 'team'], ['approvalRules', 'Approval steps (JSON)', 'json'], ['fulfilment', 'Fulfilment tasks (JSON)', 'json'], ['costNote', 'Cost note', 'text'], ['isActive', 'In use', 'bool']]} />
      <ConfigTable kind="software" title="Software" fields={[['code', 'Code', 'text', true], ['name', 'Name', 'text', true], ['publisher', 'Publisher', 'text'], ['ownerUserId', 'Licence owner', 'user'], ['licenceCiId', 'Licence configuration item (its ID)', 'text'], ['sccmCollectionId', 'SCCM collection ID', 'text'], ['sccmAppName', 'SCCM application name', 'text'], ['intuneAppId', 'Intune app ID', 'text'], ['intuneGroupId', 'Intune group ID', 'text'], ['isActive', 'In use', 'bool']]} />
    </div>
  );
}

// ============================================================================ PROVISIONING
function Provisioning() {
  const { can } = useContext(ItsmCtx);
  const [rows, setRows] = useState<any[]>([]); const [s, setS] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => Promise.all([itsmApi.provisioning(), itsmApi.settings()]).then(([a, b]) => { setRows(a); setS(b); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' }, { key: 'software', label: 'Software' }, { key: 'device', label: 'Device' }, { key: 'requester', label: 'Requester' },
    { key: 'target', label: 'Through' }, { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={r.status} tone={r.status === 'installed' ? 'good' : r.status === 'failed' ? 'bad' : r.status === 'manual' ? 'warning' : 'progress'} />, value: (r: any) => r.status },
    { key: 'attempts', label: 'Attempts', align: 'right' }, { key: 'lastError', label: 'Last problem' }, { key: 'updatedAt', label: 'Updated', render: (r: any) => fmtDateTime(r.updatedAt) },
  ];
  const actions: GridAction[] = [{ label: 'Try again now', onClick: (r: any) => itsmApi.retryProvision(r.id).then(() => { setFlash('Tried again.'); load(); }).catch((e) => setProblem(err(e))), hide: (r: any) => ['installed', 'cancelled'].includes(r.status) || !can('itsm.edit') }];
  return (
    <div>
      {flashRegion}
      {s && <p className="lg-fs-md"><b>Mode in use:</b> {s.provisioningModeLabel}. {can('itsm.admin') && <button type="button" className="lg-itsm__link-btn" onClick={() => itsmApi.testProvisioning().then((t) => setFlash(t.message, t.ok ? 'ok' : 'fail')).catch((e) => setProblem(err(e)))}>Test the connection</button>}</p>}
      <DataGrid gridId="itsm:provisioning" columns={cols} rows={rows} error={problem} actions={actions}
        empty="No software has been ordered for installation yet. An approved software request appears here until it is installed." />
    </div>
  );
}

// ============================================================================ SETTINGS
function Settings() {
  const { can, reloadLookups } = useContext(ItsmCtx);
  const admin = can('itsm.admin');
  return (
    <div>
      {!admin && <p className="lg-fs-md lg-text-muted">You can see the IT settings. Changing them needs the IT Service Management administrator permission.</p>}
      <GeneralSettings admin={admin} />
      <Teams admin={admin} />
      <ConfigTable kind="categories" title="Categories" onSaved={reloadLookups} fields={[['code', 'Code', 'text', true], ['name', 'Name', 'text', true], ['recordType', 'Record type', ['', 'incident', 'service_request', 'problem', 'change', 'release']], ['groupId', 'Team it goes to', 'team'], ['sortOrder', 'Order', 'number'], ['isActive', 'In use', 'bool']]} />
      <ConfigTable kind="slaPolicies" title="Service level targets" fields={[['recordType', 'Record type', ['incident', 'service_request', 'problem']], ['priority', 'Priority', 'number', true], ['responseAmount', 'Respond within', 'number'], ['responseUnit', 'Unit', ['business_hours', 'calendar_hours', 'business_days', 'calendar_days']], ['resolutionAmount', 'Resolve within', 'number'], ['resolutionUnit', 'Unit', ['business_hours', 'calendar_hours', 'business_days', 'calendar_days']], ['warnPct', 'Warn at (% of the time)', 'number'], ['isActive', 'In use', 'bool']]} />
      <ConfigTable kind="routingRules" title="Routing rules (first match wins)" fields={[['sortOrder', 'Order', 'number'], ['recordType', 'Record type', ['', 'incident', 'service_request', 'problem', 'change', 'release']], ['categoryId', 'Category', 'category'], ['ciClassId', 'Asset class', 'class'], ['locationContains', 'Location contains', 'text'], ['toGroupId', 'Send to team', 'team', true], ['setPriority', 'Set priority', 'number'], ['isActive', 'In use', 'bool']]} />
      <ConfigTable kind="triggers" title="Triggers" fields={[['name', 'Name', 'text', true], ['recordType', 'Record type', ['', 'incident', 'service_request', 'problem', 'change', 'release']], ['field', 'When this field', ['status_code', 'priority', 'group_id', 'assignee_user_id', 'category_id']], ['op', 'Does this', ['changes', 'equals', 'not_equals']], ['value', 'Value', 'text'], ['action', 'Then', ['assign_group', 'set_priority', 'notify_lead', 'notify_watchers', 'add_task']], ['actionValue', 'With', 'text'], ['isActive', 'In use', 'bool']]} />
      <ConfigTable kind="statuses" title="Statuses" fields={[['recordType', 'Record type', ['incident', 'service_request', 'problem', 'change', 'release']], ['code', 'Code', 'text', true], ['label', 'Label', 'text', true], ['isResolved', 'Counts as resolved', 'bool'], ['isFinal', 'Closes the record', 'bool'], ['pausesClock', 'Pauses the clock', 'bool'], ['sortOrder', 'Order', 'number']]} />
      <ConfigTable kind="transitions" title="Allowed moves between statuses" fields={[['recordType', 'Record type', ['incident', 'service_request', 'problem', 'change', 'release']], ['fromCode', 'From status code', 'text', true], ['toCode', 'To status code', 'text', true]]} />
      <ConfigTable kind="ciClasses" title="Asset classes and their fields" onSaved={reloadLookups} fields={[['code', 'Code', 'text', true], ['name', 'Name', 'text', true], ['kind', 'Kind', ['hardware', 'software', 'licence', 'service', 'network', 'cloud']], ['attributes', 'Fields (JSON: key, label, type, options)', 'json'], ['isActive', 'In use', 'bool']]} />
      <ConfigTable kind="supplierSlas" title="Supplier service levels" fields={[['supplierId', 'Supplier', 'supplier', true], ['contractId', 'Contract', 'contract'], ['responseHours', 'Respond within (hours)', 'number'], ['resolutionHours', 'Resolve within (hours)', 'number'], ['contactEmail', 'Support email', 'text'], ['notes', 'Notes', 'textarea']]} />
    </div>
  );
}

function GeneralSettings({ admin }: { admin: boolean }) {
  const form = useDialogForm();
  const { setFlash, flashRegion } = useFlash();
  const [s, setS] = useState<any>(null); const [d, setD] = useState<any>({}); const [busy, setBusy] = useState(false);
  const load = () => itsmApi.settings().then((x) => { setS(x); setD({}); }).catch((e) => form.fail(err(e)));
  useEffect(() => { load(); }, []);
  if (!s) return <p className="lg-text-muted">Loading the IT settings.</p>;
  const v = (k: string) => d[k] ?? s[k];
  const matrix = d.priorityMatrix || s.priorityMatrix || {};
  const save = async () => { setBusy(true); try { await itsmApi.saveSettings(d); setFlash('Settings saved.'); load(); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } };
  const nothing = Object.keys(d).length === 0;
  return (
    <div className="lg-itsm__card lg-mb-4">
      <h3>General</h3>{flashRegion}{form.banner}
      <div className="lg-itsm__form">
        <Select label="Business hours calendar" value={v('calendarId')} onChange={(x) => setD({ ...d, calendarId: x || null })} options={(s.calendars || []).map((c: any) => [c.id, c.name])} empty="The council's default calendar" />
        <div><label className="lg-label" htmlFor={form.id('ac')}>Close resolved records after (days, 0 is never)</label><input id={form.id('ac')} type="number" min={0} max={90} className="lg-input" readOnly={!admin} value={v('autoCloseDays') ?? 5} onChange={(e) => setD({ ...d, autoCloseDays: Number(e.target.value) })} /></div>
        <Select label="The CAB approves a change when" value={v('cabRule')} onChange={(x) => setD({ ...d, cabRule: x || 'all' })} options={[['all', 'Every member approves'], ['any', 'Any one member approves']]} empty="Every member approves" />
        <Select label="Software is installed" value={v('provisioningMode')} onChange={(x) => setD({ ...d, provisioningMode: x || 'manual' })} options={[['manual', 'By hand (IT gets a task)'], ['sccm', 'Through Configuration Manager (SCCM)'], ['intune', 'Through Intune']]} empty="By hand (IT gets a task)" />
        {v('provisioningMode') === 'sccm' && <>
          <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('su')}>SMS Provider address (https://server)</label><input id={form.id('su')} className="lg-input" readOnly={!admin} value={v('sccmBaseUrl') || ''} onChange={(e) => setD({ ...d, sccmBaseUrl: e.target.value })} /></div>
          <Select label="Sign in with" value={v('sccmAuth')} onChange={(x) => setD({ ...d, sccmAuth: x || 'basic' })} options={[['basic', 'A user name and password'], ['bearer', 'A token']]} empty="A user name and password" />
          <div><label className="lg-label" htmlFor={form.id('un')}>User name (DOMAIN\\user)</label><input id={form.id('un')} className="lg-input" readOnly={!admin} value={v('sccmUsername') || ''} onChange={(e) => setD({ ...d, sccmUsername: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('pw')}>Password or token {s.sccmSecretSet ? '(set; type to replace)' : ''}</label><PasswordInput id={form.id('pw')} aria-label="SCCM password or token" autoComplete="new-password" className="lg-input" readOnly={!admin} value={d.sccmSecret || ''} onChange={(e) => setD({ ...d, sccmSecret: e.target.value })} /></div>
        </>}
        {v('provisioningMode') === 'intune' && <p className="lg-itsm__wide lg-fs-md">Intune uses the council's Microsoft Graph app registration from the email settings. It needs the application permissions DeviceManagementApps.Read.All, Device.Read.All and GroupMember.ReadWrite.All, granted by the council's Microsoft 365 administrator.</p>}
        <p className="lg-itsm__wide lg-fs-md">A breach reason on a missed service level is {s.breachReasonMode === 'required' ? 'required' : 'optional'}: the council's one setting, under Service Requests settings.</p>
      </div>
      <h3 className="lg-mt-3">Priority matrix</h3>
      <table className="lg-itsm__matrix"><thead><tr><th>Impact \ Urgency</th>{LEVELS.map((u) => <th key={u.v}>{u.l}</th>)}</tr></thead>
        <tbody>{LEVELS.map((i) => <tr key={i.v}><th>{i.l}</th>{LEVELS.map((u) => <td key={u.v}>
          <select aria-label={`Impact ${i.l}, urgency ${u.l}`} className="lg-input" disabled={!admin} value={matrix[`${i.v}-${u.v}`] ?? 4} onChange={(e) => setD({ ...d, priorityMatrix: { ...matrix, [`${i.v}-${u.v}`]: Number(e.target.value) } })}>{[1, 2, 3, 4].map((p) => <option key={p} value={p}>{PRIORITY[p]}</option>)}</select></td>)}</tr>)}</tbody></table>
      {admin && <button type="button" className="lg-btn lg-mt-3" title={nothing ? 'Change something first.' : busy ? 'Saving.' : undefined} disabled={nothing || busy} onClick={save}>Save settings</button>}
    </div>
  );
}

function Teams({ admin }: { admin: boolean }) {
  const { lk, reloadLookups } = useContext(ItsmCtx);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const load = () => itsmApi.teams().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const add = async () => { const name = await confirm.ask({ title: 'New IT team', consequence: 'Members, leader and how work is given out are set on the team.', confirmLabel: 'Create team', reason: { label: 'Team name' } }); if (name) itsmApi.saveTeam({ name }).then((t) => { load(); reloadLookups(); setOpen(t); }).catch((e) => setProblem(err(e))); };
  const cols: GridCol[] = [{ key: 'name', label: 'Team' }, { key: 'members', label: 'Members', align: 'right' }, { key: 'leader', label: 'Leader' }, { key: 'assignmentMethod', label: 'Work given out by', render: (r: any) => ({ queue: 'Team queue', round_robin: 'Round robin', least_open: 'Fewest open' } as any)[r.assignmentMethod] }, { key: 'openRecords', label: 'Open records', align: 'right' }];
  return (
    <div className="lg-mb-4">{flashRegion}{confirm.node}
      <h3 className="lg-fs-md">IT teams</h3>
      <DataGrid gridId="itsm:teams" columns={cols} rows={rows} error={problem} onRowClick={(r) => itsmApi.team(r.id).then(setOpen).catch((e) => setProblem(err(e)))}
        createLabel={admin ? 'New IT team' : undefined} onCreate={admin ? add : undefined} empty="No IT team is set up. The three starter teams may have been removed; add one to route work." />
      {open && <TeamDrawer team={open} admin={admin} users={lk?.users || []} onClose={() => setOpen(null)} onSaved={() => { setFlash('Team saved.'); load(); reloadLookups(); }} />}
    </div>
  );
}
function TeamDrawer({ team, admin, users, onClose, onSaved }: { team: any; admin: boolean; users: any[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [members, setMembers] = useState<string[]>((team.members || []).filter((m: any) => m.isActive).map((m: any) => m.userId));
  const [method, setMethod] = useState(team.assignmentMethod || 'least_open'); const [leader, setLeader] = useState(team.leaderUserId || '');
  const [busy, setBusy] = useState(false); const [pick, setPick] = useState('');
  const save = async () => { setBusy(true); try { await itsmApi.saveTeamMembers(team.id, { members, assignmentMethod: method, leaderUserId: leader || null }); onSaved(); onClose(); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } };
  const name = (id: string) => users.find((u) => u.id === id)?.name || (team.members || []).find((m: any) => m.userId === id)?.name || id;
  return (
    <Drawer title={team.name} onClose={onClose} footer={admin ? <><button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving.' : 'Save'}</button></> : undefined}>
      {form.banner}
      <p className="lg-fs-md lg-text-muted">The same team settings the council's request teams use: leave and acting cover are skipped when work is given out.</p>
      <Select label="Work is given out by" value={method} onChange={(v) => setMethod(v || 'least_open')} options={[['queue', 'The team queue (people take it)'], ['round_robin', 'Round robin'], ['least_open', 'Whoever has the fewest open']]} empty="Whoever has the fewest open" />
      <Select label="Team leader (told about missed service levels)" value={leader} onChange={setLeader} options={users.map((u) => [u.id, u.name])} />
      <h3 className="lg-fs-md lg-mt-3">Members</h3>
      <ul className="lg-itsm__list">{members.map((m) => <li key={m}>{name(m)} ({(team.members || []).find((x: any) => x.userId === m)?.openRecords ?? 0} open){admin && <> <button type="button" className="lg-itsm__link-btn" onClick={() => setMembers(members.filter((x) => x !== m))}>Remove</button></>}</li>)}</ul>
      {admin && <div className="lg-itsm__row"><select aria-label="Add a member" className="lg-input" value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose a person</option>{users.filter((u) => !members.includes(u.id)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
        <button type="button" className="lg-btn--ghost lg-btn--sm" title={pick ? undefined : 'Choose a person first.'} disabled={pick === ''} onClick={() => { setMembers([...members, pick]); setPick(''); }}>Add</button></div>}
    </Drawer>
  );
}

// ============================================================================ GENERIC SETTINGS TABLE
type FieldDef = [string, string, string | string[], boolean?];
function ConfigTable({ kind, title, fields, onSaved }: { kind: string; title: string; fields: FieldDef[]; onSaved?: () => void }) {
  const { lk, can } = useContext(ItsmCtx);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const admin = can('itsm.admin');
  const load = () => itsmApi.config(kind).then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, [kind]);
  const lookupName = (type: string, v: any) => {
    if (!v) return '';
    const list = type === 'team' ? lk?.teams : type === 'category' ? lk?.categories : type === 'class' ? lk?.classes : type === 'service' ? lk?.services : type === 'user' ? lk?.users : type === 'supplier' ? lk?.suppliers : type === 'contract' ? lk?.contracts : type === 'form' ? (lk?.forms || []).map((f: any) => ({ id: f.key, name: f.name })) : null;
    return list ? (list.find((x: any) => x.id === v)?.name || v) : v;
  };
  const cols: GridCol[] = fields.filter(([, , t]) => t !== 'json' && t !== 'textarea').slice(0, 7).map(([k, l, t]) => ({
    key: k, label: l, render: (r: any) => (t === 'bool' ? (r[k] ? 'Yes' : 'No') : typeof t === 'string' ? lookupName(t, r[k]) : String(r[k] ?? '').replace(/_/g, ' ')),
  }));
  const remove = async (r: any) => {
    const ok = await confirm.ask({ title: `Remove this ${title.toLowerCase().replace(/s$/, '')}?`, consequence: 'If records use it, it is switched off instead so the history keeps its meaning.', confirmLabel: 'Remove', danger: true });
    if (ok !== null) itsmApi.removeConfig(kind, r.id).then((x) => { setFlash(x.switchedOff ? 'In use, so switched off instead.' : 'Removed.'); load(); onSaved?.(); }).catch((e) => setProblem(err(e)));
  };
  const actions: GridAction[] = admin ? [{ label: 'Edit', onClick: (r: any) => setEdit(r) }, { label: 'Remove', danger: true, onClick: remove }] : [{ label: 'View', onClick: (r: any) => setEdit(r) }];
  return (
    <div className="lg-mb-4">{flashRegion}{confirm.node}
      <h3 className="lg-fs-md">{title}</h3>
      <DataGrid gridId={`itsm:cfg:${kind}`} columns={cols} rows={rows} error={problem} actions={actions} onRowClick={(r) => setEdit(r)}
        createLabel={admin ? 'Add' : undefined} onCreate={admin ? () => setEdit({}) : undefined} empty={`Nothing is set up under ${title.toLowerCase()} yet. Add the first one.`} />
      {edit && <ConfigForm kind={kind} title={title} fields={fields} initial={edit} admin={admin} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setFlash('Saved.'); load(); onSaved?.(); }} />}
    </div>
  );
}
function ConfigForm({ kind, title, fields, initial, admin, onClose, onSaved }: { kind: string; title: string; fields: FieldDef[]; initial: any; admin: boolean; onClose: () => void; onSaved: () => void }) {
  const { lk } = useContext(ItsmCtx);
  const form = useDialogForm();
  const [d, setD] = useState<any>(() => {
    const x: any = { ...initial };
    for (const [k, , t] of fields) if (t === 'json') x[k] = JSON.stringify(initial[k] ?? [], null, 2);
    if (!initial.id) for (const [k, , t] of fields) if (t === 'bool' && x[k] === undefined) x[k] = true;
    return x;
  });
  const [busy, setBusy] = useState(false);
  const opts = (t: string): Array<[any, string]> => {
    const list = t === 'team' ? lk?.teams : t === 'category' ? lk?.categories : t === 'class' ? lk?.classes : t === 'service' ? lk?.services : t === 'user' ? lk?.users : t === 'supplier' ? lk?.suppliers : t === 'contract' ? lk?.contracts : t === 'form' ? (lk?.forms || []).map((f: any) => ({ id: f.key, name: f.name })) : [];
    return (list || []).map((x: any) => [x.id, x.name]);
  };
  const save = async () => {
    setBusy(true);
    try {
      const body: any = { id: initial.id };
      for (const [k, , t] of fields) body[k] = t === 'json' ? JSON.parse(d[k] || '[]') : t === 'number' ? (d[k] === '' || d[k] == null ? null : Number(d[k])) : d[k];
      await itsmApi.saveConfig(kind, body); onSaved();
    } catch (e: any) { form.fail(e instanceof SyntaxError ? 'One of the JSON fields is not valid JSON.' : err(e)); } finally { setBusy(false); }
  };
  return (
    <Drawer title={`${initial.id ? (admin ? 'Edit' : 'View') : 'Add'}: ${title}`} onClose={onClose}
      footer={admin ? <><button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving.' : 'Save'}</button></> : undefined}>
      {form.banner}
      <div className="lg-itsm__form">
        {fields.map(([k, l, t, req]) => {
          const id = form.id(k);
          if (Array.isArray(t)) return <div key={k}><label className="lg-label" htmlFor={id}>{l}</label><select id={id} className="lg-input" disabled={!admin} value={d[k] ?? ''} onChange={(e) => setD({ ...d, [k]: e.target.value })}>{t.map((o) => <option key={o} value={o}>{o ? o.replace(/_/g, ' ') : 'Any'}</option>)}</select></div>;
          if (t === 'bool') return <label key={k} className="lg-fs-md"><input type="checkbox" disabled={!admin} checked={!!d[k]} onChange={(e) => setD({ ...d, [k]: e.target.checked })} /> {l}</label>;
          if (t === 'json' || t === 'textarea') return <div key={k} className="lg-itsm__wide"><label className="lg-label" htmlFor={id}>{l}</label><textarea id={id} className="lg-input" rows={t === 'json' ? 6 : 3} readOnly={!admin} value={d[k] ?? ''} onChange={(e) => setD({ ...d, [k]: e.target.value })} /></div>;
          if (['team', 'category', 'class', 'service', 'user', 'supplier', 'contract', 'form'].includes(t)) return <div key={k}><label className="lg-label" htmlFor={id}>{l}{req && <RequiredMark />}</label><select {...(req ? form.require(k, l, d[k]) : { id })} className="lg-input" disabled={!admin} value={d[k] ?? ''} onChange={(e) => setD({ ...d, [k]: e.target.value || null })}><option value="">None</option>{opts(t).map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></div>;
          return <div key={k}><label className="lg-label" htmlFor={id}>{l}{req && <RequiredMark />}</label><input {...(req ? form.require(k, l, d[k]) : { id })} type={t === 'number' ? 'number' : 'text'} className="lg-input" readOnly={!admin} value={d[k] ?? ''} onChange={(e) => setD({ ...d, [k]: e.target.value })} /></div>;
        })}
      </div>
      {kind === 'items' && <p className="lg-fs-md lg-text-muted lg-mt-2">Approval steps, for example: [&#123;"rule":"line_manager"&#125;, &#123;"rule":"role","permission":"itsm.admin","mode":"any"&#125;]. Fulfilment tasks, for example: [&#123;"stage":1,"title":"Order the laptop","dueDays":5&#125;, &#123;"stage":2,"title":"Set it up"&#125;].</p>}
    </Drawer>
  );
}

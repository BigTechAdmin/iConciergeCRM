import { useEffect, useState } from 'react';
import { api, gisLayers } from './api';
import { readCsvFile } from './csv-encoding.mjs';
import { DataGrid, type GridCol, type GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { RequiredMark, useDialogForm } from './Dialog';
import { fmtDate, fmtDateTime, useFlash, StatusChip } from './ui';
import './styles/screens/sr-workflow.css';

/* =============================================================================
 * SERVICE REQUESTS: WORKFLOW AND ASSIGNMENT SCREENS (build 32, 22 November
 * 2026; CRM compliance pack, parts 1 and 2).
 *
 *   RequestWorkflowPanel   on a request: the stage's checklist (with what each
 *                          action waits for), its parallel branches, Finish
 *                          stage, where the rules will send it, and Reject
 *                          assignment.
 *   RuleEditor             in the workflow builder: the conditions on a move.
 *   TeamsAndAssignment     each team's assignment method, members and leader;
 *                          the reasons an officer may reject an assignment.
 *   LocationRouting        zone layers (GeoJSON or a registered GIS layer) and each request
 *                          type's routing table.
 *   StaffInbox             notifications for the signed-in officer.
 *   RejectionReport        rejections by officer and reason.
 * ===========================================================================*/

export const CONDITION_FIELD_LABELS: Record<string, string> = { type: 'Request type', category: 'Category', priority: 'Priority', hazard: 'Hazard (yes or no)', claim: 'Possible claim (yes or no)', channel: 'Channel', suburb: 'Suburb', zone: 'Zone or ward' };
export const OPERATOR_LABELS: Record<string, string> = { equals: 'is', not_equals: 'is not', in: 'is one of (commas)', is_empty: 'is empty', is_not_empty: 'is not empty', greater_than: 'is more than', less_than: 'is less than' };
const METHOD_LABELS: Record<string, string> = { queue: 'Team queue (officers pick requests up)', round_robin: 'Round robin (the next member in turn)', least_open: 'Fewest open requests (the member with the least work)' };

// ---- On a request ------------------------------------------------------------
export function RequestWorkflowPanel({ id, canEdit, officerUserId, meId, onChanged }: { id: string; canEdit: boolean; officerUserId?: string | null; meId?: string | null; onChanged: (m?: string) => void }) {
  const [w, setW] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState('');
  const [choose, setChoose] = useState('');
  const [officers, setOfficers] = useState<any[]>([]);
  const [rejectOpen, setRejectOpen] = useState(false);
  const load = () => api.srRequestWorkflow(id).then((v) => { setErr(null); setW(v); }).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); api.srOfficers().then(setOfficers).catch(() => setOfficers([])); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<any>, msg?: string) => {
    setBusy(true); setErr(null);
    try { const r = await fn(); if (r?.stage !== undefined) setW(r); else await load(); onChanged(r?.advanced ? `Done. ${r.advanced.why}.` : msg); }
    catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); }
  };
  if (!w) return err ? <div className="lg-err" role="alert">{err}</div> : <div className="lg-text-muted">Loading the stage…</div>;
  const stageActions = w.actions.filter((a: any) => a.currentStage);
  const earlier = w.actions.filter((a: any) => !a.currentStage);
  return (
    <div className="lg-srwf">
      {err && <div className="lg-err lg-mb-2" role="alert">{err}</div>}
      <div className="lg-srwf__meta">
        {w.stage ? <span><b>Current stage:</b> {w.stage.name}</span> : <span className="lg-text-muted">This request has no workflow.</span>}
        {w.reopenCount > 0 && <StatusChip label={`Reopened ${w.reopenCount} ${w.reopenCount === 1 ? 'time' : 'times'}`} color="var(--lg-warning)" />}
        {w.assignedByMethod && <span className="lg-text-muted">Assigned by {w.assignedByMethod === 'round_robin' ? 'round robin' : 'least open requests'}</span>}
        {canEdit && officerUserId && meId && officerUserId === meId && <button className="lg-btn--ghost" disabled={busy} onClick={() => setRejectOpen(true)}>Reject this assignment…</button>}
      </div>
      {w.routingReason && <div className="lg-fs-sm lg-text-muted lg-mb-2">{w.routingReason}</div>}
      {w.stage && <>
        <h4 className="lg-srwf__h">Checklist for this stage</h4>
        {stageActions.length === 0 ? <div className="lg-text-muted lg-fs-md">No checklist on this stage.</div> : (
          <ul className="lg-srwf__list">
            {stageActions.map((a: any) => (
              <li key={a.key} className="lg-srwf__item">
                <label className="lg-flex lg-gap-2 lg-items-center">
                  <input type="checkbox" checked={a.done} disabled={!canEdit || busy || (!a.done && a.waitingFor.length > 0)}
                    aria-describedby={a.waitingFor.length ? `wait-${a.key}` : undefined}
                    onChange={(e) => run(() => api.srSetAction(id, a.key, e.target.checked), e.target.checked ? `"${a.label}" completed.` : `"${a.label}" reopened.`)} />
                  <span className={a.done ? 'lg-srwf__done' : ''}>{a.label}</span>{a.isRequired && <span className="lg-fs-sm lg-text-muted">required</span>}
                </label>
                {a.done && <div className="lg-fs-sm lg-text-muted">Done by {a.doneBy || 'someone'} on {fmtDateTime(a.doneAt)}</div>}
                {!a.done && a.waitingFor.length > 0 && <div id={`wait-${a.key}`} className="lg-fs-sm lg-srwf__wait">Waiting for: {a.waitingFor.join(', ')}</div>}
              </li>
            ))}
          </ul>)}
        {earlier.length > 0 && <details className="lg-mt-2"><summary className="lg-fs-md">Earlier stages ({earlier.filter((a: any) => a.done).length} of {earlier.length} done)</summary>
          <ul className="lg-srwf__list">{earlier.map((a: any) => <li key={a.key} className="lg-fs-md">{a.done ? 'Done' : 'Not done'}: {a.label}</li>)}</ul></details>}
        {w.branches.length > 0 && <>
          <h4 className="lg-srwf__h">Running at the same time ({w.joinRule === 'any' ? 'moves on when any one is complete' : 'moves on when all are complete'})</h4>
          <div className="lg-srwf__branches">
            {w.branches.map((b: any) => (
              <div key={b.id} className="lg-srwf__branch">
                <div className="lg-flex lg-justify-between lg-items-center"><b>{b.name}</b><StatusChip label={b.status === 'done' ? 'Complete' : 'Open'} color={b.status === 'done' ? 'var(--lg-success)' : 'var(--lg-info)'} /></div>
                <div className="lg-fs-sm lg-text-muted">{b.team ? `Team: ${b.team}` : 'No team'}{b.slaDueAt ? ` · due ${fmtDateTime(b.slaDueAt)}` : ''}</div>
                <label className="lg-label lg-mt-2" htmlFor={`b-off-${b.id}`}>Officer</label>
                <select id={`b-off-${b.id}`} className="lg-input" value={b.officerUserId || ''} disabled={!canEdit || busy || b.status === 'done'}
                  onChange={(e) => run(() => api.srUpdateBranch(id, b.id, { officerUserId: e.target.value || null }), `${b.name} assigned.`)}>
                  <option value="">Not assigned</option>{officers.map((o: any) => <option key={o.id} value={o.id}>{o.name || o.displayName}</option>)}
                </select>
                {(b.checklist || []).map((c: any, i: number) => (
                  <label key={i} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-1">
                    <input type="checkbox" checked={!!c.done} disabled={!canEdit || busy || b.status === 'done'}
                      onChange={(e) => run(() => api.srUpdateBranch(id, b.id, { checklist: (b.checklist || []).map((x: any, j: number) => ({ done: j === i ? e.target.checked : !!x.done })) }))} /> {c.label}
                  </label>))}
                {canEdit && b.status !== 'done' && <button className="lg-btn lg-mt-2" disabled={busy} onClick={() => run(() => api.srUpdateBranch(id, b.id, { complete: true }), `${b.name} completed.`)}>Complete {b.name}</button>}
                {b.status === 'done' && <div className="lg-fs-sm lg-text-muted lg-mt-1">Completed by {b.completedBy || 'someone'} on {fmtDateTime(b.completedAt)}</div>}
              </div>))}
          </div>
        </>}
        {canEdit && <div className="lg-srwf__finish">
          {w.ready && <><label className="lg-label" htmlFor="finish-comment">Comment (needed when finishing the stage finalises the request)</label>
            <textarea id="finish-comment" className="lg-input lg-mb-2" value={closing} onChange={(e) => setClosing(e.target.value)} placeholder="What was done" /></>}
          {w.ready
            ? (w.next?.kind === 'rule' || w.next?.kind === 'default'
                ? <><div className="lg-fs-md">When this stage is finished it will move to <b>{w.next.toName}</b>. {w.next.why}.</div>
                    <button className="lg-btn" disabled={busy} onClick={() => run(() => api.srFinishStage(id, { comment: closing }), 'Stage finished.')}>Finish this stage</button></>
                : w.next?.kind === 'choose'
                  ? <><label className="lg-label" htmlFor="finish-to">No rule decides where it goes next. Choose the next stage</label>
                      <select id="finish-to" className="lg-input" value={choose} onChange={(e) => setChoose(e.target.value)}><option value="">Choose…</option>{w.next.optionNames.map((o: any) => <option key={o.seq} value={o.seq}>{o.name}</option>)}</select>
                      <button className="lg-btn lg-mt-2" disabled={busy} onClick={() => !choose ? setErr('Choose the next stage first.') : run(() => api.srFinishStage(id, { toSeq: Number(choose), comment: closing }), 'Stage finished.')}>Finish this stage</button></>
                  : <div className="lg-fs-md lg-text-muted">This stage has no move onwards in the workflow.</div>)
            : <div className="lg-fs-md lg-text-muted">This stage is not finished yet: {w.notReadyBecause.join('; ')}.</div>}
        </div>}
      </>}
      {rejectOpen && <RejectAssignmentDialog id={id} onClose={() => setRejectOpen(false)} onDone={(m) => { setRejectOpen(false); onChanged(m); load(); }} />}
    </div>
  );
}

export function RejectAssignmentDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (m: string) => void }) {
  const form = useDialogForm();
  const [reasons, setReasons] = useState<any[]>([]);
  const [code, setCode] = useState(''); const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.srRejectionReasons().then(setReasons).catch((e: any) => form.fail(String(e?.message || e))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    setBusy(true);
    try { const r: any = await api.srRejectAssignment(id, { reasonCode: code, reason: text }); onDone(r.returnedTo === 'leader' ? 'Rejected. It has gone to the team leader, who has been told.' : 'Rejected. It is back in the team queue, and the team leader has been told.'); }
    catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title="Reject this assignment" onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Rejecting…' : 'Reject'}</button></>}>
      {form.banner}
      <p className="lg-fs-md lg-mt-0">The request goes back to the team (or its leader), and the team leader is told why.</p>
      <label className="lg-label" htmlFor={form.id('code')}>Reason<RequiredMark /></label>
      <select {...form.require('code', 'A reason', code)} className="lg-input" value={code} onChange={(e) => setCode(e.target.value)}>
        <option value="">Choose…</option>{reasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
      </select>
      <label className="lg-label lg-mt-3" htmlFor={form.id('text')}>In your own words{code === 'OTHER' && <RequiredMark />}</label>
      <textarea {...(code === 'OTHER' ? form.require('text', 'Your reason', text) : { id: form.id('text') })} className="lg-input" value={text} onChange={(e) => setText(e.target.value)} />
    </Drawer>
  );
}

// ---- In the workflow builder: the conditions on one move ------------------------
export function RuleEditor({ rule, onChange, fieldOptions }: { rule: any; onChange: (r: any) => void; fieldOptions?: string[] }) {
  const conds: any[] = rule.conditions || [];
  const set = (i: number, patch: any) => onChange({ ...rule, conditions: conds.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const fields = Object.keys(CONDITION_FIELD_LABELS);
  return (
    <div className="lg-srwf__rule">
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
        <div><label className="lg-label">Rule name (optional)</label><input className="lg-input" value={rule.name || ''} onChange={(e) => onChange({ ...rule, name: e.target.value })} placeholder="e.g. Hazards go to inspection" /></div>
        <div><label className="lg-label">Order</label><input type="number" className="lg-input lg-srwf__num" value={rule.ruleOrder ?? ''} onChange={(e) => onChange({ ...rule, ruleOrder: e.target.value === '' ? null : Number(e.target.value) })} /></div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!rule.isDefault} onChange={(e) => onChange({ ...rule, isDefault: e.target.checked })} /> Default move when no rule matches</label>
        {conds.length > 1 && <label className="lg-fs-md">Take this move when <select className="lg-input lg-srwf__inline" value={rule.matchMode || 'all'} onChange={(e) => onChange({ ...rule, matchMode: e.target.value })}><option value="all">all</option><option value="any">any</option></select> conditions are met</label>}
      </div>
      {conds.map((c, i) => (
        <div key={i} className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <div><label className="lg-label">Field</label>
            <select className="lg-input" value={c.field?.startsWith('custom:') ? 'custom' : c.field || ''} onChange={(e) => set(i, { field: e.target.value === 'custom' ? 'custom:' : e.target.value })}>
              <option value="">Choose…</option>{fields.map((f) => <option key={f} value={f}>{CONDITION_FIELD_LABELS[f]}</option>)}<option value="custom">A question on the request type</option>
            </select></div>
          {c.field?.startsWith('custom:') && <div><label className="lg-label">Question key</label><input className="lg-input" value={c.field.slice(7)} onChange={(e) => set(i, { field: `custom:${e.target.value.replace(/[^A-Za-z0-9_]/g, '')}` })} list={fieldOptions ? 'wf-field-keys' : undefined} /></div>}
          <div><label className="lg-label">Test</label>
            <select className="lg-input" value={c.op || ''} onChange={(e) => set(i, { op: e.target.value })}><option value="">Choose…</option>{Object.entries(OPERATOR_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          {!['is_empty', 'is_not_empty'].includes(c.op) && <div className="lg-flex-1"><label className="lg-label">Value</label><input className="lg-input" value={Array.isArray(c.value) ? c.value.join(', ') : c.value ?? ''} onChange={(e) => set(i, { value: e.target.value })} placeholder={c.field === 'priority' ? 'low, normal, high or urgent' : c.field === 'hazard' || c.field === 'claim' ? 'yes or no' : ''} /></div>}
          <button type="button" className="lg-btn--ghost lg-btn--sm" aria-label={`Remove condition ${i + 1}`} onClick={() => onChange({ ...rule, conditions: conds.filter((_, j) => j !== i) })}>Remove</button>
        </div>
      ))}
      <button type="button" className="lg-btn--ghost lg-btn--sm lg-mt-2" onClick={() => onChange({ ...rule, conditions: [...conds, { field: '', op: 'equals', value: '' }] })}>+ Add a condition</button>
    </div>
  );
}

// ---- Teams and assignment ---------------------------------------------------------
export function TeamsAndAssignment({ canAdmin }: { canAdmin: boolean }) {
  const [groups, setGroups] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => { api.srActionGroups().then((g: any[]) => { setErr(null); setGroups(g); }).catch((e: any) => setErr(String(e?.message || e))); }, []);
  const cols: GridCol[] = [
    { key: 'name', label: 'Team' },
    { key: 'assignmentMethod', label: 'How requests reach members', render: (r) => (METHOD_LABELS[r.assignmentMethod || 'queue'] || 'Team queue').split(' (')[0] },
  ];
  const actions: GridAction[] = canAdmin ? [{ label: 'Assignment and members', onClick: (r) => setEdit(r.id) }] : [];
  return (<>
    {flashRegion}
    <p className="lg-fs-md lg-mt-0">Choose how new requests reach each team's members: the queue (an officer picks a request up), round robin (the next member in turn) or fewest open requests. Members on approved leave, away with a colleague acting for them (set under Acting details in My Workspace), or without permission to work requests are skipped. Every automatic assignment is recorded in the request's history.</p>
    <DataGrid gridId="sr:teams-assignment" columns={cols} rows={groups} error={err} actions={actions} onRowClick={canAdmin ? (r) => setEdit(r.id) : undefined}
      empty={<div className="lg-text-muted">No teams yet. Add teams under Administration, Users, Action Groups.</div>} />
    {edit && <TeamDrawer id={edit} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); setFlash(m); api.srActionGroups().then(setGroups).catch(() => undefined); }} />}
    <h3 className="lg-mt-5">Reasons an officer can reject an assignment</h3>
    <RejectionReasonsAdmin canAdmin={canAdmin} />
  </>);
}

function TeamDrawer({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [t, setT] = useState<any>(null);
  const [officers, setOfficers] = useState<any[]>([]);
  const [units, setUnits] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const take = (v: any) => setT({ ...v, memberIds: (v.members || []).filter((m: any) => m.isActive && m.source !== 'structure').map((m: any) => m.userId) });
  useEffect(() => {
    api.srTeamAssignment(id).then(take).catch((e: any) => form.fail(String(e?.message || e)));
    api.srOfficers().then(setOfficers).catch(() => setOfficers([]));
    api.orgUnits().then(setUnits).catch(() => setUnits([]));
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    setBusy(true);
    try { await api.srSaveTeamAssignment(id, { assignmentMethod: t.assignmentMethod, weightByPriority: t.weightByPriority, rejectionReturn: t.rejectionReturn, leaderUserId: t.leaderUserId || null, members: t.memberIds, structureUnitId: t.structureUnitId || null, structureSubUnits: !!t.structureSubUnits }); onSaved(`${t.name} saved.`); }
    catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  async function refresh() {
    setSyncMsg(null);
    try { const v = await api.srSyncTeamStructure(id); const keep = t; take({ ...v, assignmentMethod: keep.assignmentMethod, weightByPriority: keep.weightByPriority, rejectionReturn: keep.rejectionReturn, leaderUserId: keep.leaderUserId }); setSyncMsg('Members refreshed from the structure.'); }
    catch (e: any) { form.fail(String(e?.message || e)); }
  }
  const fromStructure = (t?.members || []).filter((m: any) => m.source === 'structure' && m.isActive);
  const toggle = (uid: string, on: boolean) => setT((x: any) => ({ ...x, memberIds: on ? [...x.memberIds, uid] : x.memberIds.filter((m: string) => m !== uid) }));
  return (
    <Drawer title={t ? `${t.name}: assignment and members` : 'Team'} width={640} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      {!t ? <div className="lg-text-muted">Loading…</div> : <>
        <fieldset className="lg-srwf__fieldset"><legend className="lg-label">How new requests reach members</legend>
          {Object.entries(METHOD_LABELS).map(([k, l]) => <label key={k} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-1"><input type="radio" name="method" checked={(t.assignmentMethod || 'queue') === k} onChange={() => setT({ ...t, assignmentMethod: k })} /> {l}</label>)}
          {t.assignmentMethod === 'least_open' && <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={!!t.weightByPriority} onChange={(e) => setT({ ...t, weightByPriority: e.target.checked })} /> Weight open requests by priority (urgent counts most)</label>}
        </fieldset>
        <label className="lg-label lg-mt-3" htmlFor={form.id('leader')}>Team leader</label>
        <select id={form.id('leader')} className="lg-input" value={t.leaderUserId || ''} onChange={(e) => setT({ ...t, leaderUserId: e.target.value || null })}><option value="">No leader</option>{officers.map((o: any) => <option key={o.id} value={o.id}>{o.name || o.displayName}</option>)}</select>
        <fieldset className="lg-srwf__fieldset lg-mt-3"><legend className="lg-label">When an officer rejects a request, it goes back to</legend>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="radio" name="ret" checked={t.rejectionReturn !== 'leader'} onChange={() => setT({ ...t, rejectionReturn: 'queue' })} /> The team queue</label>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="radio" name="ret" checked={t.rejectionReturn === 'leader'} onChange={() => setT({ ...t, rejectionReturn: 'leader' })} /> The team leader</label>
        </fieldset>
        {/* Build 35: a team can take its members from a unit of any organisation structure. */}
        <fieldset className="lg-srwf__fieldset lg-mt-3"><legend className="lg-label">Members from an organisation structure</legend>
          <p className="lg-fs-sm lg-text-muted lg-mt-0">Choose a unit and the people in it join this team, and keep being updated as people move. For the operational structure they are the people filling the unit's positions; for any other structure, the people placed in the unit.</p>
          <select id={form.id('unit')} aria-label="Structure unit" className="lg-input" value={t.structureUnitId || ''} onChange={(e) => setT({ ...t, structureUnitId: e.target.value || null })}>
            <option value="">No structure unit (members chosen below only)</option>
            {units.map((u: any) => <option key={u.id} value={u.id}>{u.structureName ? `${u.structureName}: ` : ''}{u.name} ({u.levelName})</option>)}
          </select>
          {t.structureUnitId && <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={!!t.structureSubUnits} onChange={(e) => setT({ ...t, structureSubUnits: e.target.checked })} /> Include the units below it</label>}
          {t.structureUnitId && <div className="lg-mt-2">
            <div className="lg-fs-sm">{fromStructure.length ? `${fromStructure.length} from the structure: ${fromStructure.map((m: any) => m.name).join(', ')}.` : 'Nobody comes from the structure yet. Save, then refresh.'}{t.structureSyncedAt ? ` Last refreshed ${fmtDateTime(t.structureSyncedAt)}.` : ''}</div>
            <button type="button" className="lg-btn--ghost lg-mt-1" onClick={refresh}>Refresh from the structure now</button>
            {syncMsg && <span className="lg-fs-sm lg-ml-2" role="status">{syncMsg}</span>}
          </div>}
        </fieldset>
        <div className="lg-label lg-mt-3">{t.structureUnitId ? 'Other members, added by hand' : 'Members'}</div>
        <div className="lg-srwf__members">
          {officers.filter((o: any) => !fromStructure.some((m: any) => m.userId === o.id)).map((o: any) => {
            const m = (t.members || []).find((x: any) => x.userId === o.id);
            return <label key={o.id} className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={t.memberIds.includes(o.id)} onChange={(e) => toggle(o.id, e.target.checked)} /> {o.name || o.displayName}
              {m && <span className="lg-fs-sm lg-text-muted">{m.openRequests} open{m.unavailableNow ? ', away (a colleague is acting)' : ''}</span>}</label>;
          })}
        </div>
      </>}
    </Drawer>
  );
}

function RejectionReasonsAdmin({ canAdmin }: { canAdmin: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const load = () => api.srRejectionReasons(true).then((r) => { setErr(null); setRows(r); }).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [{ key: 'label', label: 'Reason' }, { key: 'code', label: 'Code' },
    { key: 'isActive', label: 'Offered', render: (r) => (r.isActive ? 'Yes' : 'No'), value: (r) => (r.isActive ? 'Yes' : 'No') }];
  return (<>
    <DataGrid gridId="sr:rejection-reasons" columns={cols} rows={rows} error={err} actions={canAdmin ? [{ label: 'Edit', onClick: (r) => setEdit(r) }] : []}
      createLabel={canAdmin ? 'Add a reason' : undefined} onCreate={canAdmin ? () => setEdit({ code: '', label: '', isActive: true, sortOrder: 100 }) : undefined}
      empty={<div className="lg-text-muted">No reasons yet.</div>} />
    {edit && <ReasonDrawer reason={edit} onClose={() => setEdit(null)} onSaved={(r) => { setEdit(null); setRows(r); }} />}
  </>);
}
function ReasonDrawer({ reason, onClose, onSaved }: { reason: any; onClose: () => void; onSaved: (r: any[]) => void }) {
  const form = useDialogForm();
  const [r, setR] = useState<any>({ ...reason });
  const [busy, setBusy] = useState(false);
  async function save() { setBusy(true); try { onSaved(await api.srSaveRejectionReason(r)); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  return (
    <Drawer title={reason.id ? `Reason: ${reason.label}` : 'Add a reason'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('label')}>Reason staff choose<RequiredMark /></label>
      <input {...form.require('label', 'The reason', r.label || '')} className="lg-input lg-mb-3" value={r.label || ''} onChange={(e) => setR({ ...r, label: e.target.value })} />
      <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
      <input {...form.require('code', 'A code', r.code || '')} className="lg-input lg-mb-3" value={r.code || ''} readOnly={!!reason.id} onChange={(e) => setR({ ...r, code: e.target.value.toUpperCase() })} />
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={r.isActive !== false} onChange={(e) => setR({ ...r, isActive: e.target.checked })} /> Offered to officers</label>
    </Drawer>
  );
}

// ---- Location routing ---------------------------------------------------------------
export function LocationRouting({ canAdmin }: { canAdmin: boolean }) {
  const [layers, setLayers] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [officers, setOfficers] = useState<any[]>([]);
  const [typeId, setTypeId] = useState('');
  const [rules, setRules] = useState<any[]>([]);
  const [zones, setZones] = useState<Record<string, any[]>>({});
  const [err, setErr] = useState<string | null>(null);
  const [loadOpen, setLoadOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const loadLayers = () => api.srZoneLayers().then(setLayers).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { loadLayers(); api.srTypes(undefined, { kind: 'service' }).then(setTypes).catch(() => setTypes([])); api.srActionGroups().then(setGroups).catch(() => setGroups([])); api.srOfficers().then(setOfficers).catch(() => setOfficers([])); }, []);
  useEffect(() => { if (typeId) api.srRouting(typeId).then(setRules).catch((e: any) => setErr(String(e?.message || e))); else setRules([]); }, [typeId]);
  useEffect(() => { for (const l of layers) if (!zones[l.id]) api.srZones(l.id).then((z) => setZones((m) => ({ ...m, [l.id]: z }))).catch(() => undefined); }, [layers]); // eslint-disable-line react-hooks/exhaustive-deps
  const setRule = (i: number, patch: any) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = async () => { setBusy(true); setErr(null); try { setRules(await api.srSaveRouting(typeId, rules)); setFlash('Routing saved.'); } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); } };
  const layerCols: GridCol[] = [{ key: 'name', label: 'Layer' }, { key: 'kind', label: 'Kind', render: (r) => (r.kind === 'ward' ? 'Wards' : 'Zones') },
    { key: 'source', label: 'From', render: (r) => (r.source === 'gis' ? `GIS layer ${r.sourceUrl || ''}`.trim() : 'GeoJSON file') }, { key: 'featureCount', label: 'Areas', align: 'right' },
    { key: 'loadedAt', label: 'Loaded', render: (r) => fmtDate(r.loadedAt) }];
  return (<>
    {flashRegion}
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <p className="lg-fs-md lg-mt-0">Send a request type to a team or officer by where the problem is: its suburb, or the ward or zone it falls in. Zones are loaded from a GeoJSON file or from one of the council's GIS layers (set up once under GIS Layers), and matched from the request's point or its property. When no row matches, the request type's own team takes it. The reason shows on the Triage Queue.</p>
    <h3>Zone and ward layers</h3>
    <DataGrid gridId="sr:zone-layers" columns={layerCols} rows={layers} error={null} createLabel={canAdmin ? 'Load a layer' : undefined} onCreate={canAdmin ? () => setLoadOpen(true) : undefined}
      empty={<div className="lg-text-muted">No layers loaded. Suburb routing works without one.</div>} />
    {loadOpen && <LoadLayerDrawer onClose={() => setLoadOpen(false)} onLoaded={(m) => { setLoadOpen(false); setFlash(m); loadLayers(); setZones({}); }} />}
    <h3 className="lg-mt-5">Routing table</h3>
    <label className="lg-label" htmlFor="route-type">Request type</label>
    <select id="route-type" className="lg-input lg-mb-3" value={typeId} onChange={(e) => setTypeId(e.target.value)}><option value="">Choose a request type…</option>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
    {typeId && <>
      {rules.length === 0 && <div className="lg-text-muted lg-fs-md lg-mb-2">No rows: every request of this type goes to the type's own team.</div>}
      {rules.map((r, i) => (
        <div key={i} className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mb-2 lg-srwf__route">
          <div><label className="lg-label">Match by</label><select className="lg-input" value={r.matchKind || ''} disabled={!canAdmin} onChange={(e) => setRule(i, { matchKind: e.target.value, layerId: null, matchValue: '' })}><option value="suburb">Suburb</option><option value="ward">Ward</option><option value="zone">Zone</option></select></div>
          {r.matchKind !== 'suburb' && <div><label className="lg-label">Layer</label><select className="lg-input" value={r.layerId || ''} disabled={!canAdmin} onChange={(e) => setRule(i, { layerId: e.target.value })}><option value="">Choose…</option>{layers.filter((l) => l.kind === (r.matchKind === 'ward' ? 'ward' : 'zone')).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>}
          <div className="lg-flex-1"><label className="lg-label">{r.matchKind === 'suburb' ? 'Suburb' : r.matchKind === 'ward' ? 'Ward' : 'Zone'}</label>
            {r.matchKind !== 'suburb' && r.layerId && zones[r.layerId]
              ? <select className="lg-input" value={r.matchValue || ''} disabled={!canAdmin} onChange={(e) => setRule(i, { matchValue: e.target.value })}><option value="">Choose…</option>{zones[r.layerId].map((z) => <option key={z.id} value={z.name}>{z.name}</option>)}</select>
              : <input className="lg-input" value={r.matchValue || ''} disabled={!canAdmin} onChange={(e) => setRule(i, { matchValue: e.target.value })} />}</div>
          <div><label className="lg-label">Team</label><select className="lg-input" value={r.actionGroupId || ''} disabled={!canAdmin} onChange={(e) => setRule(i, { actionGroupId: e.target.value || null })}><option value="">None</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></div>
          <div><label className="lg-label">or officer</label><select className="lg-input" value={r.officerUserId || ''} disabled={!canAdmin} onChange={(e) => setRule(i, { officerUserId: e.target.value || null })}><option value="">None</option>{officers.map((o: any) => <option key={o.id} value={o.id}>{o.name || o.displayName}</option>)}</select></div>
          {canAdmin && <button type="button" className="lg-btn--ghost lg-btn--sm" aria-label={`Remove row ${i + 1}`} onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}>Remove</button>}
        </div>
      ))}
      {canAdmin && <div className="lg-flex lg-gap-2"><button type="button" className="lg-btn--ghost" onClick={() => setRules((rs) => [...rs, { matchKind: 'suburb', matchValue: '', isActive: true }])}>+ Add a row</button>
        <button type="button" className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save routing'}</button></div>}
    </>}
  </>);
}

function LoadLayerDrawer({ onClose, onLoaded }: { onClose: () => void; onLoaded: (m: string) => void }) {
  const form = useDialogForm();
  const [d, setD] = useState<any>({ code: '', name: '', kind: 'zone', nameField: 'name', gisLayerKey: '', geojson: null, fileName: '' });
  const [gl, setGl] = useState<any[]>([]);
  useEffect(() => { gisLayers().then((r: any) => setGl((r?.layers || []).filter((x: any) => x.isActive !== false))).catch(() => setGl([])); }, []);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { const r: any = await api.srLoadZoneLayer({ code: d.code, name: d.name, kind: d.kind, nameField: d.nameField, gisLayerKey: d.geojson ? undefined : d.gisLayerKey || undefined, geojson: d.geojson || undefined }); onLoaded(`${d.name} loaded: ${r.features} areas.`); }
    catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title="Load a zone or ward layer" onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Loading…' : 'Load'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'A name', d.name)} className="lg-input lg-mb-3" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="e.g. Ranger patrol zones" />
      <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
      <input {...form.require('code', 'A code', d.code)} className="lg-input lg-mb-3" value={d.code} onChange={(e) => setD({ ...d, code: e.target.value.toUpperCase() })} />
      <label className="lg-label" htmlFor={form.id('kind')}>Kind</label>
      <select id={form.id('kind')} className="lg-input lg-mb-3" value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value })}><option value="zone">Zones</option><option value="ward">Wards</option></select>
      <label className="lg-label" htmlFor={form.id('nf')}>Field holding each area's name</label>
      <input id={form.id('nf')} className="lg-input lg-mb-3" value={d.nameField} onChange={(e) => setD({ ...d, nameField: e.target.value })} />
      <label className="lg-label" htmlFor={form.id('file')}>A GeoJSON file</label>
      <input id={form.id('file')} type="file" accept=".geojson,.json,application/geo+json,application/json" className="lg-input lg-mb-2"
        onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; try { setD({ ...d, geojson: JSON.parse((await readCsvFile(f)).text), fileName: f.name }); } catch { form.fail('That file is not GeoJSON.'); } }} />
      {!d.geojson && <><label className="lg-label" htmlFor={form.id('gl')}>or one of the council's GIS layers</label>
        <select id={form.id('gl')} className="lg-input" value={d.gisLayerKey} onChange={(e) => setD({ ...d, gisLayerKey: e.target.value })}>
          <option value="">{gl.length ? 'Choose a layer…' : 'No GIS layers are set up yet (add them under GIS Layers)'}</option>
          {gl.map((x: any) => <option key={x.key} value={x.key}>{x.name}</option>)}</select></>}
    </Drawer>
  );
}

// ---- Officer: notifications --------------------------------------------
export function StaffInbox({ onOpenRequest }: { onOpenRequest?: (id: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => { api.srMyNotifications().then(setRows).catch(() => setRows([])); }, []);
  const unread = rows.filter((r) => !r.readAt);
  if (!rows.length) return null;
  return (
    <section className="lg-srwf__card" aria-labelledby="inbox-h">
      <h3 id="inbox-h" className="lg-srwf__h">For you{unread.length ? ` (${unread.length} new)` : ''}</h3>
      {rows.slice(0, 8).map((r) => (
        <div key={r.id} className={`lg-srwf__note ${r.readAt ? '' : 'lg-srwf__note--new'}`}>
          <div className="lg-fw-600">{r.title}</div>
          {r.body && <div className="lg-fs-md">{r.body}</div>}
          <div className="lg-flex lg-gap-2 lg-items-center lg-fs-sm lg-text-muted">{fmtDateTime(r.createdAt)}
            {r.linkKind === 'service_request' && r.linkId && onOpenRequest && <button className="lg-btn--ghost lg-btn--sm" onClick={() => { void api.srMarkNotificationRead(r.id); onOpenRequest(r.linkId); }}>Open the request</button>}
            {!r.readAt && <button className="lg-btn--ghost lg-btn--sm" onClick={async () => { await api.srMarkNotificationRead(r.id); setRows(await api.srMyNotifications()); }}>Mark read</button>}
          </div>
        </div>))}
    </section>
  );
}

export function RejectionReport() {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.srRejectionReport().then(setRows).catch((e: any) => setErr(String(e?.message || e))); }, []);
  const cols: GridCol[] = [{ key: 'officer', label: 'Officer' }, { key: 'reason', label: 'Reason' }, { key: 'rejections', label: 'Rejections', align: 'right', value: (r) => Number(r.rejections) }];
  return <DataGrid gridId="sr:rejection-report" columns={cols} rows={rows} error={err} empty={<div className="lg-text-muted">No assignment has been rejected.</div>} />;
}

import { Fragment, useEffect, useState } from 'react';
import { api } from './api';
import { DateInput } from './DateInput';
import { Drawer } from './Drawer';
import { DataGrid, type GridCol, type GridAction } from './DataGrid';
import { RequiredMark, useConfirm, useDialogForm } from './Dialog';
import { StatusChip, fmtDateTime } from './ui';
import './styles/screens/org-structure.css';

/* =============================================================================
 * THE ORGANISATION STRUCTURE (build 35, Changes for Claude version 5).
 *
 *   OrgStructureEditor  A wide editor for any structure: the council's own level
 *                       names, clear indentation, collapse one unit or all of
 *                       them, the add and edit form opening where it was asked
 *                       for, drag and drop to move a unit (or Edit, Reports to,
 *                       for the keyboard), and each unit's history.
 *   OrgTree             Every unit below a top unit, at every level, with its
 *                       positions, filled and vacant counts.
 *   RestructuresDrawer  A restructure planned ahead: its changes, a preview of
 *                       the structure it will make, then scheduled and applied
 *                       on its date, with the old shape kept in the history.
 *   LevelNamesPanel     What the council calls each level (eight deep).
 * ===========================================================================*/
const err = (e: any) => String(e?.message || e || 'That did not work.');
export type Level = { kind: string; level: number; name: string };
const nextKind = (levels: Level[], k: string) => { const i = levels.findIndex((l) => l.kind === k); return (levels[Math.min(levels.length - 1, i + 1)] || levels[0])?.kind || 'branch'; };
export const levelName = (levels: Level[], k: string) => levels.find((l) => l.kind === k)?.name || (k ? k[0].toUpperCase() + k.slice(1) : '');

/* ---- The editor ------------------------------------------------------------------ */
export function OrgStructureEditor({ onClose, onChange, structureId: initialStructure }: { onClose: () => void; onChange: () => void; structureId?: string }) {
  const [units, setUnits] = useState<any[]>([]);
  const [structures, setStructures] = useState<any[]>([]);
  const [structureId, setStructureId] = useState<string>(initialStructure || '');
  const [levels, setLevels] = useState<Level[]>([]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [form, setForm] = useState<any>(null);       // { anchor, id?, name, kind, parentId, costCentre }
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [showLevels, setShowLevels] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();

  const load = () => Promise.all([api.orgUnits(), api.orgStructures()]).then(([u, s]) => {
    setUnits(u); setStructures(s); setProblem(null);
    setStructureId((cur) => cur || s.find((x: any) => x.isOperational)?.id || s[0]?.id || '');
  }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  /* Build 58 (Changes v18): the level names of the structure being edited. */
  useEffect(() => { if (structureId) api.orgLevels(structureId).then(setLevels).catch((e) => setProblem(err(e))); }, [structureId]);

  const mine = units.filter((u) => u.structureId === structureId);
  const byParent = new Map<string, any[]>();
  const ids = new Set(mine.map((u) => u.id));
  for (const u of mine) { const k = u.parentId && ids.has(u.parentId) ? u.parentId : 'ROOT'; if (!byParent.has(k)) byParent.set(k, []); byParent.get(k)!.push(u); }
  const rows: any[] = [];
  const walk = (pid: string, depth: number) => { for (const u of (byParent.get(pid) || [])) { rows.push({ ...u, depth, hasKids: (byParent.get(u.id) || []).length > 0 }); if (!collapsed.has(u.id)) walk(u.id, depth + 1); } };
  walk('ROOT', 0);
  const structure = structures.find((s) => s.id === structureId);

  async function save() {
    if (!form?.name?.trim()) { setProblem('Enter a unit name.'); return; }
    setBusy(true); setProblem(null);
    try {
      await api.orgSaveUnit({ id: form.id, name: form.name.trim(), kind: form.kind, parentId: form.parentId || null, costCentre: form.costCentre || null, structureId });
      setMsg(form.id ? `${form.name.trim()} saved.` : `${form.name.trim()} added.`); setForm(null); await load(); onChange();
    } catch (e) { setProblem(err(e)); } finally { setBusy(false); }
  }
  async function del(u: any) {
    if (await ask({ title: `Delete "${u.name}"?`, danger: true, confirmLabel: 'Delete the unit',
      consequence: 'The unit is removed from the structure. Its history is kept. Only an empty unit can be deleted, so move its sub-units and positions first. To take a unit away from a future date instead, plan a restructure.' }) === null) return;
    try { await api.orgDeleteUnit(u.id); setMsg(`${u.name} deleted.`); await load(); onChange(); } catch (e) { setProblem(err(e)); }
  }
  async function drop(targetId: string | null) {
    const id = dragId; setDragId(null); setDropOn(null);
    if (!id || id === targetId) return;
    const u = mine.find((x) => x.id === id); const t = mine.find((x) => x.id === targetId);
    try { await api.orgMoveUnit(id, targetId); setMsg(`${u?.name} now sits under ${t ? t.name : 'the top of the structure'}.`); await load(); onChange(); }
    catch (e) { setProblem(err(e)); }
  }
  async function openHistory(u: any) {
    if (historyOf === u.id) { setHistoryOf(null); return; }
    setHistoryOf(u.id); setHistory([]);
    try { setHistory(await api.orgUnitHistory(u.id)); } catch (e) { setProblem(err(e)); }
  }
  const toggle = (id: string) => setCollapsed((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const parentsWithKids = mine.filter((u) => (byParent.get(u.id) || []).length).map((u) => u.id);

  const formNode = (
    <div className="lg-org-editor__form" role="group" aria-label={form?.id ? 'Edit unit' : 'New unit'}>
      <div className="lg-fw-700 lg-mb-2">{form?.id ? `Edit ${form?.name || 'unit'}` : form?.parentId ? `New unit under ${mine.find((u) => u.id === form.parentId)?.name || ''}` : 'New top-level unit'}</div>
      <div className="lg-org-editor__form-grid">
        <label className="lg-label">Name<RequiredMark /><input className="lg-input" autoFocus value={form?.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Planning" /></label>
        <label className="lg-label">Level<select className="lg-input" value={form?.kind || ''} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
          {levels.map((l) => <option key={l.kind} value={l.kind}>{l.level}. {l.name}</option>)}</select></label>
        <label className="lg-label">Cost centre<input className="lg-input" value={form?.costCentre || ''} onChange={(e) => setForm({ ...form, costCentre: e.target.value })} /></label>
        <label className="lg-label">Reports to<select className="lg-input" value={form?.parentId || ''} onChange={(e) => setForm({ ...form, parentId: e.target.value })}>
          <option value="">The top of the structure</option>
          {mine.filter((u) => u.id !== form?.id).map((u) => <option key={u.id} value={u.id}>{u.name} ({u.levelName})</option>)}</select></label>
      </div>
      <div className="lg-flex lg-gap-2">
        <button type="button" className="lg-btn" onClick={save} title={busy ? 'Saving.' : undefined} disabled={busy}>{busy ? 'Saving…' : 'Save unit'}</button>
        <button type="button" className="lg-btn--ghost" onClick={() => setForm(null)}>Cancel</button>
      </div>
    </div>
  );

  return (
    <Drawer title="Edit organisation structure" width={1080} onClose={onClose}>
      {confirmNode}
      <div className="lg-org-editor__toolbar">
        <label className="lg-label lg-org-editor__structure">Structure
          <select className="lg-input" value={structureId} onChange={(e) => { setStructureId(e.target.value); setForm(null); setCollapsed(new Set()); }}>
            {structures.map((s) => <option key={s.id} value={s.id}>{s.name}{s.isOperational ? ' (operational)' : ''}</option>)}</select></label>
        <button type="button" className="lg-btn" onClick={() => setForm({ anchor: 'top', name: '', kind: levels[mine.length ? 1 : 0]?.kind || 'directorate', parentId: '', costCentre: '' })}>+ Add a top-level unit</button>
        <button type="button" className="lg-btn--ghost" onClick={() => setCollapsed(new Set())}>Expand all</button>
        <button type="button" className="lg-btn--ghost" onClick={() => setCollapsed(new Set(parentsWithKids))}>Collapse all</button>
        <button type="button" className="lg-btn--ghost" aria-expanded={showLevels} onClick={() => setShowLevels((v) => !v)}>Level names</button>
      </div>
      <p className="lg-fs-md lg-text-muted lg-mt-2">
        {structure?.isOperational
          ? 'The operational structure: who reports to whom. Positions, approvals and payroll route through it.'
          : `${structure?.name || 'This structure'}: ${structure?.purpose || 'a structure for its own purpose. People are placed into its units on the Structures screen.'}`}
        {' '}Drag a unit onto another to move it under that one, or use Edit and choose who it reports to. Changes here take effect now; to change the structure from a future date, plan a restructure.
      </p>
      {showLevels && <LevelNamesPanel levels={levels} structureId={structureId} structureName={structure?.name} onSaved={(l) => { setLevels(l); setMsg(`Level names for ${structure?.name || 'this structure'} saved.`); load(); onChange(); }} />}
      {msg && <div className="lg-banner lg-mb-2" role="status">{msg}</div>}
      {problem && <div className="lg-err lg-mb-2" role="alert">{problem}</div>}
      {form?.anchor === 'top' && formNode}
      <div className="lg-org-editor__tree" role="tree" aria-label="Organisation structure">
        <div className={`lg-org-editor__drop-top ${dropOn === 'ROOT' ? 'lg-org-editor__drop--on' : ''}`} onDragOver={(e) => { if (dragId) { e.preventDefault(); setDropOn('ROOT'); } }}
          onDragLeave={() => setDropOn(null)} onDrop={(e) => { e.preventDefault(); void drop(null); }}>{dragId ? 'Drop here to make it a top-level unit' : ''}</div>
        {rows.map((u) => (
          <Fragment key={u.id}>
            <div role="treeitem" aria-level={u.depth + 1} aria-expanded={u.hasKids ? !collapsed.has(u.id) : undefined}
              className={`lg-org-editor__row lg-org-depth-${Math.min(u.depth, 7)} ${dropOn === u.id ? 'lg-org-editor__drop--on' : ''} ${dragId === u.id ? 'lg-org-editor__row--dragging' : ''}`}
              draggable onDragStart={(e) => { setDragId(u.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', u.id); }}
              onDragEnd={() => { setDragId(null); setDropOn(null); }}
              onDragOver={(e) => { if (dragId && dragId !== u.id) { e.preventDefault(); setDropOn(u.id); } }}
              onDragLeave={() => setDropOn((d) => (d === u.id ? null : d))}
              onDrop={(e) => { e.preventDefault(); void drop(u.id); }}>
              <span className="lg-org-editor__grip" aria-hidden="true">⋮⋮</span>
              {u.hasKids
                ? <button type="button" className="lg-org-editor__toggle" aria-label={`${collapsed.has(u.id) ? 'Expand' : 'Collapse'} ${u.name}`} onClick={() => toggle(u.id)}>{collapsed.has(u.id) ? '▸' : '▾'}</button>
                : <span className="lg-org-editor__toggle-space" aria-hidden="true" />}
              <div className="lg-org-editor__name">
                <span className="lg-fw-600">{u.name}</span>
                <span className="lg-org-editor__meta"><StatusChip label={u.levelName} tone="progress" />{u.positionCount > 0 && <span>{u.positionCount} position{u.positionCount === 1 ? '' : 's'}</span>}{u.childCount > 0 && <span>{u.childCount} below</span>}{u.costCentre && <span>Cost centre {u.costCentre}</span>}</span>
              </div>
              <button type="button" className="lg-org-editor__link" onClick={() => setForm({ anchor: u.id, name: '', kind: nextKind(levels, u.unitType), parentId: u.id, costCentre: '' })}>+ Sub-unit</button>
              <button type="button" className="lg-org-editor__link" onClick={() => setForm({ anchor: u.id, id: u.id, name: u.name, kind: u.unitType, parentId: u.parentId || '', costCentre: u.costCentre || '' })}>Edit</button>
              <button type="button" className="lg-org-editor__link" aria-expanded={historyOf === u.id} onClick={() => openHistory(u)}>History</button>
              <button type="button" className="lg-org-editor__link lg-org-editor__link--danger" onClick={() => del(u)}>Delete</button>
            </div>
            {form?.anchor === u.id && <div className={`lg-org-editor__inline lg-org-depth-${Math.min(u.depth + 1, 7)}`}>{formNode}</div>}
            {historyOf === u.id && (
              <div className={`lg-org-editor__inline lg-org-depth-${Math.min(u.depth + 1, 7)}`}>
                <div className="lg-org-editor__history">
                  {!history.length ? <div className="lg-text-muted lg-fs-sm">Reading the history.</div> : history.map((h, i) => (
                    <div key={i} className="lg-fs-sm">{fmtDateTime(h.validFrom)}{h.validTo ? ` to ${fmtDateTime(h.validTo)}` : ' onwards'}: <b>{h.name}</b>, {h.levelName}{h.parentName ? `, under ${h.parentName}` : ', top level'}{!h.isActive ? ', retired' : ''}{h.restructure ? ` (restructure: ${h.restructure})` : ''}{h.changedBy ? `, by ${h.changedBy}` : ''}</div>
                  ))}
                </div>
              </div>
            )}
          </Fragment>
        ))}
        {!rows.length && <div className="lg-p-4 lg-text-muted lg-fs-md">This structure has no units yet. Press Add a top-level unit to start it.</div>}
      </div>
    </Drawer>
  );
}

/* ---- Level names --------------------------------------------------------------- */
export function LevelNamesPanel({ levels, onSaved, structureId, structureName }: { levels: Level[]; onSaved: (l: Level[]) => void; structureId?: string; structureName?: string }) {
  const [names, setNames] = useState<Level[]>(levels.map((l) => ({ ...l })));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setNames(levels.map((l) => ({ ...l }))), [levels]);
  async function save() {
    setBusy(true); setProblem(null);
    try { onSaved(await api.orgSaveLevels(names.map((l) => ({ kind: l.kind, name: l.name })), structureId)); } catch (e) { setProblem(err(e)); } finally { setBusy(false); }
  }
  return (
    <section className="lg-org-levels" aria-labelledby="org-levels-h">
      <h3 id="org-levels-h" className="lg-fs-md lg-mt-0">{structureName ? `What ${structureName} calls each level` : 'What the council calls each level'}</h3>
      <p className="lg-fs-sm lg-text-muted">Eight levels, from the top. Each structure has its own names, and each name is used once in it: a structure that follows the organisation might say Directorate and Department, a functional one Function and Activity. The names show wherever the structure does, Cost Centres included; changing a name moves nothing.</p>
      {problem && <div className="lg-err lg-mb-2" role="alert">{problem}</div>}
      <div className="lg-org-levels__grid">
        {names.map((l, i) => (
          <label key={l.kind} className="lg-label">Level {l.level}
            <input className="lg-input" value={l.name} onChange={(e) => setNames(names.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></label>
        ))}
      </div>
      <button type="button" className="lg-btn" onClick={save} title={busy ? 'Saving.' : undefined} disabled={busy}>Save level names</button>
    </section>
  );
}

/* ---- Every level below a unit, with counts ---------------------------------------------- */
export function OrgTree({ node, renderPosition }: { node: any; renderPosition: (p: any, depth: number) => any }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const all = (n: any, out: string[] = []) => { for (const c of n.children || []) { out.push(c.id); all(c, out); } return out; };
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const row = (n: any, depth: number): any => (
    <Fragment key={n.id}>
      <div className={`lg-org-tree__row lg-org-depth-${Math.min(depth, 7)}`}>
        <button type="button" className="lg-org-editor__toggle" aria-expanded={open.has(n.id)} aria-label={`${open.has(n.id) ? 'Hide' : 'Show'} ${n.name}`} onClick={() => toggle(n.id)}>{open.has(n.id) ? '▾' : '▸'}</button>
        <div className="lg-org-tree__badge" aria-hidden="true">{n.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase()}</div>
        <div className="lg-flex-1">
          <div className="lg-fw-700 lg-fs-base">{n.name} <span className="lg-fs-sm lg-text-muted lg-fw-400">{n.levelName}</span></div>
          <div className="lg-fs-sm lg-text-muted">{n.managerName ? `Manager · ${n.managerName}` : 'No manager'}{n.children?.length ? ` · ${n.children.length} unit${n.children.length === 1 ? '' : 's'} below` : ''}</div>
        </div>
        <span className="lg-org-tree__count">{n.positionCount} position{n.positionCount === 1 ? '' : 's'}</span>
        <StatusChip label={`${n.filled} filled`} tone="good" />
        {n.vacant > 0 && <StatusChip label={`${n.vacant} vacant`} tone="warning" />}
      </div>
      {open.has(n.id) && <>
        {(n.positions || []).map((p: any) => renderPosition(p, depth + 1))}
        {(n.children || []).map((c: any) => row(c, depth + 1))}
        {!n.positions?.length && !n.children?.length && <div className={`lg-org-tree__empty lg-org-depth-${Math.min(depth + 1, 7)}`}>No positions or units here yet. Add positions on the Positions tab, or units with Edit structure.</div>}
      </>}
    </Fragment>
  );
  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-mb-2 lg-org-tree__tools">
        <button type="button" className="lg-btn--ghost" onClick={() => setOpen(new Set(all(node)))}>Expand all</button>
        <button type="button" className="lg-btn--ghost" onClick={() => setOpen(new Set())}>Collapse all</button>
      </div>
      {(node.positions || []).map((p: any) => renderPosition(p, 0))}
      {(node.children || []).map((c: any) => row(c, 0))}
      {!node.children?.length && !node.positions?.length && <div className="lg-org-tree__empty">Nothing sits under {node.name} yet.</div>}
    </div>
  );
}

/* ---- Restructures --------------------------------------------------------------- */
export function RestructuresDrawer({ onClose, onApplied, canEdit }: { onClose: () => void; onApplied: () => void; canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState<any | null>(null);
  const load = () => api.orgRestructures().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const STATUS: Record<string, [string, any]> = { draft: ['Draft', 'neutral'], scheduled: ['Scheduled', 'waiting'], applied: ['Applied', 'good'], cancelled: ['Cancelled', 'neutral'] };
  const cols: GridCol[] = [
    { key: 'name', label: 'Restructure' }, { key: 'effectiveDate', label: 'Takes effect', render: (r) => String(r.effectiveDate).slice(0, 10) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(STATUS[r.status] || [r.status])[0]} tone={(STATUS[r.status] || [0, 'neutral'])[1]} />, value: (r) => r.status },
    { key: 'changes', label: 'Changes', align: 'right' }, { key: 'structure', label: 'Structure' },
    { key: 'appliedBy', label: 'Applied', render: (r) => (r.appliedAt ? `${fmtDateTime(r.appliedAt)}${r.appliedBy ? ` by ${r.appliedBy}` : ''}` : r.applyError ? `Not applied: ${r.applyError}` : '') },
  ];
  return (
    <Drawer title="Restructures" width={1000} onClose={onClose}>
      <p className="lg-fs-md lg-text-muted lg-mt-0">Plan a restructure ahead: list its changes, check the structure it will make, and schedule it. It is applied on its date in one step, and the structure as it was before stays in the history, so the org chart can be seen as at any date.</p>
      {problem && <div className="lg-err lg-mb-2" role="alert">{problem}</div>}
      {creating && <NewRestructure seed={creating} onCancel={() => setCreating(null)} onSaved={(id) => { setCreating(null); load(); setOpen(id); }} />}
      <DataGrid gridId="org:restructures" columns={cols} rows={rows} error={null} onRowClick={(r) => setOpen(r.id)}
        createLabel={canEdit && !creating ? 'Plan a restructure' : undefined} onCreate={canEdit && !creating ? () => setCreating({ name: '', effectiveDate: '', notes: '' }) : undefined}
        empty="No restructure has been planned. Press Plan a restructure to list the changes and the date they take effect." />
      {open && <RestructureDetail id={open} canEdit={canEdit} onClose={() => setOpen(null)} onChanged={() => load()} onApplied={() => { load(); onApplied(); }} />}
    </Drawer>
  );
}

function NewRestructure({ seed, onCancel, onSaved }: { seed: any; onCancel: () => void; onSaved: (id: string) => void }) {
  const form = useDialogForm();
  const [d, setD] = useState<any>(seed);
  const [busy, setBusy] = useState(false);
  async function save() { setBusy(true); try { const r = await api.orgSaveRestructure(d); onSaved(r.id); } catch (e) { form.fail(err(e)); } finally { setBusy(false); } }
  return (
    <div className="lg-org-editor__form lg-mb-3">
      {form.banner}
      <div className="lg-org-editor__form-grid">
        <label className="lg-label" htmlFor={form.id('n')}>Name<RequiredMark /><input {...form.require('n', 'A name', d.name)} className="lg-input" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="e.g. Customer and community restructure 2027" /></label>
        <label className="lg-label" htmlFor={form.id('d')}>Takes effect on<RequiredMark /><DateInput {...form.require('d', 'The date', d.effectiveDate)} type="date" className="lg-input" value={d.effectiveDate} onChange={(e) => setD({ ...d, effectiveDate: e.target.value })} /></label>
      </div>
      <label className="lg-label">Notes<input className="lg-input" value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} placeholder="e.g. Approved by the General Manager on 1 December" /></label>
      <div className="lg-flex lg-gap-2 lg-mt-2">{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Create the draft</button><button type="button" className="lg-btn--ghost" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

const ACTIONS: Array<[string, string]> = [['add', 'Add a unit'], ['rename', 'Rename a unit'], ['move', 'Move a unit'], ['relevel', 'Change a unit\'s level'], ['retire', 'Retire a unit'], ['move_position', 'Move a position']];

function RestructureDetail({ id, canEdit, onClose, onChanged, onApplied }: { id: string; canEdit: boolean; onClose: () => void; onChanged: () => void; onApplied: () => void }) {
  const [r, setR] = useState<any | null>(null);
  const [units, setUnits] = useState<any[]>([]);
  const [positions, setPositions] = useState<any[]>([]);
  const [levels, setLevels] = useState<Level[]>([]);
  const [change, setChange] = useState<any>({ action: 'add' });
  const [preview, setPreview] = useState<any | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const x = await api.orgRestructure(id); setR(x);
      const [u, l, p] = await Promise.all([api.orgUnits(), api.orgLevels(), api.orgPositions()]);
      setUnits(u.filter((y: any) => !x.structureId || y.structureId === x.structureId)); setLevels(l); setPositions(p || []);
    } catch (e) { setProblem(err(e)); }
  };
  useEffect(() => { load(); }, [id]);
  if (!r) return null;
  const draft = r.status === 'draft';
  const newUnits = r.changes.filter((c: any) => c.action === 'add');
  const act = async (fn: () => Promise<any>, ok: (x: any) => string) => {
    setBusy(true); setProblem(null); setMsg(null);
    try { const x = await fn(); setMsg(ok(x)); await load(); onChanged(); } catch (e) { setProblem(err(e)); } finally { setBusy(false); }
  };
  const parentValue = change.parentTempKey ? `new:${change.parentTempKey}` : change.parentUnitId || '';
  const setParent = (v: string) => setChange({ ...change, parentUnitId: v.startsWith('new:') ? null : v || null, parentTempKey: v.startsWith('new:') ? v.slice(4) : null });
  const parentSelect = (label: string) => (
    <label className="lg-label">{label}<select className="lg-input" value={parentValue} onChange={(e) => setParent(e.target.value)}>
      <option value="">The top of the structure</option>
      {units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.levelName})</option>)}
      {newUnits.map((c: any) => <option key={c.tempKey} value={`new:${c.tempKey}`}>{c.name} (new in this restructure)</option>)}
    </select></label>
  );
  const changeCols: GridCol[] = [{ key: 'seq', label: '#', width: 56, filter: false, render: (c) => r.changes.indexOf(c) + 1 },
    { key: 'summary', label: 'Change', render: (c) => <span className="lg-org-change">{c.summary}</span> }, { key: 'note', label: 'Note', width: 220 }];
  const changeActions: GridAction[] = draft && canEdit ? [{ label: 'Take out', danger: true, onClick: (c) => act(() => api.orgRestructureRemoveChange(id, c.id), () => 'Change taken out.') }] : [];
  const previewNode = (n: any, depth: number): any => (
    <Fragment key={n.id}>
      <div className={`lg-org-tree__row lg-org-depth-${Math.min(depth, 7)}`}>
        <div className="lg-flex-1"><span className="lg-fw-700">{n.name}</span> <span className="lg-fs-sm lg-text-muted">{n.levelName}</span>{String(n.id).startsWith('new:') && <span className="lg-ml-2"><StatusChip label="New" tone="progress" /></span>}</div>
        <span className="lg-org-tree__count">{n.positionCount} position{n.positionCount === 1 ? '' : 's'}</span>
      </div>
      {(n.children || []).map((c: any) => previewNode(c, depth + 1))}
    </Fragment>
  );
  return (
    <Drawer title={r.name} subtitle={`Takes effect ${String(r.effectiveDate).slice(0, 10)}, ${r.status}`} width={960} onClose={onClose}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>Close</button>
        {canEdit && draft && <button type="button" className="lg-btn" onClick={() => act(() => api.orgRestructureAct(id, 'schedule'), (x) => x.message)} title={busy ? 'Working.' : undefined} disabled={busy}>Schedule it</button>}
        {canEdit && r.status === 'scheduled' && <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.orgRestructureAct(id, 'unschedule'), () => 'Back to draft. Change it and schedule it again.')}>Back to draft</button>}
        {canEdit && r.status === 'scheduled' && <button type="button" className="lg-btn" onClick={() => act(() => api.orgRestructureAct(id, 'apply'), () => { onApplied(); return 'Applied. The new structure is in place, dated from its effective date.'; })} title={busy ? 'Working.' : undefined} disabled={busy}>Apply now</button>}
        {canEdit && ['draft', 'scheduled'].includes(r.status) && <button type="button" className="lg-btn--ghost lg-org-editor__link--danger" onClick={() => act(() => api.orgRestructureAct(id, 'cancel'), () => 'Cancelled. Nothing in the structure changed.')}>Cancel the restructure</button>}
      </>}>
      {msg && <div className="lg-banner lg-mb-2" role="status">{msg}</div>}
      {problem && <div className="lg-err lg-mb-2" role="alert">{problem}</div>}
      {r.notes && <p className="lg-fs-md">{r.notes}</p>}
      <h3 className="lg-fs-md">Changes</h3>
      <DataGrid gridId="org:restructure-changes" columns={changeCols} rows={r.changes} actions={changeActions} error={null}
        empty={draft ? 'No changes yet. Add them below, in the order they should be made.' : 'This restructure had no changes.'} />
      {canEdit && draft && (
        <div className="lg-org-editor__form lg-mt-3" role="group" aria-label="Add a change">
          <div className="lg-fw-700 lg-mb-2">Add a change</div>
          <div className="lg-org-editor__form-grid">
            <label className="lg-label">What changes<select className="lg-input" value={change.action} onChange={(e) => setChange({ action: e.target.value })}>{ACTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            {['rename', 'move', 'relevel', 'retire'].includes(change.action) && (
              <label className="lg-label">Unit<select className="lg-input" value={change.unitId || ''} onChange={(e) => setChange({ ...change, unitId: e.target.value })}>
                <option value="">Choose a unit</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.levelName})</option>)}</select></label>)}
            {change.action === 'move_position' && (
              <label className="lg-label">Position<select className="lg-input" value={change.positionId || ''} onChange={(e) => setChange({ ...change, positionId: e.target.value })}>
                <option value="">Choose a position</option>{positions.map((p: any) => <option key={p.id} value={p.id}>{p.title}{p.unit ? ` (${p.unit})` : ''}</option>)}</select></label>)}
            {['add', 'rename'].includes(change.action) && <label className="lg-label">{change.action === 'add' ? 'Name' : 'New name'}<input className="lg-input" value={change.name || ''} onChange={(e) => setChange({ ...change, name: e.target.value })} /></label>}
            {['add', 'relevel'].includes(change.action) && <label className="lg-label">Level<select className="lg-input" value={change.kind || ''} onChange={(e) => setChange({ ...change, kind: e.target.value })}>
              <option value="">Choose a level</option>{levels.map((l) => <option key={l.kind} value={l.kind}>{l.level}. {l.name}</option>)}</select></label>}
            {change.action === 'add' && parentSelect('Under')}
            {change.action === 'move' && parentSelect('Move under')}
            {change.action === 'move_position' && parentSelect('Into the unit')}
            <label className="lg-label">Note<input className="lg-input" value={change.note || ''} onChange={(e) => setChange({ ...change, note: e.target.value })} /></label>
          </div>
          <button type="button" className="lg-btn" onClick={() => act(() => api.orgRestructureAddChange(id, change), () => { setChange({ action: change.action }); return 'Change added.'; })} title={busy ? 'Working.' : undefined} disabled={busy}>Add the change</button>
        </div>
      )}
      <div className="lg-flex lg-gap-2 lg-items-center lg-mt-4">
        <h3 className="lg-fs-md lg-m-0">The structure it will make</h3>
        <button type="button" className="lg-btn--ghost" onClick={async () => { try { setPreview(await api.orgRestructurePreview(id)); } catch (e) { setProblem(err(e)); } }}>{preview ? 'Refresh the preview' : 'Show the preview'}</button>
      </div>
      {preview && <>
        {preview.problems?.length > 0 && <div className="lg-err lg-mt-2" role="alert">{preview.problems.join(' ')}</div>}
        <div className="lg-org-preview">{(preview.nodes || []).map((n: any) => previewNode(n, 0))}</div>
      </>}
    </Drawer>
  );
}

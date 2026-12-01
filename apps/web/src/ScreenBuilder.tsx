import React, { useEffect, useMemo, useState } from 'react';
import { ChoiceList } from './ChoiceList';
import { MUT, PURPLE, StatusChip, cssVars, cssPx } from './ui';
import { lowcode, ScreenNode, ScreenRule, ScreenDetail } from './api';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { useConfirm } from './Dialog';
import './styles/screens/batch3.css';

/* =============================================================================
 * ScreenBuilder — the visual, no-code form designer (Phase 4).
 *
 * A council administrator composes a screen from a palette of approved
 * components, edits each component's properties, adds conditional rules, previews
 * it live, and drafts / validates / publishes / rolls back — all writing to the
 * metadata API (/api/meta/screens). No JSON editing, no code. The React Native
 * runtime renders whatever is published, with no app rebuild.
 * ===========================================================================*/

const CONTAINERS = ['screen', 'section', 'row', 'column', 'grid', 'tabs', 'card'];
const FIELD_TYPES = ['text', 'textarea', 'number', 'currency', 'date', 'email', 'phone', 'checkbox', 'select', 'radio', 'signature'];
const OPS = ['eq', 'ne', 'in', 'nin', 'empty', 'notEmpty', 'gt', 'lt'];
const ACTIONS = ['show', 'hide', 'require', 'optional', 'readonly', 'editable'];

const PALETTE: { group: string; items: { type: string; label: string; make: () => ScreenNode }[] }[] = [
  { group: 'Layout', items: [
    { type: 'section', label: 'Section', make: () => ({ type: 'section', title: 'New section', children: [] }) },
    { type: 'card', label: 'Card', make: () => ({ type: 'card', title: 'New card', children: [] }) },
  ] },
  { group: 'Static', items: [
    { type: 'heading', label: 'Heading', make: () => ({ type: 'heading', text: 'Heading' }) },
    { type: 'static', label: 'Text', make: () => ({ type: 'static', text: 'Some helpful text…' }) },
    { type: 'divider', label: 'Divider', make: () => ({ type: 'divider' }) },
  ] },
  { group: 'Fields', items: [
    { type: 'text', label: 'Text', make: () => fld('text') },
    { type: 'textarea', label: 'Multiline', make: () => fld('textarea') },
    { type: 'number', label: 'Number', make: () => fld('number') },
    { type: 'currency', label: 'Currency', make: () => fld('currency') },
    { type: 'date', label: 'Date', make: () => fld('date') },
    { type: 'email', label: 'Email', make: () => fld('email') },
    { type: 'phone', label: 'Phone', make: () => fld('phone') },
    { type: 'checkbox', label: 'Checkbox', make: () => ({ type: 'checkbox', key: '', label: 'New checkbox' }) },
    { type: 'select', label: 'Dropdown', make: () => ({ type: 'select', key: '', label: 'New dropdown', options: ['Option 1', 'Option 2'] }) },
    { type: 'radio', label: 'Radio', make: () => ({ type: 'radio', key: '', label: 'New choice', options: ['Option 1', 'Option 2'] }) },
    { type: 'signature', label: 'Signature', make: () => ({ type: 'signature', key: '', label: 'Signature', required: true } as ScreenNode) },
  ] },
];
function fld(type: string): ScreenNode { return { type, key: '', label: 'New field' }; }

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const isField = (n: ScreenNode) => FIELD_TYPES.includes(n.type);
const isContainer = (n: ScreenNode) => CONTAINERS.includes(n.type);

function getNode(root: ScreenNode, path: number[]): ScreenNode | null {
  let n: ScreenNode | undefined = root;
  for (const i of path) n = n?.children?.[i];
  return n || null;
}
function withUpdated(root: ScreenNode, path: number[], fn: (n: ScreenNode) => void): ScreenNode {
  const copy = clone(root);
  let n: any = copy;
  for (const i of path) n = n.children[i];
  fn(n);
  return copy;
}
function collectFields(n: ScreenNode | undefined, acc: ScreenNode[] = []): ScreenNode[] {
  if (!n) return acc;
  if (n.key && isField(n)) acc.push(n);
  for (const c of n.children || []) collectFields(c, acc);
  return acc;
}
function uniqueKey(root: ScreenNode, base = 'field'): string {
  const used = new Set(collectFields(root).map((f) => f.key));
  let i = 1; while (used.has(`${base}${i}`)) i++;
  return `${base}${i}`;
}

// Rule evaluation (mirror of the server/runtime engine — structured, no eval).
const isEmpty = (v: any) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || v === false;
function evalCond(c: any, data: Record<string, any>): boolean {
  if (!c) return false;
  if (Array.isArray(c.all)) return c.all.every((x: any) => evalCond(x, data));
  if (Array.isArray(c.any)) return c.any.some((x: any) => evalCond(x, data));
  const v = data[c.field];
  switch (c.op) {
    case 'eq': return v === c.value; case 'ne': return v !== c.value;
    case 'in': return Array.isArray(c.value) && c.value.includes(v);
    case 'nin': return Array.isArray(c.value) && !c.value.includes(v);
    case 'empty': return isEmpty(v); case 'notEmpty': return !isEmpty(v);
    case 'gt': return Number(v) > Number(c.value); case 'lt': return Number(v) < Number(c.value);
    default: return false;
  }
}
function computeStates(layout: ScreenNode, rules: ScreenRule[], data: Record<string, any>) {
  const st: Record<string, { visible: boolean; required: boolean; readonly: boolean }> = {};
  for (const f of collectFields(layout)) st[f.key!] = { visible: f.visible !== false, required: !!f.required, readonly: !!f.readonly };
  for (const r of rules || []) {
    if (!evalCond(r.when, data)) continue;
    for (const e of r.effects || []) {
      const s = st[e.target]; if (!s) continue;
      if (e.action === 'show') s.visible = true; else if (e.action === 'hide') s.visible = false;
      else if (e.action === 'require') s.required = true; else if (e.action === 'optional') s.required = false;
      else if (e.action === 'readonly') s.readonly = true; else if (e.action === 'editable') s.readonly = false;
    }
  }
  return st;
}

export function ScreenBuilder({ canEdit }: { canEdit: boolean }) {
  const [screens, setScreens] = useState<any[]>([]);
  const [detail, setDetail] = useState<ScreenDetail | null>(null);
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [residentFacing, setResidentFacing] = useState(false);
  const [layout, setLayout] = useState<ScreenNode>({ type: 'screen', children: [] });
  const [rules, setRules] = useState<ScreenRule[]>([]);
  const [sel, setSel] = useState<number[] | null>(null);
  const [dirty, setDirty] = useState(false);
  /* TWO states and TWO regions, not one state coloured by a `kind`. A single
   * banner that paints itself green or red from a flag is one careless edit away
   * from announcing a refused publish as a confirmation, and it already read as
   * one to anybody not looking at the colour. A confirmation goes in `msg` and is
   * only ever green; a refusal goes in `err` and is only ever a red alert. */
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [tab, setTab] = useState<'design' | 'rules' | 'preview' | 'history'>('design');
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();

  const loadList = () => lowcode.screens().then(setScreens).catch((e) => setErr(e.message));
  useEffect(() => { loadList(); }, []);

  const openScreen = async (k: string) => {
    setMsg(null); setErr(null); setErrors([]);
    const d = await lowcode.screen(k);
    setDetail(d); setKey(d.key); setName(d.name); setResidentFacing(d.residentFacing === true);
    const src = d.draft || d.published || { layout: { type: 'screen', children: [] }, rules: [] };
    setLayout(clone(src.layout)); setRules(clone(src.rules || [])); setSel(null); setDirty(false); setTab('design');
  };
  /* `openScreen` still throws, because doPublish, doRollback and doUnpublish
     re-open the form after writing and their own catch has to see a failed
     reload. This is the version the list card uses: clicking a form used to
     swallow a refusal into an unhandled rejection, so nothing opened and nothing
     was said about why. */
  const openFromList = (k: string) => { openScreen(k).catch((e: any) => setErr(e.message || String(e))); };
  const newScreen = () => {
    setDetail(null); setKey(''); setName('New screen');
    setLayout({ type: 'screen', children: [] }); setRules([]); setSel(null); setDirty(false); setErrors([]); setMsg(null); setErr(null); setTab('design');
  };

  const fieldKeys = useMemo(() => collectFields(layout).map((f) => f.key!), [layout]);

  // target container for "add": selected container, or parent of selected leaf, or root
  const addTarget = (): number[] => {
    if (!sel) return [];
    const n = getNode(layout, sel);
    if (n && isContainer(n)) return sel;
    return sel.slice(0, -1);
  };
  const addComponent = (make: () => ScreenNode) => {
    const node = make();
    if (isField(node)) node.key = uniqueKey(layout, node.type === 'checkbox' ? 'flag' : 'field');
    const target = addTarget();
    setLayout((L) => withUpdated(L, target, (n) => { n.children = n.children || []; n.children.push(node); }));
    setDirty(true);
  };
  const patchNode = (path: number[], patch: Partial<ScreenNode>) => { setLayout((L) => withUpdated(L, path, (n) => Object.assign(n, patch))); setDirty(true); };
  const removeNode = (path: number[]) => {
    const parent = path.slice(0, -1); const idx = path[path.length - 1];
    setLayout((L) => withUpdated(L, parent, (n) => { n.children!.splice(idx, 1); }));
    setSel(null); setDirty(true);
  };
  const moveNode = (path: number[], dir: -1 | 1) => {
    const parent = path.slice(0, -1); const idx = path[path.length - 1];
    setLayout((L) => withUpdated(L, parent, (n) => {
      const arr = n.children!; const j = idx + dir; if (j < 0 || j >= arr.length) return;
      [arr[idx], arr[j]] = [arr[j], arr[idx]];
    }));
    setSel([...parent, Math.max(0, Math.min((getNode(layout, parent)?.children?.length || 1) - 1, idx + dir))]);
    setDirty(true);
  };

  const doValidate = async () => {
    try { const r = await lowcode.validate({ layout, rules }); setErrors(r.errors); if (r.ok) { setErr(null); setMsg('Valid — ready to publish.'); } else { setMsg(null); setErr(`${r.errors.length} issue(s) found.`); } }
    catch (e: any) { setErr(e.message); }
  };
  const doSave = async () => {
    if (!/^[a-z][a-z0-9_]*$/i.test(key)) { setErr('Enter a screen key (letters, numbers, underscore).'); return; }
    setBusy(true); setMsg(null); setErr(null);
    try { const d = await lowcode.saveDraft({ key, name, layout, rules, residentFacing }); setDetail(d); setDirty(false); setErr(null); setMsg('Draft saved.'); setErrors([]); loadList(); }
    catch (e: any) { setErr(e.message); if (Array.isArray((e as any).errors)) setErrors((e as any).errors); }
    finally { setBusy(false); }
  };
  const doPublish = async () => {
    setBusy(true); setMsg(null); setErr(null);
    try { if (dirty) await lowcode.saveDraft({ key, name, layout, rules, residentFacing }); const r = await lowcode.publish(key); await openScreen(key); setMsg(`Published version ${r.version}. The app will show it on next open.`); loadList(); }
    catch (e: any) { setErr(e.message); if (Array.isArray((e as any).errors)) setErrors((e as any).errors); }
    finally { setBusy(false); }
  };
  const doRollback = async (v: number) => {
    setBusy(true); setMsg(null); setErr(null); try { await lowcode.rollback(key, v); await openScreen(key); setMsg(`Rolled back to version ${v}.`); loadList(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const doUnpublish = async () => {
    if (await ask({
      title: 'Take this form off the app?',
      consequence: 'Residents stop seeing the form the next time they open the app, and anything half-filled in it is lost to them. The form, its versions and every submission already made stay saved here, and you can publish it again at any time.',
      confirmLabel: 'Take the form off the app',
      danger: true,
    }) === null) return;
    setBusy(true); setMsg(null); setErr(null); try { await lowcode.unpublish(key); await openScreen(key); setMsg('Unpublished — the app no longer shows it.'); loadList(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const doDelete = async () => {
    if (await ask({
      title: 'Permanently delete this form and all its versions and submissions?',
      consequence: 'Every published and draft version of the form goes, and so does every submission residents and staff have made through it. There is no copy left in iConciergeCRM and nothing here can bring any of it back.',
      confirmLabel: 'Delete the form and its submissions',
      danger: true,
    }) === null) return;
    setBusy(true); setMsg(null); setErr(null); try { await lowcode.remove(key); setDetail(null); setKey(''); setName(''); loadList(); setMsg(null); }
    catch (e: any) { setErr(e.message); setBusy(false); }
  };

  /* ---- The screen heading -------------------------------------------------
     The list view opened with an <h2> and the designer had no heading at all,
     so neither had an <h1>. a11y.ts takes the document title from `main h1` and
     returns early when it finds none, which left the browser tab, the window
     list and the screen reader's first announcement after the navigation all
     naming the previous screen. WCAG 2.4.2 (Page Titled), Level A. */
  // ---------- list view ----------
  if (!detail && !key && !name) {
    return (
      <div className="lg-app">
        <ScreenTitleBar {...moduleHeader('Form Builder')} />
        <div className="lg-p-6">
          {!!msg && <div role="status" className="lg-screen-builder__banner">{msg}</div>}
      {!!err && <div className="lg-text-danger lg-screen-builder__banner-2" role="alert">{err}</div>}
          <ListView screens={screens} canEdit={canEdit} onOpen={openFromList} onNew={newScreen} />
        </div>
      </div>
    );
  }

  const selNode = sel ? getNode(layout, sel) : null;

  return (
    <div className="lg-app">
      {confirmNode}
      <ScreenTitleBar {...moduleHeader('Form Builder', name || 'Form')} />
      <div className="lg-p-6">
      <div className="lg-flex lg-justify-between lg-items-center lg-mb-3 lg-gap-3 lg-wrap">
        <div className="lg-flex lg-gap-3 lg-items-center">
          <button className="lg-screen-builder__ghost" onClick={() => { setDetail(null); setKey(''); setName(''); loadList(); }}>← Screens</button>
          <input value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} placeholder="Screen name" className="lg-fw-700 lg-screen-builder__inp-input" disabled={!canEdit} />
          <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="screen_key" className="lg-screen-builder__inp-input-2" disabled={!!detail || !canEdit} />
          {detail?.published && <Badge>published v{detail.published.version}</Badge>}
          {dirty && <Badge tone="var(--lg-amber-700)">unsaved</Badge>}
          {/* WHO THIS SCREEN IS FOR, asked here rather than assumed. Before
              migration 0283 the resident app was served EVERY published screen,
              including internal dashboards and lists, because nothing recorded
              an audience. A new screen is internal until this is ticked, which
              is why the badge says so rather than staying silent. */}
          {detail && (
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-text-muted">
              <input type="checkbox" checked={residentFacing} disabled={!canEdit}
                onChange={(e) => { setResidentFacing(e.target.checked); setDirty(true); }} />
              Show in the resident app
            </label>
          )}
          {detail && !residentFacing && <Badge tone={MUT}>staff only</Badge>}
        </div>
        {canEdit && (
          <div className="lg-flex lg-gap-2">
            <button className="lg-screen-builder__ghost" onClick={doValidate}>Validate</button>
            <button className="lg-screen-builder__ghost" onClick={doSave} disabled={busy}>Save draft</button>
            <button className="lg-screen-builder__button-i6" onClick={doPublish} disabled={busy}>Publish</button>
            {detail?.published && <button className="lg-screen-builder__ghost" onClick={doUnpublish} disabled={busy}>Unpublish</button>}
            {detail && <button className="lg-text-danger lg-screen-builder__ghost-2" onClick={doDelete} disabled={busy}>Delete</button>}
          </div>
        )}
      </div>

      {!!msg && <div role="status" className="lg-screen-builder__banner">{msg}</div>}
      {!!err && <div className="lg-text-danger lg-screen-builder__banner-2" role="alert">{err}</div>}
      {errors.length > 0 && <ul role="alert" className="lg-text-danger lg-screen-builder__banner-3">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}

      <div className="lg-flex lg-gap-2 lg-mb-3">
        {(['design', 'rules', 'preview', 'history'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`lg-screen-builder__button-i7 ${((tab === t)) ? 'lg-screen-builder__button-i7--v1a' : ''}`}>{t[0].toUpperCase() + t.slice(1)}</button>
        ))}
      </div>

      {tab === 'design' && (
        <div className="lg-grid lg-gap-4 lg-items-start lg-screen-builder__div-i1">
          {/* palette */}
          <div className="lg-screen-builder__panel">
            <div className="lg-screen-builder__panel-head">Add component</div>
            {!canEdit && <div className="lg-text-muted lg-fs-sm lg-p-2">Read-only</div>}
            {canEdit && PALETTE.map((g) => (
              <div key={g.group} className="lg-mb-3">
                <div className="lg-fs-xs lg-text-muted lg-uppercase lg-screen-builder__box">{g.group}</div>
                <div className="lg-flex lg-wrap lg-gap-2">
                  {g.items.map((it) => <button key={it.type} onClick={() => addComponent(it.make)} className="lg-screen-builder__palette-btn">{it.label}</button>)}
                </div>
              </div>
            ))}
            <div className="lg-fs-xs lg-text-muted lg-mt-2">Select a section first to add fields inside it.</div>
          </div>

          {/* canvas */}
          <div className="lg-screen-builder__panel">
            <div className="lg-screen-builder__panel-head">Layout</div>
            {(layout.children || []).length === 0 && <div className="lg-text-muted lg-p-4">Empty — add a Section, then fields.</div>}
            <Tree nodes={layout.children || []} base={[]} sel={sel} onSelect={setSel} onMove={moveNode} onRemove={removeNode} canEdit={canEdit} />
          </div>

          {/* properties */}
          <div className="lg-screen-builder__panel">
            <div className="lg-screen-builder__panel-head">Properties</div>
            {!selNode && <div className="lg-text-muted lg-p-2">Select a component to edit it.</div>}
            {selNode && <Props node={selNode} path={sel!} onPatch={patchNode} canEdit={canEdit} allKeys={fieldKeys} />}
          </div>
        </div>
      )}

      {tab === 'rules' && <RulesEditor rules={rules} fieldKeys={fieldKeys} canEdit={canEdit} onChange={(r) => { setRules(r); setDirty(true); }} />}
      {tab === 'preview' && <Preview layout={layout} rules={rules} />}
      {tab === 'history' && <History detail={detail} canEdit={canEdit} onRollback={doRollback} />}
      </div>
    </div>
  );
}

// ---------- sub-components ----------
/* The shared chip, under the name this file's twelve call sites already use.
 * `tone` stays a COLOUR rather than becoming a meaning, because every caller
 * here passes a literal and the meanings they are drawing are this screen's own
 * (a field's storage kind, whether a screen is published) rather than a status.
 * It goes through the same chipColors() it did before, so it is painted and
 * measured exactly as it was; only the shape is now everybody's. */
function Badge({ children, tone = 'var(--lg-success)' }: { children: React.ReactNode; tone?: string }) {
  return <StatusChip label={children} color={tone} />;
}
function ListView({ screens, canEdit, onOpen, onNew }: { screens: any[]; canEdit: boolean; onOpen: (k: string) => void; onNew: () => void }) {
  return (
    <div>
      {canEdit && <button className="lg-mb-4 lg-screen-builder__button-i8" onClick={onNew}>+ New screen</button>}
      <div className="lg-grid lg-gap-3">
        {screens.map((s) => (
          /* This card was a `<div onClick>`: no tab stop, no role, no Enter or
             Space, so a saved form could only be opened with a mouse. WCAG
             2.1.1 Keyboard, Level A. A <button> flushed of its own chrome looks
             exactly the same and behaves correctly. */
          <button type="button" key={s.key} onClick={() => onOpen(s.key)} className="lg-pointer lg-flex lg-justify-between lg-items-center lg-gap-3 lg-text-left lg-w-full lg-screen-builder__list-view-panel">
            <span><span className="lg-block lg-fw-700">{s.name}</span><span className="lg-block lg-text-muted lg-fs-sm">{s.key} · {s.screenType}</span></span>
            <span className="lg-flex lg-gap-2">
              {s.publishedVersion ? <Badge>published v{s.publishedVersion}</Badge> : <Badge tone="var(--lg-amber-700)">draft only</Badge>}
              {s.draftVersion && s.draftVersion !== s.publishedVersion ? <Badge tone="var(--lg-amber-700)">draft v{s.draftVersion}</Badge> : null}
            </span>
          </button>
        ))}
        {screens.length === 0 && <div className="lg-text-muted">No screens yet.</div>}
      </div>
    </div>
  );
}
function Tree({ nodes, base, sel, onSelect, onMove, onRemove, canEdit }: {
  nodes: ScreenNode[]; base: number[]; sel: number[] | null; onSelect: (p: number[]) => void;
  onMove: (p: number[], d: -1 | 1) => void; onRemove: (p: number[]) => void; canEdit: boolean;
}) {
  const eq = (a: number[] | null, b: number[]) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);
  return (
    <div>
      {nodes.map((n, i) => {
        const path = [...base, i];
        const selected = eq(sel, path);
        const label = n.type === 'heading' || n.type === 'static' ? (n.text || n.type) : (n.title || n.label || n.key || n.type);
        return (
          <div key={i} className="lg-mb-2">
            {/* The row keeps its own onClick so a mouse can still select
                anywhere on it. The SELECTION itself now also lives on a real
                button around the type badge and the label, because the row was
                a `<div onClick>` and choosing a component to edit was therefore
                mouse-only (WCAG 2.1.1, Level A). The button sits inside the row
                rather than replacing it: the row already contains the reorder
                and remove buttons, and a button inside a button is invalid. */}
            <div onClick={() => onSelect(path)} className="lg-flex lg-items-center lg-gap-2 lg-pointer lg-screen-builder__tree-box lg-screen-builder__div-i2" style={cssVars({ '--lg-screen-builder-i2-border': cssPx(`1px solid ${selected ? PURPLE : 'var(--lg-grey-50)'}`), '--lg-screen-builder-i2-background': cssPx(selected ? 'var(--lg-page)' : (isContainer(n) ? 'var(--lg-page)' : 'var(--lg-white)')) })}>
              <button type="button" aria-pressed={selected} onClick={(e) => { e.stopPropagation(); onSelect(path); }}
                className="lg-flex lg-items-center lg-gap-2 lg-flex-1 lg-p-0 lg-m-0 lg-text-left lg-pointer lg-screen-builder__tree-btn lg-screen-builder__button-i3">
                <span className={`lg-fs-xs lg-text-white lg-screen-builder__tree-text ${(isField(n)) ? 'lg-screen-builder__span-i4--v1a' : 'lg-screen-builder__span-i4--v1b'}`}>{n.type}</span>
                <span className={`lg-flex-1 ${(isContainer(n)) ? 'lg-screen-builder__span-i5--v1a' : 'lg-screen-builder__span-i5--v1b'}`}>{label}{isField(n) && n.required ? ' *' : ''}</span>
              </button>
              {/* Icon-only controls: the arrows and the cross are their whole
                  accessible name without these labels, so a screen reader read
                  three unnamed buttons on every row. */}
              {canEdit && <>
                <button className="lg-screen-builder__tree-mini" aria-label={`Move ${label} up`} title="Move up" onClick={(e) => { e.stopPropagation(); onMove(path, -1); }}>↑</button>
                <button className="lg-screen-builder__tree-mini" aria-label={`Move ${label} down`} title="Move down" onClick={(e) => { e.stopPropagation(); onMove(path, 1); }}>↓</button>
                <button className="lg-text-danger lg-screen-builder__tree-mini" aria-label={`Remove ${label}`} title="Remove" onClick={(e) => { e.stopPropagation(); onRemove(path); }}>✕</button>
              </>}
            </div>
            {isContainer(n) && (
              <div className="lg-ml-5 lg-mt-2 lg-pl-3 lg-screen-builder__tree-box-2">
                <Tree nodes={n.children || []} base={path} sel={sel} onSelect={onSelect} onMove={onMove} onRemove={onRemove} canEdit={canEdit} />
                {(n.children || []).length === 0 && <div className="lg-text-muted lg-fs-sm lg-p-1">empty — select this section and add fields</div>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
function Props({ node, path, onPatch, canEdit, allKeys }: { node: ScreenNode; path: number[]; onPatch: (p: number[], patch: Partial<ScreenNode>) => void; canEdit: boolean; allKeys: string[] }) {
  const dis = !canEdit;
  const row = (label: string, el: React.ReactNode) => <label className="lg-block lg-mb-3"><div className="lg-fs-sm lg-fw-600 lg-mb-1">{label}</div>{el}</label>;
  return (
    <div>
      {(node.type === 'heading' || node.type === 'static') && row('Text', <input className="lg-screen-builder__props-inp-input" value={node.text || ''} disabled={dis} onChange={(e) => onPatch(path, { text: e.target.value })} />)}
      {isContainer(node) && row('Title', <input className="lg-screen-builder__props-inp-input" value={node.title || ''} disabled={dis} onChange={(e) => onPatch(path, { title: e.target.value })} />)}
      {isField(node) && <>
        {row('Field key', <input className="lg-screen-builder__props-inp-input" value={node.key || ''} disabled={dis} onChange={(e) => onPatch(path, { key: e.target.value.replace(/[^a-zA-Z0-9_]/g, '') })} />)}
        {row('Label', <input className="lg-screen-builder__props-inp-input" value={node.label || ''} disabled={dis} onChange={(e) => onPatch(path, { label: e.target.value })} />)}
        {node.type !== 'checkbox' && row('Placeholder / hint', <input className="lg-screen-builder__props-inp-input" value={node.placeholder || ''} disabled={dis} onChange={(e) => onPatch(path, { placeholder: e.target.value })} />)}
        {(node.type === 'select' || node.type === 'radio') && row('Options',
          <ChoiceList label={node.label || 'this field'} value={(node.options || []).map(String)} disabled={dis} onChange={(xs) => onPatch(path, { options: xs })} />)}
        <label className="lg-flex lg-gap-2 lg-items-center lg-mb-2"><input type="checkbox" checked={!!node.required} disabled={dis} onChange={(e) => onPatch(path, { required: e.target.checked })} /> Required</label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-mb-2"><input type="checkbox" checked={!!node.readonly} disabled={dis} onChange={(e) => onPatch(path, { readonly: e.target.checked })} /> Read-only</label>
        <label className="lg-flex lg-gap-2 lg-items-center"><input type="checkbox" checked={node.visible !== false} disabled={dis} onChange={(e) => onPatch(path, { visible: e.target.checked })} /> Visible by default</label>
      </>}
      {isField(node) && allKeys.filter((k) => k && k !== node.key && allKeys.indexOf(k) !== allKeys.lastIndexOf(k)).length > 0 && node.key && allKeys.filter((k) => k === node.key).length > 1 &&
        <div className="lg-text-danger lg-fs-sm lg-mt-2">Duplicate field key — each field needs a unique key.</div>}
    </div>
  );
}
function RulesEditor({ rules, fieldKeys, canEdit, onChange }: { rules: ScreenRule[]; fieldKeys: string[]; canEdit: boolean; onChange: (r: ScreenRule[]) => void }) {
  const parseVal = (s: string): any => (s === 'true' ? true : s === 'false' ? false : s !== '' && !isNaN(Number(s)) ? Number(s) : s);
  const upd = (i: number, fn: (r: ScreenRule) => void) => { const c = clone(rules); fn(c[i]); onChange(c); };
  return (
    <div className="lg-screen-builder__rules-editor-panel">
      <div className="lg-screen-builder__panel-head">Conditional rules</div>
      <div className="lg-text-muted lg-fs-sm lg-mb-3">Example: WHEN <b>isAnonymous</b> equals <b>true</b> THEN <b>hide</b> and make <b>optional</b> the contact fields. Rules run live in preview and are re-checked on the server.</div>
      {rules.map((r, i) => (
        <div key={i} className="lg-p-3 lg-mb-3 lg-screen-builder__rules-editor-box">
          <div className="lg-flex lg-gap-2 lg-items-center lg-wrap">
            <b>WHEN</b>
            <select className="lg-screen-builder__props-inp-input" disabled={!canEdit} value={r.when?.field || ''} onChange={(e) => upd(i, (x) => { x.when = { ...x.when, field: e.target.value }; })}>
              <option value="">field…</option>{fieldKeys.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
            <select className="lg-screen-builder__props-inp-input" disabled={!canEdit} value={r.when?.op || 'eq'} onChange={(e) => upd(i, (x) => { x.when = { ...x.when, op: e.target.value }; })}>{OPS.map((o) => <option key={o}>{o}</option>)}</select>
            {!['empty', 'notEmpty'].includes(r.when?.op) && <input className="lg-screen-builder__props-inp-input" disabled={!canEdit} placeholder="value" value={r.when?.value ?? ''} onChange={(e) => upd(i, (x) => { x.when = { ...x.when, value: parseVal(e.target.value) }; })} />}
            {canEdit && <button className="lg-text-danger lg-ml-auto lg-screen-builder__tree-mini" onClick={() => onChange(rules.filter((_, j) => j !== i))}>Remove rule</button>}
          </div>
          <div className="lg-mt-2">
            <b>THEN</b>
            {(r.effects || []).map((e, j) => (
              <div key={j} className="lg-flex lg-gap-2 lg-items-center lg-mt-2">
                <select className="lg-screen-builder__props-inp-input" disabled={!canEdit} value={e.action} onChange={(ev) => upd(i, (x) => { x.effects[j].action = ev.target.value; })}>{ACTIONS.map((a) => <option key={a}>{a}</option>)}</select>
                <select className="lg-screen-builder__props-inp-input" disabled={!canEdit} value={e.target} onChange={(ev) => upd(i, (x) => { x.effects[j].target = ev.target.value; })}>
                  <option value="">field…</option>{fieldKeys.map((k) => <option key={k} value={k}>{k}</option>)}
                </select>
                {canEdit && <button className="lg-text-danger lg-screen-builder__tree-mini" aria-label={`Remove effect ${j + 1} from rule ${i + 1}`} title="Remove effect" onClick={() => upd(i, (x) => { x.effects.splice(j, 1); })}>✕</button>}
              </div>
            ))}
            {canEdit && <button className="lg-mt-2 lg-screen-builder__ghost" onClick={() => upd(i, (x) => { x.effects = [...(x.effects || []), { action: 'hide', target: fieldKeys[0] || '' }]; })}>+ effect</button>}
          </div>
        </div>
      ))}
      {canEdit && <button className="lg-screen-builder__button-i6" onClick={() => onChange([...rules, { when: { field: fieldKeys[0] || '', op: 'eq', value: true }, effects: [{ action: 'hide', target: fieldKeys[0] || '' }] }])}>+ Add rule</button>}
    </div>
  );
}
function Preview({ layout, rules }: { layout: ScreenNode; rules: ScreenRule[] }) {
  const [data, setData] = useState<Record<string, any>>({});
  const st = computeStates(layout, rules, data);
  const set = (k: string, v: any) => setData((d) => ({ ...d, [k]: v }));
  const render = (n: ScreenNode, key: string): React.ReactNode => {
    if (isContainer(n)) {
      const kids = (n.children || []).map((c, i) => render(c, `${key}.${i}`));
      if (n.type === 'screen') return <div key={key}>{kids}</div>;
      return <div key={key} className="lg-mb-3 lg-screen-builder__panel">{n.title && <div className="lg-text-brand lg-screen-builder__panel-head">{n.title}</div>}{kids}</div>;
    }
    if (n.type === 'heading') return <h3 key={key} className="lg-screen-builder__preview-heading">{n.text}</h3>;
    if (n.type === 'static') return <p key={key} className="lg-text-muted lg-fs-md">{n.text}</p>;
    if (n.type === 'divider') return <hr key={key} className="lg-screen-builder__preview-rule" />;
    if (isField(n) && n.key) {
      const s = st[n.key]; if (!s?.visible) return null;
      const lbl = <div className="lg-fs-sm lg-fw-600 lg-mb-1">{n.label}{s.required ? ' *' : ''}</div>;
      if (n.type === 'checkbox') return <label key={key} className="lg-flex lg-gap-2 lg-items-center lg-screen-builder__preview-label"><input type="checkbox" checked={!!data[n.key]} onChange={(e) => set(n.key!, e.target.checked)} /> {n.label}</label>;
      if (n.type === 'select' || n.type === 'radio') return <label key={key} className="lg-block lg-mb-3">{lbl}<select className="lg-screen-builder__props-inp-input" disabled={s.readonly} value={data[n.key] ?? ''} onChange={(e) => set(n.key!, e.target.value)}><option value="">Choose…</option>{(n.options || []).map((o) => <option key={o}>{o}</option>)}</select></label>;
      if (n.type === 'textarea') return <label key={key} className="lg-block lg-mb-3">{lbl}<textarea className="lg-screen-builder__preview-inp-textarea" disabled={s.readonly} value={data[n.key] ?? ''} onChange={(e) => set(n.key!, e.target.value)} /></label>;
      return <label key={key} className="lg-block lg-mb-3">{lbl}<input className="lg-screen-builder__props-inp-input" disabled={s.readonly} placeholder={n.placeholder} value={data[n.key] ?? ''} onChange={(e) => set(n.key!, e.target.value)} /></label>;
    }
    return <div key={key} className="lg-text-danger lg-fs-sm">Unsupported: {n.type}</div>;
  };
  return (
    <div className="lg-screen-builder__preview-max-w-520">
      <div className="lg-text-muted lg-fs-sm lg-mb-3">Live preview — try the conditional rules (nothing is saved).</div>
      {render(layout, 'p')}
    </div>
  );
}
function History({ detail, canEdit, onRollback }: { detail: ScreenDetail | null; canEdit: boolean; onRollback: (v: number) => void }) {
  const versions = detail?.versions || [];
  return (
    <div className="lg-screen-builder__history-panel">
      <div className="lg-screen-builder__panel-head">Version history</div>
      {versions.length === 0 && <div className="lg-text-muted">Save a draft first.</div>}
      {versions.map((v) => (
        <div key={v.version} className="lg-flex lg-justify-between lg-items-center lg-screen-builder__history-ruled">
          <div><b>v{v.version}</b> <Badge tone={v.state === 'published' ? 'var(--lg-green-750)' : v.state === 'draft' ? 'var(--lg-amber-700)' : MUT}>{v.state}</Badge> <span className="lg-text-muted lg-fs-sm">{v.notes || ''}</span></div>
          {canEdit && v.state === 'archived' && <button className="lg-screen-builder__ghost" onClick={() => onRollback(v.version)}>Roll back to v{v.version}</button>}
        </div>
      ))}
    </div>
  );
}

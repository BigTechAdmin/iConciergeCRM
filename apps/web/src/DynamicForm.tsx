import React, { useEffect, useMemo, useRef, useState } from 'react';
import { lowcode, ScreenNode, ScreenRule } from './api';
import { SignaturePad, signatureEmpty } from './SignaturePad';
import './styles/screens/batch1.css';

/* =============================================================================
 * DynamicForm (web) — the STAFF runtime renderer for metadata-driven screens.
 *
 * The web-app twin of the React Native `DynamicForm`: it renders a published
 * screen definition from the metadata engine, evaluates the same structured
 * conditional rules live, validates on submit, and posts to the staff runtime
 * (which re-validates authoritatively). This is what makes the whole SYSTEM —
 * not just the mobile app — render metadata screens.
 * ===========================================================================*/

const FIELD_TYPES = ['text', 'textarea', 'number', 'currency', 'date', 'email', 'phone', 'checkbox', 'select', 'radio', 'signature'];
const CONTAINERS = ['screen', 'section', 'row', 'column', 'grid', 'tabs', 'card'];
const isField = (n: ScreenNode) => FIELD_TYPES.includes(n.type);
const isContainer = (n: ScreenNode) => CONTAINERS.includes(n.type);
const isEmpty = (v: any) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || v === false || (typeof v === 'object' && !Array.isArray(v) && (v.method || v.strokes) && signatureEmpty(v));
const newSession = () => { try { return crypto.randomUUID(); } catch { return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16)); } };

function collectFields(n: ScreenNode | undefined, acc: ScreenNode[] = []): ScreenNode[] {
  if (!n) return acc;
  if (n.key && isField(n)) acc.push(n);
  for (const c of n.children || []) collectFields(c, acc);
  return acc;
}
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

/* `onSubmit` (build 41): a screen that is part of something bigger, such as an
   IT catalogue order, takes the checked answers and submits them itself, so the
   answers and the order are one action. Without it the form submits to the
   Form Builder runtime as before. */
export function DynamicForm({ layout, rules, screenKey, version, onSubmitted, onSubmit, submitLabel }: { layout: ScreenNode; rules: ScreenRule[]; screenKey: string; version?: number; onSubmitted?: () => void; onSubmit?: (data: Record<string, any>) => Promise<void>; submitLabel?: string }) {
  const [data, setData] = useState<Record<string, any>>({});
  /* Build 45 (FRM-07): a session for the form's analytics. What is sent is that
     the form was viewed, started, which field was reached and that it was sent,
     never an answer. Only the council runtime is measured (not a form a screen
     hands its own onSubmit). */
  const measured = !onSubmit;
  const session = useRef<string>(newSession());
  const touched = useRef<Set<string>>(new Set());
  const [draft, setDraft] = useState<{ data: Record<string, any>; updatedAt: string } | null>(null);
  const track = (events: Array<{ event: string; field?: string }>) => { if (measured) lowcode.runtimeEvents(screenKey, { sessionId: session.current, version, events: events.map((e) => ({ ...e, page: 0 })) }).catch(() => null); };
  useEffect(() => {
    if (!measured) return;
    track([{ event: 'view' }]);
    lowcode.runtimeDraft(screenKey).then((d) => { if (d && d.data && Object.keys(d.data).length) setDraft(d); }).catch(() => null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screenKey]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  /* One state for both outcomes, coloured by `kind` and announced to nobody:
     a refused submission was drawn in the same box as "Submitted, thank you"
     with no role at all, so a screen reader heard neither. Two states, two
     regions, and the failure is a real alert. */
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const st = useMemo(() => computeStates(layout, rules || [], data), [layout, rules, data]);
  const set = (k: string, v: any) => {
    if (!touched.current.size) track([{ event: 'start' }]);
    if (!touched.current.has(k)) { touched.current.add(k); track([{ event: 'field', field: k }]); }
    setData((d) => ({ ...d, [k]: v }));
  };
  const saveForLater = async () => {
    setMsg(null); setErr(null);
    try { await lowcode.runtimeSaveDraft(screenKey, { data, sessionId: session.current }); setMsg('Saved. Open this form again to carry on where you left off. A signature is given when the form is sent, so it is not kept in the draft.'); }
    catch (e: any) { setErr(e.message || String(e)); }
  };

  const submit = async () => {
    setMsg(null); setErr(null);
    const errs: Record<string, string> = {};
    for (const f of collectFields(layout)) {
      const s = st[f.key!]; if (!s?.visible) continue;
      if (s.required && isEmpty(data[f.key!])) errs[f.key!] = `${f.label || f.key} is required`;
    }
    setErrors(errs);
    if (Object.keys(errs).length) { setErr('Please complete the required fields.'); return; }
    setBusy(true);
    try {
      if (onSubmit) { await onSubmit(data); setMsg('Sent.'); }
      else {
        await lowcode.runtimeSubmit(screenKey, data, session.current); setMsg('Submitted, thank you.');
        lowcode.runtimeClearDraft(screenKey).catch(() => null);
        session.current = newSession(); touched.current = new Set();
      }
      setData({}); setDraft(null); onSubmitted?.();
    }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const render = (n: ScreenNode, key: string): React.ReactNode => {
    if (isContainer(n)) {
      const kids = (n.children || []).map((c, i) => render(c, `${key}.${i}`));
      if (n.type === 'screen') return <div key={key}>{kids}</div>;
      return <div key={key} className="lg-p-4 lg-mb-4 lg-dynamic-form__box-bg-white-bordered">{n.title && <div className="lg-fw-700 lg-text-brand lg-mb-3">{n.title}</div>}{kids}</div>;
    }
    if (n.type === 'heading') return <h3 key={key} className="lg-dynamic-form__heading-spaced">{n.text}</h3>;
    if (n.type === 'static') return <p key={key} className="lg-text-muted lg-fs-md">{n.text}</p>;
    if (n.type === 'divider') return <hr key={key} className="lg-dynamic-form__rule-borderless-rule-top" />;
    if (isField(n) && n.key) {
      const s = st[n.key]; if (!s?.visible) return null;
      const err = errors[n.key];
      const lbl = <div className="lg-fs-sm lg-fw-600 lg-mb-1">{n.label}{s.required ? ' *' : ''}</div>;
      if (n.type === 'signature') return <div key={key}><SignaturePad label={`${n.label || 'Signature'}${s.required ? ' *' : ''}`} disabled={s.readonly} invalid={!!err} value={data[n.key] || null} onChange={(v) => set(n.key!, v)} />{err && <div className="lg-fs-sm lg-mt-1 lg-dynamic-form__box-danger">{err}</div>}</div>;
      if (n.type === 'checkbox') return <label key={key} className="lg-flex lg-gap-2 lg-items-center lg-dynamic-form__heading-spaced"><input type="checkbox" checked={!!data[n.key]} onChange={(e) => set(n.key!, e.target.checked)} /> {n.label}</label>;
      if (n.type === 'select' || n.type === 'radio') return <label key={key} className="lg-block lg-mb-3">{lbl}<select className={`lg-dynamic-form__select-i1 ${((err)) ? 'lg-dynamic-form__select-i1--v1a' : ''}`} disabled={s.readonly} value={data[n.key] ?? ''} onChange={(e) => set(n.key!, e.target.value)}><option value="">Choose…</option>{(n.options || []).map((o) => <option key={o}>{o}</option>)}</select>{err && <div className="lg-fs-sm lg-mt-1 lg-dynamic-form__box-danger">{err}</div>}</label>;
      if (n.type === 'textarea') return <label key={key} className="lg-block lg-mb-3">{lbl}<textarea className={`lg-dynamic-form__textarea-i2 ${((err)) ? 'lg-dynamic-form__textarea-i2--v1a' : ''}`} disabled={s.readonly} value={data[n.key] ?? ''} onChange={(e) => set(n.key!, e.target.value)} />{err && <div className="lg-fs-sm lg-mt-1 lg-dynamic-form__box-danger">{err}</div>}</label>;
      return <label key={key} className="lg-block lg-mb-3">{lbl}<input className={`lg-dynamic-form__input-i3 ${((err)) ? 'lg-dynamic-form__input-i3--v1a' : ''}`} type={n.type === 'number' || n.type === 'currency' ? 'number' : n.type === 'date' ? 'date' : n.type === 'email' ? 'email' : 'text'} disabled={s.readonly} placeholder={n.placeholder} value={data[n.key] ?? ''} onChange={(e) => set(n.key!, e.target.value)} />{err && <div className="lg-fs-sm lg-mt-1 lg-dynamic-form__box-danger">{err}</div>}</label>;
    }
    return <div key={key} className="lg-text-danger lg-fs-sm">Unsupported component: {n.type}</div>;
  };

  return (
    <div className="lg-dynamic-form__box-max-w560">
      {msg && <div role="status" className="lg-mb-3 lg-fs-md lg-dynamic-form__box-bg-success-wash-rounded">{msg}</div>}
      {err && <div role="alert" className="lg-mb-3 lg-fs-md lg-text-danger lg-dynamic-form__box-bg-danger-wash-rounded">{err}</div>}
      {draft && <div role="status" className="lg-banner lg-mb-3">You started this form on {new Date(draft.updatedAt).toLocaleString('en-AU')}. <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => { setData(draft.data); setDraft(null); }}>Carry on</button> <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => { lowcode.runtimeClearDraft(screenKey).catch(() => null); setDraft(null); }}>Start again</button></div>}
      {render(layout, 'r')}
      <button onClick={submit} title={busy ? 'Sending.' : undefined} disabled={busy} className="lg-text-white lg-pointer lg-fs-base lg-fw-600 lg-mt-2 lg-dynamic-form__btn-bg-brand-borderless">{submitLabel || 'Submit'}</button>
      {measured && <button type="button" onClick={saveForLater} className="lg-btn--ghost lg-mt-2 lg-ml-2">Save for later</button>}
    </div>
  );
}


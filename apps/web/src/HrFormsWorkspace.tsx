import { useEffect, useId, useRef, useState } from 'react';
import { ChoiceList } from './ChoiceList';
import { api } from './api';
import { BRAND, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { useConfirm, useDialog } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

export const HRFORMS_TABS = [
  { key: 'forms', label: 'HR Forms' },
];

const routeLabel: any = { manager: 'your manager', payroll: 'payroll', hr: 'HR', fleet: 'fleet', ld: 'learning & development' };

function fileToAttachment(file: File): Promise<any> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res({ filename: file.name, contentType: file.type || 'application/octet-stream', dataBase64: String(r.result).split(',')[1] });
    r.onerror = rej; r.readAsDataURL(file);
  });
}

export function HrFormsWorkspace({ tab = 'forms', canEdit = true }: { tab?: string; canEdit?: boolean }) {
  const [t] = useState(tab);
  const label = HRFORMS_TABS.find((x) => x.key === t)?.label || 'HR Forms';
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('HR Forms', label)} />
      <Forms canEdit={canEdit} />
    </div>
  );
}

function Forms({ canEdit }: { canEdit: boolean }) {
  const [types, setTypes] = useState<any[]>([]);
  const [sel, setSel] = useState<any>(null);
  const [recent, setRecent] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<any>(undefined);   // undefined=closed, null=new, form=edit
  const { ask, node: confirmNode } = useConfirm();

  // Swallowed before: a failed load left "You haven't submitted any forms yet."
  // on screen, which is a statement about the staff member rather than about a
  // request that did not come back.
  const [recentErr, setRecentErr] = useState<string | null>(null);
  const loadRecent = () => api.hrFormSubmissions({ scope: 'mine' }).then((r) => { setRecentErr(null); setRecent(r); }).catch((e: any) => { setRecentErr(String(e.message || e)); setRecent([]); });
  const loadTypes = (keepId?: string) => api.hrFormTypes().then((d) => {
    setTypes(d);
    setSel((cur: any) => d.find((x: any) => x.id === (keepId || cur?.id)) || d.find((x: any) => x.code === 'leave') || d[0] || null);
  }).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { loadTypes(); loadRecent(); }, []);

  async function del(form: any) {
    if (await ask({
      title: `Remove the "${form.name}" form?`,
      consequence: `The form comes off the list staff choose from, so nobody can submit a new "${form.name}" from here. Its questions and routing are gone and would have to be built again, though forms already submitted stay on the record.`,
      confirmLabel: 'Remove the form',
      danger: true,
    }) === null) return;
    try { await api.hrFormDeleteType(form.id); loadTypes(); } catch (e: any) { setErr(e?.message || String(e)); }
  }
  if (err) return <div className="lg-err lg-m-4" role="alert">{err}</div>;

  return (
    <div className="lg-grid lg-gap-5 lg-p-5 lg-items-start lg-hr-forms-workspace__div-i1">
      {confirmNode}
      {editing !== undefined && <FormTypeEditor initial={editing} onClose={() => setEditing(undefined)} onSaved={() => { const e = editing; setEditing(undefined); loadTypes(e?.id); }} />}
      <div className="lg-flex lg-col lg-gap-4">
        <div>
          <div className="lg-flex lg-items-center lg-mb-3">
            <div className="lg-hr-forms-workspace__eyebrow">Choose a form</div>
            {canEdit && <div className="lg-ml-auto lg-flex lg-gap-2">
              {sel && <button className="lg-hr-forms-workspace__mini-link2" onClick={() => setEditing(sel)}>Edit</button>}
              {sel && <button className="lg-hr-forms-workspace__mini-link2-2" onClick={() => del(sel)}>Delete</button>}
              <button className="lg-hr-forms-workspace__mini-link2" onClick={() => setEditing(null)}>+ New form</button>
            </div>}
          </div>
          <div className="lg-grid lg-gap-3 lg-hr-forms-workspace__div-i2">
            {types.map((f) => {
              const active = sel?.id === f.id;
              return (
                /* A `<div onClick>` before this, so choosing which HR form to
                   fill in was mouse-only: WCAG 2.1.1 Keyboard, Level A.
                   aria-pressed carries which card is the chosen one. */
                <button type="button" key={f.id} aria-pressed={active} onClick={() => setSel(f)} className="lg-block lg-text-left lg-w-full lg-pointer lg-hr-forms-workspace__forms-btn lg-hr-forms-workspace__button-i3" style={cssVars({ '--lg-hr-forms-workspace-i3-border': cssPx(`${active ? 2 : 1}px solid ${active ? BRAND : 'var(--lg-line)'}`) })}>
                  <span className="lg-flex lg-items-center lg-gap-3 lg-mb-2">
                    <span className="lg-text-brand lg-flex lg-items-center lg-justify-center lg-fs-md lg-fw-800 lg-shrink-0 lg-hr-forms-workspace__forms-dot">{formIcon(f.code)}</span>
                    <span className={`lg-fs-base lg-fw-700 lg-hr-forms-workspace__line-height-12 ${(active) ? 'lg-hr-forms-workspace__span-i4--v1a' : 'lg-hr-forms-workspace__span-i4--v1b'}`}>{f.name}</span>
                  </span>
                  <span className="lg-block lg-fs-sm lg-text-muted lg-hr-forms-workspace__forms-span">{f.description}</span>
                  <span className="lg-block lg-mt-2 lg-fs-xs lg-text-muted">routes to <b className="lg-text-brand">{routeLabel[f.routesTo] || f.routesTo}</b></span>
                </button>
              );
            })}
          </div>
        </div>

        <RecentForms rows={recent} error={recentErr} />
      </div>

      <FormPanel form={sel} canEdit={canEdit} onSubmitted={loadRecent} />
    </div>
  );
}

function FormPanel({ form, canEdit, onSubmitted }: { form: any; canEdit: boolean; onSubmitted: () => void }) {
  const [values, setValues] = useState<any>({});
  const [attachment, setAttachment] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fields: any[] = Array.isArray(form?.fields) ? form.fields : [];

  useEffect(() => { setValues({}); setAttachment(null); setMsg(null); setErr(null); }, [form?.id]);
  if (!form) return <div className="lg-p-6 lg-text-muted lg-fs-md lg-hr-forms-workspace__form-panel-card">Pick a form on the left to get started.</div>;

  async function pick(e: any) { const f = e.target.files?.[0]; if (!f) return; try { setErr(null); setAttachment(await fileToAttachment(f)); } catch (e2: any) { setErr(`“${f.name}” could not be read. ${e2?.message || ''}`.trim()); } }
  const set = (k: string, v: any) => setValues((s: any) => ({ ...s, [k]: v }));

  async function submit() {
    setErr(null);
    for (const f of fields) { if (f.required && !String(values[f.key] ?? '').trim()) { setErr(`${f.label} is required.`); return; } }
    setBusy(true);
    try {
      const data: any = { ...values };
      if (attachment) data.attachment = attachment.dataBase64;
      const r = await api.hrFormSubmit({ formTypeId: form.id, data });
      setMsg(r); setValues({}); setAttachment(null); onSubmitted();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  const renderField = (f: any) => {
    const v = values[f.key] ?? '';
    if (f.type === 'textarea') return <textarea aria-label={f.label} className="lg-input lg-hr-forms-workspace__min-height-84px" value={v} onChange={(e) => set(f.key, e.target.value)} />;
    if (f.type === 'select') return <select aria-label={f.label} className="lg-input" value={v} onChange={(e) => set(f.key, e.target.value)}><option value="">— Select —</option>{(f.options || []).map((o: string) => <option key={o} value={o}>{o}</option>)}</select>;
    if (f.type === 'date') return <DateInput aria-label={f.label} type="date" className="lg-input" value={v} onChange={(e) => set(f.key, e.target.value)} />;
    if (f.type === 'number') return <input aria-label={f.label} type="number" className="lg-input" value={v} onChange={(e) => set(f.key, e.target.value)} />;
    return <input aria-label={f.label} className="lg-input" value={v} onChange={(e) => set(f.key, e.target.value)} />;
  };

  return (
    <div className="lg-hr-forms-workspace__form-panel-card-2">
      <div className="lg-hr-forms-workspace__form-panel-panel">
        <div className="lg-hr-forms-workspace__eyebrow">Form</div>
        <div className="lg-fs-xl lg-fw-800 lg-mt-1">{form.name}</div>
        <div className="lg-fs-md lg-text-muted lg-mt-1">{form.description} · routes to {routeLabel[form.routesTo] || form.routesTo}</div>
      </div>
      <div className="lg-hr-forms-workspace__padding-sp-4-sp-5">
        {msg && <div className="lg-banner lg-mb-4" role="status">Submitted as <b>{msg.reference}</b> — routed for approval.</div>}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {fields.length === 0 && <div className="lg-fs-md lg-text-muted lg-mb-3">This form has no fields yet{canEdit ? ' — use “Manage forms” to add some.' : '.'}</div>}
        {fields.map((f) => (
          <div key={f.key} className="lg-field">
            <label className="lg-label">{f.label}{f.required ? ' *' : ''}</label>
            {renderField(f)}
          </div>
        ))}
        <div className="lg-field">
          <label className="lg-label">Attach a document (optional)</label>
          <input aria-label="Attach a document (optional)" ref={fileRef} type="file" className="lg-hr-forms-workspace__input-i5" onChange={pick} />
          {/* The real <input type="file"> above is display:none and the only
              thing opening it was this `<div onClick>`, which is not focusable,
              so attaching a supporting document could not be done from a
              keyboard: WCAG 2.1.1, Level A. The zone keeps its click for the
              mouse and the button inside performs the same click. */}
          <div onClick={() => fileRef.current?.click()} className="lg-p-4 lg-text-center lg-pointer lg-hr-forms-workspace__form-panel-card-3">
            <div className="lg-fs-md lg-fw-600 lg-hr-forms-workspace__color-blue-750">{attachment ? attachment.filename : <>Drop a file here, or
              <button type="button" onClick={(e) => { e.stopPropagation(); fileRef.current?.click(); }}
                className="lg-text-brand lg-pointer lg-hr-forms-workspace__form-panel-btn">choose a file</button></>}</div>
            <div className="lg-fs-xs lg-text-muted lg-mt-1">Supporting document · optional</div>
          </div>
        </div>
        {canEdit && <button className="lg-btn lg-w-full lg-fs-base lg-hr-forms-workspace__padding-sp-3-sp-4" disabled={busy} onClick={submit}>{busy ? 'Submitting…' : 'Submit form'}</button>}
      </div>
    </div>
  );
}

/* The form designer is a modal, and it was a plain div: no role="dialog", no
   aria-modal, no initial focus, no focus trap, no Escape and no focus restore.
   `useDialog` (Dialog.tsx) is the one place that behaviour lives. */
function FormTypeEditor({ initial, onClose, onSaved }: { initial: any; onClose: () => void; onSaved: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [f, setF] = useState<any>(() => initial
    ? { id: initial.id, name: initial.name, description: initial.description || '', routesTo: initial.routesTo || 'manager', fields: (initial.fields || []).map((x: any) => ({ ...x })) }
    : { name: '', description: '', routesTo: 'manager', fields: [{ key: 'reason', label: 'Details', type: 'textarea', required: true }] });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const setField = (i: number, patch: any) => setF((s: any) => ({ ...s, fields: s.fields.map((x: any, j: number) => j === i ? { ...x, ...patch } : x) }));
  const addField = () => setF((s: any) => ({ ...s, fields: [...s.fields, { key: '', label: 'New field', type: 'text', required: false }] }));
  const removeField = (i: number) => setF((s: any) => ({ ...s, fields: s.fields.filter((_: any, j: number) => j !== i) }));
  const move = (i: number, d: number) => setF((s: any) => { const a = [...s.fields]; const j = i + d; if (j < 0 || j >= a.length) return s; [a[i], a[j]] = [a[j], a[i]]; return { ...s, fields: a }; });

  async function save() {
    if (!f.name.trim()) { setErr('Enter a form name.'); return; }
    setBusy(true); setErr(null);
    try { await api.hrFormSaveType(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  const ROUTES = [['manager', 'Manager'], ['payroll', 'Payroll'], ['hr', 'HR'], ['fleet', 'Fleet'], ['ld', 'Learning & Dev']];
  const TYPES = [['text', 'Short text'], ['textarea', 'Long text'], ['date', 'Date'], ['number', 'Number'], ['select', 'Dropdown']];

  return (
    <div className="lg-flex lg-justify-end lg-hr-forms-workspace__form-type-editor-layer" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-hr-forms-workspace__form-type-editor-band" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-flex lg-justify-between lg-items-center lg-hr-forms-workspace__form-type-editor-band-2">
          <h2 id={titleId} className="lg-m-0 lg-fs-lg lg-fw-800">{initial ? 'Edit form' : 'New form'}</h2>
          <button onClick={onClose} className="lg-text-white lg-pointer lg-fw-700 lg-fs-sm lg-hr-forms-workspace__form-type-editor-btn">Close</button>
        </div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          <div className="lg-field"><label className="lg-label">Form name</label><input aria-label="Form name" className="lg-hr-forms-workspace__inp" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Working from home request" /></div>
          <div className="lg-field"><label className="lg-label">Description</label><input aria-label="Description" className="lg-hr-forms-workspace__inp" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
          <div className="lg-field"><label className="lg-label">Routes to (for approval)</label>
            <select aria-label="Routes to (for approval)" className="lg-hr-forms-workspace__inp" value={f.routesTo} onChange={(e) => setF({ ...f, routesTo: e.target.value })}>{ROUTES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </div>

          <div className="lg-hr-forms-workspace__eyebrow-2">Fields</div>
          <div className="lg-flex lg-col lg-gap-3">
            {f.fields.map((fld: any, i: number) => (
              <div key={i} className="lg-p-3 lg-hr-forms-workspace__form-type-editor-card">
                <div className="lg-flex lg-gap-2 lg-mb-2">
                  <input aria-label={`Field ${i + 1} label`} className="lg-flex-2 lg-hr-forms-workspace__inp" value={fld.label} onChange={(e) => setField(i, { label: e.target.value })} placeholder="Field label" />
                  {/* Named here rather than left to the label pass in a11y.ts.
                      There is no <label> beside it and no column heading above
                      it, so an audit measured it as a combo box with no name at
                      all. The name says which field it belongs to, because a
                      form carries a stack of these one under the other. */}
                  <select aria-label={`What kind of answer “${fld.label || `field ${i + 1}`}” takes`} className="lg-flex-1 lg-hr-forms-workspace__inp" value={fld.type} onChange={(e) => setField(i, { type: e.target.value })}>{TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                </div>
                {fld.type === 'select' && <ChoiceList label={fld.label || `field ${i + 1}`} value={(fld.options || []).map(String)} onChange={(xs) => setField(i, { options: xs })} />}
                <div className="lg-flex lg-items-center lg-gap-3 lg-fs-sm">
                  <label className="lg-flex lg-items-center lg-gap-2"><input type="checkbox" checked={!!fld.required} onChange={(e) => setField(i, { required: e.target.checked })} /> Required</label>
                  <div className="lg-ml-auto lg-flex lg-gap-2">
                    <button className="lg-hr-forms-workspace__mini-link2" onClick={() => move(i, -1)}>Up</button>
                    <button className="lg-hr-forms-workspace__mini-link2" onClick={() => move(i, 1)}>Down</button>
                    <button className="lg-hr-forms-workspace__mini-link2-2" onClick={() => removeField(i)}>Remove</button>
                  </div>
                </div>
              </div>
            ))}
            <button className="lg-btn--ghost" onClick={addField}>+ Add a field</button>
          </div>

          <button className="lg-btn lg-w-full lg-mt-5" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save form'}</button>
        </div>
      </div>
    </div>
  );
}

function RecentForms({ rows, error }: { rows: any[]; error?: string | null }) {
  /* All four words are statusTone's already — submitted is a wait, approved is
     good, declined is bad, withdrawn is neutral. The map that was here held this
     file's own teal, green, red and amber, which is four of the twenty-nine
     colours the census counted for six meanings. */
  const statusChip = (s: string) => <StatusChip status={s} label={s} />;
  return (
    <div className="lg-hr-forms-workspace__form-panel-card-2">
      <div className="lg-hr-forms-workspace__recent-forms-box">My recent forms</div>
      {error
        ? <div className="lg-p-5 lg-fs-md lg-hr-forms-workspace__color-red-650" role="alert">Your recent forms could not be loaded. {error}</div>
        : rows.length === 0 && <div className="lg-p-5 lg-text-muted lg-fs-md">You haven't submitted any forms yet.</div>}
      {rows.map((s) => (
        <div key={s.id} className="lg-flex lg-items-center lg-gap-3 lg-hr-forms-workspace__recent-forms-box-2">
          <div className="lg-flex-1 lg-hr-forms-workspace__div-i6">
            <div className="lg-fs-md lg-fw-700">{s.formName || 'Form'}</div>
            <div className="lg-fs-sm lg-text-muted">{s.reference}{s.approvalReference ? ` · approval ${s.approvalReference}` : ''}</div>
          </div>
          {statusChip(s.status)}
        </div>
      ))}
    </div>
  );
}

function formIcon(code: string) {
  return ({ leave: 'LV', timesheet_correction: 'TS', change_details: 'CD', higher_duties: 'HD', study: 'ST', flexible: 'FX', reimbursement: '$', vehicle: 'VH' } as any)[code] || 'FM';
}

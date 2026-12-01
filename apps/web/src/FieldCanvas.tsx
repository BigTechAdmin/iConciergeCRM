import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { DIcon } from './DashKit';
import { useDialog, useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { StatusChip } from './ui';
import { api, FieldDef } from './api';
import './styles/screens/batch6.css';

/* =============================================================================
 * FieldCanvas — the in-context "Design this screen" panel.
 *
 * Opens right on a real screen (e.g. the Customer form) and lets an authorised
 * user add a data field, add/assign sections, reorder, show/hide and relabel —
 * all written straight back to the database via the existing field-metadata
 * engine. The screen behind it reflects the changes immediately, for everyone.
 * (First slice: manages the entity's CUSTOM fields; standard fields come next.)
 * ===========================================================================*/

const TYPES: { value: string; label: string; dataType: string }[] = [
  { value: 'string', label: 'Short text', dataType: 'string' },
  { value: 'text', label: 'Long text', dataType: 'text' },
  { value: 'number', label: 'Number', dataType: 'number' },
  { value: 'date', label: 'Date', dataType: 'date' },
  { value: 'boolean', label: 'Yes / No', dataType: 'boolean' },
];

const toCode = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^([0-9])/, 'f_$1').slice(0, 40) || 'field';

export function FieldCanvas({ entity, entityLabel, onClose, onChanged }: { entity: string; entityLabel?: string; onClose: () => void; onChanged: () => void }) {
  const fieldForm = useDialogForm();
  const confirm = useConfirm();
  const [fields, setFields] = useState<FieldDef[]>([]);
  const [extraSections, setExtraSections] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ section: string } | null>(null);
  const [form, setForm] = useState({ label: '', type: 'string', section: '' });

  /* `msg` is drawn in a GREEN box and every catch below wrote the server's
     refusal into it, so a field that was not created, not moved and not deleted
     read as done. Failure is its own state and its own red alert now. The load
     had no catch at all either, so a failed read left the canvas empty, which
     reads as a council that has added no fields of its own. */
  const [err, setErr] = useState<string | null>(null);
  const load = async () => {
    try {
      const { fields } = await api.fields(entity, true);
      setFields(fields.filter((f) => f.isCustom).sort((a, b) => a.displayOrder - b.displayOrder));
      setErr(null);
    } catch (e: any) {
      setFields([]);
      setErr(`This council's own fields could not be loaded, so none are shown below. ${e?.message || String(e)}`.trim());
    }
  };
  useEffect(() => { load(); }, [entity]);
  const reload = async () => { await load(); onChanged(); };

  const sections = Array.from(new Set([...fields.map((f) => f.fieldGroup || 'Additional information'), ...extraSections]));
  if (sections.length === 0) sections.push('Additional information');
  const inSection = (s: string) => fields.filter((f) => (f.fieldGroup || 'Additional information') === s);

  const patch = async (code: string, dto: any) => { setBusy(true); try { await api.updateField(entity, code, dto); setErr(null); await reload(); } catch (e: any) { setMsg(null); setErr(e.message || String(e)); } finally { setBusy(false); } };

  const move = async (section: string, idx: number, dir: -1 | 1) => {
    const list = inSection(section); const j = idx + dir; if (j < 0 || j >= list.length) return;
    const a = list[idx], b = list[j];
    setBusy(true);
    try { await api.updateField(entity, a.code, { displayOrder: b.displayOrder }); await api.updateField(entity, b.code, { displayOrder: a.displayOrder }); setErr(null); await reload(); }
    catch (e: any) { setMsg(null); setErr(e.message || String(e)); } finally { setBusy(false); }
  };

  const addField = async () => {
    if (!adding) return;
    const label = form.label.trim(); if (!label) return;
    const t = TYPES.find((x) => x.value === form.type)!;
    setBusy(true); setMsg(null); setErr(null);
    try {
      await api.createField(entity, { code: toCode(label), label, dataType: t.dataType, fieldGroup: adding.section });
      setAdding(null); setForm({ label: '', type: 'string', section: '' });
      await reload(); setMsg(`Added “${label}”.`);
    } catch (e: any) { setMsg(null); setErr(e.message || String(e)); } finally { setBusy(false); }
  };

  const del = async (f: FieldDef) => {
    if (await confirm.ask({
      title: `Delete the field “${f.formLabel}”?`,
      consequence: 'The field is taken off this screen for every user straight away, so nobody can read or enter it any more. Values already recorded against it stay in the record data, but they are no longer shown anywhere, and the field has to be built again from scratch if you want it back.',
      confirmLabel: 'Delete the field',
      danger: true,
    }) === null) return;
    setBusy(true);
    try { await api.deleteField(entity, f.code); setErr(null); await reload(); } catch (e: any) { setMsg(null); setErr(e.message || String(e)); } finally { setBusy(false); }
  };

  /* ---- THIS PANEL IS A PAGE OF ITS OWN, AND HAS TO SAY SO -------------------
   * Measured with the panel open over the property register: the document title
   * said "Property, LGERP", the only heading in the accessibility tree was the
   * register's <h1> "Property", and the whole register underneath was still
   * exposed and operable behind the scrim. So a screen reader announced the
   * screen the person had just covered up, and offered them its hundreds of
   * controls (WCAG 2.4.2 Page Titled, 2.4.6 Headings and Labels, 1.3.1).
   *
   * Three things fix it together, and all three are what the rest of the product
   * already does:
   *   • `useDialog`: role, initial focus, a focus trap, Escape, focus restored
   *     to the "Design this screen" button, and everything behind taken out of
   *     the accessibility tree. This panel is genuinely modal: the scrim covers
   *     the menu as well, so leaving the menu live would expose controls nobody
   *     can reach. The panel has three ways out (✕, Done, Escape), so nothing is
   *     trapped.
   *   • The header is the panel's own <h1>, and names it.
   *   • The panel is portalled into <main>, the way FieldDesigner already is,
   *     because a11y.ts composes the document title from the first <h1> inside
   *     <main> that is NOT inert. Rendered as a SIBLING of <main> the heading is
   *     invisible to that query and the tab keeps the covered register's name.
   *     S.overlay-style fixed positioning means it paints in exactly the same
   *     place either way. */
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [host] = useState<HTMLElement | null>(
    () => (typeof document === 'undefined' ? null : document.getElementById('lg-main')));

  const shell = (
    <div className="lg-flex lg-justify-end lg-field-canvas__layer" onMouseDown={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-flex lg-col lg-field-canvas__panel" onMouseDown={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head lg-text-white lg-flex lg-justify-between lg-items-center lg-gap-3 lg-field-canvas__panel-2">
          <div>
            <h1 id={titleId} className="lg-m-0 lg-fs-xl lg-fw-700">Design this screen</h1>
            <div className="lg-fs-sm lg-field-canvas__block">{entityLabel || entity} · changes save to the database and show for everyone</div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close the screen designer" title="Close the screen designer"
            className="lg-text-white lg-fs-lg lg-pointer lg-fw-700 lg-field-canvas__btn lg-field-canvas__button-i1">
            <span aria-hidden="true">✕</span>
          </button>
        </div>
        <div className="lg-flex-1 lg-p-5 lg-field-canvas__scroll">
          {msg && <div className="lg-mb-3 lg-fs-md lg-field-canvas__panel-3" role="status">{msg}</div>}
          {err && <div className="lg-err" role="alert">{err}</div>}

          {sections.map((section) => (
            <div key={section} className="lg-mb-5">
              <div className="lg-flex lg-items-center lg-gap-2 lg-mb-2">
                <div className="lg-fw-700 lg-text-brand lg-uppercase lg-fs-sm lg-field-canvas__text">{section}</div>
                <div className="lg-flex-1 lg-field-canvas__panel-4" />
              </div>
              {inSection(section).length === 0 && <div className="lg-text-muted lg-fs-md lg-field-canvas__block-2">No fields yet — add one below.</div>}
              {inSection(section).map((f, i, arr) => (
                <div key={f.code} className={`lg-flex lg-items-center lg-gap-2 lg-mb-2 lg-field-canvas__box ${(f.visible) ? 'lg-field-canvas__div-i2--v1a' : 'lg-field-canvas__div-i2--v1b'}`}>
                  {/* The field's TYPE and whether it is drawn. Neither is a
                      status; both were this file's own radius-10 chip with its
                      own border, one brand-tinted and one grey. */}
                  <StatusChip label={TYPES.find((t) => t.dataType === f.dataType)?.label || f.dataType} tone="progress" />
                  {!f.visible && <StatusChip label="Hidden" tone="neutral" />}
                  {/* Ten rows of these, and every one of them was announced as
                      "edit, blank" and "combo box" with nothing to say which
                      field it configured (WCAG 4.1.2, 3.3.2). The field's own
                      name is the only thing that tells them apart, so it is what
                      each control is named after. */}
                  <input aria-label={`Label for the ${f.formLabel} field`} className="lg-input lg-flex-1 lg-field-canvas__input lg-field-canvas__input-i3" value={f.formLabel} onChange={(e) => setFields((fs) => fs.map((x) => x.code === f.code ? { ...x, formLabel: e.target.value } : x))} onBlur={(e) => { if (e.target.value.trim() && e.target.value !== f.formLabel) patch(f.code, { label: e.target.value.trim() }); }} />
                  <select aria-label={`Section for ${f.formLabel}`} className="lg-input lg-shrink-0 lg-field-canvas__select" value={f.fieldGroup || 'Additional information'} onChange={(e) => patch(f.code, { fieldGroup: e.target.value })}>
                    {sections.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                  <button title={`Move ${f.formLabel} up`} className="lg-pointer lg-fs-md lg-field-canvas__btn-2" disabled={busy || i === 0} onClick={() => move(section, i, -1)}><span aria-hidden="true">↑</span></button>
                  <button title={`Move ${f.formLabel} down`} className="lg-pointer lg-fs-md lg-field-canvas__btn-2" disabled={busy || i === arr.length - 1} onClick={() => move(section, i, 1)}><span aria-hidden="true">↓</span></button>
                  <button title={f.visible ? `Hide ${f.formLabel}` : `Show ${f.formLabel}`} className="lg-pointer lg-fs-md lg-field-canvas__btn-2" disabled={busy} onClick={() => patch(f.code, { visible: !f.visible })}>{f.visible ? <DIcon k="eye" size={15} /> : <DIcon k="eye-off" size={15} />}</button>
                  <button title={`Delete ${f.formLabel}`} className="lg-text-danger lg-pointer lg-fs-md lg-field-canvas__btn-2" disabled={busy} onClick={() => del(f)}><DIcon k="trash" size={15} /></button>
                </div>
              ))}
              {adding?.section === section ? (
                <div className="lg-p-3 lg-mt-2 lg-field-canvas__box-2">
                  <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
                    <label className="lg-flex-1 lg-field-canvas__label-i4" htmlFor={fieldForm.id('label')}><div className="lg-fs-sm lg-fw-600 lg-mb-1">Field label<RequiredMark /></div><input autoFocus {...fieldForm.require('label', 'Field label', form.label)} className="lg-input" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="e.g. Preferred contact time" /></label>
                    <label><div className="lg-fs-sm lg-fw-600 lg-mb-1">Type</div><select className="lg-input" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
                    <button {...fieldForm.saveButton(addField, { busy })} className="lg-btn">Add</button>
                    {fieldForm.whyDisabled}
                    <button className="lg-btn--ghost" onClick={() => setAdding(null)}>Cancel</button>
                  </div>
                  {form.label && <div className="lg-hint lg-mt-2" >Saved as “{toCode(form.label)}” on the {entityLabel || entity} record.</div>}
                </div>
              ) : (
                <button className="lg-btn--ghost lg-mt-1" onClick={() => setAdding({ section })}>+ Add field to “{section}”</button>
              )}
            </div>
          ))}

          <button className="lg-btn--ghost lg-mt-2" onClick={async () => { const name = await confirm.ask({ title: 'Add a section', consequence: 'A section is a heading that groups fields on the form, so the person filling it in can see where they are. It appears on the form exactly as you write it here.', confirmLabel: 'Add the section', reason: { label: 'Section name', placeholder: 'About the property', requiredMessage: 'Give the section a name. It is a heading on the form, so it needs words.' },
            }); if (name) setExtraSections((s) => [...s, name.trim()]);
          }}>+ Add section</button>
        </div>
        <div className="lg-flex lg-justify-end lg-field-canvas__card">
          <button className="lg-btn" onClick={onClose}>Done</button>
        </div>
        {confirm.node}
      </div>
    </div>
  );
  return host ? createPortal(shell, host) : shell;
}


/* ---- The type badge, and why the row no longer fades ----------------------
 * The badge was 10px white on the brand fill. On its own that is 7.6:1 and
 * fine; on a HIDDEN field's row it was not, because the row carried
 * `opacity: 0.65` and opacity composites the text and its fill together.
 * Measured in the browser: 3.34:1 against the 4.5:1 that 10px text needs
 * (WCAG 1.4.3). Raising the size or the weight cannot reach 4.5:1 through a
 * 0.65 fade, and neither can a darker chip, because the fade takes whatever is
 * under it with it.
 *
 * So the fade goes. It was carrying meaning on its own anyway: "this field is
 * hidden" was said in nothing but a dimmer row. The row now says it in words,
 * next to the badge, and keeps the grey fill it already had. The badge itself
 * becomes the product's standard brand chip: the BRAND_CHIP fill with the
 * brand as the ink, the pair RecordsMapping's chip('brand') uses, so it is a
 * council's own colour rather than a value written here, and it measures the
 * same on a hidden row as on a visible one. */

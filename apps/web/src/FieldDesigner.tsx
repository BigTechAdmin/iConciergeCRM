import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, FieldDef } from './api';
import { StatusChip } from './ui';
import { PageShell } from './ScreenChrome';
import { LookupOptions } from './LookupOptions';
import { RequiredMark, useDialogForm, useConfirm } from './Dialog';
import './styles/screens/batch5.css';

const byLabel = (a: FieldDef, b: FieldDef) => (a.formLabel || a.code).localeCompare(b.formLabel || b.code);

/* ---- WHICH REGISTER'S FIELDS THESE ARE -------------------------------------
 * Eight menu rows across eight different modules are all labelled "Configure
 * Fields" and all open this one component, and its heading was the fixed string
 * "Configure fields". Measured in the running app, five of them answered those
 * two words to heading navigation and carried the identical document title
 * "Configure fields, LGERP", so nothing on the screen, in the browser tab or in
 * the window list said whether you were about to add a column to Property or to
 * Permits. WCAG 2.4.6 Headings and Labels (AA).
 *
 * The record's own name is what tells them apart, so the heading carries it.
 * These are the eight entities the menu and the registers actually pass (see
 * DESIGNABLE in App.tsx, which names them the same way); anything else falls
 * back to the entity code made readable, so a register added later is named
 * rather than left blank. */
const ENTITY_LABEL: Record<string, string> = {
  property: 'Property', customer: 'Customer', street: 'Street', suburb: 'Suburb',
  asset: 'Asset', da_application: 'Development Application', permit: 'Permit',
  rate_assessment: 'Rate Assessment',
};
const entityLabel = (entity: string) => ENTITY_LABEL[entity]
  || entity.replace(/_/g, ' ').replace(/(^|\s)([a-z])/g, (_m, s, c) => s + c.toUpperCase());

const TYPES = [
  { v: 'string', l: 'Text' }, { v: 'integer', l: 'Whole number' }, { v: 'decimal', l: 'Decimal' },
  { v: 'money', l: 'Currency' }, { v: 'boolean', l: 'Yes / No' }, { v: 'date', l: 'Date' },
  { v: 'datetime', l: 'Date & time' }, { v: 'html', l: 'Rich text' }, { v: 'lookup', l: 'Dropdown list' },
];
const typeLabel = (v: string) => TYPES.find((t) => t.v === v)?.l ?? v;

/** Configure the fields on a module: list existing fields (edit their label,
 *  hint, required flag and whether they show as a column) and add new ones. */
export function FieldDesigner({ entity, onClose, onDone }: { entity: string; onClose: () => void; onDone: (msg: string) => void; }) {
  const [fields, setFields] = useState<FieldDef[] | null>(null);
  const [mode, setMode] = useState<'list' | 'form'>('list');
  const [editing, setEditing] = useState<FieldDef | null>(null); // null in form mode = adding
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const { ask, node: confirmNode } = useConfirm();

  async function loadFields() {
    try { setFields((await api.fields(entity)).fields); } catch (e: any) { setError(e.message || String(e)); }
  }
  useEffect(() => { loadFields(); /* eslint-disable-next-line */ }, [entity]);

  function openAdd() { setEditing(null); setMode('form'); }
  function openEdit(f: FieldDef) { setEditing(f); setMode('form'); }
  async function afterSave(msg: string) { await loadFields(); setMode('list'); onDone(msg); }
  async function removeField(f: FieldDef) {
    if (await ask({
      title: `Delete the custom field “${f.formLabel}”?`,
      consequence: `The field is taken off the ${entityLabel(entity)} screens for everybody, so it can no longer be filled in, searched on or shown as a column.\n\n`
        + 'This is only allowed while no record holds a value in it, and the server will refuse the delete if one does. Once it is gone it cannot be undone: the field would have to be created again, with its label, hint, group and settings set up from scratch.',
      confirmLabel: 'Delete the field',
      danger: true,
    }) === null) return;
    setError(null);
    try { await api.deleteField(entity, f.code); await loadFields(); onDone(`Deleted "${f.formLabel}".`); }
    catch (e: any) { setError(e.message || String(e)); }
  }
  void onClose;

  /* ---- THE OVERLAY BELONGS INSIDE <main>, WHERE ITS HEADING CAN BE FOUND ----
   * Three of the eight "Configure Fields" rows (Assets, Building & Planning and
   * Permits & Approvals) are opened from App's own `fields` state, and that
   * renders this component as a SIBLING of <main> rather than inside it. The
   * overlay covers the content area, so the screen underneath is correctly
   * marked inert by useCoveredInert, which left <main> holding exactly one
   * <h1>, an inert one, naming a screen nobody can see, and no live heading at
   * all. Measured on those three rows: zero headings on show inside <main>
   * (WCAG 2.4.6), and because a11y.ts reads `main h1` to compose the document
   * title, the browser tab said "Asset Register", "Conditions Library" and
   * "Register" while showing the field designer (WCAG 2.4.2 Page Titled, A).
   *
   * Rendering through a portal into <main> is what the other five rows already
   * get for free, and it is where this overlay belongs: it covers the content
   * area and nothing else. It is layout-neutral, because S.overlayContent is
   * `position: fixed` with explicit insets, so it paints in exactly the same
   * place, and React keeps the event and context tree unchanged, so the menu,
   * the focus context and useCoveredInert all behave as before.
   *
   * The lookup happens once, on first render, when <main> is already mounted
   * (this component only mounts after a menu row has been pressed). If it is
   * ever missing, the overlay renders where it stands, which is what it did
   * before, rather than not rendering at all. */
  const [host] = useState<HTMLElement | null>(
    () => (typeof document === 'undefined' ? null : document.getElementById('lg-main')));

  const shell = (
    <PageShell title={`Configure Fields · ${entityLabel(entity)}`}>
        {/* The product's own confirmation dialog. See Dialog.tsx. */}
        {confirmNode}
        {mode === 'list' && (
          <>
            <div className="lg-drawer-body">
              {error && <div className="lg-err" role="alert">{error}</div>}
              <div className="lg-flex lg-justify-between lg-items-center lg-mb-3 lg-gap-3">
                <input className="lg-input lg-mb-0 lg-field-designer__input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search fields by name, code or group…" />
                <button className="lg-btn" onClick={openAdd}>+ Add a field</button>
              </div>
              {(() => {
                const q = query.trim().toLowerCase();
                const shown = (fields ?? []).slice().sort(byLabel).filter((f) => !q
                  || (f.formLabel || '').toLowerCase().includes(q)
                  || (f.code || '').toLowerCase().includes(q)
                  || (f.fieldGroup || '').toLowerCase().includes(q));
                return (<>
                <div className="lg-fs-md lg-mb-2 lg-field-designer__box">{fields ? `${shown.length}${q ? ` of ${fields.length}` : ''} field${shown.length === 1 ? '' : 's'}` : 'Loading…'} — click a field to edit it.</div>
              <table className="lg-w-full lg-collapse lg-fs-md">
                <thead><tr>
                  <th className="lg-field-designer__th">Field</th><th className="lg-field-designer__th">Type</th><th className="lg-field-designer__th">Group</th>
                  <th className="lg-text-center lg-field-designer__head-cell">Required</th><th className="lg-text-center lg-field-designer__head-cell">In list</th><th className="lg-field-designer__th"></th>
                </tr></thead>
                <tbody>
                  {shown.map((f) => (
                    <tr key={f.code}>
                      <td className="lg-field-designer__td"><b>{f.formLabel}</b>{f.isCustom && <StatusChip label="CUSTOM" tone="progress" className="lg-ml-2" />}<div className="lg-text-muted lg-fs-xs">{f.code}</div></td>
                      <td className="lg-field-designer__td">{typeLabel(f.dataType)}{f.calculated ? ' · calc' : ''}</td>
                      <td className="lg-field-designer__td">{f.fieldGroup || '—'}</td>
                      <td className="lg-text-center lg-field-designer__td">{f.mandatory ? '✓' : ''}</td>
                      <td className="lg-text-center lg-field-designer__td">{f.inGrid ? '✓' : ''}</td>
                      <td className="lg-text-right lg-nowrap lg-field-designer__td">
                        <button className="lg-btn--sm" onClick={() => openEdit(f)}>Edit</button>
                        {f.isCustom && <button className="lg-btn--sm lg-ml-2 lg-field-designer__btn" onClick={() => removeField(f)}>Delete</button>}
                      </td>
                    </tr>
                  ))}
                  {!shown.length && fields && <tr><td colSpan={6} className="lg-text-muted lg-field-designer__td lg-field-designer__cell">No fields match “{query}”.</td></tr>}
                </tbody>
              </table>
                </>);
              })()}
            </div>
          </>
        )}

        {mode === 'form' && (
          <FieldForm entity={entity} field={editing} onCancel={() => setMode('list')} onSaved={afterSave} />
        )}
    </PageShell>
  );

  return host ? createPortal(shell, host) : shell;
}

/** Add a new field, or edit an existing one's label / hint / required / column. */
function FieldForm({ entity, field, onCancel, onSaved }: {
  entity: string; field: FieldDef | null; onCancel: () => void; onSaved: (msg: string) => void;
}) {
  const form = useDialogForm();
  const editing = !!field;
  const [label, setLabel] = useState(field?.formLabel ?? '');
  const [dataType, setDataType] = useState(field?.dataType ?? 'string');
  const [mandatory, setMandatory] = useState(!!field?.mandatory);
  const [addToGrid, setAddToGrid] = useState(!!field?.inGrid);
  const [hint, setHint] = useState(field?.hint ?? '');
  const [options, setOptions] = useState<string[]>(['']);
  const [calculated, setCalculated] = useState(!!field?.calculated);
  const [expression, setExpression] = useState(field?.calculationExpression ?? '');
  // full field-configuration set
  const [initialValue, setInitialValue] = useState(field?.initialValue ?? '');
  const [emptyText, setEmptyText] = useState(field?.emptyText ?? '');
  const [format, setFormat] = useState(field?.format ?? '');
  const [formatError, setFormatError] = useState(field?.formatError ?? '');
  const [inputMask, setInputMask] = useState(field?.inputMask ?? '');
  const [validationRegex, setValidationRegex] = useState(field?.validationRegex ?? '');
  const [validationError, setValidationError] = useState(field?.validationError ?? '');
  const [minValue, setMinValue] = useState<string>(field?.minValue != null ? String(field.minValue) : '');
  const [maxValue, setMaxValue] = useState<string>(field?.maxValue != null ? String(field.maxValue) : '');
  const [minLength, setMinLength] = useState<string>(field?.minLength != null ? String(field.minLength) : '');
  const [maxLength, setMaxLength] = useState<string>(field?.maxLength != null ? String(field.maxLength) : '');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const newCode = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);

  // options common to add + edit (the full configuration set)
  function commonPayload() {
    return {
      hint, addToGrid, initialValue, emptyText, format, formatError, inputMask,
      validationRegex, validationError, minValue, maxValue, minLength, maxLength,
    };
  }

  async function submit() {
    setBusy(true); setError(null);
    try {
      if (editing) {
        await api.updateField(entity, field!.code, {
          label, mandatory: field!.readonly || field!.calculated ? undefined : mandatory, ...commonPayload(),
        });
        onSaved(`Field “${label}” updated.`);
      } else {
        await api.createField(entity, {
          code: newCode, label, dataType, mandatory: calculated ? false : mandatory,
          calculated, calculationExpression: calculated ? expression : undefined,
          options: dataType === 'lookup' ? options.filter((o) => o.trim()).map((o) => ({ label: o })) : undefined,
          ...commonPayload(),
        });
        onSaved(`Custom field “${label}” added to the ${entity} module.`);
      }
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  const isText = ['string', 'html'].includes(dataType);
  const isNumber = ['integer', 'decimal', 'money'].includes(dataType);

  return (
    <>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        <div className="lg-fw-700 lg-text-brand lg-mb-3">{editing ? `Edit “${field!.formLabel}”` : 'Add a field'}</div>

        <div className="lg-field"><label className="lg-label" htmlFor={form.id('label')}>Field label<RequiredMark /></label>
          <input {...form.require('label', 'Field label', label)} className="lg-input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Heritage Order No." />
          {editing ? <div className="lg-hint">Stored as <code>{field!.code}</code> (can’t change)</div>
                   : newCode && <div className="lg-hint">Stored as <code>{newCode}</code></div>}
        </div>

        <div className="lg-field"><label className="lg-label">Type</label>
          {editing
            ? <input className="lg-input lg-field-designer__field-form-input" value={typeLabel(dataType)} disabled />
            : <select className="lg-input" value={dataType} onChange={(e) => setDataType(e.target.value)}>{TYPES.map((t) => <option key={t.v} value={t.v}>{t.l}</option>)}</select>}
        </div>

        {/* Editing a dropdown/lookup field: manage its options here. */}
        {editing && dataType === 'lookup' && field!.lookupSetCode && (
          <div className="lg-field"><label className="lg-label">Dropdown options</label>
            <LookupOptions setCode={field!.lookupSetCode} />
          </div>
        )}

        {!editing && dataType === 'lookup' && (
          <div className="lg-field"><label className="lg-label">Dropdown options</label>
            {options.map((o, i) => (
              <div key={i} className="lg-lot-row">
                <input className="lg-input lg-mb-0" value={o} placeholder={`Option ${i + 1}`} onChange={(e) => setOptions(options.map((x, j) => j === i ? e.target.value : x))} />
                {options.length > 1 && <button className="lg-btn--sm" aria-label={`Remove option ${i + 1}`} onClick={() => setOptions(options.filter((_, j) => j !== i))}><span aria-hidden="true">✕</span></button>}
              </div>
            ))}
            <button className="lg-btn--sm" onClick={() => setOptions([...options, ''])}>+ Add option</button>
          </div>
        )}

        <div className="lg-field"><label className="lg-label">Hint text</label><input className="lg-input" value={hint} onChange={(e) => setHint(e.target.value)} placeholder="optional helper text" /></div>

        {!editing && (
          <label className="lg-flex lg-field-designer__chk"><input type="checkbox" checked={calculated} onChange={(e) => setCalculated(e.target.checked)} />Calculated field (value is computed, not entered)</label>
        )}
        {!editing && calculated && (
          <div className="lg-field">
            <label className="lg-label">Formula</label>
            <input className="lg-input" value={expression} onChange={(e) => setExpression(e.target.value)} placeholder="e.g. land_area * 0.5" />
            <div className="lg-hint">Reference other field codes with + − × ÷ and ( ). Example: <code>rateable_value * 0.005</code>.</div>
          </div>
        )}
        {(() => {
          // A value that is filled in automatically (read-only / derived /
          // auto-numbered / calculated) can't sensibly be "required" — show the
          // box on every field for consistency, but disable it where it can't apply.
          const autoFilled = !!(field?.readonly || field?.autoIncrement || calculated);
          return (
            <>
              <label className={`lg-flex lg-field-designer__chk ${(autoFilled) ? 'lg-field-designer__label-i1--v1a' : 'lg-field-designer__label-i1--v1b'}`}>
                <input type="checkbox" disabled={autoFilled} checked={!autoFilled && mandatory} onChange={(e) => setMandatory(e.target.checked)} />
                Required field
              </label>
              {autoFilled && <div className="lg-hint lg-mb-2 lg-field-designer__field-form-box">This field is filled in automatically, so it can’t be made required.</div>}
            </>
          );
        })()}
        <label className="lg-flex lg-field-designer__chk"><input type="checkbox" checked={addToGrid} onChange={(e) => setAddToGrid(e.target.checked)} />Show as a column on the list</label>

        <div className="lg-field-designer__field-form-box-2"/>
        <div onClick={() => setShowAdvanced((s) => !s)} className="lg-pointer lg-fw-700 lg-text-brand lg-fs-md lg-mb-2">
          {showAdvanced ? '▾' : '▸'} Advanced settings (initial value, format, validation…)
        </div>
        {showAdvanced && (
          <div>
            <div className="lg-field"><label className="lg-label">Initial value</label>
              {dataType === 'boolean' ? (
                <>
                  <select className="lg-input" value={initialValue} onChange={(e) => setInitialValue(e.target.value)}>
                    <option value="">— (defaults to No)</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                  <div className="lg-hint">A Yes/No field only accepts Yes or No.</div>
                </>
              ) : (
                <>
                  <input className="lg-input" value={initialValue} onChange={(e) => setInitialValue(e.target.value)} placeholder="prefilled when a new record is created" />
                  <div className="lg-hint">Use tokens <code>{'{TODAY}'}</code>, <code>{'{NOW}'}</code>, <code>{'{USER}'}</code> for dynamic defaults.</div>
                </>
              )}
            </div>
            <div className="lg-field"><label className="lg-label">Empty text</label>
              <input className="lg-input" value={emptyText} onChange={(e) => setEmptyText(e.target.value)} placeholder="shown in the list when this field is blank" />
            </div>
            {isText && (
              <div className="lg-field"><label className="lg-label">Input mask</label>
                <input className="lg-input" value={inputMask} onChange={(e) => setInputMask(e.target.value)} placeholder="e.g. (##) #### ####" />
                <div className="lg-hint">Guides typing. <code>#</code> = digit, <code>A</code> = letter.</div>
              </div>
            )}
            {(isText || isNumber) && (
              <>
                <div className="lg-field"><label className="lg-label">Display format</label>
                  <input className="lg-input" value={format} onChange={(e) => setFormat(e.target.value)} placeholder={isNumber ? 'e.g. $#,##0.00' : 'e.g. UPPERCASE'} />
                </div>
                <div className="lg-field"><label className="lg-label">Format error message</label>
                  <input className="lg-input" value={formatError} onChange={(e) => setFormatError(e.target.value)} placeholder="shown if the value doesn’t match the format" />
                </div>
              </>
            )}
            {isText && (
              <>
                <div className="lg-field"><label className="lg-label">Validation pattern (regex)</label>
                  <input className="lg-input" value={validationRegex} onChange={(e) => setValidationRegex(e.target.value)} placeholder="e.g. ^[0-9]{4}$" />
                </div>
                <div className="lg-field"><label className="lg-label">Validation error message</label>
                  <input className="lg-input" value={validationError} onChange={(e) => setValidationError(e.target.value)} placeholder="shown if the value fails the pattern" />
                </div>
                <div className="lg-flex lg-gap-3">
                  <div className="lg-field lg-flex-1"><label className="lg-label">Min length</label><input className="lg-input" type="number" value={minLength} onChange={(e) => setMinLength(e.target.value)} /></div>
                  <div className="lg-field lg-flex-1"><label className="lg-label">Max length</label><input className="lg-input" type="number" value={maxLength} onChange={(e) => setMaxLength(e.target.value)} /></div>
                </div>
              </>
            )}
            {isNumber && (
              <div className="lg-flex lg-gap-3">
                <div className="lg-field lg-flex-1"><label className="lg-label">Minimum value</label><input className="lg-input" type="number" value={minValue} onChange={(e) => setMinValue(e.target.value)} /></div>
                <div className="lg-field lg-flex-1"><label className="lg-label">Maximum value</label><input className="lg-input" type="number" value={maxValue} onChange={(e) => setMaxValue(e.target.value)} /></div>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="lg-drawer-foot">
        <button className="lg-btn--ghost" onClick={onCancel}>‹ Back</button>
        {form.whyDisabled}
        <button {...form.saveButton(submit, { busy })} className="lg-btn">{busy ? 'Saving…' : editing ? 'Save changes' : 'Add field'}</button>
      </div>
    </>
  );
}


import { useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { useFlash } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { useConfirm } from './Dialog';
import './styles/screens/batch6.css';

type Val = { code: string; label: string; sortOrder: number; isActive: boolean };

/** A maintenance screen for a lookup list (e.g. Property Attributes): list the
 *  values, add new ones, rename them, and activate/deactivate them. */
export function LookupRegister({ setCode, title, singular, configurable }: { setCode: string; title: string; singular: string; configurable?: boolean }) {
  const confirm = useConfirm();
  const [rows, setRows] = useState<Val[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');
  const [cfgFor, setCfgFor] = useState<Val | null>(null);

  async function load() {
    /* The rows are emptied on a failure as well as the message being kept: a
       refused reload used to leave the PREVIOUS set's values on screen under
       the error, so switching from one lookup set to a broken one read as
       "this set contains those values", which is a different list entirely. */
    try { setRows(await api.lookupAll(setCode)); setError(null); } catch (e: any) { setRows([]); setError(e.message || String(e)); }
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [setCode]);

  /* These were `window.prompt`, on a screen whose whole job is naming things
     every other module then shows to residents and staff. A prompt cannot say
     what the name is for, cannot refuse a blank one in words, and looks like a
     browser fault rather than part of the product. */
  async function addNew() {
    const name = await confirm.ask({
      title: `Add a ${singular.toLowerCase()}`,
      consequence: `This becomes one of the choices staff pick from, and in several registers it is shown to residents as well, so name it the way the council says it out loud.`,
      confirmLabel: 'Add it',
      reason: { label: `${singular} name`, requiredMessage: `Enter a name for the ${singular.toLowerCase()}.` },
    });
    if (name === null) return;
    /* A REFUSED WRITE IS NOT A FAILED READ. All three of these used to call
       `setError`, which is the state handed to `DataGrid error=` — so a refused
       add or rename replaced the register's own read failure and, on an empty
       set, was drawn inside the grid as though it explained the emptiness. They
       go to the failure half of useFlash: red, role="alert", persistent, and
       nothing to do with whether the list below could be read. */
    try { await api.addLookup(setCode, name.trim()); await load(); setFlash(`Added “${name.trim()}”.`); }
    catch (e: any) { setFlash(`That was not added. ${e?.message || String(e)}`.trim(), 'fail'); }
  }
  async function rename(v: Val) {
    const name = await confirm.ask({
      title: `Rename “${v.label}”`,
      /* Said because it is the surprise: renaming changes what every existing
         record appears to say, because they hold the code rather than the
         words. That is usually what somebody wants, and occasionally not. */
      consequence: 'Every record already using this will show the new wording, including records created years ago. The underlying code does not change, so nothing is re-filed or re-sentenced.',
      confirmLabel: 'Rename it',
      reason: { label: 'New name', initial: v.label, requiredMessage: 'Enter the new name.' },
    });
    if (name === null || name.trim() === v.label) return;
    try { await api.updateLookup(setCode, v.code, { label: name.trim() }); await load(); setFlash('Saved.'); }
    catch (e: any) { setFlash(`“${v.label}” was not renamed. ${e?.message || String(e)}`.trim(), 'fail'); }
  }
  async function toggle(v: Val) {
    try { await api.updateLookup(setCode, v.code, { isActive: !v.isActive }); await load(); setFlash(v.isActive ? `“${v.label}” deactivated.` : `“${v.label}” reactivated.`); }
    catch (e: any) { setFlash(`“${v.label}” was not ${v.isActive ? 'deactivated' : 'reactivated'}. ${e?.message || String(e)}`.trim(), 'fail'); }
  }

  // Standard search-screen chrome: DataGrid gives the filter header row + the
  // right-hand cog, matching every other register in the system.
  const cols: GridCol[] = [
    { key: 'label', label: singular, render: (r) => <b className={`${(r.isActive) ? 'lg-lookup-register__b-i1--v1a' : 'lg-lookup-register__b-i1--v1b'}`}>{r.label}</b> },
    { key: 'code', label: 'Code', render: (r) => <span className="lg-text-muted lg-fs-sm">{r.code}</span> },
    { key: 'isActive', label: 'Status', width: 110, render: (r) => r.isActive ? 'Active' : 'Inactive', value: (r) => (r.isActive ? 'Active' : 'Inactive') },
  ];
  const actions = [
    { label: 'Rename', onClick: (r: any) => rename(r) },
    ...(configurable ? [{ label: 'Configure sub-fields', onClick: (r: any) => setCfgFor(r) }] : []),
    { label: 'Deactivate', onClick: (r: any) => toggle(r), hide: (r: any) => !r.isActive },
    { label: 'Reactivate', onClick: (r: any) => toggle(r), hide: (r: any) => r.isActive },
  ];

  // Sort ONCE per load, not once per render. This used to be inline in the JSX
  // (`rows={(rows ?? []).slice().sort(…)}`), which handed DataGrid a brand-new
  // array object on every single render — and DataGrid used to reset its page
  // whenever the array identity changed, so Property Attributes (49 values, two
  // pages) snapped back to page 1 the instant you pressed Next and rows 26–49
  // were unreachable. DataGrid now compares row CONTENT rather than the array,
  // so this memo is belt-and-braces — but it is also simply the right thing to
  // do: re-sorting 49 rows on every keystroke in a filter box is wasted work.
  const sorted = useMemo(() => (rows ?? []).slice().sort((a, b) => a.label.localeCompare(b.label)), [rows]);

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader(title)} />
      {flashRegion}
      {error && <div className="lg-err lg-lookup-register__block" role="alert">{error}</div>}
      <div className="lg-lookup-register__block-2">
        <DataGrid gridId={`lookup_${setCode}`} columns={cols} rows={sorted} error={error}
          actions={actions} createLabel={`Add ${singular}`} onCreate={addNew}
          empty={rows === null ? 'Loading…'
            : emptyState(`No ${title.toLowerCase()} yet.`,
                `These are the choices staff pick from in this field, and in several registers residents see them too. Add the first ${singular.toLowerCase()} with the button above.`)} />
      </div>
      {cfgFor && <AttributeConfigEditor value={cfgFor} onClose={() => setCfgFor(null)} onSaved={() => { setCfgFor(null); setFlash('Sub-field configuration saved.'); }} />}
      {confirm.node}
    </div>
  );
}

type SubField = { code: string; label: string; kind: string; lookupSetCode?: string };

/** Define the up-to-four coded/text/date sub-fields (and an optional amount)
 *  that an attribute type carries — e.g. a "Zoning" attribute holding
 *  Instrument / Zone / Gazettal date, or a "Contributions" attribute with a
 *  plan reference and a dollar amount. Mirrors Authority's attribute setup. */
function AttributeConfigEditor({ value, onClose, onSaved }: { value: Val; onClose: () => void; onSaved: () => void }) {
  const [fields, setFields] = useState<SubField[]>([]);
  const [hasAmount, setHasAmount] = useState(false);
  const [amountLabel, setAmountLabel] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.attributeConfig(value.code).then((c) => {
      setFields(c.fields || []); setHasAmount(!!c.hasAmount); setAmountLabel(c.amountLabel || ''); setLoading(false);
    }).catch((e) => { setErr(e.message || String(e)); setLoading(false); });
  }, [value.code]);

  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'field';
  const setF = (i: number, patch: Partial<SubField>) => setFields((fs) => fs.map((f, j) => j === i ? { ...f, ...patch } : f));
  const addField = () => { if (fields.length >= 4) return; setFields((fs) => [...fs, { code: '', label: '', kind: 'text' }]); };
  const removeField = (i: number) => setFields((fs) => fs.filter((_, j) => j !== i));

  async function save() {
    try {
      const payload = {
        hasAmount, amountLabel: amountLabel || null,
        fields: fields.filter((f) => f.label.trim()).map((f) => ({ code: f.code?.trim() || slug(f.label), label: f.label.trim(), kind: f.kind, lookupSetCode: f.kind === 'coded' ? (f.lookupSetCode || '').trim() || undefined : undefined })),
      };
      await api.saveAttributeConfig(value.code, payload);
      onSaved();
    } catch (e: any) { setErr(e.message || String(e)); }
  }

  return (
    <div className="lg-overlay" onClick={onClose}>
      <div className="lg-drawer lg-lookup-register__attribute-config-editor-col" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head"><span>Configure “{value.label}” sub-fields</span><button className="lg-close-x" onClick={onClose} aria-label="Close"><span aria-hidden="true">×</span></button></div>
        <div className="lg-drawer-body">
          {err && <div className="lg-err" role="alert">{err}</div>}
          {loading ? <div className="lg-p-5">Loading…</div> : (<>
            <p className="lg-fs-md lg-text-muted lg-mt-0">Add up to four sub-fields captured whenever this attribute is applied to a property. These flow through to the s10.7 planning-certificate notation.</p>
            {fields.map((fld, i) => (
              <div key={i} className="lg-grid lg-gap-2 lg-items-end lg-mb-3 lg-lookup-register__div-i2">
                <div><label className="lg-label">Label</label><input className="lg-input lg-mb-0" value={fld.label} onChange={(e) => setF(i, { label: e.target.value })} placeholder="e.g. Instrument (LEP)" /></div>
                <div><label className="lg-label">Kind</label>
                  <select className="lg-input lg-mb-0" value={fld.kind} onChange={(e) => setF(i, { kind: e.target.value })}>
                    <option value="text">Text</option><option value="date">Date</option><option value="number">Number</option><option value="coded">Coded list</option>
                  </select>
                </div>
                <div><label className="lg-label">List code</label><input className="lg-input lg-mb-0" disabled={fld.kind !== 'coded'} value={fld.lookupSetCode || ''} onChange={(e) => setF(i, { lookupSetCode: e.target.value })} placeholder="LOOKUP_SET" /></div>
                <button className="lg-btn--sm" aria-label={`Remove sub-field ${i + 1}${fld.label ? `, ${fld.label}` : ''}`} onClick={() => removeField(i)} title="Remove"><span aria-hidden="true">✕</span></button>
              </div>
            ))}
            {fields.length < 4 && <button className="lg-btn--ghost" onClick={addField}>＋ Add sub-field</button>}
            <div className="lg-mt-4 lg-pt-3 lg-lookup-register__attribute-config-editor-box">
              <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-2">
                <input type="checkbox" checked={hasAmount} onChange={(e) => setHasAmount(e.target.checked)} /> Carries a dollar amount
              </label>
              {hasAmount && <div className="lg-lookup-register__attribute-config-editor-col-2"><label className="lg-label">Amount label</label><input className="lg-input lg-mb-0" value={amountLabel} onChange={(e) => setAmountLabel(e.target.value)} placeholder="e.g. Contribution ($)" /></div>}
            </div>
            <div className="lg-flex lg-justify-end lg-gap-2 lg-mt-5">
              <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
              <button className="lg-btn" onClick={save}>Save configuration</button>
            </div>
          </>)}
        </div>
      </div>
    </div>
  );
}

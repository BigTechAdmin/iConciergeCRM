import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { RequiredMark, useDialogForm } from './Dialog';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { StatusChip, useFlash } from './ui';
import './styles/screens/title-types.css';

/* =============================================================================
 * TITLE TYPES (build 35, Changes for Claude version 5).
 *
 * The council defines the shape of a legal title: its fields and the template
 * that reads them out as one line. The form on a property asks for exactly the
 * fields of the title type chosen, and shows the readable title as it is typed.
 * ===========================================================================*/
export type TitleType = { code: string; name: string; label?: string; template?: string; example?: string | null; fields: Array<{ code: string; label: string; required: boolean }>; jurisdiction?: string | null };

/** The same reading-out the server does (a part in [ ] is left out when a field in it is empty). */
export function formatTitle(template: string | null | undefined, values: Record<string, any>): string {
  if (!template) return '';
  const filled = (k: string) => String(values?.[k] ?? '').trim();
  let out = String(template).replace(/\[([^[\]]*)\]/g, (_m, inner: string) => {
    const tokens = [...inner.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((x) => x[1]);
    if (tokens.some((t) => !filled(t))) return '';
    return inner.replace(/\{([a-zA-Z0-9_]+)\}/g, (_x, t) => filled(t));
  });
  out = out.replace(/\{([a-zA-Z0-9_]+)\}/g, (_x, t) => filled(t));
  return out.replace(/\s+/g, ' ').trim();
}

const FALLBACK: TitleType['fields'] = [{ code: 'lot', label: 'Lot', required: false }, { code: 'plan', label: 'Plan', required: false }];

/** The inputs for one title, with the readable title underneath. */
export function TitleFieldsInputs({ type, values, onChange, idBase }: { type: TitleType | null | undefined; values: Record<string, any>; onChange: (v: Record<string, any>) => void; idBase: string }) {
  const fields = type?.fields?.length ? type.fields : FALLBACK;
  const readable = type?.template ? formatTitle(type.template, values) : '';
  return (
    <div className="lg-title-fields">
      <div className="lg-title-fields__grid">
        {fields.map((f) => (
          <label key={f.code} className="lg-label" htmlFor={`${idBase}-${f.code}`}>{f.label}{f.required && <RequiredMark />}
            <input id={`${idBase}-${f.code}`} className="lg-input" value={values?.[f.code] ?? ''} onChange={(e) => onChange({ ...values, [f.code]: e.target.value })} />
          </label>
        ))}
      </div>
      {type && <div className="lg-title-fields__readable" aria-live="polite"><span className="lg-text-muted">Title reads:</span> <b>{readable || (type.example ? `e.g. ${type.example}` : 'fill in the fields')}</b></div>}
    </div>
  );
}

/* ---- Properties, Title Types ------------------------------------------------ */
export function TitleTypesScreen({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.titleTypesAll().then((r) => { setErr(null); setRows(r); }).catch((e) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'name', label: 'Title type' }, { key: 'code', label: 'Code' }, { key: 'jurisdiction', label: 'State or territory' },
    { key: 'kindLabel', label: 'Kind' },
    { key: 'fields', label: 'Fields', render: (r) => (r.fields || []).map((f: any) => f.label).join(', '), value: (r) => (r.fields || []).map((f: any) => f.label).join(', ') },
    { key: 'example', label: 'Reads as', render: (r) => r.example || formatTitle(r.template, {}) },
    { key: 'isActive', label: 'In use', render: (r) => <StatusChip label={r.isActive ? 'On' : 'Off'} tone={r.isActive ? 'good' : 'neutral'} />, value: (r) => (r.isActive ? 'On' : 'Off') },
    { key: 'parcels', label: 'Titles', align: 'right' },
  ];
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Properties', 'Title Types')} />
      {flashRegion}
      <div className="lg-p-5">
        <p className="lg-fs-md lg-text-muted lg-mt-0">The shape of each kind of legal title the council records: its fields, and how they read out as one line on the property, for example "Lot: 144 Sec: 22 Por: 37o9 Sh: 61". The common types for every state and territory, Norfolk Island, company title and the historical identifiers are here to switch on; change any of them or add your own. Only the types switched on are offered on a property.</p>
        {/* Build 39 (Changes for Claude version 9): a predefined filter for each state or territory,
            and one for the types switched on. */}
        <DataGrid gridId="property:title-types" columns={cols} rows={rows} error={err}
          quickFilters={[
            { key: 'on', label: 'In use', test: (r: any) => !!r.isActive },
            ...[...new Set(rows.map((r: any) => String(r.jurisdiction || '').toUpperCase()).filter(Boolean))].sort((a, b) => (a === 'ALL' ? -1 : b === 'ALL' ? 1 : a.localeCompare(b)))
              .map((j) => ({ key: `j:${j}`, label: j === 'ALL' ? 'Every state' : j === 'NF' ? 'Norfolk Island (NF)' : j, test: (r: any) => String(r.jurisdiction || '').toUpperCase() === j })),
          ]}
          onRowClick={canEdit ? (r) => setEdit(r) : undefined}
          createLabel={canEdit ? 'Add a title type' : undefined}
          onCreate={canEdit ? () => setEdit({ isNew: true, code: '', name: '', jurisdiction: 'NSW', kind: 'torrens', template: '', isActive: true, fields: [{ code: 'lot', label: 'Lot', required: true }] }) : undefined}
          empty="No title types yet. Press Add a title type to define the first one." />
        {!canEdit && <div className="lg-fs-sm lg-text-muted lg-mt-2">Changing title types needs the admin.config permission.</div>}
      </div>
      {edit && <TitleTypeDrawer row={edit} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); setFlash(m); load(); }} />}
    </div>
  );
}

const KINDS: Array<[string, string]> = [['torrens', 'Freehold (Torrens)'], ['strata', 'Strata or units'], ['company', 'Company title'], ['part_strata', 'Part-strata'],
  ['community', 'Community title'], ['crown', 'Crown land'], ['leasehold', 'Leasehold'], ['historic', 'Historical identifier'], ['other', 'Other']];

function TitleTypeDrawer({ row, onClose, onSaved }: { row: any; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [d, setD] = useState<any>({ ...row, fields: (row.fields || []).map((f: any) => ({ ...f })) });
  const [sample, setSample] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const setField = (i: number, k: string, v: any) => setD({ ...d, fields: d.fields.map((f: any, j: number) => (j === i ? { ...f, [k]: v } : f)) });
  async function save() {
    setBusy(true);
    try {
      const r = await api.titleTypeSave(d);
      onSaved(r.refreshed ? `${d.name} saved. ${r.refreshed} title(s) of this type now read out the new way.` : `${d.name} saved.`);
    } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  const preview = formatTitle(d.template, sample);
  return (
    <Drawer title={row.isNew ? 'Add a title type' : `Title type: ${row.name}`} width={720} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'A name', d.name)} className="lg-input lg-mb-3" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="e.g. Lot, Section, Portion and Sheet" />
      <div className="lg-title-fields__grid">
        <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark />
          <input {...form.require('code', 'A code', d.code)} className="lg-input" value={d.code} readOnly={!row.isNew} onChange={(e) => setD({ ...d, code: e.target.value.toUpperCase() })} placeholder="e.g. LOT_SEC_POR_SH" /></label>
        <label className="lg-label" htmlFor={form.id('jur')}>State or territory
          <input id={form.id('jur')} className="lg-input" value={d.jurisdiction} onChange={(e) => setD({ ...d, jurisdiction: e.target.value.toUpperCase() })} placeholder="NSW, VIC, QLD, WA, SA, TAS, ACT, NT, NF or ALL" /></label>
        <label className="lg-label" htmlFor={form.id('kind')}>Kind
          <select id={form.id('kind')} className="lg-input" value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      </div>
      <fieldset className="lg-title-types__fieldset">
        <legend className="lg-label">Fields</legend>
        {d.fields.map((f: any, i: number) => (
          <div key={i} className="lg-title-types__field-row">
            <input aria-label="Field code" className="lg-input" value={f.code} onChange={(e) => setField(i, 'code', e.target.value.toLowerCase())} placeholder="code, e.g. section" />
            <input aria-label="Field label" className="lg-input" value={f.label} onChange={(e) => setField(i, 'label', e.target.value)} placeholder="label, e.g. Section" />
            <label className="lg-flex lg-gap-1 lg-items-center lg-fs-sm"><input type="checkbox" checked={!!f.required} onChange={(e) => setField(i, 'required', e.target.checked)} /> Required</label>
            <button type="button" className="lg-btn--ghost" onClick={() => setD({ ...d, fields: d.fields.filter((_: any, j: number) => j !== i) })}>Remove</button>
          </div>
        ))}
        <button type="button" className="lg-btn--ghost" onClick={() => setD({ ...d, fields: [...d.fields, { code: '', label: '', required: false }] })}>Add a field</button>
      </fieldset>
      <label className="lg-label lg-mt-3" htmlFor={form.id('tpl')}>How the title reads<RequiredMark /></label>
      <input {...form.require('tpl', 'A template', d.template)} className="lg-input" value={d.template} onChange={(e) => setD({ ...d, template: e.target.value })} placeholder="e.g. [Lot: {lot}] [Sec: {section}] [Por: {portion}] [Sh: {sheet}]" />
      <div className="lg-fs-sm lg-text-muted lg-mb-3">Write each field as {'{code}'}. A part in square brackets is left out when a field in it is empty, so "[Sec: {'{section}'}]" disappears when there is no section.</div>
      <label className="lg-label" htmlFor={form.id('ex')}>Example</label>
      <input id={form.id('ex')} className="lg-input lg-mb-3" value={d.example || ''} onChange={(e) => setD({ ...d, example: e.target.value })} placeholder="e.g. Lot: 144 Sec: 22 Por: 37o9 Sh: 61" />
      <div className="lg-title-types__try">
        <div className="lg-label">Try it</div>
        <TitleFieldsInputs type={{ ...d, template: d.template }} values={sample} onChange={setSample} idBase="tt-try" />
        {!preview && <div className="lg-fs-sm lg-text-muted">Type values above to see how a title reads.</div>}
      </div>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-3"><input type="checkbox" checked={d.isActive !== false} onChange={(e) => setD({ ...d, isActive: e.target.checked })} /> Offer this title type on properties</label>
    </Drawer>
  );
}

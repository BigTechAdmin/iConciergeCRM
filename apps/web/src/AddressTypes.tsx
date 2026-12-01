import { useEffect, useState } from 'react';
import { api } from './api';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, type GridCol, type GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { RequiredMark, useDialogForm, useConfirm } from './Dialog';
import { useFlash, StatusChip } from './ui';
import { ScreenTabs } from './ScreenTabs';

/* =============================================================================
 * STREETS → ADDRESS TYPES (build 31, 21 November 2026).
 *
 * The council's own street types, level types and unit types: one editable
 * reference list, three tabs. Each list shows every type with its code, name,
 * abbreviation, the other spellings residents type, and how many properties
 * (and, for street types, streets) use it, so staff see what is there before
 * adding one.
 *
 * A type has a unique code, which never changes once it exists (imports find a
 * type by its code). A type is deactivated, never deleted: records that have it
 * keep it. Only administrators (admin.config) add, edit or deactivate; everyone
 * who can see properties can read the lists. Every change is logged against the
 * officer who made it.
 *
 * Street types also drive address matching: a resident who types "5 Ferny Gln"
 * is matched to "5 Ferny Glen" once Glen (abbreviation Gln) is on this list.
 * ===========================================================================*/
type ListKey = 'street' | 'level' | 'unit';
export const ADDRESS_TYPE_TABS: Array<{ key: ListKey; label: string; one: string; example: string; blurb: string }> = [
  { key: 'street', label: 'Street Types', one: 'street type', example: 'DR, Drive, Dr',
    blurb: 'The types a street can have, such as Street, Drive or Esplanade. Address matching reads the abbreviation, the code and the other spellings, so a resident who types "Dr" or "Esp" is matched to the right property.' },
  { key: 'level', label: 'Level Types', one: 'level type', example: 'L, Level, L',
    blurb: 'The kinds of level an address can be on, such as Level, Ground or Basement.' },
  { key: 'unit', label: 'Unit Types', one: 'unit type', example: 'U, Unit, Unit',
    blurb: 'The kinds of unit an address can be, such as Unit, Shop or Suite.' },
];

export function AddressTypes({ canEdit, initialTab = 'street' }: { canEdit: boolean; initialTab?: ListKey }) {
  const [tab, setTab] = useState<ListKey>(initialTab);
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Streets', 'Address Types')} />
      <div className="lg-p-5">
        <ScreenTabs remember="address-types" value={tab} onChange={(k) => setTab(k as ListKey)}
          tabs={ADDRESS_TYPE_TABS.map((x) => ({ key: x.key, label: x.label, render: () => <TypeList key={x.key} list={x} canEdit={canEdit} /> }))} />
      </div>
    </div>
  );
}

function TypeList({ list, canEdit }: { list: (typeof ADDRESS_TYPE_TABS)[number]; canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const { ask, node: confirmNode } = useConfirm();
  const load = () => api.addressTypes(list.key).then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, [list.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = async (r: any) => {
    if (r.isActive) {
      const used = Number(r.properties || 0) + Number(r.streets || 0);
      if (await ask({
        title: `Deactivate the ${list.one} “${r.name}”?`,
        consequence: used > 0
          ? `It stops being offered on forms. The ${used === 1 ? 'record' : `${used} records`} that already ${used === 1 ? 'has' : 'have'} it keep it, and addresses that carry it are still matched. You can reactivate it at any time.`
          : 'It stops being offered on forms. You can reactivate it at any time.',
        confirmLabel: 'Deactivate',
      }) === null) return;
    }
    try { await (r.isActive ? api.deactivateAddressType(list.key, r.id) : api.activateAddressType(list.key, r.id)); setFlash(`${r.name} ${r.isActive ? 'deactivated' : 'reactivated'}.`); load(); }
    catch (e: any) { setErr(String(e?.message || e)); }
  };
  const cols: GridCol[] = [
    { key: 'code', label: 'Code' },
    { key: 'name', label: 'Name' },
    { key: 'abbreviation', label: 'Abbreviation' },
    { key: 'aliases', label: 'Other spellings', render: (r) => (r.aliases || []).join(', '), value: (r) => (r.aliases || []).join(', '), defaultHidden: list.key !== 'street' },
    ...(list.key === 'street' ? [{ key: 'streets', label: 'Streets', align: 'right' as const, value: (r: any) => Number(r.streets) || 0 }] : []),
    { key: 'properties', label: 'Properties', align: 'right', value: (r) => Number(r.properties) || 0 },
    { key: 'isActive', label: 'Status', render: (r) => <StatusChip label={r.isActive ? 'Active' : 'Deactivated'} color={r.isActive ? 'var(--lg-success)' : 'var(--lg-grey-550)'} />, value: (r) => (r.isActive ? 'Active' : 'Deactivated') },
  ];
  const actions: GridAction[] = canEdit ? [
    { label: 'Edit', onClick: (r) => setEdit(r) },
    { label: 'Deactivate', onClick: (r) => void toggle(r), hide: (r) => !r.isActive },
    { label: 'Reactivate', onClick: (r) => void toggle(r), hide: (r) => r.isActive },
  ] : [];
  return (<>
    {flashRegion}
    {confirmNode}
    <p className="lg-fs-md lg-mt-0">{list.blurb} {canEdit ? 'A type in use is deactivated, never deleted, so the records that have it keep it.' : 'Only an administrator can add or change a type.'}</p>
    <DataGrid gridId={`address-types-${list.key}`} columns={cols} rows={rows} error={err} actions={actions} onRowClick={canEdit ? (r) => setEdit(r) : undefined}
      createLabel={canEdit ? `Add a ${list.one}` : undefined} onCreate={canEdit ? () => setEdit({ code: '', name: '', abbreviation: '', aliases: [] }) : undefined}
      empty={<div className="lg-text-muted">No {list.one}s yet.{canEdit ? ` Add one with Add a ${list.one}.` : ''}</div>} />
    {edit && <TypeForm list={list} type={edit} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); setFlash(m); load(); }} />}
  </>);
}

function TypeForm({ list, type, onClose, onSaved }: { list: (typeof ADDRESS_TYPE_TABS)[number]; type: any; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const isNew = !type.id;
  const [code, setCode] = useState(type.code || '');
  const [name, setName] = useState(type.name || '');
  const [abbreviation, setAbbreviation] = useState(type.abbreviation || '');
  const [aliases, setAliases] = useState((type.aliases || []).join(', '));
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      const body = { code, name, abbreviation, aliases };
      if (isNew) await api.createAddressType(list.key, body); else await api.updateAddressType(list.key, type.id, body);
      onSaved(`${name} saved.${list.key === 'street' ? ' Address matching now reads it.' : ''}`);
    } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title={isNew ? `Add a ${list.one}` : `${list.label.replace(/s$/, '')}: ${type.name}`} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
      {isNew
        ? <input {...form.require('code', 'Code', code)} className="lg-input" value={code} maxLength={10} onChange={(e) => setCode(e.target.value.toUpperCase())} />
        : <input id={form.id('code')} className="lg-input" value={code} readOnly aria-readonly="true" />}
      <div className="lg-hint lg-mb-3">{isNew ? `Unique, letters and numbers only, for example ${list.example.split(',')[0]}. It cannot be changed later, because imports find a type by its code.` : 'The code cannot be changed, because imports find a type by its code.'}</div>
      <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'Name', name)} className="lg-input lg-mb-3" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      <label className="lg-label" htmlFor={form.id('abbr')}>Abbreviation<RequiredMark /></label>
      <input {...form.require('abbr', 'Abbreviation', abbreviation)} className="lg-input" value={abbreviation} maxLength={12} onChange={(e) => setAbbreviation(e.target.value)} />
      <div className="lg-hint lg-mb-3">Shown in addresses{list.key === 'street' ? ', such as "Beardy St, Armidale"' : ''}. It can be the same as the name.</div>
      {list.key === 'street' && <>
        <label className="lg-label" htmlFor={form.id('aliases')}>Other spellings residents type</label>
        <input id={form.id('aliases')} className="lg-input" value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="for example av, avnue" />
        <div className="lg-hint lg-mb-3">Separated by commas. Address matching treats each one as this type, as it does the abbreviation and the code.</div>
      </>}
    </Drawer>
  );
}

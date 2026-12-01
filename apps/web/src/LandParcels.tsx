import { useEffect, useState } from 'react';
import { api } from './api';
import { TitleFieldsInputs, type TitleType } from './TitleTypes';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState, type QuickFilter } from './DataGrid';
import { Drawer } from './Drawer';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { RequiredMark } from './Dialog';
import { fmtDate, useFlash } from './ui';
import { EditProperty } from './EditProperty';

/* =============================================================================
 * LAND PARCELS (build 38, Changes for Claude version 8).
 *
 * "Ownership is currently linked to properties, when it must be linked to Land
 * Parcels. The system should have the ability to create land parcels, link
 * owners to the parcels, then create a property from one or multiple parcels."
 *
 * The register lists every land parcel with its owners and the property it is
 * part of, if any. New Land Parcel makes one with its title and owners. Tick one
 * or more parcels that are not yet in a property and press Create a property:
 * the property form opens with them, and each parcel's owners come with it. On
 * the Properties register, Owners Name is every parcel's owners, each name once.
 * ===========================================================================*/

type Owner = { pick: CustomerPick | null; share: string; ownershipType: string };
const blankOwner = (): Owner => ({ pick: null, share: '', ownershipType: '' });

export function LandParcels({ canEdit, onOpenProperty }: { canEdit: boolean; onOpenProperty?: (id: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [modal, setModal] = useState<null | { kind: 'new' } | { kind: 'edit'; id: string } | { kind: 'property'; ids: string[] }>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.landParcels().then((r) => { setRows(r); setErr(null); }).catch((e) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, []);

  const free = (r: any) => r.status === 'active' && !(r.propertyId && r.propertyStatus === 'active');
  const quick: QuickFilter[] = [
    { key: 'free', label: 'Not yet in a property', test: free },
    { key: 'inprop', label: 'In a property', test: (r) => !!r.propertyId && r.propertyStatus === 'active' },
    { key: 'noowner', label: 'No owner recorded', test: (r) => !r.owners },
    { key: 'retired', label: 'Retired', test: (r) => r.status !== 'active' },
  ];
  const cols: GridCol[] = [
    { key: 'title', label: 'Title', render: (r) => r.title || `Parcel ${r.parcelNumber}` },
    { key: 'parcelNumber', label: 'Parcel' },
    { key: 'titleType', label: 'Title type' },
    { key: 'zoning', label: 'Zoning' },
    { key: 'landArea', label: 'Area (m²)', align: 'right' },
    { key: 'owners', label: 'Owners Name', render: (r) => r.owners || <span className="lg-text-muted">No owner recorded</span>, value: (r) => r.owners || '' },
    { key: 'property', label: 'Property', render: (r) => r.propertyId ? r.property || r.propertyNumber : <span className="lg-text-muted">Not yet in a property</span>, value: (r) => r.property || '' },
    { key: 'landTitleRef', label: 'Registered title', defaultHidden: true },
    { key: 'lpiLotId', label: 'LPI Lot ID', defaultHidden: true },
    { key: 'status', label: 'Parcel status', render: (r) => r.status === 'active' ? 'Current' : 'Retired', value: (r) => r.status },
    { key: 'createdAt', label: 'Created', render: (r) => fmtDate(r.createdAt), defaultHidden: true },
  ];
  const chosen = rows.filter((r) => selected.includes(r.id));
  const cannotMake = chosen.length === 0 ? 'Tick one or more land parcels first.' : chosen.some((r) => !free(r)) ? 'Only parcels that are not already part of a property can make a new one.' : '';

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Properties', 'Land Parcels')} />
      <div className="lg-p-5">
        {flashRegion}
        <p className="lg-hint lg-mt-0">Owners are recorded against each land parcel. A property is made from one parcel or several: tick the parcels and press <b>Create a property</b>. Its owners are every parcel's owners, each name once, and rates are levied on the property.</p>
        <DataGrid gridId="land-parcels" columns={cols} rows={rows} error={err} quickFilters={quick}
          createLabel={canEdit ? 'New Land Parcel' : undefined} onCreate={canEdit ? () => setModal({ kind: 'new' }) : undefined}
          toolbarExtra={canEdit ? <button type="button" className="lg-btn--ghost"
            title={cannotMake || undefined} disabled={cannotMake !== ''}
            onClick={() => setModal({ kind: 'property', ids: chosen.map((r) => r.id) })}>Create a property{chosen.length ? ` from ${chosen.length}` : ''}</button> : undefined}
          selection={canEdit ? { selected, onChange: setSelected, rowLabel: (r) => r.title || `Parcel ${r.parcelNumber}`, noun: 'land parcel', nounPlural: 'land parcels',
            disabled: (r) => free(r) ? null : 'This parcel is already part of a property, or retired.' } : undefined}
          actions={[
            { label: 'Open', onClick: (r) => setModal({ kind: 'edit', id: r.id }) },
            ...(onOpenProperty ? [{ label: 'Open the property', onClick: (r: any) => onOpenProperty(r.propertyId), hide: (r: any) => !r.propertyId }] : []),
          ]}
          onRowClick={(r) => setModal({ kind: 'edit', id: r.id })}
          empty={emptyState('No land parcels yet.', 'A land parcel is one lot of land with its title. Record the parcel and its owners, then make a property from it.')} />
      </div>
      {modal?.kind === 'new' && <NewLandParcel onClose={() => setModal(null)} onSaved={(m) => { setModal(null); setFlash(m); load(); }} />}
      {modal?.kind === 'edit' && <LandParcelRecord id={modal.id} canEdit={canEdit} onClose={() => { setModal(null); load(); }} />}
      {modal?.kind === 'property' && (
        <EditProperty propertyId={null} fromParcels={rows.filter((r) => modal.ids.includes(r.id)).map((r) => ({ id: r.id, title: r.title || `Parcel ${r.parcelNumber}`, owners: r.owners }))}
          onClose={() => setModal(null)} onSaved={(m: string) => { setModal(null); setSelected([]); setFlash(m); load(); }} />
      )}
    </div>
  );
}

function useParcelLookups() {
  const [titleTypes, setTitleTypes] = useState<TitleType[]>([]);
  const [zones, setZones] = useState<Array<{ code: string; label: string }>>([]);
  const [ownTypes, setOwnTypes] = useState<Array<{ code: string; label: string }>>([]);
  useEffect(() => {
    api.titleTypes().then((t: any) => setTitleTypes(t)).catch(() => setTitleTypes([]));
    api.lookup('PROPERTY_CLASSIFICATION').then(setZones).catch(() => setZones([]));
    api.lookup('OWNERSHIP_TYPE').then(setOwnTypes).catch(() => setOwnTypes([]));
  }, []);
  return { titleTypes, zones, ownTypes };
}

function NewLandParcel({ onClose, onSaved }: { onClose: () => void; onSaved: (m: string) => void }) {
  const { titleTypes, zones, ownTypes } = useParcelLookups();
  const [p, setP] = useState<{ titleTypeCode?: string; titleFields?: Record<string, any>; landArea?: string; lpiLotId?: string; zoningCode?: string; landTitleId?: string }>({ titleTypeCode: 'DP' });
  const [owners, setOwners] = useState<Owner[]>([blankOwner()]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tt = titleTypes.find((t) => t.code === p.titleTypeCode);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const made = await api.createLandParcel({ ...p, owners: owners.filter((o) => o.pick).map((o) => ({ customerId: o.pick!.customerId, customerName: o.pick!.customerName || o.pick!.label, ownershipShare: o.share || null, ownershipType: o.ownershipType || null })) });
      onSaved(`Land parcel ${made.title || made.parcelNumber} created.`);
    } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  };
  return (
    <Drawer title="New Land Parcel" width={760} onClose={onClose}
      footer={<div className="lg-flex lg-gap-2 lg-justify-end lg-w-full">{err && <span className="lg-text-danger lg-fs-sm lg-mr-auto" role="alert">{err}</span>}<button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button><button type="button" className="lg-btn" disabled={busy} title={busy ? 'The parcel is being saved.' : undefined} onClick={save}>{busy ? 'Saving…' : 'Create land parcel'}</button></div>}>
      <div className="lg-group-head">Title</div>
      <label className="lg-label" htmlFor="lp-tt">Title type<RequiredMark /></label>
      <select id="lp-tt" className="lg-input lg-mb-3" aria-required="true" value={p.titleTypeCode || ''} onChange={(e) => setP({ ...p, titleTypeCode: e.target.value, titleFields: {} })}>
        <option value="">Choose a title type</option>{titleTypes.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
      </select>
      <TitleFieldsInputs type={tt} values={p.titleFields || {}} onChange={(v) => setP({ ...p, titleFields: v })} idBase="lp-title" />
      {tt?.jurisdiction === 'NF' && (<>
        <label className="lg-label lg-mt-3" htmlFor="lp-lt">Registered title (land titles register)</label>
        <input id="lp-lt" className="lg-input" value={p.landTitleId || ''} onChange={(e) => setP({ ...p, landTitleId: e.target.value })} placeholder="The title reference" />
      </>)}
      <div className="lg-group-head lg-mt-4">Land</div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor="lp-area">Land area (m²)</label><input id="lp-area" className="lg-input" value={p.landArea || ''} onChange={(e) => setP({ ...p, landArea: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor="lp-lpi">LPI Lot ID</label><input id="lp-lpi" className="lg-input" value={p.lpiLotId || ''} onChange={(e) => setP({ ...p, lpiLotId: e.target.value })} placeholder="e.g. 12//DP758394" /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor="lp-zone">Zoning</label>
          <select id="lp-zone" className="lg-input" value={p.zoningCode || ''} onChange={(e) => setP({ ...p, zoningCode: e.target.value })}>
            <option value="">No zoning recorded</option>{zones.map((z) => <option key={z.code} value={z.code}>{z.label}</option>)}
          </select></div>
      </div>
      <div className="lg-group-head lg-mt-4">Owners</div>
      <p className="lg-hint lg-mt-0">A parcel can have several owners. They become the owners of any property made from this parcel.</p>
      {owners.map((o, i) => (
        <div key={i} className="lg-flex lg-gap-3 lg-items-end lg-mb-2">
          <div className="lg-flex-2"><label className="lg-label">Owner {i + 1}</label><CustomerTypeahead value={o.pick} onChange={(v) => setOwners(owners.map((x, k) => k === i ? { ...x, pick: v } : x))} placeholder="Search a customer, or type a new name…" /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={`lp-share-${i}`}>Share</label><input id={`lp-share-${i}`} className="lg-input" value={o.share} onChange={(e) => setOwners(owners.map((x, k) => k === i ? { ...x, share: e.target.value } : x))} placeholder="e.g. 0.5" /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={`lp-type-${i}`}>Ownership type</label>
            <select id={`lp-type-${i}`} className="lg-input" value={o.ownershipType} onChange={(e) => setOwners(owners.map((x, k) => k === i ? { ...x, ownershipType: e.target.value } : x))}>
              <option value="">Not set</option>{ownTypes.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
            </select></div>
          {owners.length > 1 && <button type="button" className="lg-btn--ghost" onClick={() => setOwners(owners.filter((_, k) => k !== i))}>Remove</button>}
        </div>
      ))}
      <button type="button" className="lg-btn--ghost" onClick={() => setOwners([...owners, blankOwner()])}>+ Add another owner</button>
    </Drawer>
  );
}

function LandParcelRecord({ id, canEdit, onClose }: { id: string; canEdit: boolean; onClose: () => void }) {
  const { zones, ownTypes } = useParcelLookups();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [own, setOwn] = useState<Owner>(blankOwner());
  const [edit, setEdit] = useState<{ landArea?: string; zoningCode?: string; lpiLotId?: string } | null>(null);
  const load = () => api.landParcel(id).then((r) => { setD(r); setErr(null); }).catch((e) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, [id]);
  const run = async (fn: () => Promise<any>) => { setErr(null); try { await fn(); await load(); } catch (e: any) { setErr(e?.message || String(e)); } };
  return (
    <Drawer title={d ? `Land parcel ${d.title || d.parcelNumber}` : 'Land parcel'} width={760} onClose={onClose}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!d ? <div className="lg-text-muted">Loading…</div> : (<>
        <div className="lg-group-head">Parcel</div>
        <dl className="lg-dl">
          <dt>Title</dt><dd>{d.title || '—'} ({d.titleType || 'no title type'})</dd>
          <dt>Parcel number</dt><dd>{d.parcelNumber}</dd>
          <dt>Land area</dt><dd>{d.landArea != null ? `${d.landArea} m²` : '—'}</dd>
          <dt>Zoning</dt><dd>{d.zoning || '—'}</dd>
          <dt>LPI Lot ID</dt><dd>{d.lpiLotId || '—'}</dd>
          {d.landTitleRef && <><dt>Registered title</dt><dd>{d.landTitleRef}</dd></>}
          <dt>Status</dt><dd>{d.status === 'active' ? 'Current' : 'Retired'}</dd>
          <dt>Property</dt><dd>{d.properties?.length ? d.properties.map((p: any) => `${p.address || p.propertyNumber}${p.status !== 'active' ? ` (${p.status})` : ''}`).join(', ') : 'Not yet in a property'}</dd>
        </dl>
        {canEdit && !edit && <button type="button" className="lg-btn--ghost lg-mb-3" onClick={() => setEdit({ landArea: d.landArea ?? '', zoningCode: d.zoningCode || '', lpiLotId: d.lpiLotId || '' })}>Edit the parcel</button>}
        {edit && (
          <div className="lg-flex lg-gap-3 lg-items-end lg-mb-3">
            <div className="lg-flex-1"><label className="lg-label" htmlFor="lpe-area">Land area (m²)</label><input id="lpe-area" className="lg-input" value={edit.landArea ?? ''} onChange={(e) => setEdit({ ...edit, landArea: e.target.value })} /></div>
            <div className="lg-flex-1"><label className="lg-label" htmlFor="lpe-zone">Zoning</label>
              <select id="lpe-zone" className="lg-input" value={edit.zoningCode || ''} onChange={(e) => setEdit({ ...edit, zoningCode: e.target.value })}>
                <option value="">No zoning recorded</option>{zones.map((z) => <option key={z.code} value={z.code}>{z.label}</option>)}
              </select></div>
            <div className="lg-flex-1"><label className="lg-label" htmlFor="lpe-lpi">LPI Lot ID</label><input id="lpe-lpi" className="lg-input" value={edit.lpiLotId ?? ''} onChange={(e) => setEdit({ ...edit, lpiLotId: e.target.value })} /></div>
            <button type="button" className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
            <button type="button" className="lg-btn" onClick={() => run(async () => { await api.updateLandParcel(id, { landArea: edit.landArea === '' ? undefined : edit.landArea, zoningCode: edit.zoningCode, lpiLotId: edit.lpiLotId || undefined }); setEdit(null); })}>Save</button>
          </div>
        )}
        <div className="lg-group-head lg-mt-4">Owners</div>
        <p className="lg-hint lg-mt-0">Owners Name: <b>{d.ownerNames || 'No owner recorded'}</b></p>
        <table className="lg-table lg-mb-3"><thead><tr><th className="lg-th">Owner</th><th className="lg-th">No.</th><th className="lg-th">Share</th><th className="lg-th">Type</th><th className="lg-th">From</th><th className="lg-th">Current</th><th className="lg-th"><span className="lg-sr-only">Actions</span></th></tr></thead>
          <tbody>{(d.owners || []).length ? d.owners.map((o: any) => (
            <tr key={o.id}><td className="lg-td">{o.customer}{o.wholeProperty ? <span className="lg-text-muted"> (whole property)</span> : null}</td><td className="lg-td">{o.customerNumber}</td><td className="lg-td">{o.ownershipShare ?? ''}</td><td className="lg-td">{o.ownershipType || ''}</td><td className="lg-td">{fmtDate(o.startDate)}</td><td className="lg-td">{o.isCurrent ? 'Yes' : `Ended ${fmtDate(o.endDate)}`}</td>
              <td className="lg-td">{canEdit && o.isCurrent && !o.wholeProperty && <button type="button" className="lg-btn--ghost" onClick={() => run(() => api.endRole(o.id))}>End</button>}</td></tr>
          )) : <tr><td className="lg-td lg-text-muted" colSpan={7}>No owner recorded.</td></tr>}</tbody></table>
        {canEdit && (
          <div className="lg-flex lg-gap-3 lg-items-end">
            <div className="lg-flex-2"><label className="lg-label">Add an owner</label><CustomerTypeahead value={own.pick} onChange={(v) => setOwn({ ...own, pick: v })} placeholder="Search a customer, or type a new name…" /></div>
            <div className="lg-flex-1"><label className="lg-label" htmlFor="lpo-share">Share</label><input id="lpo-share" className="lg-input" value={own.share} onChange={(e) => setOwn({ ...own, share: e.target.value })} /></div>
            <div className="lg-flex-1"><label className="lg-label" htmlFor="lpo-type">Ownership type</label>
              <select id="lpo-type" className="lg-input" value={own.ownershipType} onChange={(e) => setOwn({ ...own, ownershipType: e.target.value })}>
                <option value="">Not set</option>{ownTypes.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
              </select></div>
            <button type="button" className="lg-btn"
              onClick={() => run(async () => { if (!own.pick) throw new Error('Choose the owner, or type a new owner\'s name, first.'); await api.addLandParcelOwner(id, { customerId: own.pick!.customerId, customerName: own.pick!.customerName || own.pick!.label, ownershipShare: own.share || null, ownershipType: own.ownershipType || null }); setOwn(blankOwner()); })}>Add owner</button>
          </div>
        )}
      </>)}
    </Drawer>
  );
}

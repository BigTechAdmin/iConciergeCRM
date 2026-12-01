import { useEffect, useState } from 'react';
import { TitleFieldsInputs, type TitleType } from './TitleTypes';
import { api } from './api';
import { fmtDate, fmtDateTime, fmtMoney, useFlash } from './ui';
import { PropertyForm } from './PropertyForm';
import { PropertyView } from './PropertyView';
import { CustomerTypeahead, CustomerPick } from './CustomerTypeahead';
import { CommunicationsPanel } from './CommunicationsPanel';
import { CertificatesPanel } from './CertificatesPanel';
import { PropertyDocuments } from './PropertyDocuments';
/* THE WHOLE PROPERTY FILE, not just what is stapled to the property row. The
 * file API (GET /api/records/file/:register/:recordId) has always answered for
 * property; this screen had nothing that rendered it, so the tab showed
 * `property.attachment` alone and said nothing about the parcels, improvements
 * and certificates raised on the same file — the exact "four documents on a file
 * of eleven" failure FileDocuments.tsx exists to end. */
import { FileDocuments } from './FileDocuments';
import { PropertySummary } from './PropertySummary';
import { useDialogForm, RequiredMark } from './Dialog';
import { DateInput } from './DateInput';
import { Drawer } from './Drawer';
import { WizardStepper } from './Wizard';
import './styles/screens/batch5.css';

const TABS = ['Details', 'Summary', 'Parcels & Titles', 'Attributes', 'Improvements', 'Valuations', 'Owners', 'Certificates', 'Documents', 'Notes', 'Audit'] as const;
type Tab = typeof TABS[number];

const tabForAction: Record<string, Tab> = {
  view: 'Details', edit: 'Details', summary: 'Summary', parcels: 'Parcels & Titles', attributes: 'Attributes',
  improvements: 'Improvements', ownership: 'Owners', attach: 'Documents', audit: 'Audit',
};

export function PropertyDrawer({ propertyId, action, onClose, onChanged }: {
  propertyId: string; action: string; onClose: () => void; onChanged: () => void;
}) {
  const [tab, setTab] = useState<Tab>(tabForAction[action] || 'Details');
  /* The officer's last choice is remembered on this computer. */
  const [layout, setLayoutState] = useState<'guided' | 'list'>(() => { try { return localStorage.getItem('lg.propertyLayout') === 'guided' ? 'guided' : 'list'; } catch { return 'list'; } });
  const setLayout = (v: 'guided' | 'list') => { setLayoutState(v); try { localStorage.setItem('lg.propertyLayout', v); } catch { /* storage unavailable */ } };
  const [detailsDirty, setDetailsDirty] = useState(false);
  // 'view' = read-only (opened via the View cog); anything else lets you edit.
  const [mode, setMode] = useState<'view' | 'edit'>(action === 'view' ? 'view' : 'edit');
  const readOnly = mode === 'view';
  const [full, setFull] = useState(false); // pop out to full screen
  const [prop, setProp] = useState<any>(null);
  const [data, setData] = useState<any[]>([]);
  const [lookups, setLookups] = useState<Record<string, Array<{ code: string; label: string; parentCode?: string | null }>>>({});
  const [attrCfg, setAttrCfg] = useState<{ hasAmount: boolean; amountLabel: string | null; fields: Array<{ code: string; label: string; kind: string; lookupSetCode?: string }> } | null>(null);
  const [titleTypes, setTitleTypes] = useState<TitleType[]>([]);
  const [editP, setEditP] = useState<any>(null);
  const [form, setForm] = useState<Record<string, any>>({});
  const [error, setError] = useState<string | null>(null);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This drawer ran its own 5-second timer, one of the nine lengths of time the
     product showed the same kind of sentence for. */
  const { setFlash, flashRegion } = useFlash();
  const [defining, setDefining] = useState(false);
  const [newAttrName, setNewAttrName] = useState('');
  const [xfer, setXfer] = useState<Record<string, any>>({});
  const [showXfer, setShowXfer] = useState(false);
  const [ownerPick, setOwnerPick] = useState<CustomerPick | null>(null);
  const [xferPick, setXferPick] = useState<CustomerPick | null>(null);
  const [addingParcel, setAddingParcel] = useState(false);
  const [newParcel, setNewParcel] = useState<any>({});
  /* Build 37: the property's parcels, for "applies to" on attributes and "owns" on owners. */
  const [parcelOpts, setParcelOpts] = useState<any[]>([]);
  const activeParcels = parcelOpts.filter((p) => p.status === 'active');
  /* ONE FORM PER PRESS, not one per drawer. Each tab here carries its own "add"
     panel with its own required field, and only one tab is ever on screen, so a
     shared hook would leave "Still needed" describing a control the officer
     cannot see. `defineForm` is the second press on the Attributes tab — naming
     a new attribute TYPE is not adding an attribute — and it gets its own too. */
  const attrForm = useDialogForm();
  const defineForm = useDialogForm();
  const imprForm = useDialogForm();
  const valForm = useDialogForm();
  const xferForm = useDialogForm();
  const roleForm = useDialogForm();

  useEffect(() => { api.property(propertyId).then(setProp).catch((e) => setError(String(e.message || e))); }, [propertyId]);
  useEffect(() => { loadTab(); setForm({}); /* eslint-disable-next-line */ }, [tab, propertyId]);

  /* DELIBERATE, both of these: a picklist that will not load leaves its select
     holding only what the record already has. Nothing here is defaulted, so no
     wrong value can be saved from an empty list, and every write on this drawer
     goes through `run` below, which reports its own refusal. */
  async function need(set: string) {
    if (lookups[set]) return; try { const v = await api.lookup(set); setLookups((p) => ({ ...p, [set]: v })); } catch {}
  }
  async function reloadLookup(set: string) {
    try { const v = await api.lookup(set); setLookups((p) => ({ ...p, [set]: v })); } catch {}
  }
  async function defineAttribute() {
    const name = newAttrName.trim(); if (!name) return;
    try {
      const v = await api.addLookup('PROPERTY_ATTRIBUTE', name);
      await reloadLookup('PROPERTY_ATTRIBUTE');
      await selectAttribute(v.code); setNewAttrName(''); setDefining(false); setError(null);
    } catch (e: any) { setError(e.message || String(e)); }
  }
  // Select an attribute type + load its configured sub-fields / amount.
  async function selectAttribute(code: string) {
    setForm((p) => ({ ...p, attributeCode: code, subfieldValues: {}, amount: '' }));
    setAttrCfg(null);
    if (!code) return;
    try {
      const cfg = await api.attributeConfig(code); setAttrCfg(cfg);
      for (const fld of cfg.fields) if (fld.kind === 'coded' && fld.lookupSetCode) need(fld.lookupSetCode);
    } catch { setAttrCfg({ hasAmount: false, amountLabel: null, fields: [] }); }
  }
  const setSub = (fieldCode: string, v: any) =>
    setForm((p) => ({ ...p, subfieldValues: { ...(p.subfieldValues || {}), [fieldCode]: v } }));
  // Render an attribute row's captured sub-field values + amount as a summary.
  function attrDetail(a: any): string {
    const parts: string[] = [];
    const fields: any[] = Array.isArray(a.configFields) ? a.configFields : [];
    const sv = a.subfieldValues || {};
    for (const fld of fields) { const v = sv[fld.code]; if (v != null && v !== '') parts.push(`${fld.label}: ${v}`); }
    // `toLocaleString()` with no locale followed the WORKSTATION, so the same
    // attribute amount read $1,200 on one desk and $1.200 on the next.
    if (a.amount != null && a.amount !== '') parts.push(`${a.amountLabel || 'Amount'}: ${fmtMoney(a.amount)}`);
    return parts.join(' · ');
  }
  async function loadTab() {
    setError(null);
    try {
      if (tab === 'Parcels & Titles') { setData(await api.parcels(propertyId)); if (!titleTypes.length) setTitleTypes(await api.titleTypes()); need('PARCEL_STATUS_TYPE'); need('PROPERTY_CLASSIFICATION'); setEditP(null); }
      else if (tab === 'Attributes') { setData(await api.attributes(propertyId)); need('PROPERTY_ATTRIBUTE'); setParcelOpts(await api.parcels(propertyId).catch(() => [])); }
      else if (tab === 'Improvements') { setData(await api.improvements(propertyId)); need('IMPROVEMENT_TYPE'); need('IMPROVEMENT_CLASSIFICATION'); need('IMPROVEMENT_SUB_TYPE'); need('CONSTRUCTION_MATERIAL'); need('LINING_MATERIAL'); need('CEILING_MATERIAL'); need('QUALITY_OF_STYLE'); need('IMPROVEMENT_CONDITION'); need('BUILDING_USE'); need('NCC_CLASS'); }
      else if (tab === 'Valuations') setData(await api.valuations(propertyId));
      else if (tab === 'Owners') { setData(await api.roles(propertyId)); need('OWNERSHIP_TYPE'); setParcelOpts(await api.parcels(propertyId).catch(() => [])); }
      else if (tab === 'Documents') setData(await api.attachments(propertyId));
      else if (tab === 'Audit') setData(await api.audit(propertyId));
      else setData([]);
    } catch (e: any) { setError(e.message || String(e)); }
  }
  async function run(fn: () => Promise<any>) { setError(null); try { await fn(); await loadTab(); setForm({}); onChanged(); } catch (e: any) { setError(e.message || String(e)); } }
  const f = (k: string) => form[k] ?? '';
  const sf = (k: string, v: any) => setForm((p) => ({ ...p, [k]: v }));
  // Cascade helper: values in `set` whose parent is `parentCode`; if none are
  // linked to that parent, fall back to the whole (flat) set.
  function childOptions(set: string, parentCode: string) {
    const all = lookups[set] || [];
    if (!parentCode) return all;
    const kids = all.filter((o) => o.parentCode === parentCode);
    return kids.length ? kids : all;
  }

  function fileToBase64(file: File): Promise<string> {
    return new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.readAsDataURL(file); });
  }

  /* Build 39 (Changes for Claude version 9): the property record opens as a page where Create
     Customer does (it was a panel of its own on the right), and offers Guided steps, one tab at a
     time with Back and Next, or List, every tab across the top as before. */
  const at = TABS.indexOf(tab);
  return (
    <Drawer title={prop?.address ?? 'Property'} subtitle={readOnly ? '· View only' : undefined} width={980} onClose={onClose} guided={false}
      headerActions={readOnly ? <button className="lg-btn--ghost lg-text-white lg-property-drawer__button-i2" onClick={() => setMode('edit')}>Edit</button> : undefined}
      footer={layout === 'guided'
        ? <div className="lg-flex lg-items-center lg-gap-2 lg-w-full"><button className="lg-btn--ghost" title={at === 0 ? 'This is the first step.' : undefined} disabled={at === 0} onClick={() => setTab(TABS[at - 1])}>‹ Back</button><span className="lg-ml-auto" /><button className="lg-btn--ghost" onClick={onClose}>Close</button>{at < TABS.length - 1 && <button className="lg-btn" onClick={() => setTab(TABS[at + 1])}>Next: {TABS[at + 1]} ›</button>}</div>
        : <button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
        <div className="lg-flex lg-justify-end lg-mb-3">
          <div className="lg-flex lg-guided-form__toggle" role="group" aria-label="Layout">
            {([['guided', 'Guided steps'], ['list', 'List']] as const).map(([k, lbl]) => (
              <button key={k} type="button" aria-pressed={layout === k} onClick={() => setLayout(k)}
                className={`lg-pointer lg-fs-md lg-fw-600 lg-guided-form__toggle-btn${layout === k ? ' lg-guided-form__toggle-btn--on' : ''}`}>{lbl}</button>
            ))}
          </div>
        </div>
        {layout === 'guided'
          ? <div className="lg-guided-form__bar lg-mb-4"><WizardStepper steps={TABS.map((t, k) => ({ n: t, s: `Step ${k + 1} of ${TABS.length}` }))} step={at} maxStep={TABS.length - 1} onStep={(k) => setTab(TABS[k])} /></div>
          : <div className="lg-flex lg-gap-1 lg-property-drawer__box">
          {TABS.map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`lg-pointer lg-fs-md lg-fw-600 lg-nowrap lg-property-drawer__btn-2 ${(tab === t) ? 'lg-property-drawer__button-i3--v1a' : 'lg-property-drawer__button-i3--v1b'}`}>{t}{t === 'Details' && detailsDirty ? ' (not saved)' : ''}</button>
          ))}
        </div>}
        <div>
          {error && <div className="lg-err" role="alert">{error}</div>}
          {flashRegion}

          {tab === 'Details' && readOnly && <PropertyView propertyId={propertyId} onEdit={() => setMode('edit')} />}
          {/* THE DETAILS FORM STAYS WHERE IT WAS WHILE ANOTHER TAB IS OPEN (13
              November staff testing). It was unmounted the moment another tab
              was chosen, so a change typed on Details and not yet saved was
              thrown away by looking at the Owners. It is now only hidden, so
              coming back finds the change still there, and the strip says that
              Details has changes waiting to be saved. */}
          {!readOnly && (
            <div hidden={tab !== 'Details'}>
              <PropertyForm propertyId={propertyId} onManageOwners={() => setTab('Owners')} onDirty={setDetailsDirty}
                onSaved={(m) => { setDetailsDirty(false); setFlash(m); onChanged(); }} />
            </div>
          )}
          {!readOnly && detailsDirty && tab !== 'Details' && (
            <div className="lg-banner lg-mb-3" role="status">Your changes on the Details tab are kept but not saved yet. <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setTab('Details')}>Go back and save them</button></div>
          )}

          {tab === 'Summary' && <PropertySummary propertyId={propertyId} />}
          {tab === 'Parcels & Titles' && (
            <div>
              {!readOnly && (
                <div className="lg-mb-4">
                  {!addingParcel && <button className="lg-btn" onClick={() => { setAddingParcel(true); setNewParcel({}); }}>＋ Add a parcel / title</button>}
                  {addingParcel && (
                    <Card title="Add a parcel / title">
                      <Fld label="Title type">
                        <select className="lg-input" value={newParcel.titleTypeCode || ''} onChange={(e) => setNewParcel({ ...newParcel, titleTypeCode: e.target.value, titleFields: {} })}>
                          <option value="">— select —</option>{titleTypes.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
                        </select>
                      </Fld>
                      <TitleFieldsInputs idBase="pd-new-title" type={titleTypes.find((t) => t.code === newParcel.titleTypeCode) || null} values={newParcel.titleFields || {}}
                        onChange={(v) => setNewParcel({ ...newParcel, titleFields: v })} />
                      <Row2>
                        <Fld label="LPI Lot ID"><input className="lg-input" value={newParcel.lpiLotId || ''} onChange={(e) => setNewParcel({ ...newParcel, lpiLotId: e.target.value })} placeholder="e.g. 12//DP758394" /></Fld>
                        <Fld label="Land area (m²)"><input className="lg-input" value={newParcel.landArea || ''} onChange={(e) => setNewParcel({ ...newParcel, landArea: e.target.value })} /></Fld>
                      </Row2>
                      <Row2>
                        <Fld label="Status type">
                          <select className="lg-input" value={newParcel.statusTypeCode || ''} onChange={(e) => setNewParcel({ ...newParcel, statusTypeCode: e.target.value })}>
                            <option value="">— default —</option>{(lookups.PARCEL_STATUS_TYPE || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                          </select>
                        </Fld>
                        <Fld label="Zoning">
                          <select className="lg-input" value={newParcel.zoningCode || ''} onChange={(e) => setNewParcel({ ...newParcel, zoningCode: e.target.value })}>
                            <option value="">No zoning recorded</option>{(lookups.PROPERTY_CLASSIFICATION || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                          </select>
                        </Fld>
                      </Row2>
                      {titleTypes.find((t) => t.code === newParcel.titleTypeCode)?.jurisdiction === 'NF' && (
                        <Fld label="Registered title (land titles register)"><input className="lg-input" value={newParcel.landTitleId || ''} onChange={(e) => setNewParcel({ ...newParcel, landTitleId: e.target.value })} placeholder="The title reference, e.g. NI-1234" /></Fld>
                      )}
                      <BtnRow>
                        <button className="lg-btn--ghost" onClick={() => setAddingParcel(false)}>Cancel</button>
                        <button className="lg-btn" onClick={() => run(async () => { await api.addParcel(propertyId, newParcel); setAddingParcel(false); setNewParcel({}); })}>Add parcel</button>
                      </BtnRow>
                    </Card>
                  )}
                </div>
              )}
              <div className="lg-group-head">Parcels &amp; Titles</div>
              {/* Build 37: each parcel's own zoning and owners, and its strata scheme (a lot in a scheme that sits within a lot of another scheme shows both). */}
              <div className="lg-hint lg-mb-2">Each parcel has its own zoning, owners and attributes. The property shows its largest parcel's zoning and every parcel's owners, each name once. Rates are levied on the property, from the one valuation of all its parcels.</div>
              <Table cols={['Parcel', 'Title', 'Type', 'Zoning', 'Owners', 'Strata scheme', 'Status type', 'Area', 'Entitlement', '']}
                rows={data.map((p) => [p.parcelNumber, p.title, p.titleType, p.zoning || '—',
                  p.registeredProprietors ? `${p.registeredProprietors} (registered${p.landTitleRef ? `, ${p.landTitleRef}` : ''})` : (p.owners || '—'),
                  p.schemePlan ? `${p.schemePlanType || ''} ${p.schemePlan}${p.parentSchemePlan ? `, within ${p.parentSchemePlanType || ''} ${p.parentSchemePlan}` : ''}`.trim() : '—',
                  p.statusType || '—', p.landArea, p.unitEntitlement,
                  p.status === 'active' ? (readOnly ? '' : <button className="lg-btn--sm" onClick={() => setEditP({ id: p.id, titleTypeCode: p.titleTypeCode, titleFields: { ...(p.titleFields || {}) }, landArea: p.landArea || '', lpiLotId: p.lpiLotId || '', statusTypeCode: p.statusTypeCode || '', zoningCode: p.zoningCode || '', landTitleId: p.landTitleRef || '' })}>Edit</button>) : p.status])} />
              {editP && (
                <Card title="Edit title">
                  <Fld label="Title type">
                    <select className="lg-input" value={editP.titleTypeCode || ''} onChange={(e) => setEditP({ ...editP, titleTypeCode: e.target.value })}>
                      {titleTypes.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
                    </select>
                  </Fld>
                  <TitleFieldsInputs idBase="pd-edit-title" type={titleTypes.find((t) => t.code === editP.titleTypeCode) || null} values={editP.titleFields || {}}
                    onChange={(v) => setEditP({ ...editP, titleFields: v })} />
                  <Row2>
                    <Fld label="Land area (m²)"><input className="lg-input" value={editP.landArea} onChange={(e) => setEditP({ ...editP, landArea: e.target.value })} /></Fld>
                    <Fld label="LPI Lot ID"><input className="lg-input" value={editP.lpiLotId} onChange={(e) => setEditP({ ...editP, lpiLotId: e.target.value })} /></Fld>
                  </Row2>
                  <Row2>
                    <Fld label="Status type">
                      <select className="lg-input" value={editP.statusTypeCode || ''} onChange={(e) => setEditP({ ...editP, statusTypeCode: e.target.value })}>
                        <option value="">— default —</option>{(lookups.PARCEL_STATUS_TYPE || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                      </select>
                    </Fld>
                    <Fld label="Zoning">
                      <select className="lg-input" value={editP.zoningCode || ''} onChange={(e) => setEditP({ ...editP, zoningCode: e.target.value })}>
                        <option value="">No zoning recorded</option>{(lookups.PROPERTY_CLASSIFICATION || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                      </select>
                    </Fld>
                  </Row2>
                  {titleTypes.find((t) => t.code === editP.titleTypeCode)?.jurisdiction === 'NF' && (
                    <Fld label="Registered title (land titles register)"><input className="lg-input" value={editP.landTitleId || ''} onChange={(e) => setEditP({ ...editP, landTitleId: e.target.value })} placeholder="The title reference, e.g. NI-1234" /></Fld>
                  )}
                  <BtnRow>
                    <button className="lg-btn--ghost" onClick={() => setEditP(null)}>Cancel</button>
                    <button className="lg-btn" onClick={() => run(() => api.updateParcel(editP.id, { titleTypeCode: editP.titleTypeCode, titleFields: editP.titleFields || {}, landArea: editP.landArea ? Number(editP.landArea) : undefined, lpiLotId: editP.lpiLotId || undefined, statusTypeCode: editP.statusTypeCode || undefined, zoningCode: editP.zoningCode || '', ...(titleTypes.find((t) => t.code === editP.titleTypeCode)?.jurisdiction === 'NF' ? { landTitleId: editP.landTitleId || '' } : {}) }))}>Save title</button>
                  </BtnRow>
                </Card>
              )}
            </div>
          )}

          {tab === 'Attributes' && (
            <div>
              {!readOnly && (<>
              <div className="lg-group-head">Add an attribute</div>
              <Card>
                <Row2>
                  <Fld label="Attribute" htmlFor={attrForm.id('attributeCode')} required>
                    <select {...attrForm.require('attributeCode', 'Attribute', f('attributeCode'))} className="lg-input" value={f('attributeCode')} onChange={(e) => selectAttribute(e.target.value)}>
                      <option value="">— select —</option>{(lookups.PROPERTY_ATTRIBUTE || []).slice().sort((a, b) => a.label.localeCompare(b.label)).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                    </select>
                  </Fld>
                  <Fld label="Message (optional)"><input className="lg-input" value={f('message')} onChange={(e) => sf('message', e.target.value)} placeholder="e.g. Refer to notation 2024/123" /></Fld>
                </Row2>
                {activeParcels.length > 1 && (
                  <Fld label="Applies to">
                    <select className="lg-input" value={f('parcelId')} onChange={(e) => sf('parcelId', e.target.value)}>
                      <option value="">The whole property</option>{activeParcels.map((p) => <option key={p.id} value={p.id}>{p.title || `Parcel ${p.parcelNumber}`}</option>)}
                    </select>
                  </Fld>
                )}
                {/* Structured sub-fields + amount configured for this attribute type */}
                {attrCfg && (attrCfg.fields.length > 0 || attrCfg.hasAmount) && (
                  <div className="lg-mb-3 lg-property-drawer__box-2">
                    <div className="lg-fs-sm lg-fw-700 lg-text-brand lg-mb-2">Details for this attribute</div>
                    <Row2>
                      {attrCfg.fields.map((fld) => (
                        <Fld key={fld.code} label={fld.label}>
                          {fld.kind === 'coded' && fld.lookupSetCode
                            ? <select className="lg-input" value={form.subfieldValues?.[fld.code] || ''} onChange={(e) => setSub(fld.code, e.target.value)}>
                                <option value="">— select —</option>{(lookups[fld.lookupSetCode] || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                              </select>
                            : <input type={fld.kind === 'date' ? 'date' : fld.kind === 'number' ? 'number' : 'text'} className="lg-input"
                                value={form.subfieldValues?.[fld.code] || ''} onChange={(e) => setSub(fld.code, e.target.value)} />}
                        </Fld>
                      ))}
                      {attrCfg.hasAmount && (
                        <Fld label={attrCfg.amountLabel || 'Amount'}><input type="number" className="lg-input" value={f('amount')} onChange={(e) => sf('amount', e.target.value)} placeholder="0.00" /></Fld>
                      )}
                    </Row2>
                  </div>
                )}
                <label className="lg-flex lg-property-drawer__chk-row"><input type="checkbox" checked={!!form.printOnCertificate} onChange={(e) => sf('printOnCertificate', e.target.checked)} />Show on certificate</label>
                {defining && (
                  <Row2>
                    <Fld label="New attribute name" htmlFor={defineForm.id('newAttrName')} required>
                      <input {...defineForm.require('newAttrName', 'New attribute name', newAttrName)} className="lg-input" placeholder="e.g. Flood Storage Area" value={newAttrName} onChange={(e) => setNewAttrName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') defineAttribute(); }} />
                      {defineForm.banner}
                    </Fld>
                    <div className="lg-flex lg-items-end lg-gap-2 lg-mb-3">
                      <button {...defineForm.saveButton(defineAttribute)} className="lg-btn">Save type</button>
                      <button className="lg-btn--ghost" onClick={() => { setDefining(false); setNewAttrName(''); }}>Cancel</button>
                      {defineForm.whyDisabled}
                    </div>
                  </Row2>
                )}
                {attrForm.banner}
                <BtnRow>
                  {!defining && <button className="lg-btn--ghost" onClick={() => setDefining(true)}>＋ Define new attribute</button>}
                  {attrForm.whyDisabled}
                  <button {...attrForm.saveButton(() => run(() => api.addAttribute(propertyId, form)))} className="lg-btn">Add attribute</button>
                </BtnRow>
              </Card>
              </>)}
              <div className="lg-group-head">Attributes on this property</div>
              <Table cols={['Attribute', 'Applies to', 'Details', 'Message', 'Cert', 'From', ...(readOnly ? [] : [''])]} rows={data.map((a) => [a.attribute, a.parcel || 'Whole property', attrDetail(a), a.message, a.printOnCertificate ? '✓' : '', fmtDate(a.startDate),
                ...(readOnly ? [] : [<button className="lg-btn--sm" onClick={() => run(() => api.delAttribute(a.id))}>Remove</button>])])} />
            </div>
          )}

          {tab === 'Improvements' && (
            <div>
              {!readOnly && (<>
              <div className="lg-group-head">Add an improvement</div>
              <Card>
                <Row2>
                  <Fld label="Type" htmlFor={imprForm.id('typeCode')} required><select {...imprForm.require('typeCode', 'Type', f('typeCode'))} className="lg-input" value={f('typeCode')} onChange={(e) => setForm((p) => ({ ...p, typeCode: e.target.value, classificationCode: '', subTypeCode: '' }))}><option value="">— select —</option>{(lookups.IMPROVEMENT_TYPE || []).slice().sort((a, b) => a.label.localeCompare(b.label)).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                  <Fld label="Classification"><select className="lg-input" value={f('classificationCode')} onChange={(e) => setForm((p) => ({ ...p, classificationCode: e.target.value, subTypeCode: '' }))}><option value="">— select —</option>{childOptions('IMPROVEMENT_CLASSIFICATION', f('typeCode')).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                </Row2>
                <Row2>
                  <Fld label="Sub-type"><select className="lg-input" value={f('subTypeCode')} onChange={(e) => sf('subTypeCode', e.target.value)}><option value="">— select —</option>{childOptions('IMPROVEMENT_SUB_TYPE', f('classificationCode')).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                  <Fld label="Building use"><select className="lg-input" value={f('buildingUseCode')} onChange={(e) => sf('buildingUseCode', e.target.value)}><option value="">— select —</option>{(lookups.BUILDING_USE || []).slice().sort((a, b) => a.label.localeCompare(b.label)).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                </Row2>
                <Row2>
                  <Fld label="NCC / occupancy class"><select className="lg-input" value={f('occupancyClassCode')} onChange={(e) => sf('occupancyClassCode', e.target.value)}><option value="">— select —</option>{(lookups.NCC_CLASS || []).slice().sort((a, b) => a.label.localeCompare(b.label)).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                  <Fld label="Construction material"><select className="lg-input" value={f('constructionMaterialCode')} onChange={(e) => sf('constructionMaterialCode', e.target.value)}><option value="">— select —</option>{(lookups.CONSTRUCTION_MATERIAL || []).slice().sort((a, b) => a.label.localeCompare(b.label)).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                </Row2>
                <Row2>
                  <Fld label="Wall lining"><select className="lg-input" value={f('liningMaterialCode')} onChange={(e) => sf('liningMaterialCode', e.target.value)}><option value="">— select —</option>{(lookups.LINING_MATERIAL || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                  <Fld label="Ceiling"><select className="lg-input" value={f('ceilingMaterialCode')} onChange={(e) => sf('ceilingMaterialCode', e.target.value)}><option value="">— select —</option>{(lookups.CEILING_MATERIAL || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                </Row2>
                <Row2>
                  <Fld label="Quality of style"><select className="lg-input" value={f('qualityOfStyleCode')} onChange={(e) => sf('qualityOfStyleCode', e.target.value)}><option value="">— select —</option>{(lookups.QUALITY_OF_STYLE || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                  <Fld label="Condition"><select className="lg-input" value={f('conditionCode')} onChange={(e) => sf('conditionCode', e.target.value)}><option value="">— select —</option>{(lookups.IMPROVEMENT_CONDITION || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                </Row2>
                <Row2>
                  <Fld label="Storeys"><input className="lg-input" placeholder="e.g. 2" value={f('storeys')} onChange={(e) => sf('storeys', e.target.value)} /></Fld>
                  <Fld label="Footprint (m²)"><input className="lg-input" placeholder="ground floor area" value={f('footprint')} onChange={(e) => sf('footprint', e.target.value)} /></Fld>
                </Row2>
                <Row2>
                  <Fld label="Year built"><input className="lg-input" placeholder="e.g. 1998" value={f('yearBuilt')} onChange={(e) => sf('yearBuilt', e.target.value)} /></Fld>
                  <Fld label="Floor area (m²)"><input className="lg-input" placeholder="optional" value={f('floorArea')} onChange={(e) => sf('floorArea', e.target.value)} /></Fld>
                </Row2>
                <label className="lg-flex lg-property-drawer__chk-row"><input type="checkbox" checked={!!form.accessible} onChange={(e) => sf('accessible', e.target.checked)} />Accessible / disability access</label>
                {imprForm.banner}
                <BtnRow>
                  {imprForm.whyDisabled}
                  <button {...imprForm.saveButton(() => run(() => api.addImprovement(propertyId, { ...form, yearBuilt: form.yearBuilt ? Number(form.yearBuilt) : undefined, floorArea: form.floorArea ? Number(form.floorArea) : undefined, storeys: form.storeys ? Number(form.storeys) : undefined, footprint: form.footprint ? Number(form.footprint) : undefined })))} className="lg-btn">Add improvement</button>
                </BtnRow>
              </Card>
              </>)}
              <div className="lg-group-head">Improvements on this property</div>
              <Table cols={['Type', 'Classification', 'Sub-type', 'Use', 'Storeys', 'Year', 'Area', 'Status', ...(readOnly ? [] : [''])]} rows={data.map((i) => [i.type, i.classification, i.subType, i.buildingUse, i.storeys, i.yearBuilt, i.floorArea,
                i.demolished ? `Demolished${i.demolitionDate ? ' ' + fmtDate(i.demolitionDate) : ''}` : 'Existing',
                ...(readOnly ? [] : [<button className="lg-btn--sm" onClick={() => run(() => api.delImprovement(i.id))}>Remove</button>])])} />
            </div>
          )}

          {tab === 'Valuations' && (
            <div>
              {!readOnly && (<>
              <div className="lg-group-head">Add a valuation</div>
              <Card>
                <Row2>
                  <Fld label="Effective date"><DateInput type="date" className="lg-input" value={f('effectiveDate')} onChange={(e) => sf('effectiveDate', e.target.value)} /></Fld>
                  <Fld label="Source"><select className="lg-input" value={f('source') || 'Valuer General'} onChange={(e) => sf('source', e.target.value)}>{['Valuer General', 'Council', 'Supplementary', 'Objection'].map((s) => <option key={s} value={s}>{s}</option>)}</select></Fld>
                </Row2>
                {/* ONE REQUIREMENT ACROSS THREE BOXES. A valuation is worth
                    recording if it carries any one of the three values, which is
                    what the press already tested, so the requirement is declared
                    on the land value: it is the first of the three in reading
                    order and the one a NSW council fills in most, so it is the
                    right place to send a refused press. */}
                <Row2>
                  <Fld label="Land value ($)" htmlFor={valForm.id('landValue')} required><input {...valForm.require('landValue', 'Land value, capital improved value or site value', f('landValue') || f('capitalImprovedValue') || f('siteValue'))} className="lg-input" value={f('landValue')} onChange={(e) => sf('landValue', e.target.value)} placeholder="e.g. 420000" /></Fld>
                  <Fld label="Capital improved value ($)"><input className="lg-input" value={f('capitalImprovedValue')} onChange={(e) => sf('capitalImprovedValue', e.target.value)} /></Fld>
                </Row2>
                <Row2>
                  <Fld label="Site value ($)"><input className="lg-input" value={f('siteValue')} onChange={(e) => sf('siteValue', e.target.value)} /></Fld>
                  <Fld label="VG reference"><input className="lg-input" value={f('vgReference')} onChange={(e) => sf('vgReference', e.target.value)} /></Fld>
                </Row2>
                <label className="lg-flex lg-property-drawer__chk-row"><input type="checkbox" checked={form.isCurrent !== false} onChange={(e) => sf('isCurrent', e.target.checked)} />Current valuation</label>
                {valForm.banner}
                <BtnRow>
                  {valForm.whyDisabled}
                  <button {...valForm.saveButton(() => run(() => api.addValuation(propertyId, form)))} className="lg-btn">Add valuation</button>
                </BtnRow>
              </Card>
              </>)}
              <div className="lg-group-head">Valuation history</div>
              <Table cols={['Effective', 'Source', 'Land value', 'CIV', 'Site value', 'Current', ...(readOnly ? [] : [''])]} rows={data.map((v) => [
                fmtDate(v.effectiveDate), v.source,
                /* Three land figures, all `'$' + toLocaleString()` with no locale:
                   the separator was whatever the workstation was set to, and the
                   cents were dropped on any valuation that carried them. */
                fmtMoney(v.landValue),
                fmtMoney(v.capitalImprovedValue),
                fmtMoney(v.siteValue),
                v.isCurrent ? '✓' : '',
                ...(readOnly ? [] : [<button className="lg-btn--sm" onClick={() => run(() => api.delValuation(v.id))}>Remove</button>])])} />
            </div>
          )}

          {tab === 'Owners' && (
            <div>
              {!readOnly && (<>
              <div className="lg-flex lg-justify-between lg-items-center">
                <div className="lg-group-head">Change of ownership</div>
                <button className="lg-btn--ghost" onClick={() => setShowXfer((v) => !v)}>{showXfer ? 'Hide' : '⇄ Transfer ownership'}</button>
              </div>
              {showXfer && (
                <Card title="Transfer to a new owner">
                  <div className="lg-hint">Records the sale in one step: the current owner(s) are ended and the new owner is added with the settlement detail.</div>
                  <div className="lg-property-drawer__box-3"/>
                  <Row2>
                    <Fld label="New owner" htmlFor={xferForm.id('newOwner')} required><CustomerTypeahead field={xferForm.require('newOwner', 'New owner', xferPick)} value={xferPick} onChange={setXferPick} placeholder="Search a customer, or type a new name…" /></Fld>
                    <Fld label="Ownership type"><select className="lg-input" value={xfer.ownershipType || ''} onChange={(e) => setXfer((p) => ({ ...p, ownershipType: e.target.value }))}><option value="">Not set</option>{(lookups.OWNERSHIP_TYPE || []).slice().sort((a, b) => a.label.localeCompare(b.label)).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                  </Row2>
                  <Row2>
                    <Fld label="Transfer / settlement date"><DateInput type="date" className="lg-input" value={xfer.transferDate || ''} onChange={(e) => setXfer((p) => ({ ...p, transferDate: e.target.value }))} /></Fld>
                    <Fld label="Sale price ($)"><input className="lg-input" value={xfer.salePrice || ''} onChange={(e) => setXfer((p) => ({ ...p, salePrice: e.target.value }))} placeholder="e.g. 785000" /></Fld>
                  </Row2>
                  <Row2>
                    <Fld label="Share (e.g. 1)"><input className="lg-input" value={xfer.ownershipShare || ''} onChange={(e) => setXfer((p) => ({ ...p, ownershipShare: e.target.value }))} /></Fld>
                    <Fld label="Land registry ref"><input className="lg-input" value={xfer.landRegistryRef || ''} onChange={(e) => setXfer((p) => ({ ...p, landRegistryRef: e.target.value }))} placeholder="dealing / title ref" /></Fld>
                  </Row2>
                  {activeParcels.length > 1 && (
                    <Fld label="Parcel transferred">
                      <select className="lg-input" value={xfer.parcelId || ''} onChange={(e) => setXfer((p) => ({ ...p, parcelId: e.target.value }))}>
                        <option value="">The whole property (every parcel)</option>{activeParcels.map((p) => <option key={p.id} value={p.id}>{p.title || `Parcel ${p.parcelNumber}`}</option>)}
                      </select>
                    </Fld>
                  )}
                  <label className="lg-flex lg-property-drawer__chk-row"><input type="checkbox" checked={xfer.endCurrent !== false} onChange={(e) => setXfer((p) => ({ ...p, endCurrent: e.target.checked }))} />End the current owner(s){xfer.parcelId ? ' of that parcel' : ''} as part of this transfer</label>
                  {xferForm.banner}
                  <BtnRow>
                    <button className="lg-btn--ghost" onClick={() => { setXfer({}); setXferPick(null); setShowXfer(false); }}>Cancel</button>
                    {xferForm.whyDisabled}
                    <button {...xferForm.saveButton(() => run(async () => { await api.transferOwnership(propertyId, { ...xfer, customerId: xferPick?.customerId, newOwnerName: xferPick?.customerName || xferPick?.label, ownershipShare: xfer.ownershipShare ? Number(xfer.ownershipShare) : undefined, salePrice: xfer.salePrice ? Number(xfer.salePrice) : undefined }); setXfer({}); setXferPick(null); setShowXfer(false); }))} className="lg-btn">Complete transfer</button>
                  </BtnRow>
                </Card>
              )}
              <div className="lg-group-head">Add an owner, occupier or contact</div>
              <Card>
                <Row2>
                  <Fld label="Customer" htmlFor={roleForm.id('customer')} required><CustomerTypeahead field={roleForm.require('customer', 'Customer', ownerPick)} value={ownerPick} onChange={setOwnerPick} placeholder="Search a customer, or type a new name…" /></Fld>
                  <Fld label="Role"><select className="lg-input" value={f('role') || 'owner'} onChange={(e) => sf('role', e.target.value)}>
                    {[['owner', 'Owner'], ['ratepayer', 'Ratepayer'], ['occupier', 'Occupier'], ['tenant', 'Tenant'], ['leaseholder', 'Leaseholder'], ['commercial_tenant', 'Commercial Tenant'], ['government', 'Government Agency'], ['community', 'Community Organisation'], ['mortgagee', 'Mortgagee'], ['trustee', 'Trustee'], ['agent', 'Agent'], ['notice', 'Notice Recipient']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select></Fld>
                </Row2>
                <Row2>
                  <Fld label="Ownership type"><select className="lg-input" value={f('ownershipType')} onChange={(e) => sf('ownershipType', e.target.value)}><option value="">Not set</option>{(lookups.OWNERSHIP_TYPE || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
                  <Fld label="Share (e.g. 0.5)"><input className="lg-input" value={f('ownershipShare')} onChange={(e) => sf('ownershipShare', e.target.value)} /></Fld>
                </Row2>
                <Row2>
                  <Fld label="Purchase date"><DateInput type="date" className="lg-input" value={f('purchaseDate')} onChange={(e) => sf('purchaseDate', e.target.value)} /></Fld>
                  <Fld label="Sale price ($)"><input className="lg-input" value={f('salePrice')} onChange={(e) => sf('salePrice', e.target.value)} /></Fld>
                </Row2>
                {activeParcels.length > 1 && (
                  <Fld label="Owns">
                    <select className="lg-input" value={f('parcelId')} onChange={(e) => sf('parcelId', e.target.value)}>
                      <option value="">The whole property (every parcel)</option>{activeParcels.map((p) => <option key={p.id} value={p.id}>{p.title || `Parcel ${p.parcelNumber}`}</option>)}
                    </select>
                  </Fld>
                )}
                <label className="lg-flex lg-property-drawer__chk-row"><input type="checkbox" checked={!!form.isPrimary} onChange={(e) => sf('isPrimary', e.target.checked)} />Primary owner</label>
                {roleForm.banner}
                <BtnRow>
                  {roleForm.whyDisabled}
                  <button {...roleForm.saveButton(() => run(async () => { await api.addRole(propertyId, { ...form, customerId: ownerPick?.customerId, customerName: ownerPick?.customerName, ownershipShare: form.ownershipShare ? Number(form.ownershipShare) : undefined, salePrice: form.salePrice ? Number(form.salePrice) : undefined }); setOwnerPick(null); }))} className="lg-btn">Add</button>
                </BtnRow>
              </Card>
              </>)}
              <div className="lg-group-head">Owners, occupiers &amp; contacts</div>
              <Table cols={['Customer', 'No.', 'Role', 'Owns', 'Type', 'Share', 'Primary', 'Current', ...(readOnly ? [] : [''])]} rows={data.map((r) => [r.customer, r.customerNumber, r.role, r.role === 'owner' ? (r.parcel || 'Whole property') : '', r.ownershipType, r.ownershipShare, r.isPrimary ? '★' : '', r.isCurrent ? '✓' : '—',
                ...(readOnly ? [] : [<span className="lg-nowrap">{!r.isPrimary && <button className="lg-btn--sm lg-mr-2" onClick={() => run(() => api.setPrimaryRole(r.id))}>Make primary</button>}{r.isCurrent && <button className="lg-btn--sm" onClick={() => run(() => api.endRole(r.id))}>End</button>}</span>])])} />
            </div>
          )}

          {tab === 'Documents' && (
            <div>
              <div className="lg-group-head">Generated documents (from templates)</div>
              <PropertyDocuments propertyId={propertyId} />
              <div className="lg-property-drawer__box-4"/>
              {!readOnly && (<>
              <div className="lg-group-head">Attach a document (file)</div>
              <Card>
                <Fld label="Choose a file to upload">
                  <input type="file" onChange={async (e) => { const file = e.target.files?.[0]; if (file) { const b64 = await fileToBase64(file); run(() => api.addAttachment(propertyId, { fileName: file.name, mimeType: file.type, contentBase64: b64 })); } }} />
                </Fld>
              </Card>
              </>)}
              {/* Named for what it holds, not for the record it hangs off. The
                  generated-documents list above used the same words, so in the
                  read-only drawer — where the upload box between them is hidden
                  — two identical headings sat one on top of the other over two
                  different lists. See the note in PropertyDocuments.tsx. */}
              <div className="lg-group-head">Files attached to this property</div>
              <Table cols={['File', 'Type', 'Size', 'Uploaded', ...(readOnly ? [] : [''])]} rows={data.map((a) => [a.fileName, a.mimeType, `${Math.ceil(a.byteSize / 1024)} KB`, fmtDate(a.createdAt),
                ...(readOnly ? [] : [<button className="lg-btn--sm" onClick={() => run(() => api.delAttachment(a.id))}>Remove</button>])])} />

              {/* ---- THE FILE ------------------------------------------------
                  The table above is `property.attachment` — what is attached to
                  the property ROW, with the Remove button that only that table
                  supports. This is the FILE: the same documents plus everything
                  raised on the property and classified with it, each row saying
                  what raised it and what it is filed under. Both are here for
                  the same reason a service request shows its photographs and
                  then its file: the small list is what this screen can edit, and
                  the file is what a subpoena is answered from.

                  `canEdit` is TIGHTENED to false in the read-only mode of this
                  drawer and otherwise left alone: the server decides through
                  `file.canFile`, and a client-side permission guess written into
                  the call is exactly what made a rate assessment's file
                  read-only for officers who held `rates.edit` all along. */}
              <div className="lg-mt-6 lg-pt-4 lg-property-drawer__box-5">
                <FileDocuments register="property" recordId={propertyId}
                  canEdit={readOnly ? false : undefined} title="Everything on this property file" />
              </div>
            </div>
          )}

          {tab === 'Certificates' && (
            <div>
              <div className="lg-group-head">Certificates</div>
              <CertificatesPanel propertyId={propertyId} />
            </div>
          )}

          {tab === 'Notes' && (
            <div>
              <div className="lg-group-head">Communications &amp; notes</div>
              <CommunicationsPanel entity="property" recordId={propertyId} />
            </div>
          )}

          {tab === 'Audit' && (
            <div>
              <div className="lg-group-head">Audit history</div>
              <Table cols={['When', 'Record', 'Action', 'Changed', 'User']} rows={data.map((a) => [fmtDateTime(a.changedAt), a.entity, a.action, (a.changedKeys || []).join(', '), a.user || 'system'])} />
            </div>
          )}
        </div>
    </Drawer>
  );
}

// Shared building blocks so every tab matches the grouped "Details" look.
const Card = ({ title, children }: { title?: string; children: any }) => (
  <div className="lg-p-4 lg-mb-5 lg-property-drawer__card-box">
    {title && <div className="lg-fw-700 lg-text-brand lg-mb-3 lg-fs-md">{title}</div>}
    {children}
  </div>
);
/* `htmlFor` and `required` are how a field in this drawer takes part in the
   required-field rule in Dialog.tsx: the marker goes beside the words, where a
   sighted reader looks, and the label points at the id require() minted so a
   refused press lands on the right control. */
const Fld = ({ label, htmlFor, required, children }: { label?: string; htmlFor?: string; required?: boolean; children: any }) => (
  <div className="lg-flex-1 lg-mb-3">{label && <label className="lg-label" htmlFor={htmlFor}>{label}{required ? <RequiredMark /> : null}</label>}{children}</div>
);
const Row2 = ({ children }: { children: any }) => <div className="lg-flex lg-gap-3">{children}</div>;
const BtnRow = ({ children }: { children: any }) => <div className="lg-flex lg-justify-end lg-gap-2 lg-mt-1">{children}</div>;

function Table({ cols, rows }: { cols: string[]; rows: any[][] }) {
  return (
    <table className="lg-w-full lg-collapse lg-fs-md">
      <thead><tr>{cols.map((c) => <th key={c} className="lg-text-left lg-text-muted lg-fw-600 lg-property-drawer__table-head-cell">{c}</th>)}</tr></thead>
      <tbody>
        {rows.map((r, i) => <tr key={i}>{r.map((cell, j) => <td key={j} className="lg-property-drawer__table-cell">{cell ?? '—'}</td>)}</tr>)}
        {rows.length === 0 && <tr><td colSpan={cols.length} className="lg-p-4 lg-text-muted">Nothing here yet.</td></tr>}
      </tbody>
    </table>
  );
}

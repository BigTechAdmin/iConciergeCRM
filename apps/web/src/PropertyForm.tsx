import { useEffect, useRef, useState } from 'react';
import { TitleFieldsInputs, type TitleType } from './TitleTypes';
import { PropertyKerbside, savePropertyKerbside, type KerbsideValue } from './PropertyKerbside';
import { api, FieldDef, MapConfig } from './api';
import { MUT } from './ui';
import { MapView } from './MapView';
import { StructuredAddress, Addr } from './StructuredAddress';
import { Collapsible } from './Collapsible';
import { CustomerTypeahead, CustomerPick } from './CustomerTypeahead';
import { CustomerForm } from './CustomerForm';
import { CustomerView } from './CustomerView';
import { useDialogForm, RequiredMark } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

type LinkedOwner = { id: string; customerId: string; customer: string; customerNumber: string; role: string; isPrimary: boolean; isCurrent: boolean };

/**
 * Reusable, metadata-driven property Details form (fields + typeahead address +
 * map). Embedded both in the New Property drawer and the Edit drawer's Details
 * tab. Read-only/derived/calculated fields are not shown as editable inputs.
 */
/** Build 38: a land parcel a new property is made from. */
export type FromParcel = { id: string; title: string; owners?: string | null };

export function PropertyForm({ propertyId, onSaved, onManageOwners, onDirty, fromParcels }: { propertyId: string | null; onSaved: (msg: string) => void; onManageOwners?: () => void; onDirty?: (dirty: boolean) => void; fromParcels?: FromParcel[] }) {
  const parcelsGiven = !propertyId && !!fromParcels?.length;
  const [fields, setFields] = useState<FieldDef[]>([]);
  const [lookups, setLookups] = useState<Record<string, Array<{ code: string; label: string }>>>({});
  const [values, setValues] = useState<Record<string, any>>({});
  /* Build 36: the collection zone, service and clean-up dates, saved with the property. */
  const [kerb, setKerb] = useState<KerbsideValue | null>(null);
  const [addr, setAddr] = useState<Addr>({});
  const [config, setConfig] = useState<MapConfig | null>(null);
  const [loc, setLoc] = useState<{ lat: number | null; lng: number | null }>({ lat: null, lng: null });
  /* The shared dialog form contract: the error region is mounted EMPTY and only
     its text is written (so it is live when the message arrives), every control
     is described by it, and a refusal names the field it is about. See
     Dialog.tsx. */
  const form = useDialogForm();
  const setError = (m: string | null, ...fields: string[]) => (m === null ? form.clear() : form.fail(m, ...fields));
  const [saving, setSaving] = useState(false);
  const [titleTypes, setTitleTypes] = useState<TitleType[]>([]);
  const [parcel, setParcel] = useState<{ titleTypeCode?: string; titleFields?: Record<string, any>; lpiLotId?: string; landArea?: string }>({});
  const [owners, setOwners] = useState<Array<CustomerPick | null>>([null]);
  const [createOwnerIdx, setCreateOwnerIdx] = useState<number | null>(null);
  // Edit mode: the owners already linked to this property (from the customer
  // register), shown in the Owner section with a link through to the customer.
  const [linkedOwners, setLinkedOwners] = useState<LinkedOwner[]>([]);
  const [viewCustomerId, setViewCustomerId] = useState<string | null>(null);
  const [editCustomerId, setEditCustomerId] = useState<string | null>(null);
  const isEdit = !!propertyId;
  const ownersChosen = owners.filter(Boolean) as CustomerPick[];

  useEffect(() => {
    (async () => {
      const [{ fields }, cfg] = await Promise.all([api.fields('property'), api.config()]);
      setConfig(cfg.maps);
      // The title types feed a picker; the property's own stored value stays in
      // `values` and a save still sends it, so an empty list costs the option
      // rather than the answer. It is still said out loud.
      api.titleTypes().then(setTitleTypes).catch((e: any) => setError(`The title types could not be loaded, so none can be chosen. ${e?.message || String(e)}`.trim()));
      setFields(fields.filter((f) => f.visible && f.storageKind !== 'virtual' && !f.autoIncrement && !f.readonly));
      const sets = Array.from(new Set(fields.filter((f) => f.lookupSetCode).map((f) => f.lookupSetCode!)));
      const entries = await Promise.all(sets.map(async (s) => [s, await api.lookup(s)] as const));
      setLookups(Object.fromEntries(entries));
      if (propertyId) {
        const p = await api.property(propertyId);
        // classification is a column-backed lookup — load it by CODE so the
        // dropdown pre-selects it (jsonb lookups already come through customData).
        setValues({ formatted_address: p.address ?? '', property_name: p.propertyName ?? '', rate_assessment_number: p.rateAssessmentNumber ?? '', classification: p.classificationCode ?? '', ...(p.customData || {}) });
        if (p.addressParts) setAddr(Object.fromEntries(Object.entries(p.addressParts).filter(([, v]) => v != null)) as Addr);
        const c = p.geometry?.coordinates; if (Array.isArray(c)) setLoc({ lng: c[0], lat: c[1] });
        loadLinkedOwners(propertyId);
      } else {
        const init: Record<string, any> = {};
        for (const f of fields) if (f.initialValue && !f.initialValue.startsWith('{')) init[f.code] = f.initialValue;
        // Pre-fill the location fields from the council's saved defaults.
        for (const [k, v] of Object.entries(cfg.propertyDefaults || {})) if (v != null && v !== '') init[k] = v;
        setValues(init);
      }
    })().catch((e) => setError(String(e.message || e)));
  }, [propertyId]);

  const set = (code: string, v: any) => { touched.current = true; setValues((prev) => ({ ...prev, [code]: v })); };
  /* Whether anything has been typed since the form was loaded or last saved,
     told to the drawer so it can say so while another tab is open. Set by the
     officer's own edits only, never by the load filling the form in. */
  const touched = useRef(false);
  const [dirtyNow, setDirtyNow] = useState(false);
  useEffect(() => { if (touched.current) { onDirty?.(true); setDirtyNow(true); } }, [values, addr, loc, kerb]); // eslint-disable-line react-hooks/exhaustive-deps

  async function loadLinkedOwners(id: string) {
    try {
      const rows: LinkedOwner[] = await api.roles(id);
      setLinkedOwners(rows.filter((r) => r.role === 'owner' && r.isCurrent));
    } catch { setLinkedOwners([]); }
  }

  async function save() {
    setSaving(true); setError(null);
    try {
      const body = { ...values, address: addr };
      const res = isEdit ? await api.updateProperty(propertyId!, body) : await api.createProperty(body);
      const id = res.id || propertyId;
      if (id && loc.lat != null && loc.lng != null) await api.setLocation(id, loc.lat, loc.lng);
      if (id) await savePropertyKerbside(id, kerb);
      // On create, record the parcel/title if any Lot/Plan detail was entered.
      const anyTitle = Object.values(parcel.titleFields || {}).some((v) => String(v ?? '').trim());
      /* Build 38: a property made from land parcels takes those parcels, and with them their owners. */
      if (parcelsGiven && id) await api.linkParcelsToProperty(id, fromParcels!.map((p) => p.id));
      else if (!isEdit && id && (anyTitle || parcel.lpiLotId || parcel.titleTypeCode)) {
        await api.addParcel(id, parcel);
      }
      // On create, link the owner(s) — a property always has an owner; the first is primary.
      if (!isEdit && id && !parcelsGiven) {
        for (let k = 0; k < ownersChosen.length; k++) {
          const o = ownersChosen[k];
          await api.addRole(id, { role: 'owner', customerId: o.customerId, customerName: o.customerName || o.label, isPrimary: k === 0 });
        }
      }
      touched.current = false; onDirty?.(false); setDirtyNow(false);
      onSaved(isEdit ? 'Property updated.' : 'Property created.');
    } catch (e: any) {
      /* Mark the field the server is talking about, not just the banner. A
         refusal that names a field by its own label ("Address is required") is
         joined to that control with `aria-invalid`, so a screen-reader user who
         tabs back through the form is told which box is the problem instead of
         having to remember a sentence (WCAG 3.3.1 Error Identification). */
      const msg = e.message || String(e);
      const named = fields.filter((f) => f.formLabel && msg.toLowerCase().includes(f.formLabel.toLowerCase())).map((f) => f.code);
      setError(msg, ...named);
    } finally { setSaving(false); }
  }

  /* A mandatory field said so with an asterisk inside its visible label and
     nothing else, so the control announced as "Address star" and the fact that
     it was required was never stated (WCAG 3.3.2). `aria-required` states it;
     the asterisk stays on screen and is hidden from the name. */
  const renderField = (f: FieldDef) => {
    /* `require()` rather than `field()` where the council marked the field
       mandatory: it registers the field with the form so the Save button can
       name it when it is empty, and it gives the control an id so the press can
       move the cursor into it. Everything else about it is unchanged. */
    const a = f.mandatory
      ? form.require(f.code, f.formLabel || f.code, values[f.code])
      : form.field(f.code);
    return (
      <div key={f.code} className="lg-field">
        <label className="lg-label" htmlFor={f.mandatory ? form.id(f.code) : undefined}>{f.formLabel}{f.mandatory && <RequiredMark />}</label>
        {f.lookupSetCode ? (
          <select {...a} className="lg-input" value={values[f.code] ?? ''} onChange={(e) => set(f.code, e.target.value)}>
            <option value="">{f.emptyText || '— select —'}</option>
            {(lookups[f.lookupSetCode] || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
          </select>
        ) : f.dataType === 'date' ? (
          <DateInput {...a} type="date" className="lg-input" value={values[f.code] ?? ''} onChange={(e) => set(f.code, e.target.value)} />
        ) : f.dataType === 'html' ? (
          <textarea {...a} className="lg-input lg-property-form__textarea" value={values[f.code] ?? ''} onChange={(e) => set(f.code, e.target.value)} />
        ) : (
          <input {...a} className="lg-input" placeholder={f.emptyText || f.inputMask || ''} value={values[f.code] ?? ''} onChange={(e) => set(f.code, e.target.value)} />
        )}
        {f.hint && <div className="lg-hint">{f.hint}</div>}
      </div>
    );
  };

  // how many fields in a group already have a value — shown in the panel header
  const filledCount = (list: FieldDef[]) => list.filter((f) => values[f.code] != null && values[f.code] !== '').length;

  // The group that holds the address gets the structured address widget; every
  // other group becomes a collapsible panel so the screen isn't one long wall.
  const addressField = fields.find((f) => f.code === 'formatted_address');
  const addressGroup = addressField?.fieldGroup || 'Details';
  /* The same contract every other field on this form gets from `renderField`,
     handed to the one field the form does not render itself. Without it the
     single MANDATORY field in the New Property dialog was the only field in it
     with no `aria-required`, no `aria-invalid` when the server refuses because
     of it, and no `aria-describedby` joining it to the error region. The
     asterisk beside its label was the whole of what said it had to be filled
     in (WCAG 3.3.2 Labels or Instructions, Level A). */
  const addressAria = addressField?.mandatory
    ? form.require('formatted_address', addressField.formLabel || 'Address', values.formatted_address)
    : form.field('formatted_address');
  const groups = Array.from(new Set(fields.map((f) => f.fieldGroup || 'Details')));
  // The legacy "Contact" group (property-level owner phone) is retired — owner
  // contact details live on the linked customer record now.
  const otherGroups = groups.filter((g) => g !== addressGroup && g !== 'Contact');
  /* Build 36: the kerbside panel lives in Waste & Parking, so the group is always there. */
  const WASTE_GROUP = 'Waste & Parking';
  if (!otherGroups.includes(WASTE_GROUP)) otherGroups.push(WASTE_GROUP);
  const addrOtherFields = fields.filter((f) => (f.fieldGroup || 'Details') === addressGroup && f.code !== 'formatted_address');

  return (
    <div>
      {form.banner}
      {/* THE LEGEND, on the form the census called the puzzle: 121 controls
          drawn from the council's own metadata, any number of them marked
          mandatory by that council, and until now the asterisk was the whole of
          what said so. Nothing at all told an officer WHICH one Save was waiting
          for. */}
      {form.requiredLegend}

      <Collapsible title="Address" defaultOpen>
        <StructuredAddress value={addr} config={config}
          required={!!addressField?.mandatory}
          invalid={addressAria['aria-invalid']}
          describedBy={addressAria['aria-describedby']}
          onChange={(a, preview) => { setAddr(a); set('formatted_address', preview); }}
          onPickLocation={(lat, lng) => { touched.current = true; setLoc({ lat, lng }); }} />
        {addrOtherFields.map(renderField)}
      </Collapsible>

      <Collapsible title="Owner" defaultOpen>
        {isEdit ? (
          <div className="lg-mb-3">
            {linkedOwners.length === 0 ? (
              <div className="lg-hint lg-mb-2" >No owner is linked yet. Every property should have an owner from the customer register.</div>
            ) : (
              <div className="lg-flex lg-col lg-gap-2 lg-mb-2">
                {linkedOwners.map((o) => (
                  <div key={o.id} className="lg-flex lg-items-center lg-gap-2 lg-property-form__panel">
                    <span className="lg-flex-1">
                      <button type="button" onClick={() => setViewCustomerId(o.customerId)}
                        className="lg-p-0 lg-fw-700 lg-pointer lg-fs-base lg-property-form__btn lg-property-form__button-i1">
                        {o.customer}
                      </button>
                      <span className="lg-hint lg-ml-2" >{o.customerNumber}{o.isPrimary ? ' · ★ primary' : ''}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="lg-flex lg-gap-2 lg-items-center">
              <button type="button" className="lg-btn--ghost" onClick={() => onManageOwners?.()}>＋ Link / manage owners</button>
              <span className="lg-hint">Add, remove or transfer owners on the <b>Owners</b> tab.</span>
            </div>
          </div>
        ) : parcelsGiven ? (
          <div className="lg-mb-3">
            <div className="lg-hint lg-mb-2">The owners come from the land parcels this property is made from, each name once.</div>
            <ul className="lg-m-0">{fromParcels!.map((p) => <li key={p.id}><b>{p.title}</b>: {p.owners || 'no owner recorded'}</li>)}</ul>
          </div>
        ) : (
          <>
            <div className="lg-hint lg-mb-3" >Link the owner(s) to the customer register. Search an existing customer, type a new name, or use ＋ to create a full customer record. A property can have more than one owner.</div>
            {owners.map((o, i) => (
              <div key={i} className="lg-flex lg-gap-2 lg-items-start lg-mb-2">
                <div className="lg-flex-1">
                  <CustomerTypeahead value={o} onChange={(v) => setOwners(owners.map((x, j) => (j === i ? v : x)))} placeholder="Search a customer, or type a new owner name…" />
                </div>
                {/* THE NAME IS THE LABEL, NOT THE GLYPH. Measured in the New
                    Property dialog, this button's computed name was "＋", the
                    full-width plus sign, and "Create a new customer" was only a
                    DESCRIPTION, because it sat in `title`. A voice-control user
                    cannot say a glyph, and a description is not what a screen
                    reader leads with (WCAG 4.1.2; 2.5.3 Label in Name). The words
                    move into `aria-label`, the glyph is hidden, and `title` keeps
                    the mouse tooltip saying the very same thing. */}
                <button type="button" className="lg-btn--sm lg-text-white lg-fw-700 lg-property-form__btn-2 lg-property-form__button-i2"
                  aria-label={`Create a new customer for owner ${i + 1}`} title={`Create a new customer for owner ${i + 1}`}
                  onClick={() => setCreateOwnerIdx(i)}><span aria-hidden="true">＋</span></button>
                {owners.length > 1 && <button type="button" className="lg-btn--sm"
                  aria-label={`Remove owner ${i + 1}`} title={`Remove owner ${i + 1}`}
                  onClick={() => setOwners(owners.filter((_, j) => j !== i))}><span aria-hidden="true">✕</span></button>}
              </div>
            ))}
            <button type="button" className="lg-btn--ghost" onClick={() => setOwners([...owners, null])}>＋ Add another owner</button>
          </>
        )}
      </Collapsible>

      {otherGroups.map((g, i) => {
        const list = fields.filter((f) => (f.fieldGroup || 'Details') === g);
        return (
          <Collapsible key={g} title={g} defaultOpen={i === 0}
            subtitle={filledCount(list) ? `${filledCount(list)} of ${list.length} filled` : `${list.length} field${list.length === 1 ? '' : 's'}`}>
            {list.map(renderField)}
            {g === WASTE_GROUP && <PropertyKerbside propertyId={propertyId} value={kerb} onChange={(v) => { if (v.dirty) touched.current = true; setKerb(v); }} />}
          </Collapsible>
        );
      })}

      {parcelsGiven && (
        <Collapsible title="Land parcels" subtitle={`${fromParcels!.length} chosen`} defaultOpen>
          <div className="lg-hint lg-mb-2">This property is made from these land parcels. It takes the zoning of the largest of them, and rates are levied on the property from its one valuation.</div>
          <ul className="lg-m-0">{fromParcels!.map((p) => <li key={p.id}>{p.title}</li>)}</ul>
        </Collapsible>
      )}
      {!isEdit && !parcelsGiven && (
        <Collapsible title="Title & parcel" subtitle="The title type's own fields" defaultOpen>
          <div className="lg-hint lg-mb-2" >Record the land title for this property. You can add more parcels/titles later from the Parcels &amp; Titles tab.</div>
          <div className="lg-field">
            <label className="lg-label">Title type</label>
            <select className="lg-input" value={parcel.titleTypeCode ?? ''} onChange={(e) => setParcel((p) => ({ ...p, titleTypeCode: e.target.value, titleFields: {} }))}>
              <option value="">— select —</option>
              {titleTypes.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
            </select>
          </div>
          {/* Build 35: the fields of the title type chosen (Lot, Section, Portion, Sheet, Volume, Folio...), and the title as it reads. */}
          <TitleFieldsInputs idBase="pf-title" type={titleTypes.find((t) => t.code === parcel.titleTypeCode) || null} values={parcel.titleFields || {}}
            onChange={(v) => setParcel((p) => ({ ...p, titleFields: v }))} />
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-label">LPI Lot ID</label><input className="lg-input" value={parcel.lpiLotId ?? ''} onChange={(e) => setParcel((p) => ({ ...p, lpiLotId: e.target.value }))} placeholder="e.g. 12//DP758394" /></div>
            <div className="lg-flex-1"><label className="lg-label">Land area (m²)</label><input className="lg-input" value={parcel.landArea ?? ''} onChange={(e) => setParcel((p) => ({ ...p, landArea: e.target.value }))} /></div>
          </div>
        </Collapsible>
      )}

      <Collapsible title="Location / map" subtitle={loc.lat != null ? 'pinned' : 'not set'}>
        <div className="lg-hint">Click the map to set the property location{config?.provider === 'osm' ? ' (OpenStreetMap — add a Google key in settings to switch to Google Maps).' : '.'}</div>
        <div className="lg-property-form__h-8" />
        {config && <MapView config={config} lat={loc.lat} lng={loc.lng} onPick={(lat, lng) => { touched.current = true; setLoc({ lat, lng }); }} height={230} />}
        {loc.lat != null && <div className="lg-hint lg-mt-2" >Pinned at {loc.lat.toFixed(5)}, {loc.lng!.toFixed(5)}</div>}
      </Collapsible>

      {/* SAVE IS ALWAYS IN VIEW (build 26, staff testing 16 November: "you have
          to scroll down to see the save changes button, you might not realise
          it's there"). The bar sticks to the bottom of the drawer, and says when
          there are changes not saved yet. */}
      <div className="lg-flex lg-justify-between lg-items-center lg-mt-4 lg-gap-3 lg-property-form__savebar">
        <div className="lg-fs-md lg-text-muted">
          {isEdit && dirtyNow && <span className="lg-fw-700 lg-text-warning" role="status">You have changes on this tab that are not saved yet.</span>}
          {!isEdit && (ownersChosen.length === 0 ? 'No owner linked yet — you can create the property now and add owners later from the Owners tab.' : `${ownersChosen.length} owner${ownersChosen.length === 1 ? '' : 's'} will be linked.`)}
        </div>
        <div className="lg-flex lg-items-center lg-gap-3">
          {form.whyDisabled}
          <button {...form.saveButton(save, { busy: saving })} className="lg-btn">{saving ? 'Saving…' : (isEdit ? 'Save changes' : 'Create property')}</button>
        </div>
      </div>

      {createOwnerIdx !== null && (
        <CustomerForm customerId={null} onClose={() => setCreateOwnerIdx(null)} onSaved={() => setCreateOwnerIdx(null)}
          onCreated={(id, name) => { setOwners((prev) => prev.map((x, j) => (j === createOwnerIdx ? { customerId: id, label: name } : x))); setCreateOwnerIdx(null); }} />
      )}

      {/* Open the linked owner in the customer register (360° view), stacked over
          the property drawer, so the Owner section genuinely links to the customer. */}
      {viewCustomerId && !editCustomerId && (
        <CustomerView customerId={viewCustomerId}
          onEdit={() => setEditCustomerId(viewCustomerId)}
          onProperties={() => {}}
          onClose={() => setViewCustomerId(null)} />
      )}
      {editCustomerId && (
        <CustomerForm customerId={editCustomerId}
          onClose={() => setEditCustomerId(null)}
          onSaved={() => { setEditCustomerId(null); if (propertyId) loadLinkedOwners(propertyId); }} />
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { FloatList } from './FloatList';
import { api } from './api';
import { Drawer } from './Drawer';
import { CustomerTypeahead, CustomerPick } from './CustomerTypeahead';
import { useSuggestionKeys } from './a11y';
import { RequiredMark, useDiscardGuard } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

/** Create or edit a rate assessment. The assessment number is permanent and
 *  system-assigned on create (not tied to a financial year). */
export function AssessmentForm({ id, onClose, onSaved }: { id: string | null; onClose: () => void; onSaved: (msg: string) => void; }) {
  const isEdit = !!id;
  const [cats, setCats] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [assessmentNumber, setAssessmentNumber] = useState<string | null>(null);
  // form fields
  const [propertyId, setPropertyId] = useState<string | null>(null);
  const [propLabel, setPropLabel] = useState('');
  const [propOpts, setPropOpts] = useState<Array<{ id: string; address: string }>>([]);
  const [showProp, setShowProp] = useState(false);
  const propDeb = useRef<ReturnType<typeof setTimeout>>();
  // extra properties that share this assessment (a holding can carry several)
  const [extraProps, setExtraProps] = useState<Array<{ id: string; address: string }>>([]);
  const [extraQuery, setExtraQuery] = useState('');
  const [extraOpts, setExtraOpts] = useState<Array<{ id: string; address: string }>>([]);
  const [showExtra, setShowExtra] = useState(false);
  const extraDeb = useRef<ReturnType<typeof setTimeout>>();
  const [ownerPreview, setOwnerPreview] = useState<string[]>([]);
  /* True when at least one selected property's owners could not be read, so the
     list below is short rather than complete. */
  const [ownerPreviewPartial, setOwnerPreviewPartial] = useState(false);
  const [ratepayer, setRatepayer] = useState<CustomerPick | null>(null);
  const [ratingCategoryId, setCategory] = useState('');
  const [rateableValue, setRateable] = useState('');
  const [status, setStatus] = useState('active');
  const [effectiveDate, setEffective] = useState('');
  const [notes, setNotes] = useState('');
  const [rebates, setRebates] = useState<any[]>([]);
  const [rebateId, setRebateId] = useState('');
  const [plans, setPlans] = useState<any[]>([]);
  const [instalmentPlanId, setInstalmentPlanId] = useState('');
  const [serviceCount, setServiceCount] = useState('1');
  const [zones, setZones] = useState<any[]>([]);
  const [ratingZoneId, setRatingZoneId] = useState('');
  // configurable custom fields (metadata-driven, same engine as other modules)
  const [customFields, setCustomFields] = useState<any[]>([]);
  const [custom, setCustom] = useState<Record<string, any>>({});

  /* Cancel used to discard the whole assessment without a word, on a drawer that
     picks a property, a ratepayer, a category, a valuation, a rebate, an
     instalment plan, a zone and however many custom fields the council has
     configured. It asks now. Only on NEW: on an edit the drawer is seeded from
     the record, and comparing against the seed would need a second copy of every
     one of those fields. */
  const typed = () => !isEdit && !!(propertyId || ratepayer || ratingCategoryId || rateableValue.trim()
    || effectiveDate || notes.trim() || rebateId || instalmentPlanId || ratingZoneId
    || extraProps.length || Object.values(custom).some((x) => x !== null && x !== undefined && x !== ''));
  const guard = useDiscardGuard(onClose, typed, 'this assessment');
  const [lookups, setLookups] = useState<Record<string, any[]>>({});

  /* Every picker on this form was loaded with its failure swallowed, so an
     empty rating-category, rebate, instalment-plan or zone list looked like a
     council that has set none up. The assessment's own values survive in state
     and a save still sends them, so the risk here is a wrong-looking form
     rather than a wrong write, but it is still an answer the screen cannot
     support. */
  const [pickErr, setPickErr] = useState<string | null>(null);
  useEffect(() => {
    api.rateCategories().then(setCats).catch((e: any) => setPickErr(`The rating categories could not be loaded, so none can be chosen. ${e?.message || String(e)}`.trim()));
    api.rateRebates().then((r) => setRebates(r.filter((x: any) => x.isActive !== false))).catch((e: any) => setPickErr(`The rebates could not be loaded, so none can be chosen. ${e?.message || String(e)}`.trim()));
    api.instalmentPlans().then((p) => setPlans(p.filter((x: any) => x.isActive !== false))).catch((e: any) => setPickErr(`The instalment plans could not be loaded, so none can be chosen. ${e?.message || String(e)}`.trim()));
    api.rateZones().then((z) => setZones(z.filter((x: any) => x.isActive !== false))).catch((e: any) => setPickErr(`The rating zones could not be loaded, so none can be chosen. ${e?.message || String(e)}`.trim()));
    api.fields('rate_assessment').then(async ({ fields }) => {
      const custom = fields.filter((f: any) => f.isCustom && f.visible);
      setCustomFields(custom);
      const sets = Array.from(new Set(custom.filter((f: any) => f.lookupSetCode).map((f: any) => f.lookupSetCode)));
      const entries = await Promise.all(sets.map(async (s) => [s, await api.lookup(s as string)] as const));
      setLookups(Object.fromEntries(entries));
    }).catch((e: any) => setPickErr(`This council's own fields on an assessment could not be loaded, so any held in them are not shown or editable here. ${e?.message || String(e)}`.trim()));
    if (id) api.assessment(id).then((a) => {
      setAssessmentNumber(a.assessmentNumber);
      setPropertyId(a.propertyId); setPropLabel(a.address || '');
      if (a.ratepayerId) setRatepayer({ customerId: a.ratepayerId, label: a.ratepayer });
      setCategory(a.ratingCategoryId || ''); setRateable(a.rateableValue != null ? String(a.rateableValue) : '');
      setStatus(a.status || 'active'); setEffective(a.effectiveDate || ''); setNotes(a.notes || '');
      setRebateId(a.rebateId || '');
      setInstalmentPlanId(a.instalmentPlanId || '');
      setServiceCount(a.serviceCount != null ? String(a.serviceCount) : '1');
      setRatingZoneId(a.ratingZoneId || '');
      setCustom(a.customData || {});
    }).catch((e) => setError(String(e.message || e)));
  }, [id]);

  function searchProp(q: string) {
    setPropLabel(q); setPropertyId(null); clearTimeout(propDeb.current);
    if (!q.trim()) { setPropOpts([]); return; }
    // DELIBERATE: a debounced typeahead. A dropped keystroke's search leaves the
    // previous suggestions in place and the next keystroke asks again.
    propDeb.current = setTimeout(async () => { try { setPropOpts(await api.findProperties(q)); setShowProp(true); } catch {} }, 220);
  }
  function searchExtra(q: string) {
    setExtraQuery(q); clearTimeout(extraDeb.current);
    if (!q.trim()) { setExtraOpts([]); return; }
    // DELIBERATE: the same debounced typeahead as above.
    extraDeb.current = setTimeout(async () => { try { setExtraOpts(await api.findProperties(q)); setShowExtra(true); } catch {} }, 220);
  }
  function addExtra(p: { id: string; address: string }) {
    if (p.id === propertyId || extraProps.some((x) => x.id === p.id)) return;
    setExtraProps((xs) => [...xs, p]); setExtraQuery(''); setExtraOpts([]); setShowExtra(false);
  }
  /* Both address lists on this form were a stack of `<div onMouseDown>` in a box
     that scrolls: a keyboard user could type an address, watch the matches
     appear and choose none of them (WCAG 2.1.1). The shared hook in a11y.ts
     gives each Down / Up / Enter / Escape and says which match is current. */
  const pickProp = (o: { id: string; address: string }) => { setPropertyId(o.id); setPropLabel(o.address); setShowProp(false); };
  const propKeys = useSuggestionKeys(propOpts, showProp, pickProp, () => setShowProp(false));
  const extraChoices = extraOpts.filter((o) => o.id !== propertyId && !extraProps.some((x) => x.id === o.id));
  const extraKeys = useSuggestionKeys(extraChoices, showExtra, addExtra, () => setShowExtra(false));

  // Live preview of the owners across every selected property (primary + extras),
  // so it's clear that all owners are reflected on the assessment.
  useEffect(() => {
    if (isEdit) return;
    const ids = [propertyId, ...extraProps.map((p) => p.id)].filter(Boolean) as string[];
    if (!ids.length) { setOwnerPreview([]); return; }
    let cancelled = false;
    (async () => {
      const names = new Set<string>();
      /* This preview was fully swallowed, so a property whose owners could not
         be read simply dropped out of "the owners this assessment covers" and
         the list read as complete. */
      let ownersIncomplete = false;
      for (const pid of ids) {
        try {
          const roles = await api.roles(pid);
          for (const r of roles as any[]) if (r.role === 'owner' && r.isCurrent !== false && r.customer) names.add(r.customer);
        } catch { ownersIncomplete = true; }
      }
      if (!cancelled) { setOwnerPreview(Array.from(names)); setOwnerPreviewPartial(ownersIncomplete); }
    })();
    return () => { cancelled = true; };
  }, [propertyId, extraProps, isEdit]);

  async function save() {
    if (!isEdit && !propertyId) { setError('Choose the property this assessment is for.'); return; }
    setSaving(true); setError(null);
    try {
      // only send editable custom fields (skip calculated/read-only ones)
      const customData: Record<string, any> = {};
      for (const f of customFields) if (!f.calculated && !f.readonly && custom[f.code] !== undefined) customData[f.code] = custom[f.code];
      const dto = { propertyId, ratepayerId: ratepayer?.customerId || null, ratingCategoryId: ratingCategoryId || null,
        rateableValue: rateableValue === '' ? null : Number(rateableValue), status, effectiveDate: effectiveDate || null, notes: notes || null, rebateId: rebateId || null, instalmentPlanId: instalmentPlanId || null, serviceCount: serviceCount === '' ? 1 : Number(serviceCount), ratingZoneId: ratingZoneId || null, customData };
      if (isEdit) { await api.updateAssessment(id!, dto); onSaved('Assessment updated.'); }
      else {
        const r = await api.createAssessment(dto);
        /* The extra-property links were written with `catch {}`, and the
           message below then counted them all as linked. An assessment that
           covers four properties and got one would have been reported as
           covering four. Anything the server refused is named instead. */
        const notLinked: string[] = [];
        for (const p of extraProps) {
          try { await api.linkAssessmentProperty(r.id, p.id); }
          catch { notLinked.push(p.address || p.id); }
        }
        const linked = extraProps.length - notLinked.length;
        const extra = linked ? ` (${linked + 1} properties)` : '';
        if (notLinked.length) {
          setError(`Assessment ${r.assessmentNumber} was created${extra}, but these could not be added to it: ${notLinked.join(', ')}. Add them from the assessment.`);
          return;
        }
        onSaved(`Assessment ${r.assessmentNumber} created${extra}.`);
      }
    } catch (e: any) { setError(e.message || String(e)); } finally { setSaving(false); }
  }

  return (
    <>
    {guard.node}
    <Drawer width={600} onClose={guard.close}
      title={isEdit ? `Edit assessment ${assessmentNumber ?? ''}` : 'New rate assessment'}
      footer={<><button className="lg-btn--ghost" onClick={guard.close}>Cancel</button>
        <button className="lg-btn" disabled={saving} onClick={save}>{saving ? 'Saving…' : (isEdit ? 'Save changes' : 'Create assessment')}</button></>}>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        {pickErr && <div className="lg-err" role="alert">{pickErr}</div>}
        {!isEdit && <div className="lg-hint lg-mb-3" >The assessment number is assigned automatically and stays with this property permanently — it is <b>not</b> tied to a financial year.</div>}
        {isEdit && <div className="lg-field"><label className="lg-label">Assessment number</label><div className="lg-input lg-assessment-form__panel">{assessmentNumber}</div></div>}

        <div className="lg-field lg-assessment-form__layer">
          <label className="lg-label">Property{!isEdit && <RequiredMark />}</label>
          {isEdit ? <div className="lg-input lg-assessment-form__panel">{propLabel || '—'}</div> : <>
            <input className="lg-input" value={propLabel} {...propKeys.inputProps} onChange={(e) => searchProp(e.target.value)}
              onFocus={() => propOpts.length && setShowProp(true)} onBlur={() => setTimeout(() => setShowProp(false), 150)}
              placeholder="Search a property address…" />
            {propertyId && <div className="lg-hint lg-assessment-form__block">✓ property selected</div>}
            {showProp && propOpts.length > 0 && (
              <FloatList {...propKeys.listProps} aria-label="Matching properties"
                className="lg-assessment-form__floatlist-i1" maxHeight={220}>
                {propOpts.map((o, i) => <div key={o.id} {...propKeys.optionProps(i)}
                  className={i === propKeys.active ? 'lg-menu-item lg-assessment-form__option-active' : 'lg-menu-item'}
                  onMouseDown={() => pickProp(o)}>{o.address}</div>)}
              </FloatList>
            )}
          </>}
        </div>

        {/* Additional properties on this assessment (a holding can carry several) */}
        {!isEdit && (
          <div className="lg-field lg-assessment-form__layer">
            <label className="lg-label">Also on this assessment (optional)</label>
            {extraProps.length > 0 && (
              <div className="lg-flex lg-wrap lg-gap-2 lg-mb-2">
                {extraProps.map((p) => (
                  <span key={p.id} className="lg-inline-flex lg-items-center lg-gap-2 lg-fs-md lg-assessment-form__text">
                    {p.address}
                    <button type="button" aria-label={`Take ${p.address} off this assessment`} className="lg-pointer lg-fs-sm lg-assessment-form__btn" onClick={() => setExtraProps((xs) => xs.filter((x) => x.id !== p.id))}><span aria-hidden="true">✕</span></button>
                  </span>
                ))}
              </div>
            )}
            <input className="lg-input" value={extraQuery} {...extraKeys.inputProps} onChange={(e) => searchExtra(e.target.value)}
              onFocus={() => extraOpts.length && setShowExtra(true)} onBlur={() => setTimeout(() => setShowExtra(false), 150)}
              placeholder="Add another property to this assessment…" />
            <div className="lg-hint">A single assessment (a “holding”) can rate several properties together.</div>
            {showExtra && extraOpts.length > 0 && (
              <FloatList {...extraKeys.listProps} aria-label="Matching properties"
                className="lg-assessment-form__floatlist-i1" maxHeight={220}>
                {extraChoices.map((o, i) => <div key={o.id} {...extraKeys.optionProps(i)}
                  className={i === extraKeys.active ? 'lg-menu-item lg-assessment-form__option-active' : 'lg-menu-item'}
                  onMouseDown={() => addExtra(o)}>{o.address}</div>)}
              </FloatList>
            )}
          </div>
        )}

        {/* Owners across every selected property — shown for reference (the notice
            still goes to the single Ratepayer below). Owners are maintained on each
            property's Owners tab. */}
        {!isEdit && ownerPreviewPartial && <div className="lg-err" role="alert">The owners of at least one selected property could not be read, so the list below is not all of them.</div>}
        {!isEdit && ownerPreview.length > 0 && (
          <div className="lg-field lg-assessment-form__card">
            <label className="lg-label lg-mb-1" >Owners on the selected propert{extraProps.length ? 'ies' : 'y'}</label>
            <div className="lg-fs-md">{ownerPreview.join(', ')}</div>
            <div className="lg-hint">All owners are shown on the assessment automatically. Add or change owners on each property’s Owners tab.</div>
          </div>
        )}

        <div className="lg-field">
          <label className="lg-label">Ratepayer</label>
          <CustomerTypeahead value={ratepayer} onChange={setRatepayer} placeholder="Link the ratepayer (customer)…" />
        </div>

        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" >
            <label className="lg-label">Rating category</label>
            <select className="lg-input" value={ratingCategoryId} onChange={(e) => setCategory(e.target.value)}>
              <option value="">— select —</option>
              {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="lg-field lg-flex-1" >
            <label className="lg-label">Subcategory (zone / locality)</label>
            <select className="lg-input" value={ratingZoneId} onChange={(e) => setRatingZoneId(e.target.value)}>
              <option value="">— none —</option>
              {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </select>
          </div>
          <div className="lg-field lg-flex-1" >
            <label className="lg-label">Status</label>
            <select className="lg-input" value={status} onChange={(e) => setStatus(e.target.value)}>
              {['active', 'inactive', 'proposed', 'cancelled'].map((s) => <option key={s} value={s} className="lg-capitalize">{s[0].toUpperCase() + s.slice(1)}</option>)}
            </select>
          </div>
        </div>

        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" >
            <label className="lg-label">Rateable value ($)</label>
            <div className="lg-flex lg-gap-2">
              <input className="lg-input lg-flex-1" value={rateableValue} onChange={(e) => setRateable(e.target.value)} placeholder="e.g. 450000" />
              {isEdit && <button type="button" className="lg-btn--ghost" title="Fill from the sum of current land valuations across every property linked to this assessment"
                onClick={async () => { try { const s = await api.assessmentValuationSum(id!); if (s.total > 0) setRateable(String(s.total)); else setError('No current land valuations on the linked properties yet.'); } catch (e: any) { setError(e.message || String(e)); } }}>Σ from properties</button>}
            </div>
            <div className="lg-hint">Land value the ad valorem rate is applied to.{isEdit ? ' Use Σ to total the linked properties’ valuations.' : ''}</div>
          </div>
          <div className="lg-field lg-flex-1" >
            <label className="lg-label">Effective date</label>
            <DateInput type="date" className="lg-input" value={effectiveDate} onChange={(e) => setEffective(e.target.value)} />
          </div>
        </div>

        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" >
            <label className="lg-label">Number of services</label>
            <input className="lg-input" value={serviceCount} onChange={(e) => setServiceCount(e.target.value)} placeholder="1" />
            <div className="lg-hint">For per-service charges (e.g. waste): the charge is multiplied by this count.</div>
          </div>
          <div className="lg-flex-1" />
        </div>

        <div className="lg-field">
          <label className="lg-label">Rebate / concession</label>
          <select className="lg-input" value={rebateId} onChange={(e) => setRebateId(e.target.value)}>
            <option value="">— none —</option>
            {rebates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <div className="lg-hint">Grants a pensioner or special rebate to this assessment. It applies to rebate-eligible charges the next time the year is raised (or immediately for the current year).</div>
        </div>

        <div className="lg-field">
          <label className="lg-label">Instalment plan</label>
          <select className="lg-input" value={instalmentPlanId} onChange={(e) => setInstalmentPlanId(e.target.value)}>
            <option value="">— use council default —</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.isDefault ? ' (default)' : ''}</option>)}
          </select>
          <div className="lg-hint">Sets the instalment due dates and amounts for this assessment. Leave as default for the standard plan.</div>
        </div>

        <div className="lg-field">
          <label className="lg-label">Notes</label>
          <textarea className="lg-input lg-assessment-form__textarea" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>

        {customFields.length > 0 && (
          <div className="lg-mt-2 lg-pt-3 lg-assessment-form__box">
            <div className="lg-group-head lg-mt-0" >Additional Information</div>
            {customFields.map((f) => (
              <div key={f.code} className="lg-field">
                <label className="lg-label">{f.formLabel}{f.mandatory && <RequiredMark />}</label>
                {f.calculated ? (
                  <div className="lg-input lg-text-brand lg-assessment-form__panel-2">{custom[f.code] != null && custom[f.code] !== '' ? String(custom[f.code]) : <span className="lg-text-muted">calculated on save</span>}</div>
                ) : f.lookupSetCode ? (
                  <select className="lg-input" value={custom[f.code] ?? ''} onChange={(e) => setCustom({ ...custom, [f.code]: e.target.value })}>
                    <option value="">{f.emptyText || '— select —'}</option>
                    {(lookups[f.lookupSetCode] || []).map((o: any) => <option key={o.code} value={o.code}>{o.label}</option>)}
                  </select>
                ) : f.dataType === 'date' ? (
                  <DateInput type="date" className="lg-input" value={custom[f.code] ?? ''} onChange={(e) => setCustom({ ...custom, [f.code]: e.target.value })} />
                ) : (
                  <input className="lg-input" value={custom[f.code] ?? ''} onChange={(e) => setCustom({ ...custom, [f.code]: e.target.value })} placeholder={f.emptyText || ''} />
                )}
                {f.hint && <div className="lg-hint">{f.hint}</div>}
              </div>
            ))}
          </div>
        )}

        <div className="lg-hint lg-text-brand lg-mt-3" >After creating, open the assessment and use “Raise charges” to apply a year’s rates.</div>
      </div>
    </Drawer>
    </>
  );
}

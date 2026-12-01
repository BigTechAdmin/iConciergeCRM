import { AbnField, AbnFromName } from './AbrLookup';
import { cloneElement, isValidElement, useEffect, useId, useRef, useState } from 'react';
import { api, FieldDef } from './api';
import { cssVars, cssPx } from './ui';
import { Collapsible } from './Collapsible';
import { PostalAddressLookup } from './PostalAddressLookup';
import { Drawer } from './Drawer';
import { CustomerPropertyLinks, PendingPropertyLinks, PendingLink } from './CustomerPropertyLinks';
import { FourStateBarcode } from './FourStateBarcode';
import { FieldCanvas } from './FieldCanvas';
import { WizardStepper, WizStep, findMissingRequired, markMissing, labelText } from './Wizard';
import { RequiredMark, useDiscardGuard } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

type Match = { id: string; customerNumber: string; name: string; email: string; mobile: string };

/** Create / edit a customer. Person or Business, with live duplicate detection
 *  (council-controlled), consent capture, postal address and custom fields. */
export function CustomerForm({ customerId, onClose, onBack, onSaved, onOpenExisting, onCreated, initialName, initialPhone, initialFull, page, canDesign }: {
  customerId: string | null; onClose: () => void; onBack?: () => void; onSaved: (msg: string) => void; onOpenExisting?: (id: string) => void;
  onCreated?: (id: string, name: string, message?: string) => void; initialName?: string; initialPhone?: string; initialFull?: boolean; page?: boolean; canDesign?: boolean;
}) {
  const [kind, setKind] = useState<'person' | 'organisation'>('person');
  const [v, setV] = useState<Record<string, any>>({});
  /* CANCEL IS HONEST ON THIS FORM NOW. It draws the council's whole customer
     metadata set across three steps, and Close used to discard all of it without
     a word. `typed` is a value the officer put in, not a default the form seeded
     itself with, so `initialName` and the kind flag do not count as typing. */
  const typed = () => Object.entries(v).some(([k, x]) =>
    k !== 'consentGiven' && x !== null && x !== undefined && x !== '' && x !== false);
  const guard = useDiscardGuard(onClose, typed, 'this customer');
  const [customFields, setCustomFields] = useState<FieldDef[]>([]);
  const [designing, setDesigning] = useState(false);
  const [lookups, setLookups] = useState<Record<string, Array<{ code: string; label: string }>>>({});
  const [dupSetting, setDupSetting] = useState('warn');
  /* Why the duplicate warning is not being shown, when it is not being shown. */
  const [dupErr, setDupErr] = useState<string | null>(null);
  const [dups, setDups] = useState<Match[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [postalFromProperty, setPostalFromProperty] = useState(false);
  const [pendingLinks, setPendingLinks] = useState<PendingLink[]>([]);
  const [apResult, setApResult] = useState<any>(null);
  const [apBusy, setApBusy] = useState(false);
  const dupTimer = useRef<ReturnType<typeof setTimeout>>();
  const isEdit = !!customerId;
  // New customers open in the friendly step-by-step wizard; editing opens the
  // single form. Either can switch with the toggle. `step` = wizard position.
  const [single, setSingle] = useState(isEdit);
  const [step, setStep] = useState(0);
  const stepRef = useRef<HTMLDivElement>(null);
  const set = (k: string, val: any) => setV((p) => ({ ...p, [k]: val }));

  // Create screen: when the linked properties change, seed the postal address
  // from the first one (only while the postal address is still empty or is
  // itself a default — never clobber something the user typed).
  const onPendingChange = (next: PendingLink[]) => {
    setPendingLinks(next);
    setV((p) => {
      const postalEmpty = !p.postal_line1 && !p.postal_suburb && !p.postal_postcode;
      if (next.length && (postalEmpty || postalFromProperty)) { setPostalFromProperty(true); return { ...p, postal_line1: next[0].address }; }
      if (!next.length && postalFromProperty) { setPostalFromProperty(false); return { ...p, postal_line1: '' }; }
      return p;
    });
  };
  /* DELIBERATE: a lookup set that will not load leaves its picker holding only
     the dash. The customer's own stored code stays in `v` and a save still
     sends it, so nothing is lost, and the failure is named in `lookupErr`
     below rather than left to be guessed at. */
  const [lookupErr, setLookupErr] = useState<string | null>(null);
  const need = async (setCode: string) => { if (!lookups[setCode]) { try { const l = await api.lookup(setCode); setLookups((p) => ({ ...p, [setCode]: l })); } catch { setLookupErr('Some of the picklists on this form could not be loaded, so their options are missing. Anything already on the customer is kept.'); } } };

  // Load the entity's custom fields, honouring the visibility, section and order
  // set in the in-context designer. Called on open and again after any design change.
  const loadFields = async () => {
    const { fields } = await api.fields('customer');
    const customs = fields
      .filter((f) => f.isCustom && f.visible)
      .sort((a, b) => (a.displayOrder - b.displayOrder) || a.formLabel.localeCompare(b.formLabel));
    setCustomFields(customs);
    for (const f of customs) if (f.lookupSetCode) await need(f.lookupSetCode);
  };

  useEffect(() => {
    (async () => {
      await Promise.all([need('TITLE'), need('CUSTOMER_TYPE'), need('COMPANY_CATEGORY')]);
      await loadFields();
      /* THE FALLBACK THAT CHANGES A DECISION. `.catch(() => ({ duplicateCheck:
         'warn' }))` presented a failed read of this council's duplicate policy
         as "warn", so a council that BLOCKS duplicates would have let one be
         created. A failed read holds the stricter answer and says so. */
      try { const s = await api.customerSettings(); setDupSetting(s.duplicateCheck); setDupErr(null); }
      catch (e: any) { setDupSetting('block'); setDupErr(`This council's duplicate-customer policy could not be read, so the strictest one is applied until it loads. ${e?.message || String(e)}`.trim()); }
      if (customerId) {
        const c = await api.customer(customerId);
        setKind(c.kind === 'organisation' ? 'organisation' : 'person');
        // Default the postal address from the current linked property (editable) —
        // only when no postal address has been entered yet.
        const current = (c.properties || []).find((p: any) => p.isCurrent) || (c.properties || [])[0];
        const noPostal = !c.postalLine1 && !c.postalSuburb && !c.postalPostcode;
        const defaultedPostal = noPostal && current?.address;
        if (defaultedPostal) setPostalFromProperty(true);
        setV({
          title: c.titleCode ?? '', first_name: c.firstName ?? '', middle_names: c.middleNames ?? '', last_name: c.lastName ?? '',
          business_name: c.businessName ?? '', phone: c.phone ?? '', mobile: c.mobile ?? '', email: c.email ?? '',
          customer_type: c.customerTypeCode ?? '', company_category: c.companyCategoryCode ?? '', debtor_number: c.debtorNumber ?? '',
          subsidy_percentage: c.subsidyPercentage ?? '', is_pensioner: !!c.isPensioner, consentGiven: !!c.consentGiven,
          postal_line1: c.postalLine1 ?? (defaultedPostal ? current.address : ''), postal_line2: c.postalLine2 ?? '', postal_suburb: c.postalSuburb ?? '',
          postal_state: c.postalState ?? '', postal_postcode: c.postalPostcode ?? '', ...(c.customData || {}),
        });
      } else if (initialPhone && initialPhone.trim()) {
        // From the contact centre (CRM-01): the caller's number, so the agent
        // does not re-key it. A mobile goes in Mobile, anything else in Phone.
        const n = initialPhone.trim();
        const isMobile = /^(\+?61\s*4|04)/.test(n.replace(/[\s()-]/g, ''));
        setV((p) => ({ ...p, [isMobile ? 'mobile' : 'phone']: n }));
      } else if (initialName && initialName.trim()) {
        // Carry over what was typed in the type-ahead so nothing is re-keyed.
        const parts = initialName.trim().split(/\s+/);
        if (parts.length > 1) setV((p) => ({ ...p, first_name: parts[0], last_name: parts.slice(1).join(' ') }));
        else setV((p) => ({ ...p, last_name: parts[0] }));
      }
    })().catch((e) => setError(String(e.message || e)));
    // eslint-disable-next-line
  }, [customerId]);

  // live duplicate check on email / mobile
  useEffect(() => {
    clearTimeout(dupTimer.current);
    if (!v.email && !v.mobile) { setDups([]); return; }
    dupTimer.current = setTimeout(async () => {
      try {
        const r = await api.checkCustomerDuplicate({ email: v.email, mobile: v.mobile, excludeId: customerId || undefined });
        setDupSetting(r.setting.duplicateCheck); setDups(r.matches);
      } catch (e: any) { setDups([]); setDupErr(`The duplicate check could not run, so this form is not telling you whether this email or mobile is already on a customer. ${e?.message || String(e)}`.trim()); }
    }, 400);
    return () => clearTimeout(dupTimer.current);
  }, [v.email, v.mobile, customerId]);

  const blockedByDup = dupSetting === 'block' && dups.length > 0;

  // Validate the postal address as currently typed against Australia Post (live —
  // it doesn't persist here; the stored result lives on the 360° view).
  async function validatePostal() {
    const address = [v.postal_line1, v.postal_line2, v.postal_suburb, v.postal_state, v.postal_postcode].filter(Boolean).join(', ');
    if (!address) { setApResult({ status: 'invalid', error: 'Enter a postal address first.' }); return; }
    setApBusy(true); setApResult(null);
    try { setApResult(await api.auspostValidate(address)); }
    catch (e: any) { setApResult({ status: 'invalid', error: e.message || String(e) }); }
    finally { setApBusy(false); }
  }

  async function save() {
    setSaving(true); setError(null);
    try {
      const payload = { ...v, kind };
      if (isEdit) {
        await api.updateCustomer(customerId!, payload);
        onSaved('Customer updated.');
      } else {
        const created: any = await api.createCustomer(payload);
        // Link the properties chosen on the create screen now the customer exists.
        let linked = 0, failed = 0;
        for (const l of pendingLinks) {
          try { await api.addCustomerProperty(created.id, { propertyId: l.propertyId, residentialStatusCode: l.residentialStatusCode }); linked++; }
          catch { failed++; }
        }
        const suffix = linked ? ` ${linked} propert${linked === 1 ? 'y' : 'ies'} linked.` : '';
        const warn = failed ? ` (${failed} couldn’t be linked — add them from Edit Customer.)` : '';
        if (onCreated) {
          const nm = kind === 'organisation' ? (v.business_name || '') : [v.first_name, v.last_name].filter(Boolean).join(' ');
          onCreated(created.id, nm || 'New customer', `Customer created.${suffix}${warn}`);
        } else {
          onSaved(`Customer created.${suffix}${warn}`);
        }
      }
    } catch (e: any) {
      const m = e.message || String(e);
      setError(m);
    } finally { setSaving(false); }
  }

  const renderCustom = (f: FieldDef) => (
    <Fld key={f.code} label={f.formLabel}>
      {f.lookupSetCode ? (
        <select className="lg-input" value={v[f.code] ?? ''} onChange={(e) => set(f.code, e.target.value)}>
          <option value="">{f.emptyText || '— select —'}</option>
          {(lookups[f.lookupSetCode] || []).slice().sort((a, b) => a.label.localeCompare(b.label)).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
        </select>
      ) : f.dataType === 'date' ? (
        <DateInput type="date" className="lg-input" value={v[f.code] ?? ''} onChange={(e) => set(f.code, e.target.value)} />
      ) : f.dataType === 'boolean' ? (
        <label className="lg-flex lg-customer-form__chk"><input type="checkbox" checked={!!v[f.code]} onChange={(e) => set(f.code, e.target.checked)} /> Yes</label>
      ) : (
        <input className="lg-input" value={v[f.code] ?? ''} onChange={(e) => set(f.code, e.target.value)} />
      )}
    </Fld>
  );

  const opt = (setCode: string) => (lookups[setCode] || []).slice().sort((a, b) => a.label.localeCompare(b.label));

  // ---- field groups (shared by the wizard steps and the single form) --------
  const gWho = (
    <>
      <div className="lg-seg">
        <button type="button" className={`lg-seg-btn${kind === 'person' ? ' lg-seg-btn--on' : ''}`} aria-pressed={kind === 'person'} onClick={() => setKind('person')}>Person</button>
        <button type="button" className={`lg-seg-btn${kind === 'organisation' ? ' lg-seg-btn--on' : ''}`} aria-pressed={kind === 'organisation'} onClick={() => setKind('organisation')}>Business</button>
      </div>
      {kind === 'person' ? (
        <>
          <Row2>
            <Fld label="Title"><select className="lg-input" value={v.title ?? ''} onChange={(e) => set('title', e.target.value)}><option value="">Not set</option>{opt('TITLE').map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
            <Fld label="First Name" req><input autoFocus className="lg-input" value={v.first_name ?? ''} onChange={(e) => set('first_name', e.target.value)} /></Fld>
          </Row2>
          <Row2>
            <Fld label="Middle Names"><input className="lg-input" value={v.middle_names ?? ''} onChange={(e) => set('middle_names', e.target.value)} /></Fld>
            <Fld label="Last Name" req><input className="lg-input" value={v.last_name ?? ''} onChange={(e) => set('last_name', e.target.value)} /></Fld>
          </Row2>
        </>
      ) : (
        <>
          {/* THE ABN FIRST (9 November testing notes). It is checked as it is
              typed, and once the register has it, the trading name and the
              entity name below fill themselves in where they are still blank.
              A name typed with no ABN offers the register's matches instead. */}
          <Row2>
            <AbnField value={String(v.abn ?? '')} onChange={(x) => set('abn', x)}
              onFound={(r) => { if (r.entityName && !String(v.entity_name || '').trim()) set('entity_name', r.entityName); if ((r.businessName || r.entityName) && !String(v.business_name || '').trim()) set('business_name', r.businessName || r.entityName); }} />
            <Fld label="Company Category"><select className="lg-input" value={v.company_category ?? ''} onChange={(e) => set('company_category', e.target.value)}><option value="">Not set</option>{opt('COMPANY_CATEGORY').map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
          </Row2>
          <Row2>
            <Fld label="Business / Trading Name" req><input autoFocus className="lg-input" value={v.business_name ?? ''} onChange={(e) => set('business_name', e.target.value)} placeholder="e.g. Beardy Holdings Pty Ltd" /></Fld>
            <Fld label="Company or entity name"><input className="lg-input" value={v.entity_name ?? ''} onChange={(e) => set('entity_name', e.target.value)} placeholder="The legal name on the ABN, if different" /></Fld>
          </Row2>
          <AbnFromName name={String(v.entity_name || v.business_name || '')} abn={String(v.abn || '')} onPick={(r) => { set('abn', r.abn); if (!String(v.entity_name || '').trim()) set('entity_name', r.name); }} />
        </>
      )}
      <Row2>
        <Fld label="Phone"><input className="lg-input" value={v.phone ?? ''} onChange={(e) => set('phone', e.target.value)} /></Fld>
        <Fld label="Mobile"><input className="lg-input" value={v.mobile ?? ''} onChange={(e) => set('mobile', e.target.value)} /></Fld>
      </Row2>
      <Row2>
        <Fld label="Email Address" req><input className="lg-input" value={v.email ?? ''} onChange={(e) => set('email', e.target.value)} placeholder="name@example.com" /></Fld>
        <Fld label="Customer Type"><select className="lg-input" value={v.customer_type ?? ''} onChange={(e) => set('customer_type', e.target.value)}><option value="">Not set</option>{opt('CUSTOMER_TYPE').map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>
      </Row2>
      {dups.length > 0 && (
        <div className={`lg-mb-4 lg-customer-form__box lg-customer-form__div-i1 ${(blockedByDup) ? 'lg-customer-form__div-i1--v1a' : 'lg-customer-form__div-i1--v1b'}`} style={cssVars({ '--lg-customer-form-i1-border': cssPx(`1px solid ${blockedByDup ? 'var(--lg-danger)' : 'var(--lg-amber-750-6)'}`) })}>
          <div className={`lg-fw-700 lg-fs-md ${(blockedByDup) ? 'lg-customer-form__div-i2--v1a' : 'lg-customer-form__div-i2--v1b'}`}>
            {blockedByDup ? 'A customer with this email or mobile already exists' : 'Possible duplicate customer'}
          </div>
          {dups.map((m) => (
            <div key={m.id} className="lg-flex lg-justify-between lg-items-center lg-fs-md lg-mt-2">
              <span>{m.customerNumber} · <b>{m.name}</b> · {m.mobile || m.email}</span>
              {onOpenExisting && <button className="lg-btn--sm" onClick={() => onOpenExisting(m.id)}>Open</button>}
            </div>
          ))}
          {blockedByDup && <div className="lg-hint lg-mt-2" >This council blocks duplicates. Open or merge the existing record to continue.</div>}
        </div>
      )}
    </>
  );

  const gProps = (
    <>
      <Collapsible title="Linked properties" subtitle="link this customer to their properties" defaultOpen>
        {isEdit ? <CustomerPropertyLinks customerId={customerId!} /> : <PendingPropertyLinks links={pendingLinks} onChange={onPendingChange} />}
      </Collapsible>
      <Collapsible title="Postal address" subtitle="defaults to the linked property" defaultOpen>
        {postalFromProperty && <div className="lg-hint lg-mb-2 lg-customer-form__color-green-750">Defaulted from the linked property — edit below if the postal address differs.</div>}
        <PostalAddressLookup onPick={(p) => {
          setV((prev) => ({
            ...prev,
            postal_line1: p.line1 ?? prev.postal_line1,
            postal_suburb: p.suburb ?? prev.postal_suburb,
            postal_state: p.state ?? prev.postal_state,
            postal_postcode: p.postcode ?? prev.postal_postcode,
          }));
          setPostalFromProperty(false);
        }} />
        <Fld label="Address line 1"><input className="lg-input" value={v.postal_line1 ?? ''} onChange={(e) => { set('postal_line1', e.target.value); setPostalFromProperty(false); }} /></Fld>
        <Fld label="Address line 2"><input className="lg-input" value={v.postal_line2 ?? ''} onChange={(e) => set('postal_line2', e.target.value)} /></Fld>
        <Row2>
          <Fld label="Suburb"><input className="lg-input" value={v.postal_suburb ?? ''} onChange={(e) => set('postal_suburb', e.target.value)} /></Fld>
          <Fld label="State"><input className="lg-input" value={v.postal_state ?? ''} onChange={(e) => set('postal_state', e.target.value)} /></Fld>
        </Row2>
        <Fld label="Postcode"><input className="lg-input lg-customer-form__max-width-160px" value={v.postal_postcode ?? ''} onChange={(e) => set('postal_postcode', e.target.value)} /></Fld>
        <div className="lg-mt-2 lg-pt-3 lg-customer-form__border-top-1px-solid-page">
          <button type="button" className="lg-btn--ghost" disabled={apBusy} onClick={validatePostal}>{apBusy ? 'Checking…' : 'Validate with Australia Post'}</button>
          {apResult && (
            <div className="lg-mt-3">
              {apResult.status === 'valid' ? (
                <div>
                  <div className="lg-fs-md lg-fw-600 lg-customer-form__color-green-750">✓ Matched — DPID {apResult.dpid}{apResult.fcc ? ` · FCC ${apResult.fcc}` : ''}</div>
                  {apResult.canonical && <div className="lg-hint">{apResult.canonical}</div>}
                  {apResult.barcode && <div className="lg-mt-2 lg-customer-form__card"><FourStateBarcode bars={apResult.barcode} /></div>}
                  <div className="lg-hint lg-mt-2" >Saved to the customer’s 360° view when you validate there; barcodes require Australia Post AMAS certification before lodging discounted mail.</div>
                </div>
              ) : apResult.status === 'unconfigured' ? (
                <div className="lg-hint lg-customer-form__color-amber-750">{apResult.note || 'Australia Post isn’t connected yet — set it up under Administration → Integrations → Maps, GIS, SMS & Microsoft 365 → Australia Post.'}</div>
              ) : (
                <div className="lg-hint lg-text-danger" >✗ {apResult.error || 'Address could not be matched.'}</div>
              )}
            </div>
          )}
        </div>
      </Collapsible>
    </>
  );

  const gAccount = (
    <>
      <Collapsible title="Account" defaultOpen>
        <Row2>
          {kind === 'person' && <Fld label="Company Category"><select className="lg-input" value={v.company_category ?? ''} onChange={(e) => set('company_category', e.target.value)}><option value="">Not set</option>{opt('COMPANY_CATEGORY').map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></Fld>}
          <Fld label="Debtor Number"><input className="lg-input" value={v.debtor_number ?? ''} onChange={(e) => set('debtor_number', e.target.value)} /></Fld>
        </Row2>
        <Row2>
          <Fld label="Subsidy Percentage"><input className="lg-input" value={v.subsidy_percentage ?? ''} onChange={(e) => set('subsidy_percentage', e.target.value)} placeholder="e.g. 50" /></Fld>
          <Fld label=""><label className="lg-mt-6 lg-flex lg-customer-form__chk"><input type="checkbox" checked={!!v.is_pensioner} onChange={(e) => set('is_pensioner', e.target.checked)} /> I am a Pensioner</label></Fld>
        </Row2>
      </Collapsible>
      {groupBySection(kind === 'organisation' ? customFields.filter((f: any) => !['abn', 'entity_name'].includes(String(f.code))) : customFields).map(([section, fs]) => (
        <Collapsible key={section} title={section} subtitle={`${fs.length} field${fs.length === 1 ? '' : 's'}`} defaultOpen>
          {fs.map(renderCustom)}
        </Collapsible>
      ))}
      {canDesign && (
        <div className="lg-mt-4 lg-pt-3 lg-flex lg-items-center lg-gap-3 lg-customer-form__border-top-1px-dashed-line">
          <button type="button" className="lg-btn--ghost" onClick={() => setDesigning(true)}>Design this screen</button>
          <span className="lg-hint">Add, rename, reorder, show/hide or group the fields on this screen — saved for everyone.</span>
        </div>
      )}
    </>
  );

  const displayName = kind === 'organisation' ? (v.business_name || '') : [v.title, v.first_name, v.last_name].filter(Boolean).join(' ');
  const postalOneLine = [v.postal_line1, v.postal_suburb, v.postal_state, v.postal_postcode].filter(Boolean).join(', ');
  const linkedCount = isEdit ? null : pendingLinks.length;
  const revRow = (k: string, val: any) => (
    <div className="lg-flex lg-justify-between lg-gap-4 lg-fs-base lg-customer-form__box-2">
      <span className="lg-text-muted">{k}</span>
      <span className={`lg-text-right ${(val) ? 'lg-customer-form__span-i3--v1a' : 'lg-customer-form__span-i3--v1b'}`}>{val || '—'}</span>
    </div>
  );
  const reviewSummary = (
    <div className="lg-mb-4 lg-customer-form__card-2">
      {revRow('Type', kind === 'person' ? 'Person' : 'Business')}
      {revRow('Name', displayName)}
      {revRow('Email', v.email)}
      {revRow('Mobile', v.mobile)}
      {revRow('Customer type', (opt('CUSTOMER_TYPE').find((o) => o.code === v.customer_type) || {}).label)}
      {linkedCount != null && revRow('Linked properties', linkedCount ? `${linkedCount} propert${linkedCount === 1 ? 'y' : 'ies'}` : '')}
      {revRow('Postal address', postalOneLine)}
      {revRow('Pensioner', v.is_pensioner ? 'Yes' : '')}
    </div>
  );
  const consentBlock = (
    <>
      <div className="lg-fs-md lg-customer-form__box-3">
        I agree to receiving electronic correspondence from the council in the form of email or SMS. I confirm the information
        provided is true and accurate and that I own or rent the property/properties linked to this account.
      </div>
      <label className="lg-flex lg-customer-form__chk"><input type="checkbox" checked={!!v.consentGiven} onChange={(e) => set('consentGiven', e.target.checked)} /> I agree <RequiredMark /></label>
    </>
  );

  const steps: WizStep[] = [
    { n: 'Who', s: 'Person or organisation' },
    { n: 'Properties', s: 'Link & postal address' },
    { n: 'Account', s: 'Preferences & extras' },
    { n: 'Review', s: 'Confirm & consent' },
  ];
  function validateStep(i: number): string | null {
    if (i === 0) {
      if (kind === 'person' && (!(v.first_name || '').trim() || !(v.last_name || '').trim())) return 'Enter the customer’s first and last name.';
      if (kind === 'organisation' && !(v.business_name || '').trim()) return 'Enter the business / trading name.';
      if (!(v.email || '').trim()) return 'Enter an email address.';
      if (blockedByDup) return 'A customer with this email or mobile already exists — open or merge the existing record to continue.';
    }
    return null;
  }
  /* Next stops at an empty required field on this step, outlines it in red and
     says which, before the step's own rules run (General Requirements). */
  const goNext = () => {
    const root = stepRef.current;
    const gaps = root ? findMissingRequired(root) : [];
    if (gaps.length) { markMissing(gaps); const names = [...new Set(gaps.map((g) => labelText(g, root!)))]; setError(names.length === 1 ? `${names[0]} is required before you can go on.` : `Please complete these before you go on: ${names.join(', ')}.`); gaps[0].focus(); return; }
    const e = validateStep(step); if (e) { setError(e); return; } setError(null); setStep((s) => Math.min(steps.length - 1, s + 1));
  };
  const goBack = () => { setError(null); setStep((s) => Math.max(0, s - 1)); };
  // Click a step marker to jump to it. Backward is always allowed; jumping
  // forward validates each step in between (so nothing required is skipped).
  const goStep = (i: number) => {
    if (i === step) return;
    if (i < step) { setError(null); setStep(i); return; }
    for (let k = step; k < i; k++) { const e = validateStep(k); if (e) { setError(e); setStep(k); return; } }
    setError(null); setStep(i);
  };
  const last = step === steps.length - 1;

  const toggle = (
    <div className="lg-flex lg-justify-end lg-mb-3">
      <div className="lg-flex lg-customer-form__box-4">
        {[['Guided', false], ['Single form', true]].map(([lblTxt, s]) => (
          <button key={String(lblTxt)} type="button" onClick={() => { setSingle(s as boolean); setStep(0); setError(null); }}
            className={`lg-pointer lg-fs-md lg-fw-600 lg-customer-form__btn ${(single === s) ? 'lg-customer-form__button-i4--v1a' : 'lg-customer-form__button-i4--v1b'}`}>{lblTxt}</button>
        ))}
      </div>
    </div>
  );

  const body = single ? (
    <>
      {error && <div className="lg-err" role="alert">{error}</div>}
      {dupErr && <div className="lg-err" role="alert">{dupErr}</div>}
      {lookupErr && <div className="lg-err" role="alert">{lookupErr}</div>}
      {toggle}
      {gWho}{gProps}{gAccount}
      {!isEdit && consentBlock}
    </>
  ) : (
    <>
      {error && <div className="lg-err" role="alert">{error}</div>}
      {dupErr && <div className="lg-err" role="alert">{dupErr}</div>}
      {lookupErr && <div className="lg-err" role="alert">{lookupErr}</div>}
      {toggle}
      <WizardStepper steps={steps} step={step} onStep={goStep} maxStep={steps.length - 1} />
      <div ref={stepRef} className="lg-customer-form__min-height-220px">
        {step === 0 && gWho}
        {step === 1 && gProps}
        {step === 2 && gAccount}
        {step === 3 && <>{reviewSummary}{consentBlock}</>}
      </div>
    </>
  );

  const footer = single ? (
    <>
      <button className="lg-btn--ghost" onClick={guard.close}>Close</button>
      <button className="lg-btn" disabled={saving || blockedByDup || (!isEdit && !v.consentGiven)} onClick={save}>{saving ? 'Saving…' : (isEdit ? 'Save' : 'Create')}</button>
    </>
  ) : (
    <>
      <button className="lg-btn--ghost lg-customer-form__margin-right-auto" onClick={guard.close}>Close</button>
      {step > 0 && <button className="lg-btn--ghost" onClick={goBack}>‹ Back</button>}
      {error && <span aria-hidden="true" className="lg-fs-md lg-text-danger lg-customer-form__span">{error}</span>}
      <span className="lg-fs-md lg-text-muted lg-customer-form__align-self-center">Step {step + 1} of {steps.length}</span>
      {last
        ? <button className="lg-btn" disabled={saving || blockedByDup || (!isEdit && !v.consentGiven)} onClick={save}>{saving ? 'Saving…' : (isEdit ? 'Save changes' : 'Create customer')}</button>
        : <button className="lg-btn" onClick={goNext}>Next ›</button>}
    </>
  );

  return (
    <>
    {guard.node}
    {designing && <FieldCanvas entity="customer" entityLabel="customer" onClose={() => setDesigning(false)} onChanged={loadFields} />}
    <Drawer guided={false} title={isEdit ? 'Edit Customer' : 'Create Customer'} width={700} initialFull={initialFull} page={page} onClose={onClose} onBack={onBack} footer={footer}>
      {body}
    </Drawer>
    </>
  );
}

/** Group custom fields into their sections, preserving the designer's order.
 *  Sections appear in the order their first field appears (i.e. by display order). */
function groupBySection(fields: FieldDef[]): Array<[string, FieldDef[]]> {
  const order: string[] = [];
  const map = new Map<string, FieldDef[]>();
  for (const f of fields) {
    const s = f.fieldGroup || 'Additional information';
    if (!map.has(s)) { map.set(s, []); order.push(s); }
    map.get(s)!.push(f);
  }
  return order.map((s) => [s, map.get(s)!]);
}

/**
 * The shared field wrapper for this form.
 *
 * It used to render `<label>…</label>{children}` as SIBLINGS with nothing tying
 * them together, so every input it wrapped was announced by a screen reader as
 * unlabelled. Where the child is a single element it is now cloned with a
 * generated id and the label points at it — a real `for`/`id` pair, decided in
 * React rather than inferred later. Anything more complicated than one element
 * (a fragment, a row of two controls) is left as it is and picked up by the
 * runtime label pass in a11y.ts, which applies the same rule to the ~1,200
 * hand-written label/input pairs elsewhere in the app.
 */
const Fld = ({ label, req, children }: { label: string; req?: boolean; children: any }) => {
  const id = useId();
  const single = isValidElement(children) && !(children as any).props?.id;
  return (
    <div className="lg-flex-1 lg-mb-3">
      <label htmlFor={single ? id : undefined} className="lg-label">{label}{req && <RequiredMark />}</label>
      {single ? cloneElement(children as any, { id }) : children}
    </div>
  );
};
const Row2 = ({ children }: { children: any }) => <div className="lg-flex lg-gap-3">{children}</div>;

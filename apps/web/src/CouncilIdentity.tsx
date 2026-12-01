import { StatePackCard } from './CrmScreens2';
import { StateRulesCard } from './StateRules';
import { ThemeEditor } from './ThemeEditor';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, CouncilIdentity as Identity, CouncilCodeStatus, CouncilBrand, CouncilLogoFile } from './api';
import { fmtDate, useFlash, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DEFAULT_BRAND, brandChecks, correctBrand, deriveBrand, parseHex, type BrandTokens } from './brand';
import { repaintBrand, applyServerIdentity, defaultMenuCopyright } from './branding';
import { ScreenTabs, Lead } from './ScreenTabs';
import { WizardStepper } from './Wizard';

/* =============================================================================
 * CouncilIdentity — whose council is this, and what do its documents say?
 *
 * ---- Why this screen exists ------------------------------------------------
 * The go-live checklist's first and loudest item is "this council is still
 * called Demo Regional Council. That name is printed on every rate notice,
 * certificate, invoice, letter and receipt this system produces." It was true,
 * it was unmissable, and there was no way to fix it: the name and the code were
 * read-only through the API, and Administration → Council Details edits the
 * default LOCATION fields of a new property — a different thing with a similar
 * name. So the checklist's loudest failure showed no "Fix this" button, because
 * pointing it at a screen that cannot help is worse than pointing it nowhere.
 * This is the screen it now points at.
 *
 * ---- Why the BRAND is a tab on this screen and not a screen of its own ------
 * Because it is the same question — "whose council is this?" — asked about the
 * same row, gated on the same permission (`admin.config`) and written into the
 * same audit trail. A separate screen would have meant a second permission
 * decision, a second audit pattern and a second place a council has to be told
 * about; and the two halves genuinely share a field, because the council's NAME
 * is both the legal name printed on a rate notice and the words on the sign-in
 * panel.
 *
 * It is a TAB rather than another section because the two halves are decided by
 * different people. The identity block is finance and governance — the ABN, the
 * BPAY biller code, the postal address a cheque goes to — and it is filled in
 * once at go-live by somebody who has the certificate of registration in front
 * of them. The brand is a communications decision, made from a style guide, and
 * revisited whenever the council rebrands. Stacking them would have put a
 * colour picker below eleven payment fields, which is where a person who came
 * to change a colour gives up.
 *
 * ---- Why the contact block is on the same screen ---------------------------
 * Because it is printed in the same places. The rates notice interpolates the
 * council's ABN, postal address, telephone and website into its correspondence
 * block, and its BPAY biller code and payment URLs into the tear-off slip; the
 * apportionment certificate prints the ABN. Every one of those shipped with a
 * demonstration value from a seed file and had no editor anywhere in the
 * product — so a council going live would have issued rate notices carrying
 * somebody else's ABN and somebody else's GPO box. A name without them is only
 * half the identity a document needs.
 *
 * ---- Why the code is a panel and not a field -------------------------------
 * `code` is the tenant key. It selects this database in the registry, it is the
 * X-Council-Code every client sends, it is inside the signature on RSVP links
 * already in people's inboxes, and it is part of the encryption of every stored
 * secret — the mail password, the single sign-on client secret and every staff
 * second-factor seed. Changing it after data exists is not a rename; it is a
 * migration, and half of it would leave values nothing can decrypt. So the
 * server decides whether it can still be set, and this panel SHOWS THE ANSWER
 * with its reasons rather than offering a text box that would be refused.
 *
 * ---- Chrome ----------------------------------------------------------------
 * The form chrome the app uses everywhere: the screen title bar, ONE quiet band
 * under it carrying the explanation, one hairline closing that band, and
 * nothing drawn above it (see the header note at the top of ui.ts). Sections are
 * `S.groupHead`, fields are `S.field` / `S.label` / `S.input`, and the save
 * action sits at the foot of the form rather than floating.
 * ===========================================================================*/

/** Every field this screen writes, in the order it is shown, with the sentence
 *  that says WHERE IT APPEARS. A council filling this in is answering "what
 *  goes on our rate notice", and a label alone does not tell them that. */
type FieldSpec = { code: keyof Identity; label: string; hint?: string; placeholder?: string; wide?: boolean };

const IDENTITY_FIELDS: FieldSpec[] = [
  { code: 'name', label: 'Council name', wide: true,
    placeholder: 'e.g. Armidale Regional Council',
    hint: 'Printed on every rate notice, certificate, invoice, letter and receipt this system issues, and used as the sender on notification emails and text messages.' },
  { code: 'jurisdiction', label: 'Jurisdiction',
    placeholder: 'NSW',
    hint: 'The state or territory whose land-title system this council’s parcels sit in. It is the default on a new title.' },
  { code: 'timezone', label: 'Time zone',
    placeholder: 'Australia/Sydney',
    hint: 'Used for due dates, statutory working-day clocks and rosters. IANA form, e.g. Australia/Sydney.' },
];

const CONTACT_FIELDS: FieldSpec[] = [
  { code: 'abn', label: 'ABN',
    placeholder: '11 222 333 444',
    hint: 'Printed on the rates notice and on the apportionment certificate, both of which are tax invoices. Eleven digits.' },
  { code: 'phone', label: 'Telephone', placeholder: '02 6770 3600', hint: 'Shown in the correspondence block on the notice.' },
  { code: 'email', label: 'Email', placeholder: 'council@council.nsw.gov.au' },
  { code: 'website', label: 'Website', placeholder: 'council.nsw.gov.au' },
];

const PAYMENT_FIELDS: FieldSpec[] = [
  { code: 'bpayBillerCode', label: 'BPAY biller code', placeholder: '7500',
    hint: 'Printed in the BPAY box and encoded in the payment QR code on the tear-off slip. Leave blank and the BPAY option is not offered on the notice.' },
  { code: 'cardPhone', label: 'Card payment phone', placeholder: '1300 000 000', hint: 'The “pay by phone” number on the back page.' },
  { code: 'payUrl', label: 'Pay-online page', placeholder: 'council.nsw.gov.au/pay-rates', wide: true,
    hint: 'Where the notice tells a ratepayer to go to pay by card.' },
  { code: 'changeAddressUrl', label: 'Change-of-address page', placeholder: 'council.nsw.gov.au/change-address', wide: true },
  { code: 'customerServiceUrl', label: 'Customer-service page', placeholder: 'council.nsw.gov.au/customer-service', wide: true },
];

/* Build 60 (Changes v20): Council Details is part of this screen. Its State box asked
   for the jurisdiction a second time, so it is gone: a new property's State is the
   Jurisdiction above. The rest are the location a new property starts with. */
const LOCATION_FIELDS: Array<{ code: string; label: string; placeholder?: string }> = [
  { code: 'country', label: 'Country', placeholder: 'e.g. Australia' },
  { code: 'lga', label: 'Local Government Area (LGA)', placeholder: 'e.g. Blue Mountains' },
  { code: 'county', label: 'County', placeholder: 'e.g. Cook' },
  { code: 'parish', label: 'Parish' },
  { code: 'locality', label: 'Locality' },
  { code: 'riding', label: 'Riding' },
];
const STEPS = ['The council', 'Contact details', 'How ratepayers pay', 'Location defaults', 'Check and save'];

const BLANK: Identity = {
  name: '', jurisdiction: 'NSW', timezone: 'Australia/Sydney',
  abn: '', correspondence: [], phone: '', email: '', website: '',
  payUrl: '', cardPhone: '', bpayBillerCode: '', changeAddressUrl: '', customerServiceUrl: '',
};

export function CouncilIdentityScreen({ canEdit = true, canDefaults = false }: { canEdit?: boolean; canDefaults?: boolean }) {
  const [tab, setTab] = useState<'identity' | 'brand' | 'appearance'>('identity');
  /* Guided steps or List, as the other long forms offer (Changes v20). Remembered on this computer. */
  const [layout, setLayoutState] = useState<'guided' | 'list'>(() => { try { return localStorage.getItem('lg.councilIdentityLayout') === 'list' ? 'list' : 'guided'; } catch { return 'guided'; } });
  const setLayout = (v: 'guided' | 'list') => { setLayoutState(v); try { localStorage.setItem('lg.councilIdentityLayout', v); } catch { /* storage unavailable */ } };
  const [step, setStep] = useState(0);
  const [maxStep, setMaxStep] = useState(0);
  const [defs, setDefs] = useState<Record<string, string>>({});
  const [savedDefs, setSavedDefs] = useState<Record<string, string>>({});
  const [wards, setWards] = useState<Array<{ code: string; label: string }>>([]);
  const [stepErr, setStepErr] = useState<string | null>(null);
  const [vals, setVals] = useState<Identity>(BLANK);
  const [saved, setSaved] = useState<Identity>(BLANK);
  const [code, setCode] = useState<CouncilCodeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen's own banner ran for 8 seconds, which was the only 8 in the
     product and one of the nine different lengths of time the same kind of
     sentence was shown for. */
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');
  const [error, setError] = useState<string | null>(null);

  // The tenant-key panel's own state, kept apart from the form's: a refusal on
  // one must never look like a refusal on the other.
  const [newCode, setNewCode] = useState('');
  const [codeBusy, setCodeBusy] = useState(false);
  const [codeNote, setCodeNote] = useState<string[] | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const r = await api.councilIdentity();
      setVals({ ...BLANK, ...r.identity });
      setSaved({ ...BLANK, ...r.identity });
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setLoaded(true); }
    try { setCode(await api.councilCode()); } catch { /* the panel simply does not draw */ }
    try {
      const c = await api.config();
      const d: Record<string, string> = { ...(c.propertyDefaults || {}) }; delete d.state;
      setDefs(d); setSavedDefs(d);
    } catch (e: any) { setError(`The location defaults could not be loaded. ${e?.message || String(e)}`.trim()); }
    api.lookup('WARD').then(setWards).catch(() => setWards([]));
  }
  useEffect(() => { load(); }, []);

  const set = (k: keyof Identity, v: any) => setVals((p) => ({ ...p, [k]: v }));
  const idDirty = JSON.stringify(vals) !== JSON.stringify(saved);
  const defsDirty = JSON.stringify(defs) !== JSON.stringify(savedDefs);
  const dirty = (canEdit && idDirty) || (canDefaults && defsDirty);
  const setDef = (k: string, v: string) => setDefs((p) => ({ ...p, [k]: v }));

  async function save() {
    setBusy(true); setError(null); setFlash(null);
    const said: string[] = [];
    try {
      if (canEdit && idDirty) {
        const r = await api.setCouncilIdentity(vals);
        setVals({ ...BLANK, ...r.identity });
        setSaved({ ...BLANK, ...r.identity });
        if (r.changed?.length) said.push(`“${r.identity.name}” is what every rate notice, certificate and receipt issued from now on will carry.`);
      }
      if (canDefaults && defsDirty) {
        const r = await api.setPropertyDefaults(defs);
        const d: Record<string, string> = { ...(r.propertyDefaults || {}) }; delete d.state;
        setDefs(d); setSavedDefs(d);
        said.push('New properties will start with these location details.');
      }
      setFlash(said.length ? `Saved. ${said.join(' ')}` : 'Nothing had changed, so nothing was written.');
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  }

  /* Next checks the step's own required answer (the council's name) before moving on. */
  const goStep = (n: number) => { setStepErr(null); setStep(n); setMaxStep((m) => Math.max(m, n)); };
  const next = () => {
    if (step === 0 && !String(vals.name || '').trim()) { setStepErr('Council name is required before you can go on.'); document.getElementById('ci-name')?.focus(); return; }
    goStep(Math.min(STEPS.length - 1, step + 1));
  };
  const show = (i: number) => layout === 'list' || step === i;

  async function applyCode() {
    setCodeBusy(true); setCodeError(null); setCodeNote(null);
    try {
      const r = await api.setCouncilCode(newCode.trim().toUpperCase(), code?.code || '');
      setCodeNote([r.message, ...(r.nextSteps || [])]);
      setNewCode('');
      setCode(await api.councilCode());
    } catch (e: any) { setCodeError(e.message || String(e)); }
    finally { setCodeBusy(false); }
  }

  const field = (f: FieldSpec) => (
    <div key={f.code} className={`lg-field ${(f.wide) ? 'lg-council-identity__div-i1--v1a' : ''}`}>
      <label className="lg-label" htmlFor={`ci-${f.code}`}>{f.label}</label>
      <input id={`ci-${f.code}`} className="lg-input" disabled={!canEdit}
        value={String(vals[f.code] ?? '')} placeholder={f.placeholder}
        onChange={(e) => set(f.code, e.target.value)} />
      {f.hint && <div className="lg-hint">{f.hint}</div>}
    </div>
  );

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Council Identity')} />

      {/* ONE quiet band, closed by ONE hairline, and nothing above it. */}
      <div className="lg-fs-md lg-council-identity__div-i2">
        {tab === 'identity' ? (
          <>
            Who this council is, and what its documents say it is. The name here is printed on every rate notice,
            certificate, invoice, letter and receipt this system issues; the details beneath it are the correspondence
            block and payment references the rates notice prints beside it.
          </>
        ) : tab === 'appearance' ? (
          <>
            How both apps look beyond the council colour: text, card and status colours, text sizes and corners. Every change
            is checked, tested and approved by a second person before anybody sees it.
          </>
        ) : (
          <>
            What this council LOOKS like. One colour, and the logo and name that go with it — on the staff app, on the
            resident app, and on every rate notice, certificate, receipt and email this system prints. Saved here, it
            reaches all three; nothing has to be rebuilt and no file has to be edited.
          </>
        )}
      </div>

      {flashRegion}
      {!loaded && <div className="lg-p-4 lg-text-muted">Loading…</div>}

      {loaded && (
        <div className="lg-council-identity__div-i3">
          {/* The shared tab strip. This screen hand-rolled role="tab" on two
              buttons, which on its own is not a tab strip: with no tablist and
              no tabpanel a screen reader announces "tab" with no set, no
              position and no "2 of 2", and the panel below belongs to nothing.
              Each tab was also its own stop in the keyboard tab order, and the
              arrow keys did nothing. ScreenTabs is the one place all three are
              fixed — see its header. */}
          <ScreenTabs remember="council.identity" value={tab}
            onChange={(k) => setTab(k as 'identity' | 'brand' | 'appearance')} tabs={[
              { key: 'identity', label: 'Identity', render: () => (
                <>
                  {error && <div className="lg-err lg-mb-3" role="alert">{error}</div>}
        {/* The panel's own padding is gone: the tab panel supplies it now. */}
        <div className="lg-council-identity__div-i4">
          <div className="lg-flex lg-justify-end lg-mb-3">
            <div className="lg-flex lg-guided-form__toggle" role="group" aria-label="Layout">
              {([['guided', 'Guided steps'], ['list', 'List']] as const).map(([k, lbl]) => (
                <button key={k} type="button" aria-pressed={layout === k} onClick={() => { setLayout(k); setStepErr(null); }}
                  className={`lg-pointer lg-fs-md lg-fw-600 lg-guided-form__toggle-btn${layout === k ? ' lg-guided-form__toggle-btn--on' : ''}`}>{lbl}</button>
              ))}
            </div>
          </div>
          {layout === 'guided' && <div className="lg-guided-form__bar lg-mb-4"><WizardStepper steps={STEPS.map((t, k) => ({ n: t, s: `Step ${k + 1} of ${STEPS.length}` }))} step={step} maxStep={maxStep} onStep={goStep} /></div>}
          {stepErr && <div className="lg-err lg-mb-3" role="alert">{stepErr}</div>}

          {show(0) && <>
            <h2 className="lg-group-head">The council</h2>
            <div className="lg-council-identity__div-i38">{IDENTITY_FIELDS.map(field)}</div>
          </>}

          {show(1) && <>
            <h2 className="lg-group-head">How the council is contacted (printed on notices and certificates)</h2>
            <div className="lg-council-identity__div-i38">{CONTACT_FIELDS.map(field)}</div>
            <div className="lg-field">
              <label className="lg-label" htmlFor="ci-correspondence">Postal address</label>
              <textarea id="ci-correspondence" className="lg-input lg-council-identity__textarea-i5" disabled={!canEdit}
                value={(vals.correspondence || []).join('\n')}
                placeholder={'PO Box 75\nARMIDALE NSW 2350'}
                onChange={(e) => set('correspondence', e.target.value.split(/\r?\n/))} />
              <div className="lg-hint">
                One line per line, up to six. This is the address the notice tells a ratepayer to post a cheque to, and
                it is printed under the council’s name in the correspondence block. Leave it blank and the notice offers
                no postal payment option at all.
              </div>
            </div>
          </>}

          {show(2) && <>
            <h2 className="lg-group-head">How ratepayers pay (printed on the notice and its tear-off slip)</h2>
            <div className="lg-council-identity__div-i38">{PAYMENT_FIELDS.map(field)}</div>
          </>}

          {show(3) && <>
            <h2 className="lg-group-head">Location defaults for a new property</h2>
            <p className="lg-hint lg-mt-0">When a new property is created these are filled in for it, and can still be changed on the property. Its State is the Jurisdiction above ({vals.jurisdiction || 'not set'}).
              {!canDefaults && ' Changing them also needs the property edit permission, so they are shown here to read.'}</p>
            <div className="lg-council-identity__div-i38">
              {LOCATION_FIELDS.map((f) => (
                <div key={f.code} className="lg-field">
                  <label className="lg-label" htmlFor={`ci-def-${f.code}`}>{f.label}</label>
                  <input id={`ci-def-${f.code}`} className="lg-input" disabled={!canDefaults} value={defs[f.code] ?? ''} placeholder={f.placeholder} onChange={(e) => setDef(f.code, e.target.value)} />
                </div>
              ))}
              <div className="lg-field">
                <label className="lg-label" htmlFor="ci-def-ward">Default ward</label>
                <select id="ci-def-ward" className="lg-input" disabled={!canDefaults} value={defs.ward ?? ''} onChange={(e) => setDef('ward', e.target.value)}>
                  <option value="">None</option>
                  {wards.map((w) => <option key={w.code} value={w.code}>{w.label}</option>)}
                </select>
                <div className="lg-hint">Leave it as None if wards vary across the area, and set the ward on each property instead.</div>
              </div>
            </div>
          </>}

          {layout === 'guided' && step === 4 && (
            <section aria-labelledby="ci-review">
              <h2 id="ci-review" className="lg-group-head">Check and save</h2>
              <table className="lg-table lg-table--plain lg-council-identity__review">
                <tbody>
                  {[...IDENTITY_FIELDS, ...CONTACT_FIELDS].map((f) => <tr key={f.code}><th scope="row">{f.label}</th><td>{String(vals[f.code] ?? '') || <span className="lg-text-muted">Not given</span>}</td></tr>)}
                  <tr><th scope="row">Postal address</th><td>{(vals.correspondence || []).filter(Boolean).join(', ') || <span className="lg-text-muted">Not given</span>}</td></tr>
                  {PAYMENT_FIELDS.map((f) => <tr key={f.code}><th scope="row">{f.label}</th><td>{String(vals[f.code] ?? '') || <span className="lg-text-muted">Not given</span>}</td></tr>)}
                  {LOCATION_FIELDS.map((f) => <tr key={f.code}><th scope="row">{f.label}</th><td>{defs[f.code] || <span className="lg-text-muted">Not given</span>}</td></tr>)}
                  <tr><th scope="row">Default ward</th><td>{wards.find((w) => w.code === defs.ward)?.label || defs.ward || <span className="lg-text-muted">None</span>}</td></tr>
                </tbody>
              </table>
            </section>
          )}

          <div className="lg-flex lg-items-center lg-gap-3 lg-justify-end lg-mt-3">
            {dirty && <span className="lg-fs-md lg-text-muted">Unsaved changes</span>}
            {layout === 'guided' && step > 0 && <button type="button" className="lg-btn--ghost" onClick={() => goStep(step - 1)}>Back</button>}
            {layout === 'guided' && step < STEPS.length - 1 && <button type="button" className="lg-btn" onClick={next}>Next</button>}
            {/* LEFT DEAD DELIBERATELY: `!dirty` is "nothing has been changed", not a
                required field. There is no one control to name and saving an untouched form
                would be a write with no content. */}
            {(layout === 'list' || step === STEPS.length - 1) && <button className="lg-btn" title="Nothing has been changed yet." disabled={busy || !dirty} onClick={save}>
              {busy ? 'Saving…' : 'Save council identity'}
            </button>}
          </div>

          {/* The council code and the state packs are settings of their own, below the form in List and after the last step in Guided steps. */}
          {(layout === 'list' || step === STEPS.length - 1) && <>
            {code && <CodePanel
              status={code} canEdit={canEdit} value={newCode} onValue={setNewCode}
              busy={codeBusy} note={codeNote} error={codeError} onApply={applyCode} />}
            <StatePackCard canEdit={canEdit} />
            <StateRulesCard canEdit={canEdit} />
          </>}
        </div>
                </>
              ) },
              { key: 'brand', label: 'Brand', render: () => (
                <BrandTab canEdit={canEdit} councilName={saved.name} onCouncilName={(n) => {
                  // The council's NAME is one field with one owner —
                  // platform.council.name, written by the identity route. The
                  // Brand tab edits the same field rather than a copy of it, so
                  // both tabs have to be told when it moves.
                  setVals((p) => ({ ...p, name: n }));
                  setSaved((p) => ({ ...p, name: n }));
                }} />
              ) },
              /* The council theme for both apps (Styling Migration R5). */
              { key: 'appearance', label: 'Appearance', render: () => <ThemeEditor canEdit={canEdit} /> },
            ]} />
        </div>
      )}
    </div>
  );
}

/* ===========================================================================
 * THE BRAND TAB
 *
 * ---- The one rule this screen exists to keep -------------------------------
 * NOTHING IS CHANGED SILENTLY. A council types a colour; if the readability gate
 * has to darken it, both swatches are shown side by side with the sentence that
 * says why. `correctBrand`'s `note` is already written for a council officer to
 * read, so it is printed as written rather than paraphrased into a warning icon.
 *
 * ---- Why the checks are shown as they type ---------------------------------
 * "Your colour does not work" is not something anybody can act on. `brandChecks`
 * returns NAMED PAIRS — "White text on your colour — buttons, the menu, screen
 * headers" — with the measured ratio and the ratio the standard asks for, and
 * every one of them is drawn. So a communications officer whose colour fails can
 * see WHICH part of the interface would be unreadable and by how much, and can
 * take that back to whoever owns the style guide.
 *
 * They are computed HERE, in the browser, by importing the same brand.ts the API
 * and the resident app import. That is what makes the preview live — no round
 * trip per keystroke — and it cannot drift, because the three copies of that
 * file are byte-identical and the build fails if they stop being.
 *
 * ---- Why there is a mock interface -----------------------------------------
 * Nine hex swatches are a palette, not a decision. The person deciding is
 * looking at a style guide and asking "will our navy look right on this?", and
 * the honest answer is a header, a button, a chip and a table row in that navy.
 * It is drawn from the DERIVED tokens, so what is on the screen is what the app
 * will paint — not an artist's impression of it.
 *
 * The mock uses REAL HEX rather than var(--lg-brand*), and that is the one place
 * on this screen where it must: these are the tokens for a colour that has not
 * been saved and may never be. Everything outside the preview uses the tokens.
 * ========================================================================= */

/** Two decimal places, the way a contrast ratio is written. */
const ratio = (n: number) => `${n.toFixed(2)}:1`;

function Swatch({ hex, name, note, size = 54 }: { hex: string; name: string; note?: string; size?: number }) {
  return (
    <div className="lg-council-identity__div-i6">
      <div aria-hidden="true" className="lg-council-identity__div-i7" style={cssVars({ '--lg-council-identity-i7-height': cssPx(size), '--lg-council-identity-i7-background': cssPx(hex) })} />
      <div className="lg-fs-sm lg-fw-700 lg-text-ink lg-mt-1">{name}</div>
      <div className="lg-fs-sm lg-text-muted lg-council-identity__div-i8">{hex}</div>
      {note && <div className="lg-fs-xs lg-text-muted lg-mt-1">{note}</div>}
    </div>
  );
}

/** The nine tokens, in the order they are derived, each with the job it does. */
const TOKEN_ROLES: Array<{ key: keyof BrandTokens; name: string; role: string }> = [
  { key: 'brand', name: 'Brand', role: 'buttons, the menu, headings' },
  { key: 'brandOn', name: 'On brand', role: 'text on the brand — always white' },
  { key: 'brandHover', name: 'Hover', role: 'a button under the pointer' },
  { key: 'brandActive', name: 'Pressed', role: 'a button being clicked' },
  { key: 'brandLight', name: 'Light', role: 'secondary headings and links' },
  { key: 'brandWash', name: 'Wash', role: 'panel fills' },
  { key: 'brandTint', name: 'Tint', role: 'row hover, banners' },
  { key: 'brandChip', name: 'Chip', role: 'status chips' },
  { key: 'brandEdge', name: 'Edge', role: 'hairlines on brand surfaces' },
];

/** A small piece of the real interface, painted in the colour being considered. */
function Mock({ t, name, logo }: { t: BrandTokens; name: string; logo: string | null }) {
  return (
    <div aria-hidden="true" className="lg-council-identity__div-i9">
      <div className="lg-flex lg-items-center lg-gap-2 lg-council-identity__div-i10" style={cssVars({ '--lg-council-identity-i10-background': cssPx(t.brand), '--lg-council-identity-i10-color': cssPx(t.brandOn) })}>
        {logo && <img src={logo} alt="" className="lg-block lg-council-identity__img-i11" />}
        <span className="lg-fs-base lg-fw-700">{name || 'Your council'}</span>
        <span className="lg-fs-sm lg-ml-auto lg-council-identity__span-i12">Rates officer</span>
      </div>
      <div className="lg-council-identity__div-i13" style={cssVars({ '--lg-council-identity-i13-background': cssPx(t.brandWash), '--lg-council-identity-i13-border-bottom': cssPx(`1px solid ${t.brandEdge}`) })}>
        <span className="lg-fs-md lg-fw-600 lg-council-identity__span-i14" style={cssVars({ '--lg-council-identity-i14-background': cssPx(t.brand), '--lg-council-identity-i14-color': cssPx(t.brandOn) })}>Save</span>
        <span className="lg-ml-2 lg-fs-xs lg-fw-700 lg-council-identity__span-i15" style={cssVars({ '--lg-council-identity-i15-background': cssPx(t.brandChip), '--lg-council-identity-i15-color': cssPx(t.brand) })}>ISSUED</span>
        <span className="lg-ml-2 lg-fs-md lg-fw-600 lg-council-identity__span-i16" style={cssVars({ '--lg-council-identity-i16-color': cssPx(t.brandLight) })}>Open the notice</span>
      </div>
      <div>
        <div className="lg-council-identity__div-i47">12 Poplar Avenue, Armidale</div>
        <div className="lg-council-identity__div-i51" style={cssVars({ '--lg-council-identity-i51-background': cssPx(t.brandTint) })}>9 Poplar Avenue, Armidale <span className="lg-text-muted">— row under the pointer</span></div>
        <div className="lg-council-identity__div-i52">7 Poplar Avenue, Armidale</div>
      </div>
    </div>
  );
}

function BrandTab({ canEdit, councilName, onCouncilName }: {
  canEdit: boolean; councilName: string; onCouncilName: (n: string) => void;
}) {
  const [stored, setStored] = useState<CouncilBrand | null>(null);
  const [colour, setColour] = useState('');
  const [shortName, setShortName] = useState('');
  const [copyright, setCopyright] = useState('');
  const [poweredBy, setPoweredBy] = useState(true);
  const [storedPoweredBy, setStoredPoweredBy] = useState(true);
  const [name, setName] = useState(councilName);
  const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mt-3');
  const [error, setError] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoVersion, setLogoVersion] = useState(0);
  const fileRef = useRef<HTMLInputElement | null>(null);

  /**
   * Re-read what is stored.
   *
   * `seedForm` is the whole point of the parameter. Uploading a logo is a
   * SEPARATE save from the colour and the name, and it has to refresh what this
   * screen knows about the stored logo — but a person typing a colour, choosing
   * a logo and then pressing Save is doing one job, and a refresh that reset
   * their half-typed colour back to what is stored would silently throw the work
   * away and grey out the Save button while it did it. So the form is seeded
   * from the server on FIRST load and after a save of its own, and never from a
   * refresh triggered by something else. Same rule the draft forms follow: a
   * partial save must never drop a field somebody has already filled in.
   */
  async function load(seedForm: boolean) {
    setError(null);
    try {
      const b = await api.councilBrand();
      setStored(b);
      if (seedForm) {
        setColour(b.set ? (b.requested || b.colour) : '');
        setShortName(b.shortName || '');
        setCopyright(b.copyright || '');
      setPoweredBy(b.poweredBy !== false); setStoredPoweredBy(b.poweredBy !== false);
        setPoweredBy(b.poweredBy !== false); setStoredPoweredBy(b.poweredBy !== false);
        setName(b.councilName === 'Council' ? councilName : b.councilName);
      }
    } catch (e: any) { setError(e.message || String(e)); }
  }
  useEffect(() => { load(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { setName(councilName); }, [councilName]);

  /* The whole preview, recomputed on every keystroke by the SAME brand.ts the
   * API and the resident app use. `parseHex` decides whether what they have
   * typed so far is a colour at all: half a hex value is not an error, it is a
   * person mid-keystroke, so the preview simply holds the last valid one. */
  const typed = colour.trim();
  const valid = !!parseHex(typed);
  const effective = valid ? typed : (typed ? '' : DEFAULT_BRAND);
  const correction = useMemo(() => correctBrand(effective || DEFAULT_BRAND), [effective]);
  const tokens = useMemo(() => deriveBrand(correction.hex), [correction.hex]);
  const checks = useMemo(() => brandChecks(tokens), [tokens]);

  const logoSrc = stored?.logoUrl ? api.apiUrl(stored.logoUrl) + '&r=' + logoVersion : null;
  const dirty = stored
    ? (typed !== (stored.set ? (stored.requested || stored.colour) : '')
      || shortName.trim() !== (stored.shortName || '')
      || copyright.trim() !== (stored.copyright || '')
      || poweredBy !== storedPoweredBy
      || name.trim() !== (stored.councilName === 'Council' ? councilName : stored.councilName))
    : false;

  async function save() {
    setBusy(true); setError(null); setFlash(null);
    try {
      // The NAME goes through the identity route, because that is the route that
      // owns platform.council.name, validates it ("too short to be a council's
      // name") and files its own audit row. Sending it here as well would be a
      // second writer for one column.
      if (name.trim() && name.trim() !== (stored?.councilName === 'Council' ? councilName : stored?.councilName)) {
        const r = await api.setCouncilIdentity({ name: name.trim() });
        onCouncilName(r.identity.name);
      }
      const b = await api.setCouncilBrand({ colour: typed, shortName: shortName.trim(), copyright: copyright.trim(), poweredBy });
      setStored(b);
      setColour(b.set ? (b.requested || b.colour) : '');
      setShortName(b.shortName || '');
      setCopyright(b.copyright || '');
      applyServerIdentity(b, api.apiUrl(''));
      repaintBrand(b.set ? b.colour : null);
      setFlash(
        'Saved. The staff app is in the new colour now, and so are rate notices, certificates, receipts and emails. '
        + 'Other staff windows change when they are next brought to the front, and the resident app the next time it is opened.');
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  }

  async function chooseLogo(file: File | null) {
    if (!file) return;
    setLogoBusy(true); setError(null); setFlash(null);
    try {
      const dataBase64 = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(',')[1] || '');
        r.onerror = () => rej(new Error('That file could not be read.'));
        r.readAsDataURL(file);
      });
      const f: CouncilLogoFile = await api.uploadCouncilLogo({ fileName: file.name, dataBase64 });
      await load(false);
      setLogoVersion((v) => v + 1);
      setFlash(`Logo saved — ${f.fileName}, ${f.contentType.replace('image/', '').toUpperCase()}, ${Math.round(f.byteSize / 1024)} KB. `
        + 'It appears on the staff sign-in panel, the resident app and the header of a printed notice.');
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setLogoBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  }

  async function dropLogo() {
    setLogoBusy(true); setError(null); setFlash(null);
    try {
      await api.removeCouncilLogo();
      await load(false);
      setLogoVersion((v) => v + 1);
      setFlash('Logo removed.');
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setLogoBusy(false); }
  }

  return (
    <div className="lg-council-identity__div-i17">
      {flashRegion}
      {error && <div className="lg-err lg-mt-3" role="alert">{error}</div>}

      <h2 className="lg-group-head">Your colour</h2>
      <div className="lg-flex lg-gap-4 lg-items-start lg-wrap">
        <div className="lg-field lg-council-identity__div-i18">
          <label className="lg-label" htmlFor="brand-colour">Colour</label>
          <div className="lg-flex lg-gap-2 lg-items-center">
            <input id="brand-colour" className="lg-input lg-mb-0 lg-council-identity__input-i19"
              disabled={!canEdit} value={colour} placeholder={DEFAULT_BRAND} spellCheck={false}
              onChange={(e) => setColour(e.target.value)} />
            {/* The picker is a convenience, not the input. A council brings a hex
                out of a style guide; the swatch is for the person who does not
                have one to hand and is choosing by eye. */}
            <input type="color" aria-label="Pick a colour" disabled={!canEdit}
              value={valid ? correction.requested || DEFAULT_BRAND : DEFAULT_BRAND}
              onChange={(e) => setColour(e.target.value)}
              className="lg-p-1 lg-pointer lg-council-identity__input-i20" />
          </div>
          <div className="lg-hint">
            One six-digit hex value, from your style guide. Everything else — the hover, the pressed state, the panel
            fills, the chips and the hairlines — is worked out from it, so there is only ever one colour to keep
            up to date. Leave it blank to go back to the colour iConciergeCRM ships with.
          </div>
        </div>

        {typed && !valid ? (
          <div className="lg-err lg-mt-6 lg-council-identity__div-i21" role="status">
            “{typed}” is not a colour yet. A colour is six hexadecimal digits, usually written with a leading
            hash — for example var(--lg-cyan-800).
          </div>
        ) : correction.corrected ? (
          /* BOTH swatches, side by side, with the sentence. This is the case the
             whole screen is built around: their colour was changed, and they are
             told so, shown both, and told why — before they save. */
          <div className="lg-flex lg-gap-4 lg-items-start lg-wrap lg-mt-5 lg-council-identity__div-i22" role="status">
            <Swatch hex={correction.requested || ''} name="You asked for" />
            <div aria-hidden="true" className="lg-text-muted lg-fs-2xl lg-fw-700 lg-council-identity__div-i23">→</div>
            <Swatch hex={correction.hex} name="We will use" />
            <div className="lg-fs-md lg-council-identity__div-i24">
              {correction.note}
              <div className="lg-mt-2 lg-text-muted">
                Only the lightness moved — the hue is untouched, so it is still your colour. If your style guide has a
                darker shade of the same colour, type that instead and this message will go away.
              </div>
            </div>
          </div>
        ) : (
          <div className="lg-flex lg-gap-4 lg-items-start lg-mt-5">
            <Swatch hex={correction.hex} name={typed ? 'Your colour' : 'The iConciergeCRM default'} />
            <div className="lg-fs-md lg-text-muted lg-council-identity__div-i25">
              Used exactly as you typed it. White text can be read on it and it can be read as text on white, so
              nothing has to be adjusted.
            </div>
          </div>
        )}
      </div>

      <h2 className="lg-group-head">What we checked</h2>
      <Lead>
        A NSW council buys this against an accessibility obligation, so every place your colour meets text is measured
        against WCAG 2.1 AA. These update as you type. The neutrals, the red that means “failed” and the green that
        means “done” are fixed and a colour cannot break them.
      </Lead>
      <table className="lg-collapse lg-w-full lg-council-identity__table-i26">
        <tbody>
          {checks.map((c) => (
            <tr key={c.key}>
              <td className="lg-fs-md lg-text-ink lg-council-identity__td-i27">{c.label}</td>
              <td className="lg-fs-md lg-text-muted lg-text-right lg-nowrap lg-council-identity__td-i28">{ratio(c.ratio)}</td>
              <td className="lg-fs-sm lg-nowrap lg-council-identity__td-i29">
                <span className={`lg-fw-700 ${(c.ok) ? 'lg-council-identity__span-i30--v1a' : 'lg-council-identity__span-i30--v1b'}`}>
                  {c.ok ? 'Passes' : 'Fails'}
                </span>
                <span className="lg-text-muted"> · needs {ratio(c.need)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 className="lg-group-head">The palette this produces</h2>
      <div className="lg-flex lg-gap-3 lg-wrap">
        {TOKEN_ROLES.map((r) => <Swatch key={r.key} hex={tokens[r.key]} name={r.name} note={r.role} size={44} />)}
      </div>

      <h2 className="lg-group-head">How it looks</h2>
      <Mock t={tokens} name={name || stored?.councilName || ''} logo={logoSrc} />

      <h2 className="lg-group-head">Your name, and the short form of it</h2>
      <div className="lg-council-identity__div-i38">
        <div className="lg-field lg-council-identity__div-i31">
          <label className="lg-label" htmlFor="brand-name">Council name</label>
          <input id="brand-name" className="lg-input" disabled={!canEdit} value={name}
            placeholder="e.g. Armidale Regional Council" onChange={(e) => setName(e.target.value)} />
          <div className="lg-hint">
            The same field as on the Identity tab, and the same one printed on every rate notice, certificate and
            receipt — there is one council name, not a legal one and a decorative one. It is repeated here because it
            is also the words on the sign-in panel, in the menu and on the browser tab.
          </div>
        </div>
        <div className="lg-field">
          <label className="lg-label" htmlFor="brand-short">Short name</label>
          <input id="brand-short" className="lg-input" disabled={!canEdit} value={shortName}
            placeholder="e.g. Armidale" maxLength={40} onChange={(e) => setShortName(e.target.value)} />
          <div className="lg-hint">
            For places the full name will not fit: the collapsed left menu, and the label under the resident app’s
            icon on a phone’s home screen. Nothing is printed with it. Leave it blank and a short form is guessed
            from the full name.
          </div>
        </div>
        {/* The copyright line at the foot of the staff menu (11 November). */}
        <div className="lg-field">
          <label className="lg-label" htmlFor="brand-copyright">Copyright line in the menu</label>
          <input id="brand-copyright" className="lg-input" disabled={!canEdit} value={copyright}
            placeholder={defaultMenuCopyright()} maxLength={200} onChange={(e) => setCopyright(e.target.value)} />
          <div className="lg-hint">
            Shown, centred, at the bottom of the left menu for every officer. Leave it blank for the product&rsquo;s own line.
            Type {'{year}'} where the year goes, or type a year: either way it always shows the current year.
          </div>
          <label className="lg-flex lg-items-center lg-gap-2 lg-mt-2 lg-fs-md">
            <input type="checkbox" disabled={!canEdit} checked={poweredBy} onChange={(e) => setPoweredBy(e.target.checked)} />
            Show &ldquo;Powered by iConciergeCRM&rdquo; under it
          </label>
        </div>
      </div>

      <div className="lg-flex lg-items-center lg-gap-3 lg-justify-end lg-mt-3">
        {dirty && <span className="lg-fs-md lg-text-muted">Unsaved changes</span>}
        {/* LEFT DEAD DELIBERATELY, for the same reason as the one above: `!dirty` is
            "nothing has been changed". `(!!typed && !valid)` is a value that has been
            typed and refused, and the reason is drawn beside the box it was typed in. */}
        <button className="lg-btn" title="Nothing has been changed yet, or the colour typed is not a colour yet." disabled={busy || !canEdit || !dirty || (!!typed && !valid)} onClick={save}>
          {busy ? 'Saving…' : 'Save brand'}
        </button>
      </div>

      <LogoPanel
        canEdit={canEdit} busy={logoBusy} stored={stored} src={logoSrc} tokens={tokens}
        fileRef={fileRef} onChoose={chooseLogo} onRemove={dropLogo} />

      <WhereItGoes stored={stored} />
    </div>
  );
}

/**
 * The logo.
 *
 * Uploading it here is the point: it used to be a file somebody with access to
 * the install folder had to drop beside the server, which is not something a
 * communications officer can do and not something they should have to ask for.
 *
 * The constraints are stated BEFORE the button rather than after a refusal,
 * because the commonest logo a council has is an SVG and being told "no" only
 * once you have already tried is the worst possible moment to learn it.
 */
function LogoPanel({ canEdit, busy, stored, src, tokens, fileRef, onChoose, onRemove }: {
  canEdit: boolean; busy: boolean; stored: CouncilBrand | null; src: string | null;
  tokens: BrandTokens;
  fileRef: React.MutableRefObject<HTMLInputElement | null>;
  onChoose: (f: File | null) => void; onRemove: () => void;
}) {
  const f = stored?.logoFile as CouncilLogoFile | undefined;
  return (
    <section aria-label="Council logo" className="lg-mt-7 lg-pt-5 lg-council-identity__section-i32">
      <div className="lg-fs-lg lg-fw-700 lg-text-ink">Your logo</div>
      <div className="lg-fs-md lg-council-identity__div-i33">
        Shown on the staff sign-in panel, in the resident app, and in the header of a printed notice. It is served by
        the server, so uploading it once puts it everywhere — there is no file to copy onto anybody’s machine.
      </div>

      <div className="lg-flex lg-gap-5 lg-items-start lg-wrap">
        <div className="lg-flex lg-items-center lg-justify-center lg-p-3 lg-council-identity__div-i34" style={cssVars({ '--lg-council-identity-i34-background': cssPx(tokens.brandWash) })}>
          {src
            ? <img src={src} alt="The council's logo" className="lg-block lg-council-identity__img-i35" />
            : <span className="lg-fs-sm lg-text-muted lg-text-center">No logo yet</span>}
        </div>

        <div className="lg-council-identity__div-i36">
          {f && (
            <div className="lg-fs-md lg-text-muted lg-mb-2">
              {f.fileName} · {f.contentType.replace('image/', '').toUpperCase()} · {Math.round(f.byteSize / 1024)} KB
              {f.updatedAt && <> · uploaded {fmtDate(f.updatedAt)}</>}
            </div>
          )}
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp"
            disabled={!canEdit || busy} className="lg-fs-md"
            onChange={(e) => onChoose(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
          {f && (
            <button type="button" className="lg-btn--ghost lg-mt-3" disabled={!canEdit || busy} onClick={onRemove}>
              {busy ? 'Working…' : 'Remove the logo'}
            </button>
          )}
          <ul className="lg-pl-5 lg-fs-sm lg-text-muted lg-council-identity__ul-i37">
            <li>PNG, JPEG, GIF or WebP, up to 1 MB. It is drawn about 200 pixels wide, so a small export is plenty
              and loads faster on a phone.</li>
            <li><strong>Not SVG.</strong> An SVG is a document that can carry a script, and this image is shown on the
              sign-in page before anyone has signed in — so a script inside it would run for every visitor. Export the
              same logo as a PNG; whatever produced the SVG can. We check the file itself, not its name, so renaming
              one will not get it past.</li>
            <li>A wide logo with a transparent background works best: it sits on your colour in the app header and on
              white on a printed notice.</li>
          </ul>
        </div>
      </div>
    </section>
  );
}

/**
 * Where the brand actually goes, and what wins.
 *
 * This panel exists because of the defect the whole change closes: there used to
 * be TWO sources of truth — this database and a `brand.json` beside each static
 * server — and a council who edited the file got branded apps and rate notices
 * still in the supplier's teal, with nothing anywhere to tell them so. The order
 * is now one order, and a screen that sets a brand is the right place to say
 * what it is.
 */
function WhereItGoes({ stored }: { stored: CouncilBrand | null }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Where the brand is used" className="lg-mt-7 lg-pt-5 lg-council-identity__section-i32">
      <button type="button" className="lg-btn--ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide where this is used' : 'Where is this used, and what happens to brand.json?'}
      </button>
      {open && (
        <div className="lg-fs-md lg-mt-3 lg-council-identity__div-i39">
          <p className="lg-council-identity__p-i40">
            What you save here is the one answer. The server prints it straight onto rate notices, section
            certificates, receipts, statements and every automated email — those change with the next document. The
            staff app and the resident app are served by their own small servers, which ask the server for the brand
            when they start and again in the background, so they follow within about half a minute of a save and
            without anybody restarting anything.
          </p>
          <p className="lg-council-identity__p-i40">
            <strong>brand.json is now the fallback.</strong> A council PC that starts the apps before the server is up,
            or cannot reach it at all, still shows a branded app — from that file. As soon as the server answers, this
            screen’s answer takes over. Each app’s server window prints which source it is using, so “I edited
            brand.json and nothing changed” has an answer you can read rather than guess at.
          </p>
          <p className="lg-m-0">
            {stored?.logo
              ? <>This install also names a fallback logo file, <strong>{stored.logo}</strong>, which is used only when
                no logo has been uploaded here.</>
              : <>A logo uploaded here beats a logo file named in brand.json.</>}
          </p>
        </div>
      )}
    </section>
  );
}

/**
 * The tenant key.
 *
 * Two shapes, and which one is drawn is the SERVER's answer, not the client's
 * guess: on a brand-new install nothing is bound to the code yet and it can be
 * set; on any council that has started work it cannot, and the honest thing is
 * to say what it is bound to and what re-keying would involve rather than
 * offering a box that will be refused.
 */
function CodePanel({ status, canEdit, value, onValue, busy, note, error, onApply }: {
  status: CouncilCodeStatus; canEdit: boolean; value: string; onValue: (v: string) => void;
  busy: boolean; note: string[] | null; error: string | null; onApply: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Council code" className="lg-mt-7 lg-pt-5 lg-council-identity__section-i32">
      <div className="lg-fs-lg lg-fw-700 lg-text-ink">Council code — the tenant key</div>
      <div className="lg-flex lg-items-center lg-gap-3 lg-council-identity__div-i43">
        <span className="lg-fs-lg lg-fw-700 lg-text-ink lg-council-identity__span-i44">{status.code}</span>
        <span className={`lg-fs-xs lg-fw-700 lg-uppercase lg-council-identity__span-i45 ${(status.settable) ? 'lg-council-identity__span-i45--v1a' : 'lg-council-identity__span-i45--v1b'}`} style={cssVars({ '--lg-council-identity-i45-border': cssPx(`1px solid ${status.settable ? 'var(--lg-amber-200)' : 'var(--lg-page)'}`) })}>{status.settable ? 'Can still be set' : 'Fixed for this system'}</span>
      </div>

      <Lead tone="plain" className="lg-council-identity__lead-i46">
        This is not a label. It selects this database in the registry, it is the code every staff and resident client
        sends with each request, it is inside the signature on invitation links already in people’s inboxes, and it is
        part of the encryption of every stored secret — the outgoing-mail password, the single sign-on client secret,
        the AI key, the Web Push private key and every staff second-factor seed. Changing it after any of those exists
        is a migration, not a rename.
      </Lead>

      {status.settable ? (
        <div className="lg-mt-3 lg-council-identity__div-i21">
          <div className="lg-hint lg-mb-2" >
            Nothing is bound to it yet, so it can still be set — and this is the moment to do it. Letters, digits,
            hyphens and underscores; 2 to 32 characters.
          </div>
          <div className="lg-flex lg-gap-2 lg-items-start">
            <input aria-label="New council code" className="lg-input lg-uppercase" disabled={!canEdit} value={value} placeholder="e.g. ARMIDALE" onChange={(e) => onValue(e.target.value)} />
            <button type="button" className="lg-btn" disabled={busy || !canEdit || value.trim().length < 2} onClick={onApply}>
              {busy ? 'Setting…' : 'Set code'}
            </button>
          </div>
        </div>
      ) : (
        <ul className="lg-pl-5 lg-fs-md lg-council-identity__ul-i48">
          {status.blockers.map((b, i) => <li key={i} className="lg-mb-2">{b}</li>)}
        </ul>
      )}

      {error && <div className="lg-err lg-mt-3" role="alert">{error}</div>}
      {note && (
        <div className="lg-banner lg-mt-3" role="status">
          <div className="lg-fw-700">{note[0]}</div>
          {note.length > 1 && (
            <ol className="lg-pl-5 lg-council-identity__ol-i49">
              {note.slice(1).map((s, i) => <li key={i} className="lg-mt-1">{s}</li>)}
            </ol>
          )}
        </div>
      )}

      <button type="button" className="lg-btn--ghost lg-mt-3" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide what the code is bound to' : 'What is the code bound to?'}
      </button>
      {open && (
        <ul className="lg-pl-5 lg-fs-md lg-text-muted lg-council-identity__ul-i50">
          {status.boundTo.map((b, i) => <li key={i} className="lg-mb-1">{b}</li>)}
        </ul>
      )}

      <div className="lg-fs-sm lg-text-muted lg-mt-4">
        Changing it here changes the council record only. The running system is still addressed by the old code until
        <span className="lg-text-brand"> local-config.ps1</span> and the resident app are updated and everything is
        restarted — and the go-live checklist reports that mismatch until they are.
      </div>
    </section>
  );
}

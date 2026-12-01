import { useEffect, useRef, useState } from 'react';
import { FloatList } from './FloatList';
import { api, MapConfig } from './api';
import { ensureGoogle, getPlacesLib } from './MapView';
import { RequiredMark } from './Dialog';
import { cssVars, cssPx } from './ui';
import { useSuggestionKeys } from './a11y';
import './styles/screens/batch5.css';

export type Addr = {
  buildingName?: string;
  unitTypeId?: string; unitPrefix?: string; unitNumber?: string; unitSuffix?: string;
  unitEndPrefix?: string; unitEndNumber?: string; unitEndSuffix?: string;
  levelTypeId?: string; levelNumber?: string;
  housePrefix?: string; houseNumberFrom?: string; houseSuffix?: string;
  houseEndPrefix?: string; houseNumberTo?: string; houseEndSuffix?: string;
  streetId?: string; streetLabel?: string; blockNumber?: string;
};
type Ref = { id: string; code: string; name: string; abbreviation: string };

/** Parse a number part like "5/12-14A" into structured unit/house fields. */
export function parseNumberPart(np: string): Partial<Addr> {
  const out: Partial<Addr> = {};
  if (!np) return out;
  let unitPart = '', housePart = np.trim();
  if (np.includes('/')) { const [u, h] = np.split('/'); unitPart = u.trim(); housePart = (h || '').trim(); }
  const tok = (t: string) => { const m = (t || '').trim().match(/^(\d+)\s*([A-Za-z]*)$/); return m ? { num: m[1], alpha: m[2] } : { num: (t || '').trim(), alpha: '' }; };
  const range = (s: string) => { const [a, b] = s.split('-'); return { from: tok(a), to: b !== undefined ? tok(b) : null }; };
  if (housePart) { const r = range(housePart); out.houseNumberFrom = r.from.num; out.houseSuffix = r.from.alpha; if (r.to) { out.houseNumberTo = r.to.num; out.houseEndSuffix = r.to.alpha; } }
  if (unitPart) { const um = unitPart.match(/([0-9].*)$/); const r = range(um ? um[1] : unitPart); out.unitNumber = r.from.num; out.unitSuffix = r.from.alpha; if (r.to) { out.unitEndNumber = r.to.num; out.unitEndSuffix = r.to.alpha; } }
  return out;
}

/** Compose a display address from the parts (mirrors the DB trigger). */
export function composeAddress(a: Addr, unitAbbr?: string, levelAbbr?: string): string {
  const unit = a.unitNumber ? `${a.unitPrefix || ''}${a.unitNumber}${a.unitSuffix || ''}${a.unitEndNumber ? `-${a.unitEndPrefix || ''}${a.unitEndNumber}${a.unitEndSuffix || ''}` : ''}` : '';
  const house = a.houseNumberFrom ? `${a.housePrefix || ''}${a.houseNumberFrom}${a.houseSuffix || ''}${a.houseNumberTo ? `-${a.houseEndPrefix || ''}${a.houseNumberTo}${a.houseEndSuffix || ''}` : ''}` : '';
  let numstreet = '';
  if (unit && house) numstreet = `${unit}/${house}`;
  else if (house) numstreet = house;
  else if (unit) numstreet = `${unitAbbr ? unitAbbr + ' ' : 'Unit '}${unit}`;
  else if (a.blockNumber) numstreet = `Lot ${a.blockNumber}`;
  if (a.streetLabel) numstreet = `${numstreet ? numstreet + ' ' : ''}${a.streetLabel}`;
  const level = a.levelNumber ? `${levelAbbr ? levelAbbr + ' ' : 'Level '}${a.levelNumber}` : '';
  return [a.buildingName, level, numstreet].filter((x) => x && x.trim()).join(', ');
}

/** Structured (G-NAF style) property address entry, matching a council GIS
 *  address record, with a live composed preview.
 *
 *  ---- WHY THIS TAKES required / invalid / describedBy ------------------------
 *  PropertyForm gives every metadata-driven field the shared dialog-form
 *  contract through `renderField`: `aria-required` states that a field is
 *  mandatory, `aria-invalid` marks the one a refusal is about, and
 *  `aria-describedby` ties it to the form's error region. `formatted_address`
 *  is the one field PropertyForm does NOT render itself (this component does),
 *  so the single mandatory field in the New Property dialog was the only field
 *  in it carrying none of that. An asterisk beside a visible label is a picture
 *  of a rule: measured in the browser the address box announced as a plain text
 *  box with nothing saying it had to be filled in, which is WCAG 3.3.2 Labels
 *  or Instructions (Level A) on the one field the dialog cannot be saved
 *  without.
 *
 *  The props carry that contract onto the quick-find box, which is where the
 *  address is actually entered and the only address control on screen until the
 *  manual detail is expanded. The visible asterisk is drawn with the same
 *  `RequiredMark` the rest of the form uses, and that component hides it from
 *  the accessible name, so the field does not announce as "Quick find address
 *  star". */
export function StructuredAddress({ value, onChange, config, onPickLocation, required, invalid, describedBy }: {
  value: Addr; onChange: (a: Addr, preview: string) => void; config: MapConfig | null; onPickLocation?: (lat: number, lng: number) => void;
  required?: boolean; invalid?: boolean; describedBy?: string;
}) {
  const [units, setUnits] = useState<Ref[]>([]);
  const [levels, setLevels] = useState<Ref[]>([]);
  const [streetQuery, setStreetQuery] = useState('');
  const [streetOpts, setStreetOpts] = useState<Array<{ label: string; streetId: string }>>([]);
  const [showOpts, setShowOpts] = useState(false);
  /* A street that is not in the register can be added from right here
     (10 November): the officer setting up a new property should not have to
     leave the form for Streets, and then Suburbs, and come back. */
  const [searched, setSearched] = useState(false);
  const [adding, setAdding] = useState<null | { name: string; streetTypeId: string; suburbId: string; newSuburb: boolean; suburbName: string; postcode: string; state: string; busy: boolean; err: string | null }>(null);
  const [streetTypes, setStreetTypes] = useState<Array<{ id: string; name: string; abbreviation: string }>>([]);
  const [suburbs, setSuburbs] = useState<Array<{ id: string; name: string; postcode: string; state: string }>>([]);
  const debounce = useRef<ReturnType<typeof setTimeout>>();
  // quick-find (type the whole address, pick, fill everything)
  const [quick, setQuick] = useState('');
  const [quickOpts, setQuickOpts] = useState<Array<{ label: string; streetId?: string; streetLabel?: string; numberPart?: string; prediction?: any }>>([]);
  const [showQuick, setShowQuick] = useState(false);
  const qDebounce = useRef<ReturnType<typeof setTimeout>>();
  // the detailed field-by-field grid is hidden by default to keep the form calm
  const [showManual, setShowManual] = useState(false);
  // Google Places (modern AutocompleteSuggestion API) — used for quick-find when a key is set
  const [googleReady, setGoogleReady] = useState(false);
  const [googleNote, setGoogleNote] = useState<string | null>(null);
  const placesLib = useRef<any>(null);
  const token = useRef<any>(null);
  const wantGoogle = !!(config?.addressTypeahead?.useGooglePlaces && config?.googleApiKey);

  /* Every load and every search on this form swallowed its error. The unit and
     level lists going missing quietly turns two pickers into empty selects that
     look like the council has no unit types; a failed street or quick-find
     search produced no suggestions and no reason. */
  const [err, setErr] = useState<string | null>(null);
  const quickKeys = useSuggestionKeys(quickOpts, showQuick, pickQuick, () => setShowQuick(false));
  const streetKeys = useSuggestionKeys(streetOpts, showOpts, pickStreet, () => setShowOpts(false));

  useEffect(() => {
    api.unitTypes().then(setUnits).catch((e: any) => setErr(`Unit types could not be loaded. ${e?.message || ''}`.trim()));
    api.levelTypes().then(setLevels).catch((e: any) => setErr(`Level types could not be loaded. ${e?.message || ''}`.trim()));
  }, []);

  // Load the modern Places library when a Google key is configured.
  useEffect(() => {
    if (!wantGoogle) { setGoogleReady(false); setGoogleNote(null); return; }
    let dead = false;
    (async () => {
      try {
        const g = await ensureGoogle(config!.googleApiKey);
        const lib = await getPlacesLib(g);
        if (dead) return;
        placesLib.current = lib; token.current = new lib.AutocompleteSessionToken();
        setGoogleReady(true); setGoogleNote(null);
      } catch (e: any) {
        if (dead) return;
        setGoogleReady(false);
        setGoogleNote(`Google address search couldn’t start. ${e?.message || ''} Using the council register for now.`.trim());
      }
    })();
    return () => { dead = true; };
  }, [wantGoogle, config?.googleApiKey]);

  const unitAbbr = units.find((u) => u.id === value.unitTypeId)?.abbreviation;
  const levelAbbr = levels.find((l) => l.id === value.levelTypeId)?.abbreviation;

  const set = (patch: Partial<Addr>) => {
    const next = { ...value, ...patch };
    const ua = units.find((u) => u.id === next.unitTypeId)?.abbreviation;
    const la = levels.find((l) => l.id === next.levelTypeId)?.abbreviation;
    onChange(next, composeAddress(next, ua, la));
  };

  function searchStreet(q: string) {
    setStreetQuery(q); set({ streetLabel: q, streetId: undefined });
    clearTimeout(debounce.current); setErr(null);
    setSearched(false);
    if (!q.trim()) { setStreetOpts([]); return; }
    debounce.current = setTimeout(async () => {
      try { const r = await api.suggestAddress(q); setStreetOpts(r.filter((x) => x.streetId).map((x) => ({ label: x.label, streetId: x.streetId }))); setShowOpts(true); setSearched(true); }
      catch (e: any) { setStreetOpts([]); setShowOpts(false); setErr(`The street register could not be searched. ${e?.message || ''}`.trim()); }
    }, 200);
  }

  /** Open the add-a-street panel, guessing the name and type from what was typed. */
  async function startAdding() {
    setShowOpts(false);
    const [types, subs] = await Promise.all([
      streetTypes.length ? Promise.resolve(streetTypes) : api.streetTypes().catch(() => []),
      api.suburbsList().catch(() => []),
    ]);
    setStreetTypes(types as any); setSuburbs(subs as any);
    // "Poplar Avenue, Elizabeth Hills": the part before a comma is the street.
    const typed = (streetQuery || '').split(',')[0].trim().replace(/^\d+[a-z]?\s+/i, '');
    const words = typed.split(/\s+/);
    const last = (words[words.length - 1] || '').toLowerCase();
    const t = (types as any[]).find((x) => x.name.toLowerCase() === last || String(x.abbreviation || '').toLowerCase() === last);
    const afterComma = (streetQuery || '').split(',').slice(1).join(',').trim().toLowerCase();
    const sub = afterComma ? (subs as any[]).find((x) => afterComma.startsWith(x.name.toLowerCase())) : undefined;
    setAdding({ name: t ? words.slice(0, -1).join(' ') : typed, streetTypeId: t?.id || '', suburbId: sub?.id || '', newSuburb: false,
      suburbName: '', postcode: '', state: 'NSW', busy: false, err: null });
  }
  async function saveNewStreet() {
    if (!adding) return;
    const a = adding;
    const missing = !a.name.trim() ? 'the street name' : a.newSuburb ? (!a.suburbName.trim() ? 'the suburb' : !/^\d{4}$/.test(a.postcode.trim()) ? 'a four-digit postcode' : '') : (!a.suburbId ? 'the suburb' : '');
    if (missing) { setAdding({ ...a, err: `Enter ${missing}.` }); return; }
    setAdding({ ...a, busy: true, err: null });
    try {
      let suburbId = a.suburbId; let suburb = suburbs.find((x) => x.id === a.suburbId);
      if (a.newSuburb) {
        const existing = suburbs.find((x) => x.name.toLowerCase() === a.suburbName.trim().toLowerCase() && x.postcode === a.postcode.trim());
        if (existing) { suburbId = existing.id; suburb = existing; }
        else {
          const made: any = await api.createSuburb({ name: a.suburbName.trim(), postcode: a.postcode.trim(), state: a.state || 'NSW' });
          suburbId = made.id; suburb = { id: made.id, name: a.suburbName.trim(), postcode: a.postcode.trim(), state: a.state || 'NSW' };
        }
      }
      const made: any = await api.createStreet({ name: a.name.trim(), streetTypeId: a.streetTypeId || null, suburbId });
      const abbr = streetTypes.find((x) => x.id === a.streetTypeId)?.abbreviation || '';
      const label = `${a.name.trim()}${abbr ? ' ' + abbr : ''}, ${suburb?.name || ''} ${suburb?.postcode || ''}`.trim();
      setAdding(null); pickStreet({ label, streetId: made.id });
    } catch (e: any) {
      setAdding({ ...a, busy: false, err: `The street could not be added. ${e?.message || ''}`.trim() });
    }
  }
  function pickStreet(o: { label: string; streetId: string }) {
    setStreetQuery(o.label); setShowOpts(false); set({ streetId: o.streetId, streetLabel: o.label });
  }

  function searchQuick(q: string) {
    setQuick(q); clearTimeout(qDebounce.current); setErr(null);
    if (!q.trim()) { setQuickOpts([]); return; }
    qDebounce.current = setTimeout(() => { googleReady ? googleQuick(q) : registerQuick(q); }, 220);
  }
  async function registerQuick(q: string) {
    try {
      const r = await api.quickFindAddress(q); setQuickOpts(r); setShowQuick(true);
      if (!r.length) setErr('No matching addresses in the council register. Enter the address manually below.');
    } catch (e: any) {
      setQuickOpts([]); setShowQuick(false);
      setErr(`Address search failed. ${e?.message || ''} Enter the address manually below.`.trim());
    }
  }
  async function googleQuick(q: string) {
    try {
      const { AutocompleteSuggestion } = placesLib.current;
      const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions({ input: q, sessionToken: token.current, includedRegionCodes: ['au'] });
      const list = (suggestions || []).filter((s: any) => s.placePrediction)
        .map((s: any) => ({ label: s.placePrediction.text?.toString?.() ?? String(s.placePrediction.text ?? ''), prediction: s.placePrediction }));
      setQuickOpts(list); setShowQuick(list.length > 0);
    } catch { registerQuick(q); } // live error → register fallback
  }

  function applyAddr(next: Addr) {
    const ua = units.find((u) => u.id === next.unitTypeId)?.abbreviation;
    const la = levels.find((l) => l.id === next.levelTypeId)?.abbreviation;
    onChange(next, composeAddress(next, ua, la));
  }

  async function pickQuick(o: { streetId?: string; streetLabel?: string; numberPart?: string; prediction?: any }) {
    setShowQuick(false);
    // Google pick: fetch the place, parse components into the structured fields, drop the map pin.
    if (o.prediction) {
      try {
        const place = o.prediction.toPlace();
        await place.fetchFields({ fields: ['addressComponents', 'formattedAddress', 'location'] });
        const comps: any[] = place.addressComponents || [];
        const get = (type: string, short = false) => { const c = comps.find((x) => (x.types || []).includes(type)); return c ? (short ? (c.shortText ?? c.short_name) : (c.longText ?? c.long_name)) : ''; };
        const streetNo = get('street_number'); const route = get('route'); const sub = get('subpremise');
        const locality = get('locality') || get('postal_town') || get('administrative_area_level_2');
        const state = get('administrative_area_level_1', true); const postcode = get('postal_code');
        const numberPart = `${sub ? sub + '/' : ''}${streetNo}`.trim();
        const streetLabel = [route, locality, state, postcode].filter(Boolean).join(' ');
        const next: Addr = { ...value, ...parseNumberPart(numberPart), streetId: undefined, streetLabel };
        setQuick(place.formattedAddress || `${numberPart} ${streetLabel}`.trim());
        setStreetQuery(streetLabel);
        applyAddr(next);
        const loc = place.location;
        if (loc && onPickLocation) {
          const lat = typeof loc.lat === 'function' ? loc.lat() : loc.lat;
          const lng = typeof loc.lng === 'function' ? loc.lng() : loc.lng;
          if (lat != null && lng != null) onPickLocation(lat, lng);
        }
        token.current = new placesLib.current.AutocompleteSessionToken();
        return;
      } catch (e: any) {
        // A Google prediction carries no register fields, so the old
        // fall-through wrote an empty address over the form: the user picked a
        // suggestion and watched the fields blank themselves with no reason
        // given. Say what happened and leave what they had alone.
        setErr(`That address could not be retrieved from Google. ${e?.message || ''} Enter it manually below.`.trim());
        return;
      }
    }
    // Register pick
    setQuick(`${o.numberPart ? o.numberPart + ' ' : ''}${o.streetLabel || ''}`);
    setStreetQuery(o.streetLabel || '');
    applyAddr({ ...value, ...parseNumberPart(o.numberPart || ''), streetId: o.streetId, streetLabel: o.streetLabel });
  }

  const preview = composeAddress(value, unitAbbr, levelAbbr);

  return (
    <div>
      <div className="lg-field lg-structured-address__box">
        <label className="lg-label">Quick find address{required && <RequiredMark />} <span className="lg-text-muted lg-fw-400">— type an address, pick it, and the fields fill in</span></label>
        <input className="lg-input lg-structured-address__input-i1" value={quick} {...quickKeys.inputProps}
          aria-required={required ? true : undefined}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => searchQuick(e.target.value)}
          onFocus={() => quickOpts.length && setShowQuick(true)}
          onBlur={() => setTimeout(() => setShowQuick(false), 150)}
          placeholder="e.g. 9 Poplar Ave Elizabeth Hills" />
        {showQuick && quickOpts.length > 0 && (
          <FloatList id={quickKeys.listId} role="listbox" aria-label="Address suggestions"
            className="lg-structured-address__float-list" maxHeight={240}>
            {quickOpts.map((o, i) => (
              <div key={i} {...quickKeys.optionProps(i)}
                className={`lg-menu-item ${((i === quickKeys.active)) ? 'lg-structured-address__div-i4--v1a' : ''}`}
                onMouseDown={() => pickQuick(o)}>{o.label}</div>
            ))}
          </FloatList>
        )}
        {googleReady && <div className="lg-hint lg-text-muted">Address suggestions by Google, picking one also drops the map pin.</div>}
        {googleNote && <div className="lg-hint lg-structured-address__box-2">{googleNote}</div>}
        {err && <div className="lg-hint lg-text-danger" role="alert">{err}</div>}
      </div>

      <div className="lg-mt-3 lg-structured-address__box-3">
        <div className="lg-fs-xs lg-uppercase lg-text-brand lg-fw-700 lg-structured-address__box-4">Composed address</div>
        <div className="lg-fs-lg lg-mt-1">{preview || <span className="lg-text-muted">Use quick-find above, or enter the detail manually…</span>}</div>
      </div>

      <button type="button" onClick={() => setShowManual((v) => !v)}
        className="lg-text-brand lg-fw-600 lg-fs-md lg-pointer lg-structured-address__btn">
        {showManual ? '▾ Hide address detail' : '▸ Enter the address manually (house number, street and suburb)'}
      </button>

      {showManual && (<>
      <div className="lg-structured-address__box-5"/>

      <div className="lg-field">
        <label className="lg-label">Building Name</label>
        <input className="lg-input" value={value.buildingName ?? ''} onChange={(e) => set({ buildingName: e.target.value })} placeholder="e.g. Rialto Tower" />
      </div>

      <div className="lg-flex lg-gap-3">
        <div className="lg-structured-address__box-6">
          <label className="lg-label">Level Type</label>
          <select className="lg-input" value={value.levelTypeId ?? ''} onChange={(e) => set({ levelTypeId: e.target.value })}>
            <option value="">Not set</option>{levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
        <div className="lg-structured-address__box-7">
          <label className="lg-label">Level No.</label>
          <input className="lg-input" value={value.levelNumber ?? ''} onChange={(e) => set({ levelNumber: e.target.value })} />
        </div>
      </div>

      <div className="lg-mt-1">
        <label className="lg-label">Unit / Flat</label>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <div className="lg-structured-address__box-8">
            <select className="lg-input lg-mb-0" value={value.unitTypeId ?? ''} onChange={(e) => set({ unitTypeId: e.target.value })}>
              <option value="">Type…</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </div>
          <Cell label="Prefix" v={value.unitPrefix} on={(v) => set({ unitPrefix: v })} />
          <Cell label="No." v={value.unitNumber} on={(v) => set({ unitNumber: v })} w={64} />
          <Cell label="Alpha" v={value.unitSuffix} on={(v) => set({ unitSuffix: v })} />
          <span className="lg-structured-address__dash">–</span>
          <Cell label="End Pfx" v={value.unitEndPrefix} on={(v) => set({ unitEndPrefix: v })} />
          <Cell label="End No." v={value.unitEndNumber} on={(v) => set({ unitEndNumber: v })} w={64} />
          <Cell label="End Alpha" v={value.unitEndSuffix} on={(v) => set({ unitEndSuffix: v })} />
        </div>
      </div>

      <div className="lg-mt-3">
        <label className="lg-label">House Number</label>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <Cell label="Prefix" v={value.housePrefix} on={(v) => set({ housePrefix: v })} />
          <Cell label="No." v={value.houseNumberFrom} on={(v) => set({ houseNumberFrom: v })} w={64} />
          <Cell label="Alpha" v={value.houseSuffix} on={(v) => set({ houseSuffix: v })} />
          <span className="lg-structured-address__dash">–</span>
          <Cell label="End Pfx" v={value.houseEndPrefix} on={(v) => set({ houseEndPrefix: v })} />
          <Cell label="End No." v={value.houseNumberTo} on={(v) => set({ houseNumberTo: v })} w={64} />
          <Cell label="End Alpha" v={value.houseEndSuffix} on={(v) => set({ houseEndSuffix: v })} />
        </div>
      </div>

      <div className="lg-flex lg-gap-3 lg-mt-3 lg-items-start">
        <div className="lg-flex-1 lg-structured-address__box">
          <label className="lg-label">Street and suburb</label>
          <input className="lg-input" value={streetQuery || value.streetLabel || ''} {...streetKeys.inputProps}
            onFocus={() => streetOpts.length && setShowOpts(true)}
            onBlur={() => setTimeout(() => setShowOpts(false), 150)}
            onChange={(e) => searchStreet(e.target.value)} placeholder="Search the street register…" />
          {value.streetId
            ? <div className="lg-hint lg-structured-address__box-9">✓ linked to the register{(value.streetLabel || '').includes(',') ? `, suburb ${(value.streetLabel || '').split(',').slice(1).join(',').trim()}` : ''}</div>
            /* THERE IS NO SEPARATE SUBURB BOX, ON PURPOSE. Every street in the
               register belongs to one suburb, so picking the street is what sets
               the suburb and postcode; a free-typed suburb could disagree with
               the street it is on. Testers looked for a suburb field and typed it
               into the street box instead, so the rule is now said here. */
            : <div className="lg-hint">Start typing the street and pick it from the list: each street in the register belongs to a suburb, so choosing “Poplar Ave, Elizabeth Hills” sets the suburb and postcode too. If the street is not listed yet, you can add it, with its suburb, right here.</div>}
          {!value.streetId && !adding && searched && (streetQuery || '').trim().length >= 2 && (
            <div className="lg-fs-md lg-mt-1">
              {streetOpts.length ? 'Not in the list?' : 'That street is not in the register yet.'}{' '}
              <button type="button" className="lg-btn--ghost lg-btn--compact" onMouseDown={(e) => e.preventDefault()} onClick={startAdding}>Add it as a new street</button>
            </div>
          )}
          {adding && (
            <fieldset className="lg-structured-address__add-street" aria-label="Add a new street">
              <legend className="lg-fw-700 lg-fs-md">Add a new street to the register</legend>
              <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
                <label className="lg-label lg-flex-1">Street name<input className="lg-input" value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} placeholder="e.g. Poplar" /></label>
                <label className="lg-label">Street type<select className="lg-input" value={adding.streetTypeId} onChange={(e) => setAdding({ ...adding, streetTypeId: e.target.value })}>
                  <option value="">None</option>{streetTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
              </div>
              {!adding.newSuburb ? (
                <label className="lg-label lg-mt-2">Suburb<select className="lg-input" value={adding.suburbId} onChange={(e) => e.target.value === '__new'
                  ? setAdding({ ...adding, newSuburb: true, suburbId: '' }) : setAdding({ ...adding, suburbId: e.target.value })}>
                  <option value="">Choose the suburb</option>
                  {suburbs.map((x) => <option key={x.id} value={x.id}>{x.name} {x.postcode}{x.state && x.state !== 'NSW' ? ` ${x.state}` : ''}</option>)}
                  <option value="__new">A suburb that is not in this list…</option>
                </select></label>
              ) : (
                <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
                  <label className="lg-label lg-flex-1">New suburb<input className="lg-input" value={adding.suburbName} onChange={(e) => setAdding({ ...adding, suburbName: e.target.value })} placeholder="e.g. Elizabeth Hills" /></label>
                  <label className="lg-label">Postcode<input className="lg-input lg-structured-address__postcode" inputMode="numeric" maxLength={4} value={adding.postcode} onChange={(e) => setAdding({ ...adding, postcode: e.target.value.replace(/\D/g, '') })} /></label>
                  <label className="lg-label">State<select className="lg-input" value={adding.state} onChange={(e) => setAdding({ ...adding, state: e.target.value })}>
                    {['NSW', 'ACT', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT'].map((x) => <option key={x}>{x}</option>)}</select></label>
                  <button type="button" className="lg-btn--ghost lg-btn--compact" onClick={() => setAdding({ ...adding, newSuburb: false })}>Choose from the list instead</button>
                </div>
              )}
              {adding.err && <div className="lg-err lg-mt-2" role="alert">{adding.err}</div>}
              <div className="lg-flex lg-gap-2 lg-mt-3">
                <button type="button" className="lg-btn" disabled={adding.busy} onClick={saveNewStreet}>{adding.busy ? 'Adding…' : 'Add the street and use it'}</button>
                <button type="button" className="lg-btn--ghost" onClick={() => setAdding(null)}>Cancel</button>
              </div>
            </fieldset>
          )}
          {showOpts && streetOpts.length > 0 && (
            <FloatList id={streetKeys.listId} role="listbox" aria-label="Street suggestions"
              className="lg-structured-address__float-list" maxHeight={200}>
              {streetOpts.map((o, i) => (
                <div key={o.streetId} {...streetKeys.optionProps(i)}
                  className={`lg-menu-item ${((i === streetKeys.active)) ? 'lg-structured-address__div-i6--v1a' : ''}`}
                  onMouseDown={() => pickStreet(o)}>{o.label}</div>
              ))}
            </FloatList>
          )}
        </div>
        <div className="lg-structured-address__box-10">
          <label className="lg-label">Block / Lot No.</label>
          <input className="lg-input" value={value.blockNumber ?? ''} onChange={(e) => set({ blockNumber: e.target.value })} />
        </div>
      </div>
      </>)}
    </div>
  );
}

/* Both typeaheads on this form drew their suggestions as <div onMouseDown>,
 * which is a mouse-only control: a keyboard user could type into the box, watch
 * the list appear, and have no way at all to choose from it (WCAG 2.1.1, Level
 * A). The rule that fixes it now lives once, in a11y.ts, so that the next
 * typeahead written in this codebase gets it too; see useSuggestionKeys there. */

function Cell({ label, v, on, w = 56 }: { label: string; v?: string; on: (v: string) => void; w?: number }) {
  return (
    <div className="lg-structured-address__div-i2" style={cssVars({ '--lg-structured-address-i2-width': cssPx(w) })}>
      <div className="lg-fs-xs lg-text-muted lg-mb-1">{label}</div>
      <input className="lg-input lg-mb-0 lg-structured-address__cell-input" value={v ?? ''} onChange={(e) => on(e.target.value)} />
    </div>
  );
}

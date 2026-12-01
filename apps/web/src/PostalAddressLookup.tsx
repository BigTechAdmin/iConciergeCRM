import { KeyboardEvent as ReactKeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { FloatList } from './FloatList';
import { api, MapConfig } from './api';
import { ensureGoogle, getPlacesLib } from './MapView';
import './styles/screens/batch4.css';

export type PostalParts = { line1?: string; suburb?: string; state?: string; postcode?: string };

/**
 * A "quick find" input for a POSTAL address (not a full G-NAF property address).
 * Uses Google Places (modern AutocompleteSuggestion API) when a Google key is
 * configured for the council, and falls back to the council address register.
 * Picking a suggestion fills line 1 / suburb / state / postcode via onPick.
 */
export function PostalAddressLookup({ onPick }: { onPick: (p: PostalParts) => void }) {
  const [config, setConfig] = useState<MapConfig | null>(null);
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<Array<{ label: string; prediction?: any; parts?: PostalParts }>>([]);
  const [show, setShow] = useState(false);
  const [googleReady, setGoogleReady] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /* Everything in here used to fail silently: the register search swallowed its
     error so typing produced no suggestions and no explanation, and a Google
     pick that could not be resolved fell through to nothing, so clicking a
     suggestion simply did not fill the fields in. */
  const [err, setErr] = useState<string | null>(null);
  // Which suggestion the arrow keys are on. -1 is "none yet".
  const [active, setActive] = useState(-1);
  const listId = useId();
  const placesLib = useRef<any>(null);
  const token = useRef<any>(null);
  const deb = useRef<ReturnType<typeof setTimeout>>();
  const wantGoogle = !!(config?.addressTypeahead?.useGooglePlaces && config?.googleApiKey);

  useEffect(() => {
    // Only the Google typeahead depends on this config. If it cannot be read the
    // component still works against the council register, so this is a note
    // rather than an error, but it is no longer silent.
    api.config().then((c) => setConfig(c.maps))
      .catch((e: any) => setNote(`Address settings could not be read, so Google suggestions are off. ${e?.message || ''}`.trim()));
  }, []);

  useEffect(() => {
    if (!wantGoogle) { setGoogleReady(false); setNote(null); return; }
    let dead = false;
    (async () => {
      try {
        const g = await ensureGoogle(config!.googleApiKey);
        const lib = await getPlacesLib(g);
        if (dead) return;
        placesLib.current = lib; token.current = new lib.AutocompleteSessionToken();
        setGoogleReady(true); setNote(null);
      } catch (e: any) {
        if (dead) return;
        setGoogleReady(false);
        setNote(`Google address search couldn’t start. ${e?.message || ''} Type the address manually below.`.trim());
      }
    })();
    return () => { dead = true; };
  }, [wantGoogle, config?.googleApiKey]);

  function search(val: string) {
    setQ(val); clearTimeout(deb.current); setActive(-1); setErr(null);
    if (!val.trim()) { setOpts([]); setShow(false); return; }
    deb.current = setTimeout(() => { googleReady ? gsearch(val) : rsearch(val); }, 220);
  }

  /* ---- Making the suggestion list operable from the keyboard ----------------
   * The list was a stack of <div onMouseDown>, which is a mouse-only control: a
   * keyboard user could type into the box, watch suggestions appear, and have
   * no way at all to choose one (WCAG 2.1.1, Level A). Down and Up move through
   * the list, Enter takes the highlighted one and Escape dismisses it, with the
   * combobox roles below so a screen reader is told how many there are and
   * which one is current. The mouse path is untouched. */
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!show || !opts.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % opts.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i <= 0 ? opts.length - 1 : i - 1)); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(opts[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); setShow(false); setActive(-1); }
  };

  async function gsearch(val: string) {
    try {
      const { AutocompleteSuggestion } = placesLib.current;
      const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions({ input: val, sessionToken: token.current, includedRegionCodes: ['au'] });
      const list = (suggestions || []).filter((s: any) => s.placePrediction)
        .map((s: any) => ({ label: s.placePrediction.text?.toString?.() ?? String(s.placePrediction.text ?? ''), prediction: s.placePrediction }));
      setOpts(list); setShow(list.length > 0); setActive(-1);
      // Google answered but had nothing. Say so rather than leaving an empty box.
      if (!list.length) setErr('No matching addresses. Type the address into the fields below.');
    } catch { rsearch(val); } // a live Google error falls back to the register
  }

  async function rsearch(val: string) {
    try {
      const r = await api.quickFindAddress(val);
      setOpts(r.map((x: any) => ({ label: x.label, parts: { line1: [x.numberPart, x.streetLabel].filter(Boolean).join(' ') } })));
      setShow(true); setActive(-1);
      setErr(r.length ? null : 'No matching addresses in the council register. Type the address into the fields below.');
    } catch (e: any) {
      setOpts([]); setShow(false);
      setErr(`Address search failed. ${e?.message || ''} Type the address into the fields below.`.trim());
    }
  }

  async function pick(o: { prediction?: any; parts?: PostalParts }) {
    setShow(false); setActive(-1); setErr(null);
    if (o.prediction) {
      try {
        const place = o.prediction.toPlace();
        await place.fetchFields({ fields: ['addressComponents', 'formattedAddress'] });
        const comps: any[] = place.addressComponents || [];
        const get = (t: string, short = false) => { const c = comps.find((x) => (x.types || []).includes(t)); return c ? (short ? (c.shortText ?? c.short_name) : (c.longText ?? c.long_name)) : ''; };
        const streetNo = get('street_number'); const route = get('route'); const sub = get('subpremise');
        const locality = get('locality') || get('postal_town') || get('administrative_area_level_2');
        const state = get('administrative_area_level_1', true); const postcode = get('postal_code');
        const line1 = `${sub ? sub + '/' : ''}${streetNo}${streetNo && route ? ' ' : ''}${route}`.trim();
        onPick({ line1, suburb: locality, state, postcode });
        setQ(place.formattedAddress || line1);
        token.current = new placesLib.current.AutocompleteSessionToken();
        return;
      } catch (e: any) {
        // A Google prediction carries no `parts`, so the old fall-through did
        // absolutely nothing: the user picked a suggestion and the fields stayed
        // empty with no explanation at all.
        setErr(`That address could not be retrieved from Google. ${e?.message || ''} Type it into the fields below.`.trim());
      }
    }
    if (o.parts) { onPick(o.parts); setQ(o.parts.line1 || ''); }
  }

  return (
    <div className="lg-field lg-postal-address-lookup__box">
      <label className="lg-label">Quick find postal address <span className="lg-text-muted lg-fw-400">— type an address and pick it to fill the fields</span></label>
      <input className="lg-input lg-postal-address-lookup__input" value={q}
        role="combobox" aria-expanded={show && opts.length > 0} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        onChange={(e) => search(e.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => opts.length && setShow(true)}
        onBlur={() => setTimeout(() => setShow(false), 150)}
        placeholder="e.g. 103 Union Street, Armidale NSW" />
      {show && opts.length > 0 && (
        <FloatList id={listId} role="listbox" aria-label="Address suggestions"
          className="lg-postal-address-lookup__floatlist-i1" maxHeight={240}>
          {opts.map((o, i) => (
            <div key={i} id={`${listId}-${i}`} role="option" aria-selected={i === active}
              className={`lg-menu-item ${((i === active)) ? 'lg-postal-address-lookup__div-i2--v1a' : ''}`}
              onMouseDown={() => pick(o)} onMouseEnter={() => setActive(i)}>{o.label}</div>
          ))}
        </FloatList>
      )}
      {googleReady && <div className="lg-hint lg-text-muted" >Address suggestions by Google.</div>}
      {note && <div className="lg-hint lg-postal-address-lookup__box-2">{note}</div>}
      {err && <div className="lg-hint lg-text-danger" role="alert">{err}</div>}
    </div>
  );
}

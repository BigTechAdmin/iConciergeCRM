import { useEffect, useState } from 'react';
import { GisLayersPanel, MapSelection } from './GisLayers';
import { SmsSettingsPanel } from './SmsSettingsPanel';
import { M365SettingsPanel } from './M365SettingsPanel';
import { api } from './api';
import { ensureGoogle, getPlacesLib } from './MapView';
import { useFlash } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import './styles/screens/batch6.css';

const PROVIDERS = [
  { v: 'register', l: 'Internal register (default)', hint: 'Use the Streets/Suburbs register — populated from your GIS via import/sync.' },
  { v: 'arcgis', l: 'Esri ArcGIS REST geocoder', hint: 'A published ArcGIS GeocodeServer URL (…/GeocodeServer). The system calls findAddressCandidates.' },
  { v: 'intramaps', l: 'IntraMaps / REST search', hint: 'An IntraMaps (or other) REST search URL. Use {q} where the search text goes, or it is appended as ?q=' },
  { v: 'generic', l: 'Generic REST endpoint', hint: 'Any REST endpoint returning address candidates (array, or results/candidates/features).' },
];

/** Administration screen to configure the council's GIS address integration. */

export function GisSettings() {
  const [enabled, setEnabled] = useState(false);
  const [provider, setProvider] = useState('register');
  const [url, setUrl] = useState('');
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');
  const [busy, setBusy] = useState(false);
  const [testQ, setTestQ] = useState('100 George St');
  const [testOut, setTestOut] = useState<string | null>(null);
  // Google Maps
  const [googleKey, setGoogleKey] = useState('');
  const [googleOn, setGoogleOn] = useState(false);
  const [savingG, setSavingG] = useState(false);
  const [gTest, setGTest] = useState<string | null>(null);
  // Build 46: where the OpenStreetMap-style maps take their tiles from.
  const [tileUrl, setTileUrl] = useState('');
  const [tileAttr, setTileAttr] = useState('');
  const [savingT, setSavingT] = useState(false);
  // Australia Post
  const [apOn, setApOn] = useState(false);
  const [apProvider, setApProvider] = useState('none');
  const [apUrl, setApUrl] = useState('');
  const [apKey, setApKey] = useState('');
  const [savingAp, setSavingAp] = useState(false);
  const [apTestQ, setApTestQ] = useState('');
  const [apTestOut, setApTestOut] = useState<string | null>(null);

  useEffect(() => { api.gisSettings().then((g) => { setEnabled(!!g.enabled); setProvider(g.provider || 'register'); setUrl(g.url || ''); }).catch((e) => setFlash(String(e.message || e), 'fail')); }, []);
  /* THE FALLBACK-THAT-GETS-WRITTEN SHAPE. Each of these reads the council's
     real settings into a form whose Save writes the form back. Swallowed, a
     failed read left the form holding this component's own defaults: Google
     off with a blank key, Australia Post off with no endpoint. Pressing Save
     then wrote that over a working configuration. Each section now keeps its
     own load failure, states it, and refuses to save until the real settings
     are in front of the person deciding. (Email was the third, and the worst,
     because its default turned the council's mail OFF. It has moved to
     Administration -> Templates -> Email account and carries the same rule.) */
  const [gLoadErr, setGLoadErr] = useState<string | null>(null);
  const [apLoadErr, setApLoadErr] = useState<string | null>(null);
  useEffect(() => { api.mapsSettings().then((m) => { setGoogleKey(m.googleApiKey || ''); setGoogleOn(m.provider === 'google'); setTileUrl(m.tileUrl || ''); setTileAttr(m.tileAttribution || ''); setGLoadErr(null); }).catch((e: any) => setGLoadErr(`The map settings could not be read, so what is shown below is the default rather than this council's. Saving would overwrite the real ones, so saving is switched off until they load. ${e?.message || String(e)}`.trim())); }, []);
  useEffect(() => { api.auspostSettings().then((a) => { setApOn(!!a.enabled); setApProvider(a.provider || 'none'); setApUrl(a.apiUrl || ''); setApKey(a.apiKey || ''); setApLoadErr(null); }).catch((e: any) => setApLoadErr(`The Australia Post settings could not be read, so what is shown below is the default rather than this council's. Saving would overwrite the real ones, so saving is switched off until they load. ${e?.message || String(e)}`.trim())); }, []);

  async function saveAuspost() {
    setSavingAp(true); setFlash(null);
    try {
      await api.updateAuspostSettings({ enabled: apOn, provider: apProvider, apiUrl: apUrl.trim(), apiKey: apKey.trim() });
      setFlash('Australia Post settings saved.');
    } catch (e: any) { setFlash(e.message || String(e), 'fail'); } finally { setSavingAp(false); }
  }
  async function testAuspost() {
    setApTestOut('Checking…'); setFlash(null);
    try {
      const r = await api.auspostValidate(apTestQ);
      if (r.status === 'unconfigured') setApTestOut(r.note || 'Not connected yet.');
      else if (r.status === 'valid') setApTestOut(`✓ Matched — DPID ${r.dpid} (via ${r.provider})\n${r.canonical || ''}`);
      else setApTestOut(`✗ ${r.error || 'No match'} (via ${r.provider})`);
    } catch (e: any) { setApTestOut(null); setFlash(e.message || String(e), 'fail'); }
  }

  async function saveTiles() {
    setSavingT(true); setFlash(null);
    try { await api.updateMapsSettings({ tileUrl: tileUrl.trim(), tileAttribution: tileAttr.trim() }); setFlash(tileUrl.trim() ? 'Map tiles will come from the address you set. Reload the app to pick it up.' : 'Map tiles will come from tile.openstreetmap.org.'); }
    catch (e: any) { setFlash(e.message || String(e), 'fail'); } finally { setSavingT(false); }
  }
  async function saveGoogle() {
    setSavingG(true); setFlash(null);
    try {
      await api.updateMapsSettings({ googleApiKey: googleKey.trim(), provider: googleOn ? 'google' : 'osm' });
      setFlash(googleOn && googleKey.trim() ? 'Google Maps is the default map for every map in the system. Reload the app to pick it up, and press Test key to check Google accepts the key for map tiles.' : googleOn ? 'Google Maps is chosen, but there is no key yet, so the maps use OpenStreetMap until one is saved.' : 'OpenStreetMap is the default map.');
    } catch (e: any) { setFlash(e.message || String(e), 'fail'); } finally { setSavingG(false); }
  }
  // Live diagnostic: load Google with the entered key and actually run an address
  // search, so we surface Google's exact reason instead of a generic failure.
  async function testGoogle() {
    const key = googleKey.trim();
    if (!key) { setGTest('Enter a key first.'); return; }
    setGTest('Testing the key…');
    /* Build 53: two checks, each reported on its own line, so one failing does not
       hide the other. The address search runs in this browser with the key above;
       the map tiles run on the council's server with the SAVED key (save first). */
    let addr: string;
    try {
      const g = await ensureGoogle(key);
      const lib = await getPlacesLib(g);
      const { suggestions } = await lib.AutocompleteSuggestion.fetchAutocompleteSuggestions({ input: '1 George Street Sydney', includedRegionCodes: ['au'] });
      const n = (suggestions || []).length;
      const first = n ? (suggestions[0].placePrediction?.text?.toString?.() || '') : '';
      addr = n ? `✓ Address search works: ${n} suggestion${n === 1 ? '' : 's'} returned${first ? ` (for example ${first})` : ''}.` : '✓ Connected, but no suggestions came back for the test address.';
    } catch (e: any) { addr = `✗ Address search: ${e?.message || e}`; }
    const t = await api.mapTilesTest().catch((e: any) => ({ ok: false, message: e?.message || String(e) }));
    setGTest(`${addr}\n${t.ok ? '✓' : '✗'} Map tiles: ${t.message}`);
  }

  async function save() {
    setBusy(true); setFlash(null);
    try { await api.updateGisSettings({ enabled, provider, url }); setFlash('GIS settings saved.'); }
    catch (e: any) { setFlash(e.message || String(e), 'fail'); } finally { setBusy(false); }
  }
  async function test() {
    setTestOut('Searching…'); setFlash(null);
    try {
      const r = await api.gisSearch(testQ);
      const lines = (r.candidates || []).slice(0, 8).map((c) => `• ${c.label}${c.lat ? `  (${c.lat.toFixed?.(5)}, ${c.lng?.toFixed?.(5)})` : ''}`);
      setTestOut(`Provider used: ${r.provider}${r.error ? `  — live call failed (${r.error}), fell back to register` : ''}\n${lines.join('\n') || '(no matches)'}`);
    } catch (e: any) { setTestOut(null); setFlash(e.message || String(e), 'fail'); }
  }

  const cur = PROVIDERS.find((p) => p.v === provider);

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'GIS Integration')} />
      <div className="lg-fs-md lg-gis-settings__card">
        Connect the council's GIS so property addresses can be searched from it. Addresses are also held in the Streets/Suburbs register, which your GIS can populate via import/sync.
      </div>
      {flashRegion}

      <div className="lg-p-4 lg-gis-settings__col">
        {/* Google Maps — powers the address typeahead + map pin */}
        <div className="lg-p-4 lg-mb-5 lg-gis-settings__card-2">
          <div className="lg-fw-700 lg-text-brand lg-mb-1">Google Maps</div>
          {gLoadErr && <div className="lg-err" role="alert">{gLoadErr}</div>}
          <div className="lg-hint lg-mb-3" >
            Paste your Google Maps API key to power address suggestions and the map. The key needs
            <b> Maps JavaScript API</b>, <b>Places API (New)</b> and <b>Map Tiles API</b> enabled (the last draws Google Maps on every map, through the council's server), and should be restricted to your site and the server's address.
          </div>
          <div className="lg-field">
            <label className="lg-label">Google Maps API key</label>
            <input className="lg-input" value={googleKey} onChange={(e) => setGoogleKey(e.target.value)} placeholder="AIza…" autoComplete="off" spellCheck={false} />
          </div>
          {/* Build 51 (Changes v14): the default map is a CHOICE, made here and on
              Integrations, not a tick box that greys itself out. Choosing Google
              with no key saved says so, and the maps stay on OpenStreetMap until
              one is. */}
          <fieldset className="lg-gis-settings__provider lg-mb-3">
            <legend className="lg-label">Default map and address search</legend>
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base"><input type="radio" name="gis-map-provider" checked={googleOn} onChange={() => setGoogleOn(true)} /> Google Maps</label>
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base"><input type="radio" name="gis-map-provider" checked={!googleOn} onChange={() => setGoogleOn(false)} /> OpenStreetMap (free, no key)</label>
            {googleOn && !googleKey.trim() && <div className="lg-hint lg-text-danger" role="alert">Google Maps needs its API key above. Until a key is saved, the maps use OpenStreetMap.</div>}
          </fieldset>
          <div className="lg-flex lg-justify-end lg-gap-2">
            <button className="lg-btn--ghost" onClick={testGoogle}>Test key</button>
            <button className="lg-btn" disabled={savingG || !!gLoadErr} onClick={saveGoogle}>{savingG ? 'Saving…' : 'Save map settings'}</button>
          </div>
          {gTest && <pre className="lg-mt-3 lg-p-3 lg-fs-md lg-pre-wrap lg-gis-settings__pre">{gTest}</pre>}
          <div className="lg-hint lg-mt-2" >“Test key” actually runs a Google address search with the key above and reports exactly what Google says — the fastest way to find a misconfiguration. When Google is off (or the key is blank) the system uses the free OpenStreetMap map and your own street register for addresses.</div>
        </div>

        {/* Build 46 (Changes for Claude version 11): the map tiles when Google is not used. */}
        <div className="lg-p-4 lg-mb-5 lg-gis-settings__card-2">
          <div className="lg-fw-700 lg-text-brand lg-mb-1">Map tiles</div>
          {gLoadErr && <div className="lg-err" role="alert">{gLoadErr}</div>}
          <div className="lg-hint lg-mb-3">Without Google, the maps use OpenStreetMap tiles from tile.openstreetmap.org. That is a volunteer service which blocks heavy use and any page that does not say which site it is. For everyday council use, give the address of the council&rsquo;s own tile server or a tile provider here.</div>
          <div className="lg-field">
            <label className="lg-label" htmlFor="gis-tiles">Tile address (optional)</label>
            <input id="gis-tiles" className="lg-input" value={tileUrl} onChange={(e) => setTileUrl(e.target.value)} placeholder="https://tiles.council.nsw.gov.au/{z}/{x}/{y}.png" autoComplete="off" spellCheck={false} />
            <div className="lg-hint">Starts with https:// and contains {'{z}'}, {'{x}'} and {'{y}'}. Leave empty for tile.openstreetmap.org.</div>
          </div>
          <div className="lg-field">
            <label className="lg-label" htmlFor="gis-tiles-attr">Credit shown on the map</label>
            <input id="gis-tiles-attr" className="lg-input" value={tileAttr} onChange={(e) => setTileAttr(e.target.value)} placeholder="© OpenStreetMap contributors" />
          </div>
          <div className="lg-flex lg-justify-end"><button className="lg-btn" title={gLoadErr ? 'The map settings did not load, so saving is off.' : undefined} disabled={savingT || !!gLoadErr} onClick={saveTiles}>{savingT ? 'Saving…' : 'Save tile settings'}</button></div>
        </div>

        {/* Australia Post — postal address validation + mail-out barcodes */}
        <div className="lg-p-4 lg-mb-5 lg-gis-settings__card-2">
          <div className="lg-fw-700 lg-text-brand lg-mb-1">Australia Post address validation</div>
          {apLoadErr && <div className="lg-err" role="alert">{apLoadErr}</div>}
          <div className="lg-hint lg-mb-3" >
            Validate customer <b>postal addresses</b> against Australia Post and generate the 4-State Customer Barcode for
            mail-outs. This needs an <b>AMAS-certified</b> data source — Australia Post’s own API or a certified provider
            (e.g. DataTools, Melissa). Enter that provider’s endpoint below; without it, validation stays off and no DPIDs are invented.
          </div>
          <div className="lg-field">
            <label className="lg-label">Provider</label>
            <select className="lg-input" value={apProvider} onChange={(e) => setApProvider(e.target.value)}>
              <option value="none">— none (off) —</option>
              <option value="auspost">Australia Post API</option>
              <option value="datatools">DataTools (AMAS-certified)</option>
              <option value="generic">Generic AMAS-certified REST endpoint</option>
            </select>
          </div>
          <div className="lg-field">
            <label className="lg-label">Validation endpoint URL</label>
            <input className="lg-input" value={apUrl} onChange={(e) => setApUrl(e.target.value)} placeholder="https://api.provider.com/address/validate" autoComplete="off" spellCheck={false} />
          </div>
          <div className="lg-field">
            <label className="lg-label">API key</label>
            <input className="lg-input" value={apKey} onChange={(e) => setApKey(e.target.value)} placeholder="provider API key" autoComplete="off" spellCheck={false} />
          </div>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-mb-3">
            <input type="checkbox" checked={apOn} onChange={(e) => setApOn(e.target.checked)} disabled={apProvider === 'none' || !apUrl.trim()} />
            Turn on Australia Post validation {(apProvider === 'none' || !apUrl.trim()) ? '(choose a provider and endpoint first)' : ''}
          </label>
          <div className="lg-flex lg-justify-end">
            <button className="lg-btn" disabled={savingAp || !!apLoadErr} onClick={saveAuspost}>{savingAp ? 'Saving…' : 'Save Australia Post settings'}</button>
          </div>
          <div className="lg-flex lg-gap-2 lg-items-end lg-mt-3">
            <div className="lg-flex-1"><label className="lg-label">Test an address</label><input className="lg-input lg-mb-0" value={apTestQ} onChange={(e) => setApTestQ(e.target.value)} placeholder="e.g. 111 Bourke St Melbourne VIC 3000" /></div>
            <button className="lg-btn--ghost" onClick={testAuspost}>Check</button>
          </div>
          {apTestOut && <pre className="lg-mt-3 lg-p-3 lg-fs-md lg-pre-wrap lg-gis-settings__pre">{apTestOut}</pre>}
          <div className="lg-hint lg-mt-2" >Barcodes are produced to the published 4-State spec, but must pass Australia Post <b>AMAS certification</b> before lodging discounted mail.</div>
        </div>

        {/* The council's EMAIL ACCOUNT used to be configured here, between the
            Esri geocoder and the Australia Post barcodes, because this screen
            happened to be where the first outbound integration was built.
            Nobody setting up email would ever look for it here. It now sits
            beside the wording it carries, on Administration -> Templates, and
            it is the same settings read and written through the same API -
            there is one place to configure the council's email, not two that
            can disagree. A pointer is left because somebody will come here. */}
        <div className="lg-p-4 lg-mb-5 lg-fs-md lg-gis-settings__card-2">
          <div className="lg-fw-700 lg-text-brand lg-mb-1">Email</div>
          Email sending moved to <b>Administration &rarr; Templates &rarr; Email account</b>, beside the
          wording it carries, so the notices and the account that sends them are set up in one place.
        </div>

        <div className="lg-fw-700 lg-text-brand lg-mb-2">Council GIS geocoder (optional)</div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-mb-4">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Enable live GIS address search
        </label>

        <div className="lg-field">
          <label className="lg-label">Provider</label>
          <select className="lg-input" value={provider} onChange={(e) => setProvider(e.target.value)}>
            {PROVIDERS.map((p) => <option key={p.v} value={p.v}>{p.l}</option>)}
          </select>
          {cur && <div className="lg-hint">{cur.hint}</div>}
        </div>

        {provider !== 'register' && (
          <div className="lg-field">
            <label className="lg-label">Service URL</label>
            <input className="lg-input" value={url} onChange={(e) => setUrl(e.target.value)}
              placeholder={provider === 'arcgis' ? 'https://gis.council.nsw.gov.au/arcgis/rest/services/Locators/Address/GeocodeServer' : 'https://gis.council.nsw.gov.au/intramaps/api/search?term={q}'} />
          </div>
        )}

        <div className="lg-flex lg-justify-end">
          <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</button>
        </div>

        <div className="lg-gis-settings__box" />
        <div className="lg-fw-700 lg-text-brand lg-mb-2">Test the connection</div>
        <div className="lg-flex lg-gap-2 lg-items-end">
          <div className="lg-flex-1"><label className="lg-label">Sample address</label><input className="lg-input lg-mb-0" value={testQ} onChange={(e) => setTestQ(e.target.value)} /></div>
          {/* Not a search — it probes the configured geocoder with one sample
              address to prove the connection works. "Search" is the word this
              product uses for finding rows in a list, so it should not also mean
              "call a third-party service once" on a settings screen. */}
          <button className="lg-btn--ghost" onClick={test}>Test lookup</button>
        </div>
        {testOut && <pre className="lg-mt-3 lg-p-3 lg-fs-md lg-pre-wrap lg-gis-settings__pre-2">{testOut}</pre>}
        <div className="lg-hint lg-mt-2" >Save first, then test. If a live provider call fails, the system automatically falls back to the register so address entry keeps working.</div>
        <GisLayersPanel canEdit />
        <MapSelection />
        <SmsSettingsPanel />
        <M365SettingsPanel />
      </div>
    </div>
  );
}

/* ---- THE DEFAULT MAP, FROM INTEGRATIONS (build 51, Changes v14) ------------
   The same choice as GIS Integration's, offered where an administrator looks
   for it first: Google Maps or OpenStreetMap, with what the maps actually show
   now and why. The key itself is entered on GIS Integration. */
export function MapProviderSetting({ onOpenGis }: { onOpenGis?: () => void }) {
  const [m, setM] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { api.mapsSettings().then(setM).catch((e: any) => setErr(e?.message || String(e))); }, []);
  if (err) return <div className="lg-err" role="alert">The map settings could not be read. {err}</div>;
  if (!m) return <div className="lg-text-muted">Loading…</div>;
  const hasKey = !!String(m.googleApiKey || '').trim();
  const choose = async (provider: 'google' | 'osm') => {
    setErr(null); setMsg(null);
    try { const r = await api.updateMapsSettings({ provider }); setM(r || { ...m, provider }); setMsg(provider === 'google' ? (hasKey ? 'Google Maps is the default map. Reload the app to pick it up.' : 'Google Maps is chosen. Enter its API key on GIS Integration; until then the maps use OpenStreetMap.') : 'OpenStreetMap is the default map. Reload the app to pick it up.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  };
  const effective = m.provider === 'google' && hasKey ? 'Google Maps' : 'OpenStreetMap';
  return (
    <div className="lg-p-4 lg-gis-settings__card-2">
      <fieldset className="lg-gis-settings__provider">
        <legend className="lg-fw-700 lg-text-brand">Default map and address search</legend>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base"><input type="radio" name="hub-map-provider" checked={m.provider === 'google'} onChange={() => choose('google')} /> Google Maps{hasKey ? ' (a key is saved)' : ' (needs an API key)'}</label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base"><input type="radio" name="hub-map-provider" checked={m.provider !== 'google'} onChange={() => choose('osm')} /> OpenStreetMap (free, no key)</label>
      </fieldset>
      <div className="lg-fs-md lg-mt-2" role="status">The maps show {effective} now.{m.provider === 'google' && !hasKey ? ' Google is chosen but no key is saved yet.' : ''}</div>
      {msg && <div className="lg-fs-md lg-mt-1">{msg}</div>}
      {onOpenGis && <button type="button" className="lg-btn--ghost lg-mt-3" onClick={onOpenGis}>Open GIS Integration (the key, map tiles and live GIS)</button>}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { api, gisLayers, saveGisLayer, removeGisLayer, gisLayerFeatures, gisSelect, gisSync, openModule } from './api';
import { PURPLE, fmtDate, tokenHex } from './ui';
import { ensureLeaflet, osmTileUrl, osmAttribution } from './MapView';
import { PasswordInput } from './PasswordInput';
import './styles/screens/batch4.css';

/* =============================================================================
 * THE COUNCIL'S ARCGIS LAYERS, AND SELECTING BY DRAWN AREA
 * (WP14.03, WP14.06, WP14.10, WP14.11; migration 0344)
 * ========================================================================== */

const EMPTY = { key: '', name: '', url: '', kind: 'property', linkTo: '', linkField: '', token: '', showOnMap: true, pullLocation: false, writeback: {} as Record<string, string>, isActive: true };
const LINKS: Record<string, Array<[string, string]>> = {
  property: [['property_number', 'Property number'], ['assessment_number', 'Rate assessment number'], ['lpi_lot_id', 'LPI lot']],
  asset: [['asset_number', 'Asset number']],
  other: [],
};

export function GisLayersPanel({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [f, setF] = useState<any | null>(null);
  const [wbField, setWbField] = useState(''); const [wbValue, setWbValue] = useState('');
  const load = () => gisLayers().then((x) => { setErr(null); setD(x); }).catch((e) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, []);

  async function save() {
    try { await saveGisLayer({ ...f, linkTo: f.linkTo || null }); setF(null); setNote('Layer saved.'); await load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  async function sync(key: string, direction: 'pull' | 'push', dryRun: boolean) {
    try { const r = await gisSync(key, direction, dryRun); setNote(r.note); await load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <div className="lg-p-4 lg-mt-4 lg-gis-layers__panel-card">
      <div className="lg-fw-700 lg-text-brand lg-mb-1">ArcGIS layers</div>
      <div className="lg-hint lg-mb-3" >
        Each of the council's feature layers, read live when a map is drawn or an area is selected. Join a layer to iConciergeCRM on the
        attribute that holds the property, assessment, lot or asset number, and each feature on the map becomes the record it is.
        A pull moves locations from the GIS into iConciergeCRM; a push writes chosen property or asset fields into the layer. Nothing about
        a person is ever written to the GIS.
      </div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {note && <div role="status" className="lg-mb-2">{note}</div>}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Layer</th><th className="lg-th--last">Kind</th><th className="lg-th--last">Joined on</th><th className="lg-th--last">Last sync</th><th className="lg-th--last" /></tr></thead>
        <tbody>
          {(!d || d.layers.length === 0) && <tr><td colSpan={5} className="lg-td lg-empty">No layers are set up yet.</td></tr>}
          {d?.layers.map((l: any) => (
            <tr key={l.key}>
              <td className="lg-td"><b>{l.name}</b><div className="lg-fs-sm lg-text-muted">{l.url}{l.hasToken ? ' (token held)' : ''}</div></td>
              <td className="lg-td">{l.kind}</td>
              <td className="lg-td">{l.linkTo ? `${l.linkField} = ${l.linkTo.replace(/_/g, ' ')}` : 'Not joined'}</td>
              <td className="lg-td">{l.lastSyncAt ? `${fmtDate(l.lastSyncAt)}. ${l.lastSyncNote || ''}` : 'Never'}</td>
              <td className="lg-td lg-nowrap" >
                {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setF({ ...EMPTY, ...l, linkTo: l.linkTo || '', linkField: l.linkField || '', token: '' })}>Edit</button>}{' '}
                {canEdit && l.pullLocation && <button type="button" className="lg-btn--ghost" onClick={() => sync(l.key, 'pull', true)}>Check pull</button>}{' '}
                {canEdit && l.pullLocation && <button type="button" className="lg-btn--ghost" onClick={() => sync(l.key, 'pull', false)}>Pull locations</button>}{' '}
                {canEdit && Object.keys(l.writeback || {}).length > 0 && <button type="button" className="lg-btn--ghost" onClick={() => sync(l.key, 'push', true)}>Check push</button>}{' '}
                {canEdit && Object.keys(l.writeback || {}).length > 0 && <button type="button" className="lg-btn--ghost" onClick={() => sync(l.key, 'push', false)}>Push to GIS</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit && !f && <button type="button" className="lg-btn lg-mt-3" onClick={() => setF({ ...EMPTY })}>Add a layer</button>}
      {f && (
        <div role="dialog" aria-label="Map layer" className="lg-p-3 lg-mt-3 lg-gis-layers__panel-card-2">
          <div className="lg-flex lg-gap-3 lg-wrap">
            <div className="lg-gis-layers__w140"><label className="lg-label" htmlFor="gl-key">Key</label><input id="gl-key" className="lg-input" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value.toLowerCase() })} placeholder="parcels" /></div>
            <div className="lg-flex-1 lg-gis-layers__div-i1"><label className="lg-label" htmlFor="gl-name">Name</label><input id="gl-name" className="lg-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Cadastre" /></div>
            <div className="lg-gis-layers__w140"><label className="lg-label" htmlFor="gl-kind">Kind</label>
              <select id="gl-kind" className="lg-input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value, linkTo: '', writeback: {} })}>
                <option value="property">Property</option><option value="asset">Asset</option><option value="other">Other</option>
              </select></div>
          </div>
          <label className="lg-label" htmlFor="gl-url">Layer address</label>
          <input id="gl-url" className="lg-input" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://gis.council.wa.gov.au/arcgis/rest/services/Cadastre/FeatureServer/0" />
          <div className="lg-flex lg-gap-3 lg-wrap">
            <div className="lg-gis-layers__w220"><label className="lg-label" htmlFor="gl-link">Joined to iConciergeCRM on</label>
              <select id="gl-link" className="lg-input" value={f.linkTo} onChange={(e) => setF({ ...f, linkTo: e.target.value })}>
                <option value="">Not joined</option>{LINKS[f.kind].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select></div>
            {f.linkTo && <div className="lg-gis-layers__w200"><label className="lg-label" htmlFor="gl-field">Layer attribute holding it</label><input id="gl-field" className="lg-input" value={f.linkField} onChange={(e) => setF({ ...f, linkField: e.target.value })} placeholder="PROPNUM" /></div>}
            <div className="lg-flex-1 lg-gis-layers__div-i1"><label className="lg-label" htmlFor="gl-token">Token {f.hasToken ? '(leave blank to keep the one held)' : ''}</label><PasswordInput id="gl-token" type="password" autoComplete="off" className="lg-input" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} /></div>
          </div>
          <div className="lg-flex lg-gap-4 lg-wrap lg-gis-layers__panel-box">
            <label className="lg-fs-md"><input type="checkbox" checked={f.showOnMap} onChange={(e) => setF({ ...f, showOnMap: e.target.checked })} /> Show on maps</label>
            {f.linkTo && <label className="lg-fs-md"><input type="checkbox" checked={f.pullLocation} onChange={(e) => setF({ ...f, pullLocation: e.target.checked })} /> iConciergeCRM takes its locations from this layer</label>}
            <label className="lg-fs-md"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> In use</label>
            {f.hasToken && <label className="lg-fs-md"><input type="checkbox" checked={!!f.clearToken} onChange={(e) => setF({ ...f, clearToken: e.target.checked })} /> Remove the token</label>}
          </div>
          {f.linkTo && f.kind !== 'other' && (
            <div>
              <div className="lg-fs-md lg-fw-600">Written into the GIS by a push</div>
              {Object.entries(f.writeback || {}).map(([g, l]: any) => (
                <div key={g} className="lg-fs-md">{g} takes {d?.writable?.[f.kind]?.find((x: any) => x.field === l)?.label || l}{' '}
                  <button type="button" className="lg-btn--ghost lg-gis-layers__panel-button" onClick={() => { const w = { ...f.writeback }; delete w[g]; setF({ ...f, writeback: w }); }}>Remove</button></div>
              ))}
              <div className="lg-flex lg-gap-2 lg-items-center lg-mt-1">
                <input aria-label="Layer attribute" className="lg-filter-input lg-gis-layers__w160" value={wbField} onChange={(e) => setWbField(e.target.value)} placeholder="Layer attribute" />
                <select aria-label="iConciergeCRM field" value={wbValue} onChange={(e) => setWbValue(e.target.value)}>
                  <option value="">Choose the iConciergeCRM field</option>
                  {(d?.writable?.[f.kind] || []).map((x: any) => <option key={x.field} value={x.field}>{x.label}</option>)}
                </select>
                <button type="button" className="lg-btn--ghost" onClick={() => { if (!wbField.trim() || !wbValue) { setErr('Name the layer attribute and choose the iConciergeCRM field it takes.'); return; } setF({ ...f, writeback: { ...f.writeback, [wbField.trim()]: wbValue } }); setWbField(''); setWbValue(''); }}>Add</button>
              </div>
            </div>
          )}
          <div className="lg-flex lg-gap-2 lg-mt-3">
            <button type="button" className="lg-btn" onClick={save}>Save layer</button>
            {d?.layers.some((l: any) => l.key === f.key) && <button type="button" className="lg-btn--ghost" onClick={async () => { try { await removeGisLayer(f.key); setF(null); await load(); } catch (e: any) { setErr(e?.message || String(e)); } }}>Remove layer</button>}
            <button type="button" className="lg-btn--ghost" onClick={() => setF(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

const NAV: Record<string, string> = { properties: 'property', assets: 'assets', applications: 'planning', requests: 'servicerequests' };
const LABEL: Record<string, string> = { properties: 'Properties', assets: 'Assets', applications: 'Development and building applications', requests: 'Service requests' };

/** Draw an area by clicking its corners; LGERP returns everything inside it. */
/** A map to draw an area on by clicking its corners. Shared by Select by area
 *  and the bulk update of property data (build 36), so there is one way to draw
 *  an area in the product. `onMap` hands the Leaflet map to a caller that draws
 *  more on it. */
export function AreaMap({ pts, setPts, onMap, onError, className }: { pts: Array<[number, number]>; setPts: (f: (p: Array<[number, number]>) => Array<[number, number]>) => void;
  onMap?: (m: any) => void; onError?: (m: string) => void; className?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<any>(null);
  const shape = useRef<any>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const cfg = await api.config();
        const L = await ensureLeaflet();
        if (!live || !el.current || map.current) return;
        const c = cfg?.maps?.defaultCenter || { lat: -30.52, lng: 151.66 };
        map.current = L.map(el.current).setView([c.lat, c.lng], cfg?.maps?.defaultZoom || 15);
        L.tileLayer(osmTileUrl(), { attribution: osmAttribution(), maxZoom: 19 }).addTo(map.current);
        map.current.on('click', (e: any) => setPts((p) => [...p, [e.latlng.lat, e.latlng.lng]]));
        onMap?.(map.current);
      } catch (e: any) { if (live) onError?.(e?.message || String(e)); }
    })();
    return () => { live = false; try { map.current?.remove(); } catch { /* gone */ } map.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const L = (window as any).L; if (!L || !map.current) return;
    if (shape.current) { map.current.removeLayer(shape.current); shape.current = null; }
    if (pts.length >= 2) shape.current = L.polygon(pts, { color: PURPLE, weight: 2, fillOpacity: 0.1 }).addTo(map.current);
  }, [pts]);
  return <div ref={el} className={className || 'lg-gis-layers__map-selection-card'} aria-label="Map for drawing an area" />;
}

export function MapSelection({ onBulkUpdate }: { onBulkUpdate?: (propertyIds: string[]) => void } = {}) {
  const map = useRef<any>(null);
  const overlays = useRef<any[]>([]);
  const [pts, setPts] = useState<Array<[number, number]>>([]);
  const [layers, setLayers] = useState<any[]>([]);
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    gisLayers().then((ls: any) => setLayers(ls.layers.filter((l: any) => l.isActive && l.showOnMap))).catch(() => setLayers([]));
  }, []);

  async function drawLayers() {
    const L = (window as any).L; if (!L || !map.current) return;
    overlays.current.forEach((o) => map.current.removeLayer(o)); overlays.current = [];
    const b = map.current.getBounds();
    const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((x: number) => x.toFixed(6)).join(',');
    for (const l of layers.filter((x) => shown[x.key])) {
      try {
        const fc = await gisLayerFeatures(l.key, bbox);
        const o = L.geoJSON(fc, {
          pointToLayer: (_f: any, ll: any) => L.circleMarker(ll, { radius: 5, color: tokenHex('--lg-map-point') }),
          onEachFeature: (feat: any, layer: any) => {
            const r = feat.properties?._lgerp;
            layer.bindTooltip(r ? `${r.ref} ${r.label || ''}` : `${l.name}: not in iConciergeCRM`);
          },
        }).addTo(map.current);
        overlays.current.push(o);
        if (fc.truncated) setErr(`${l.name} has more features here than one fetch returns. Zoom in to see them all.`);
      } catch (e: any) { setErr(e?.message || String(e)); }
    }
  }

  async function select() {
    if (pts.length < 3) { setErr('Click at least three corners on the map to draw the area.'); return; }
    try { setErr(null); setResult(await gisSelect(pts, Object.keys(shown).filter((k) => shown[k]))); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <div className="lg-p-4 lg-mt-4 lg-gis-layers__panel-card">
      <div className="lg-fw-700 lg-text-brand lg-mb-1">Select by area</div>
      <div className="lg-hint lg-mb-2" >Click the corners of an area on the map, then press Select. Everything you are allowed to see inside it is listed: properties, assets, applications and service requests, and the features of any layer ticked below.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-wrap lg-mb-2 lg-items-center">
        {layers.map((l) => <label key={l.key} className="lg-fs-md"><input type="checkbox" checked={!!shown[l.key]} onChange={(e) => setShown({ ...shown, [l.key]: e.target.checked })} /> {l.name}</label>)}
        {layers.length > 0 && <button type="button" className="lg-btn--ghost" onClick={drawLayers}>Show ticked layers here</button>}
        <button type="button" className="lg-btn" onClick={select}>Select</button>
        <button type="button" className="lg-btn--ghost" onClick={() => { setPts([]); setResult(null); }}>Clear the area</button>
        <span className="lg-fs-md lg-text-muted">{pts.length} corners</span>
      </div>
      <AreaMap pts={pts} setPts={setPts} onMap={(m) => { map.current = m; }} onError={setErr} />
      {result && (
        <div className="lg-mt-3">
          {(['properties', 'assets', 'applications', 'requests'] as const).filter((k) => result[k]).map((k) => (
            <div key={k} className="lg-mb-3">
              <div className="lg-flex lg-justify-between">
                <b>{LABEL[k]}: {result[k].length}</b>
                <span className="lg-flex lg-gap-2">
                  {k === 'properties' && result[k].length > 0 && onBulkUpdate && <button type="button" className="lg-btn--ghost lg-fs-md lg-gis-layers__map-selection-button" onClick={() => onBulkUpdate(result[k].map((r: any) => r.id))}>Bulk update these properties</button>}
                  {result[k].length > 0 && <button type="button" className="lg-btn--ghost lg-fs-md lg-gis-layers__map-selection-button" onClick={() => openModule(NAV[k])}>Open {LABEL[k].toLowerCase()}</button>}
                </span>
              </div>
              <div className="lg-fs-md lg-gis-layers__map-selection-box">{result[k].slice(0, 30).map((r: any) => `${r.ref}${r.label ? ` ${r.label}` : r.type ? ` ${r.type}` : ''}`).join('; ')}{result[k].length > 30 ? `; and ${result[k].length - 30} more` : ''}</div>
            </div>
          ))}
          {result.layers?.map((l: any) => <div key={l.key} className="lg-fs-md"><b>{l.name}</b>: {l.error ? l.error : `${l.count} features, ${l.records.length} of them iConciergeCRM records${l.truncated ? ' (more than one fetch returns)' : ''}.`}</div>)}
          {result.withheld?.length > 0 && <div className="lg-fs-md lg-text-muted lg-mt-2">Not shown, because your role does not open them: {result.withheld.join(', ').toLowerCase()}.</div>}
        </div>
      )}
    </div>
  );
}

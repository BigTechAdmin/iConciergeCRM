import { useEffect, useId, useRef, useState } from 'react';
import { useDialog } from './Dialog';
import { api } from './api';
import { brandHex, useFlash } from './ui';
import { money } from './RatesFunctions';
import { ensureLeaflet, LEAFLET_UNREACHABLE, osmTileUrl, osmAttribution } from './MapView';
import { readCsvFile } from './csv-encoding.mjs';
import { PasswordInput } from './PasswordInput';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

/* =============================================================================
 * WP10.15 and WP10.16: the asset register on a map, Asset Vision's lifecycle
 * data and ten year forecast, and the combined forecast that feeds the long
 * term financial plan.
 * ========================================================================== */
const COND_COLOR: Record<number, string> = { 1: 'var(--lg-success)', 2: 'var(--lg-olive-750)', 3: 'var(--lg-orange-700-4)', 4: 'var(--lg-red-550)', 5: 'var(--lg-red-650-6)' };
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);

/** Every asset with a location, coloured by condition, beside the register. */
export function AssetsMap({ classes, onOpen }: { classes: any[]; onOpen: (id: string) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<any>(null);
  const layer = useRef<any>(null);
  const [classId, setClassId] = useState('');
  const [points, setPoints] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [mapErr, setMapErr] = useState<string | null>(null);
  useEffect(() => { api.astMapPoints(classId || undefined).then((r) => { setPoints(r); setErr(null); }).catch((e: any) => setErr(e.message)); }, [classId]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const L = await ensureLeaflet();
        if (cancelled || !el.current) return;
        if (!map.current) {
          const cfg = await api.config().then((c: any) => c.maps).catch(() => null);
          const c0 = cfg?.defaultCenter || { lat: -33.87, lng: 151.21 };
          map.current = L.map(el.current).setView([c0.lat, c0.lng], cfg?.defaultZoom || 11);
          L.tileLayer(osmTileUrl(), { attribution: osmAttribution(), maxZoom: 19 }).addTo(map.current);
        }
        if (layer.current) layer.current.remove();
        layer.current = L.layerGroup().addTo(map.current);
        const bounds: any[] = [];
        for (const p of points) {
          const colour = COND_COLOR[Number(p.condition)] || brandHex();
          const m = L.circleMarker([p.lat, p.lng], { radius: 7, color: colour, fillColor: colour, fillOpacity: .85 })
            .bindTooltip(`${esc(p.assetNumber)} ${esc(p.name)}<br>${esc(p.className)}${p.condition ? `, condition ${esc(p.condition)}` : ''}`);
          m.on('click', () => onOpen(p.id));
          m.addTo(layer.current);
          bounds.push([p.lat, p.lng]);
        }
        if (bounds.length) map.current.fitBounds(bounds, { padding: [24, 24], maxZoom: 16 });
        setTimeout(() => map.current?.invalidateSize(), 100);
        setMapErr(null);
      } catch (e: any) {
        setMapErr(e?.message || LEAFLET_UNREACHABLE);
      }
    })();
    return () => { cancelled = true; };
  }, [points]);
  return (
    <div className="lg-mt-4">
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-2 lg-wrap">
        <label className="lg-fs-md">Class{' '}
          <select className="lg-input lg-inline-block lg-asset-vision__assets-map-select" value={classId} onChange={(e) => setClassId(e.target.value)}>
            <option value="">Every class</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <span className="lg-fs-md lg-text-muted">{points.length} asset{points.length === 1 ? '' : 's'} with a location. Colour is condition, from green (excellent) to red (very poor). Select a point to open the asset.</span>
      </div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {mapErr && <div className="lg-err" role="alert">{mapErr}</div>}
      <div ref={el} className="lg-asset-vision__assets-map-card" aria-label="Map of the assets on the register" />
    </div>
  );
}

/** The Asset Vision identifier on one asset. */
export function AssetExternalRef({ asset, canEdit, onSaved }: { asset: any; canEdit: boolean; onSaved: () => void }) {
  const [v, setV] = useState(asset.externalRef || '');
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  useEffect(() => { setV(asset.externalRef || ''); }, [asset.id, asset.externalRef]);
  async function save() {
    try { await api.astSetExternalRef(asset.id, v); setErr(null); setOk(true); onSaved(); } catch (e: any) { setErr(e.message); setOk(false); }
  }
  return (
    <div className="lg-asset-vision__asset-external-ref-box">
      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-mb-1">Asset Vision identifier</div>
      {canEdit ? (
        <div className="lg-flex lg-gap-2">
          <input className="lg-input lg-asset-vision__input-i1" value={v} onChange={(e) => { setV(e.target.value); setOk(false); }} placeholder="The identifier in Asset Vision" aria-label="Asset Vision identifier" />
          <button className="lg-btn--ghost" onClick={save}>Save</button>
          {ok && <span role="status" className="lg-fs-md lg-text-success lg-asset-vision__asset-external-ref-text">Saved.</span>}
        </div>
      ) : <div className="lg-fs-md">{asset.externalRef || 'Not recorded'}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-hint">Rows in an Asset Vision file match this asset by this identifier, or by the asset number.</div>
    </div>
  );
}

/** Asset Vision files and the combined ten year forecast. */
export function AssetVisionPanel({ canEdit }: { canEdit: boolean }) {
  const [imports, setImports] = useState<any[]>([]);
  const [comb, setComb] = useState<any | null>(null);
  const [kind, setKind] = useState<'lifecycle' | 'forecast' | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => {
    api.astFeedImports().then(setImports).catch((e: any) => setErr(e.message));
    api.astCombinedForecast(10).then(setComb).catch((e: any) => setErr(e.message));
  };
  useEffect(load, []);
  return (
    <div className="lg-mt-6 lg-flex lg-col lg-gap-4">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-p-5 lg-asset-vision__panel-card">
        <div className="lg-fw-700 lg-text-brand lg-mb-1">Combined ten year forecast</div>
        <div className="lg-fs-md lg-text-muted lg-mb-3">
          For each class, Asset Vision's forecast where one is current for that class, and the renewal forecast above for every other class, so nothing is counted twice.
          Financial years are shown by the year they end. This is the figure the long term financial plan can take as "Asset renewal forecast".
        </div>
        {comb && (
          <div className="lg-gridwrap"><table className="lg-w-full lg-collapse lg-fs-md lg-asset-vision__table-i2">
            <thead><tr><th className="lg-th">Class</th><th className="lg-th">From</th>{comb.years.map((y: any) => <th key={y.fyEndYear} className="lg-th lg-text-right" >{y.label}</th>)}</tr></thead>
            <tbody>
              {comb.classes.map((k: any) => (
                <tr key={k.classId}><td className="lg-td">{k.className}</td><td className="lg-td">{k.source === 'asset_vision' ? 'Asset Vision' : 'iConciergeCRM'}</td>
                  {k.values.map((v: number, i: number) => <td key={i} className="lg-td lg-text-right" >{v ? money(v) : ''}</td>)}</tr>
              ))}
              <tr><td className="lg-td lg-fw-700" >Total</td><td className="lg-td" />{comb.totals.map((v: number, i: number) => <td key={i} className="lg-td lg-text-right lg-fw-700" >{money(v)}</td>)}</tr>
              {!comb.classes.length && <tr><td colSpan={comb.years.length + 2} className="lg-empty">There is no forecast spending in the next ten years from either source.</td></tr>}
            </tbody>
          </table></div>
        )}
      </div>
      <div className="lg-p-5 lg-asset-vision__panel-card">
        <div className="lg-flex lg-justify-between lg-items-center lg-mb-2 lg-wrap lg-gap-2">
          <div className="lg-fw-700 lg-text-brand">Files from Asset Vision</div>
          {canEdit && <div className="lg-flex lg-gap-2">
            <button className="lg-btn--ghost" onClick={() => setKind('lifecycle')}>Load lifecycle data</button>
            <button className="lg-btn--ghost" onClick={() => setKind('forecast')}>Load a forecast</button>
          </div>}
        </div>
        <table className="lg-w-full lg-collapse lg-fs-md">
          <thead><tr>{['Reference', 'Kind', 'File', 'Rows', 'Applied', 'Not matched', 'Current', 'Loaded'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>
            {imports.map((f) => (
              <tr key={f.id} className="lg-pointer" onClick={() => api.astFeedImport(f.id).then(setOpen).catch((e: any) => setErr(e.message))}>
                <td className="lg-td">{f.importNumber}</td><td className="lg-td">{f.kind === 'forecast' ? 'Forecast' : 'Lifecycle'}</td><td className="lg-td">{f.fileName}</td>
                <td className="lg-td">{f.rowCount}</td><td className="lg-td">{f.appliedCount}</td><td className={`lg-td ${(f.unmatchedCount) ? 'lg-asset-vision__td-i3--v1a' : ''}`}>{f.unmatchedCount}</td>
                <td className="lg-td">{f.kind === 'forecast' ? (f.isCurrent ? 'Yes' : 'No') : ''}</td><td className="lg-td">{String(f.createdAt).slice(0, 10)}{f.loadedBy ? `, ${f.loadedBy}` : ''}</td>
              </tr>
            ))}
            {!imports.length && <tr><td colSpan={8} className="lg-empty">No Asset Vision files have been loaded. Lifecycle data becomes condition assessments; a forecast becomes the forecast for the classes it covers.</td></tr>}
          </tbody>
        </table>
        {open && (
          <div className="lg-mt-3">
            <div className="lg-flex lg-justify-between"><b>{open.importNumber}</b><button className="lg-btn--ghost" onClick={() => setOpen(null)}>Close</button></div>
            <table className="lg-w-full lg-collapse lg-fs-sm">
              <thead><tr>{['Row', 'As it arrived', 'Asset', 'Result'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
              <tbody>{(open.rows || []).map((r: any) => (
                <tr key={r.rowNo}><td className="lg-td">{r.rowNo}</td><td className="lg-td lg-asset-vision__panel-cell">{r.rawLine}</td>
                  <td className="lg-td">{r.assetNumber ? `${r.assetNumber} ${r.assetName}` : ''}</td>
                  <td className={`lg-td ${(r.state === 'unmatched') ? 'lg-asset-vision__td-i4--v1a' : 'lg-asset-vision__td-i4--v1b'}`}>{r.state === 'applied' ? 'Applied' : r.refusal}</td></tr>
              ))}
              {!(open.rows || []).length && <tr><td colSpan={4} className="lg-empty">A forecast file keeps its figures by class and year rather than row by row.</td></tr>}</tbody>
            </table>
          </div>
        )}
      </div>
      {canEdit && <AssetVisionApiBox onSynced={(msg) => { setFlash(msg); load(); }} />}
      {kind && <FeedLoader kind={kind} onClose={() => setKind(null)} onLoaded={(msg) => { setKind(null); setFlash(msg); load(); }} />}
    </div>
  );
}

/** Asset Vision by API, both ways (WP10.24, WP10.25). Off by default. */
function AssetVisionApiBox({ onSynced }: { onSynced: (msg: string) => void }) {
  const [s, setS] = useState<any | null>(null);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<any>({});
  const [key, setKey] = useState('');
  const [map, setMap] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.avApiSettings().then((r) => { setS(r); setF({ baseUrl: r.baseUrl, authType: r.authType, authHeader: r.authHeader, lifecyclePath: r.lifecyclePath, forecastPath: r.forecastPath, pushPath: r.pushPath, pullHours: r.pullHours, enabled: r.enabled }); setMap(JSON.stringify(r.fieldMap, null, 1)); }).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); }, []);
  async function save() {
    setErr(null);
    let fieldMap: any; try { fieldMap = JSON.parse(map || '{}'); } catch { setErr('The field names are not valid JSON.'); return; }
    try { await api.avApiSave({ ...f, fieldMap, ...(key ? { secret: key } : {}) }); setKey(''); load(); onSynced('The Asset Vision connection is saved.'); } catch (e: any) { setErr(e.message); }
  }
  async function sync() {
    setErr(null);
    try { const r = await api.avApiSync(); onSynced(`Asset Vision synced: ${r.lifecycle ? `${r.lifecycle.applied ?? 0} condition records applied, ${r.lifecycle.unmatched ?? 0} not matched` : 'no lifecycle path'}; ${r.forecast ? `${r.forecast.rows ?? 0} forecast rows` : 'no forecast path'}; ${r.push ? `${r.push.sent} register changes sent` : 'nothing pushed'}.`); load(); }
    catch (e: any) { setErr(e.message); }
  }
  if (!s) return null;
  return (
    <div className="lg-p-5 lg-asset-vision__panel-card">
      <div className="lg-flex lg-justify-between lg-items-center lg-wrap lg-gap-2">
        <div className="lg-fw-700 lg-text-brand">Asset Vision by API {s.enabled ? '(on)' : '(off)'}</div>
        <button className="lg-btn--ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Set up'}</button>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1">For a council that keeps Asset Vision: condition, lifecycle and forecast figures pulled on a schedule, and iConciergeCRM&rsquo;s register changes pushed back. iConciergeCRM&rsquo;s own asset register and condition assessments do all of this without a second system, and are the recommended way.{s.lastPullAt ? ` Last synced ${new Date(s.lastPullAt).toLocaleString('en-AU')}.` : ''}</div>
      {err && <div className="lg-err lg-mt-2" role="alert">{err}</div>}
      {open && <div className="lg-mt-3 lg-flex lg-col lg-gap-2">
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label lg-flex-1" >API address<input className="lg-input" value={f.baseUrl || ''} onChange={(e) => setF({ ...f, baseUrl: e.target.value })} /></label>
          <label className="lg-label">Authentication<select className="lg-input" value={f.authType} onChange={(e) => setF({ ...f, authType: e.target.value })}><option value="bearer">Bearer token</option><option value="api_key">API key header</option><option value="basic">Basic</option></select></label>
          <label className="lg-label">Header<input className="lg-input lg-asset-vision__w140" value={f.authHeader || ''} onChange={(e) => setF({ ...f, authHeader: e.target.value })} /></label>
          <label className="lg-label">Key{s.hasSecret ? ' (stored)' : ''}<PasswordInput type="password" autoComplete="new-password" className="lg-input" value={key} onChange={(e) => setKey(e.target.value)} /></label>
        </div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label lg-flex-1" >Lifecycle path<input className="lg-input" value={f.lifecyclePath || ''} onChange={(e) => setF({ ...f, lifecyclePath: e.target.value })} /></label>
          <label className="lg-label lg-flex-1" >Forecast path<input className="lg-input" value={f.forecastPath || ''} onChange={(e) => setF({ ...f, forecastPath: e.target.value })} /></label>
          <label className="lg-label lg-flex-1" >Register push path<input className="lg-input" value={f.pushPath || ''} onChange={(e) => setF({ ...f, pushPath: e.target.value })} /></label>
          <label className="lg-label">Every (hours)<input className="lg-input lg-asset-vision__w80" inputMode="numeric" value={f.pullHours ?? 24} onChange={(e) => setF({ ...f, pullHours: e.target.value })} /></label>
        </div>
        <label className="lg-label">Asset Vision&rsquo;s field names (JSON, from the council&rsquo;s API documentation)<textarea className="lg-input lg-fs-sm lg-asset-vision__api-box-textarea" value={map} onChange={(e) => setMap(e.target.value)} /></label>
        <div className="lg-flex lg-gap-2 lg-items-center">
          <label className="lg-fs-md"><input type="checkbox" checked={!!f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Sync on the schedule</label>
          <button className="lg-btn" onClick={save}>Save</button>
          <button className="lg-btn--ghost" onClick={sync}>Sync now</button>
        </div>
      </div>}
    </div>
  );
}

function FeedLoader({ kind, onClose, onLoaded }: { kind: 'lifecycle' | 'forecast'; onClose: () => void; onLoaded: (msg: string) => void }) {
  const [f, setF] = useState<any>({ text: '', fileName: '', asAt: '' });
  const [err, setErr] = useState<string | null>(null);
  const dialog = useDialog(onClose);
  const titleId = useId();
  async function save() {
    if (!f.text.trim()) { setErr('Choose the file, or paste it in.'); return; }
    try {
      if (kind === 'lifecycle') {
        const r = await api.astFeedLifecycle(f);
        onLoaded(`${r.importNumber}: ${r.rows} row(s), ${r.applied} applied as condition assessments, ${r.unmatched} not matched.`);
      } else {
        const r = await api.astFeedForecast(f);
        onLoaded(`${r.importNumber}: ${r.rows} forecast figure(s) across ${r.classes} class(es). This is now the current forecast.`);
      }
    } catch (e: any) { setErr(e.message); }
  }
  const sample = kind === 'lifecycle'
    ? 'Asset ID,Condition,Remaining Life,Replacement Cost,Cost to Satisfactory,Assessment Date\nAV-RD-0001,3,18,310000,0,2026-03-15'
    : 'Asset Class,Financial Year,Work Type,Amount\nRoads,2027/28,renewal,500000';
  return (
    <div className="lg-overlay">
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-p-5 lg-asset-vision__feed-loader-panel">
        <h3 id={titleId} className="lg-fs-lg lg-asset-vision__feed-loader-heading">{kind === 'lifecycle' ? 'Load lifecycle data from Asset Vision' : 'Load a forecast from Asset Vision'}</h3>
        {err && <div className="lg-err" role="alert">{err}</div>}
        <div className="lg-hint lg-mb-2" >
          {kind === 'lifecycle'
            ? 'Each row that matches an asset by its Asset Vision identifier or asset number becomes a condition assessment. A row that matches nothing is kept and named, never guessed onto another asset.'
            : 'The forecast by asset class, financial year and kind of work. A file with any row that cannot be read is refused whole. Loading one makes it the current forecast; earlier ones are kept.'}
          {' '}The columns are found by name. The layout is a proposal to confirm against the council's Asset Vision export.
        </div>
        <input type="file" accept=".csv,.txt,.tsv" className="lg-input" onChange={async (e) => {
          const file = e.target.files && e.target.files[0]; if (!file) return;
          try { const read = await readCsvFile(file); setF((p: any) => ({ ...p, text: read.text, fileName: file.name })); setErr(null); } catch (ex: any) { setErr(`That file could not be read. ${ex?.message || ex}`); }
        }} />
        {kind === 'lifecycle' && <>
          <label className="lg-label">As at</label>
          <DateInput type="date" className="lg-input" value={f.asAt} onChange={(e) => setF({ ...f, asAt: e.target.value })} />
        </>}
        <label className="lg-label">The file</label>
        <textarea className="lg-input lg-fs-sm lg-asset-vision__feed-loader-textarea" value={f.text} placeholder={sample}
          onChange={(e) => setF({ ...f, text: e.target.value, fileName: f.fileName || 'pasted' })} />
        <div className="lg-flex lg-justify-end lg-gap-2 lg-mt-3">
          <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
          <button className="lg-btn" onClick={save}>Load the file</button>
        </div>
      </div>
    </div>
  );
}

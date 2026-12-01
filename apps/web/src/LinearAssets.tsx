import { useEffect, useState } from 'react';
import { mapLink } from './MapView';
import { api } from './api';
import { DateInput } from './DateInput';
/* readCsvFile, not file.text(): a valuer's spreadsheet saved from Excel is usually not UTF-8. */
import { readCsvFile } from './csv-encoding.mjs';
import { fmtMoney } from './ui';

/* =============================================================================
 * ROADS AND OTHER LINEAR ASSETS, AND THE CLASS REVALUATION SHEET (the Lockhart
 * demonstration, 12 November: "your unit rates, your GPS ... can you drill
 * down" and "export to CSV, update it, and then import it again").
 * ===========================================================================*/
const errOf = (e: any) => String(e?.message || e || 'That did not work.');
const FIELDS: Array<[string, string, string?]> = [
  ['roadHierarchy', 'Road hierarchy', 'For example Regional, Local Collector, Local Access'],
  ['surfaceType', 'Surface', 'For example Sealed (spray seal), Asphalt, Gravel, Formed'],
  ['lengthM', 'Length (m)'], ['widthM', 'Width (m)'], ['areaM2', 'Area (m², worked out from length and width if blank)'],
  ['startChainageM', 'Start chainage (m)'], ['endChainageM', 'End chainage (m)'],
  ['startDescription', 'Starts at', 'For example Intersection with Green Street'], ['endDescription', 'Ends at'],
  ['startLat', 'Start latitude'], ['startLng', 'Start longitude'], ['endLat', 'End latitude'], ['endLng', 'End longitude'],
];

export function LinearAssetPanel({ assetId, canEdit, onSaved }: { assetId: string; canEdit: boolean; onSaved?: () => void }) {
  const [v, setV] = useState<any | null>(null);
  const [f, setF] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.assetLinear(assetId).then(setV).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, [assetId]);
  const save = async () => { setErr(null); try { const r = await api.saveAssetLinear(assetId, f); setV(r); setF(null); onSaved?.(); } catch (e) { setErr(errOf(e)); } };
  if (!v) return <div className="lg-fs-md">{err || 'Loading…'}</div>;
  const has = FIELDS.some(([k]) => v[k] != null && v[k] !== '') || v.unitRate != null;
  const basis = (b: string | null) => (b === 'm2' ? 'per m²' : b === 'm' ? 'per metre' : b === 'each' ? 'each' : '');
  return (
    <div className="lg-rx-panel">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!f && (has ? (
        <div className="lg-linear-grid">
          {FIELDS.filter(([k]) => v[k] != null && v[k] !== '').map(([k, l]) => <div key={k}><div className="lg-fs-xs lg-text-muted">{l.replace(/ \(m².*\)$/, ' (m²)')}</div><div className="lg-fw-600">{String(v[k])}</div></div>)}
          {v.unitRate != null && <div><div className="lg-fs-xs lg-text-muted">Unit rate</div><div className="lg-fw-600">{fmtMoney(v.unitRate)} {basis(v.unitRateBasis)}</div></div>}
          {v.unitRate != null && v.replacementCost != null && <div><div className="lg-fs-xs lg-text-muted">Replacement cost (quantity x rate)</div><div className="lg-fw-600">{fmtMoney(v.replacementCost)}</div></div>}
          {v.startLat != null && v.startLng != null && <div><div className="lg-fs-xs lg-text-muted">Map</div><a className="lg-text-brand" href={mapLink(v.startLat, v.startLng)} target="_blank" rel="noreferrer">Open the start point on a map</a></div>}
        </div>
      ) : <div className="lg-fs-md">No road or linear detail recorded. Add the length, width, surface, start and end, and a unit rate to value it by quantity.</div>)}
      {!f && canEdit && <button type="button" className="lg-btn lg-btn--ghost lg-mt-2" onClick={() => setF({ ...v })}>{has ? 'Edit the road and linear detail' : '+ Add road and linear detail'}</button>}
      {f && (
        <div className="lg-rx-form">
          {FIELDS.map(([k, l, ph]) => <label key={k} className="lg-label">{l}<input className="lg-input" value={f[k] ?? ''} placeholder={ph} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>)}
          <label className="lg-label">Unit rate ($)<input className="lg-input" inputMode="decimal" value={f.unitRate ?? ''} onChange={(e) => setF({ ...f, unitRate: e.target.value })} /></label>
          <label className="lg-label">Rate is<select className="lg-input" value={f.unitRateBasis || ''} onChange={(e) => setF({ ...f, unitRateBasis: e.target.value || null })}><option value="">Not set</option><option value="m2">per square metre</option><option value="m">per metre</option><option value="each">each</option></select></label>
          <div className="lg-rx-form__wide lg-fs-sm lg-text-muted">With a unit rate, the replacement cost becomes the quantity (area, length or one) times the rate.</div>
          <div className="lg-rx-form__wide lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={save}>Save</button><button type="button" className="lg-btn lg-btn--ghost" onClick={() => setF(null)}>Cancel</button></div>
        </div>
      )}
    </div>
  );
}

/** Revalue a whole class from a spreadsheet: download, fill in, load back. */
export function RevaluationSheetPanel({ classes, canEdit }: { classes: Array<{ id: string; name: string; code?: string }>; canEdit: boolean }) {
  const [classId, setClassId] = useState('');
  const [csv, setCsv] = useState<string | null>(null); const [fileName, setFileName] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [res, setRes] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (preview: boolean) => {
    if (!csv) return; setBusy(true); setErr(null);
    try { setRes(await api.importRevaluationSheet({ csv, date, preview })); } catch (e) { setErr(errOf(e)); } finally { setBusy(false); }
  };
  return (
    <div className="lg-mt-5">
      <div className="lg-group-head">Revalue a class from a spreadsheet</div>
      <div className="lg-hint lg-mb-2">Download the class&rsquo;s revaluation sheet, give it to the valuer to fill in the New Fair Value column (and a new unit rate, condition or remaining life where they have one), then load it back. Preview first: every asset with a new fair value is revalued, with its journal, exactly as if it had been done one at a time.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
        <label className="lg-label">Class<select className="lg-input" value={classId} onChange={(e) => setClassId(e.target.value)}><option value="">Choose a class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.code ? `${c.code} ` : ''}{c.name}</option>)}</select></label>
        {classId ? <a className="lg-btn lg-btn--ghost" href={api.revaluationSheetUrl(classId)} target="_blank" rel="noreferrer">Download the revaluation sheet</a> : <span className="lg-fs-md lg-text-muted">Choose a class to download its sheet.</span>}
      </div>
      {canEdit && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mt-3">
          <label className="lg-label">The filled-in sheet (CSV)<input type="file" accept=".csv,text/csv" className="lg-input" onChange={async (e) => { const file = e.target.files?.[0]; setRes(null); if (!file) { setCsv(null); return; } setFileName(file.name); setCsv((await readCsvFile(file)).text); }} /></label>
          <label className="lg-label">Revaluation date<DateInput type="date" className="lg-input" value={date} onChange={(e) => setDate(e.target.value)} /></label>
          {csv && <button type="button" className="lg-btn lg-btn--ghost" onClick={() => run(true)} title={busy ? 'Reading the sheet.' : undefined} disabled={busy === true}>Preview {fileName}</button>}
          {csv && res?.preview && <button type="button" className="lg-btn" onClick={() => run(false)} title={busy ? 'Revaluing.' : undefined} disabled={busy === true}>Revalue {res.revalued} asset{res.revalued === 1 ? '' : 's'}</button>}
        </div>
      )}
      {res && (
        <div className="lg-mt-3">
          <div className={res.preview ? 'lg-fs-md' : 'lg-banner'} role="status">
            {res.preview ? `Preview: ${res.revalued} asset${res.revalued === 1 ? '' : 's'} would be revalued, a net change of ${fmtMoney(res.netChange)}. Nothing has changed yet.`
              : `Done: ${res.revalued} asset${res.revalued === 1 ? '' : 's'} revalued (batch ${res.batch}), a net change of ${fmtMoney(res.netChange)}.`}
          </div>
          <table className="lg-rx-table"><thead><tr><th>Asset</th><th>Outcome</th><th>Detail</th></tr></thead>
            <tbody>{res.results.map((r: any, i: number) => <tr key={`${r.assetNumber}-${i}`}><td>{r.assetNumber}</td><td>{r.outcome}</td><td>{r.detail}</td></tr>)}</tbody></table>
        </div>
      )}
    </div>
  );
}

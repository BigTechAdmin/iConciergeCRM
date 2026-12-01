import { useEffect, useState } from 'react';
import { api } from './api';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { AreaMap } from './GisLayers';
import { PlaceSearch } from './KerbsideSetup';
import './styles/screens/property-bulk.css';

/* =============================================================================
 * BULK UPDATE OF PROPERTY DATA (build 36, Changes for Claude version 6).
 *
 * Choose the properties (the rows ticked in the property list, an area drawn on
 * the map, a whole suburb, or a street, whole or between two house numbers, on
 * either or both sides), count them, then change any of: the planning
 * classification, planning attributes, the collection zone and service, the
 * scheduled kerbside clean-up dates, the resident parking area and the ward.
 *
 * It replaces the old Apply attributes dialog, which did one of these for the
 * ticked rows only, and the street and suburb assignment on Kerbside
 * Collections: one place to change many properties at once.
 * ===========================================================================*/
const err = (e: any) => String(e?.message || e || 'That did not work.');
type Mode = 'ids' | 'area' | 'suburb' | 'street';
type AttrRow = { attributeCode: string; message: string; printOnCertificate: boolean };
const CLEAR = '__clear__';
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function PropertyBulkDrawer({ propertyIds, preset, onClose, onDone }: { propertyIds?: string[]; preset?: 'zone' | 'cleanup'; onClose: () => void; onDone?: (msg: string) => void }) {
  const [mode, setMode] = useState<Mode>(propertyIds?.length ? 'ids' : 'street');
  const [pts, setPts] = useState<Array<[number, number]>>([]);
  const [place, setPlace] = useState<any | null>(null);
  const [range, setRange] = useState<{ from: string; to: string; side: string }>({ from: '', to: '', side: 'both' });
  const [count, setCount] = useState<any | null>(null);
  const [on, setOn] = useState<Record<string, boolean>>({ zone: preset === 'zone', cleanup: preset === 'cleanup' });
  const [lists, setLists] = useState<{ cls: any[]; attrs: any[]; parking: any[]; wards: any[]; zones: any[]; services: any[]; perYear: Record<string, number> }>({ cls: [], attrs: [], parking: [], wards: [], zones: [], services: [], perYear: {} });
  const [ch, setCh] = useState<any>({ classificationCode: '', attributes: [{ attributeCode: '', message: '', printOnCertificate: false }] as AttrRow[], zoneId: '', serviceTypeId: '', unassignedOnly: false,
    cleanupDates: ['', '', '', ''], cleanupMode: 'replace', residentParkingArea: '', ward: '' });
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([
      api.lookup('PROPERTY_CLASSIFICATION').catch(() => []), api.lookup('PROPERTY_ATTRIBUTE').catch(() => []),
      api.lookup('RESIDENT_PARKING_AREA').catch(() => []), api.lookup('WARD').catch(() => []),
      api.propertyCollectionOptions().catch(() => ({ zones: [], services: [], cleanupsPerYear: {} })),
    ]).then(([cls, attrs, parking, wards, o]: any[]) => setLists({ cls, attrs: attrs.slice().sort((a: any, b: any) => a.label.localeCompare(b.label)), parking, wards, zones: o.zones, services: o.services, perYear: o.cleanupsPerYear || {} }));
  }, []);

  const selection = () => mode === 'ids' ? { mode, propertyIds }
    : mode === 'area' ? { mode, polygon: pts }
    : mode === 'suburb' ? { mode, suburbId: place?.id }
    : { mode, streetId: place?.id, numberFrom: range.from, numberTo: range.to, side: range.side };
  const readyToCount = mode === 'ids' ? !!propertyIds?.length : mode === 'area' ? pts.length >= 3 : !!place?.id;
  const reset = () => { setCount(null); setResult(null); };

  function doCount() {
    setProblem(null); setResult(null); setBusy(true);
    return api.propertyBulkMatch(selection()).then(setCount).catch((e) => { setProblem(err(e)); setCount(null); }).finally(() => setBusy(false));
  }
  const changes = () => {
    const c: any = {};
    const val = (v: string) => (v === CLEAR ? null : v);
    if (on.classification) c.classificationCode = val(ch.classificationCode);
    if (on.attributes) c.attributes = ch.attributes.filter((a: AttrRow) => a.attributeCode);
    if (on.zone) { c.zoneId = ch.zoneId; c.serviceTypeId = ch.serviceTypeId; c.unassignedOnly = ch.unassignedOnly; }
    if (on.cleanup) c.cleanup = { dates: ch.cleanupDates.filter(Boolean), mode: ch.cleanupMode };
    if (on.parking) c.residentParkingArea = val(ch.residentParkingArea);
    if (on.ward) c.ward = val(ch.ward);
    return c;
  };
  const why = (() => {
    if (!count) return 'Count the properties first.';
    if (!count.matched) return 'Nothing matches the selection.';
    if (!Object.values(on).some(Boolean)) return 'Tick at least one thing to change.';
    if (on.classification && !ch.classificationCode) return 'Choose the planning classification, or Clear it.';
    if (on.parking && !ch.residentParkingArea) return 'Choose the resident parking area, or Not in one.';
    if (on.ward && !ch.ward) return 'Choose the ward, or No ward.';
    if (on.attributes && !ch.attributes.some((a: AttrRow) => a.attributeCode)) return 'Choose at least one attribute.';
    if (on.zone && (!ch.zoneId || !ch.serviceTypeId)) return 'Choose the collection zone and the service.';
    if (on.cleanup && !ch.cleanupDates.some(Boolean)) return 'Enter at least one clean-up date.';
    return null;
  })();
  /* Each says why on the button (its title) and, for Apply, beside it in the footer. */
  const applyBlocked = !!why || busy;
  const countBlocked = !readyToCount || busy;
  async function apply() {
    setProblem(null); setBusy(true);
    try {
      const r = await api.propertyBulkApply({ selection: selection(), changes: changes(), confirmCount: count.matched });
      setResult(r); onDone?.(`${r.matched.toLocaleString('en-AU')} propert${r.matched === 1 ? 'y' : 'ies'} updated.`);
    } catch (e) { setProblem(err(e)); } finally { setBusy(false); }
  }
  const setAttr = (i: number, patch: Partial<AttrRow>) => setCh((c: any) => ({ ...c, attributes: c.attributes.map((r: AttrRow, j: number) => (j === i ? { ...r, ...patch } : r)) }));
  const year = new Date().getFullYear();
  const limit = lists.perYear[String(year)] || 4;
  const zone = lists.zones.find((z) => z.id === ch.zoneId);
  const tick = (k: string, label: string) => (
    <label className="lg-flex lg-gap-2 lg-items-center lg-fw-700 lg-fs-base">
      <input type="checkbox" checked={!!on[k]} onChange={(e) => { setOn({ ...on, [k]: e.target.checked }); setResult(null); }} /> {label}
    </label>
  );

  return (
    <Drawer title="Bulk update properties" width={980} onClose={onClose}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>{result ? 'Close' : 'Cancel'}</button>
        {why && !result && <span className="lg-fs-sm lg-text-muted lg-mr-2">{why}</span>}
        {!result && <button type="button" className="lg-btn" onClick={apply} title={why || (busy ? 'Working.' : undefined)} disabled={applyBlocked}>
          {busy ? 'Working…' : count?.matched ? `Apply to ${count.matched.toLocaleString('en-AU')} propert${count.matched === 1 ? 'y' : 'ies'}` : 'Apply'}</button>}
      </>}>
      {problem && <div className="lg-err lg-mb-3" role="alert">{problem}</div>}
      {result && (
        <div className="lg-banner lg-mb-3" role="status">
          <b>{result.matched.toLocaleString('en-AU')} propert{result.matched === 1 ? 'y' : 'ies'} updated ({result.describe}).</b>
          <ul className="lg-property-bulk__done">{result.done.map((d: string) => <li key={d}>{d}</li>)}</ul>
        </div>
      )}

      <section className="lg-property-bulk__section" aria-labelledby="pb-which">
        <h3 id="pb-which" className="lg-property-bulk__h">1. Which properties</h3>
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-2" role="radiogroup" aria-label="Choose the properties by">
          {propertyIds?.length ? <label className="lg-fs-base"><input type="radio" name="pb-mode" checked={mode === 'ids'} onChange={() => { setMode('ids'); reset(); }} /> The {propertyIds.length.toLocaleString('en-AU')} ticked</label> : null}
          <label className="lg-fs-base"><input type="radio" name="pb-mode" checked={mode === 'street'} onChange={() => { setMode('street'); setPlace(null); reset(); }} /> A street</label>
          <label className="lg-fs-base"><input type="radio" name="pb-mode" checked={mode === 'suburb'} onChange={() => { setMode('suburb'); setPlace(null); reset(); }} /> A suburb</label>
          <label className="lg-fs-base"><input type="radio" name="pb-mode" checked={mode === 'area'} onChange={() => { setMode('area'); reset(); }} /> An area on the map</label>
        </div>
        {(mode === 'street' || mode === 'suburb') && (
          <div className="lg-property-bulk__grid">
            <div className="lg-property-bulk__place"><PlaceSearch kind={mode} value={place} onPick={(p) => { setPlace(p); reset(); }} search={api.propertyBulkPlaces} /></div>
            {mode === 'street' && <>
              <label className="lg-label">From number<input className="lg-input" inputMode="numeric" value={range.from} onChange={(e) => { setRange({ ...range, from: e.target.value.replace(/\D/g, '') }); reset(); }} placeholder="The start" /></label>
              <label className="lg-label">To number<input className="lg-input" inputMode="numeric" value={range.to} onChange={(e) => { setRange({ ...range, to: e.target.value.replace(/\D/g, '') }); reset(); }} placeholder="The end" /></label>
              <label className="lg-label">Side<select className="lg-input" value={range.side} onChange={(e) => { setRange({ ...range, side: e.target.value }); reset(); }}>
                <option value="both">Both sides</option><option value="odd">Odd numbers</option><option value="even">Even numbers</option></select></label>
            </>}
          </div>
        )}
        {mode === 'area' && <>
          <p className="lg-fs-sm lg-text-muted lg-mt-0">Click the corners of the area on the map. {pts.length} corner{pts.length === 1 ? '' : 's'} so far. <button type="button" className="lg-btn--ghost" onClick={() => { setPts([]); reset(); }}>Clear the area</button></p>
          <AreaMap pts={pts} setPts={(f) => { setPts(f); reset(); }} onError={setProblem} className="lg-property-bulk__map" />
        </>}
        <div className="lg-flex lg-gap-2 lg-items-center lg-mt-2">
          <button type="button" className="lg-btn--ghost" onClick={doCount} title={readyToCount ? (busy ? 'Working.' : undefined) : 'Choose the properties first.'} disabled={countBlocked}>Count them</button>
          {count && <span className="lg-fs-base" role="status"><b>{count.matched.toLocaleString('en-AU')}</b> propert{count.matched === 1 ? 'y' : 'ies'} ({count.describe})</span>}
        </div>
        {count?.note && <div className="lg-fs-sm lg-text-muted lg-mt-1">{count.note}</div>}
        {count?.sample?.length > 0 && <div className="lg-property-bulk__sample">{count.sample.map((p: any) => p.address).join('; ')}{count.matched > count.sample.length ? `; and ${(count.matched - count.sample.length).toLocaleString('en-AU')} more` : ''}</div>}
      </section>

      <section className="lg-property-bulk__section" aria-labelledby="pb-what">
        <h3 id="pb-what" className="lg-property-bulk__h">2. What to change</h3>
        <p className="lg-fs-sm lg-text-muted lg-mt-0">Tick each thing to change. Anything not ticked is left as it is.</p>

        <div className="lg-property-bulk__change">
          {tick('classification', 'Planning classification')}
          {on.classification && <select aria-label="Planning classification" className="lg-input" value={ch.classificationCode} onChange={(e) => setCh({ ...ch, classificationCode: e.target.value })}>
            <option value="">Choose a classification</option><option value={CLEAR}>Clear the classification</option>{lists.cls.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</select>}
        </div>

        <div className="lg-property-bulk__change">
          {tick('attributes', 'Planning attributes (added to each property)')}
          {on.attributes && <>
            {ch.attributes.map((r: AttrRow, i: number) => (
              <div key={i} className="lg-property-bulk__grid">
                <label className="lg-label">Attribute<select className="lg-input" value={r.attributeCode} onChange={(e) => setAttr(i, { attributeCode: e.target.value })}>
                  <option value="">Choose an attribute</option>{lists.attrs.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}</select></label>
                <label className="lg-label">Message (optional)<input className="lg-input" value={r.message} onChange={(e) => setAttr(i, { message: e.target.value })} placeholder="e.g. Refer to notation 2024/123" /></label>
                <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={r.printOnCertificate} onChange={(e) => setAttr(i, { printOnCertificate: e.target.checked })} /> Show on certificate</label>
                {ch.attributes.length > 1 && <button type="button" className="lg-btn--ghost" onClick={() => setCh({ ...ch, attributes: ch.attributes.filter((_: any, j: number) => j !== i) })}>Remove</button>}
              </div>
            ))}
            <button type="button" className="lg-btn--ghost" onClick={() => setCh({ ...ch, attributes: [...ch.attributes, { attributeCode: '', message: '', printOnCertificate: false }] })}>+ Add another attribute</button>
          </>}
        </div>

        <div className="lg-property-bulk__change">
          {tick('zone', 'Collection zone and service (sets each bin\'s collection day)')}
          {on.zone && <>
            <div className="lg-property-bulk__grid">
              <label className="lg-label">Collection zone<select className="lg-input" value={ch.zoneId} onChange={(e) => setCh({ ...ch, zoneId: e.target.value })}>
                <option value="">Choose a zone</option>{lists.zones.map((z) => <option key={z.id} value={z.id}>{z.name} ({DAYS[z.weekday]})</option>)}</select></label>
              <label className="lg-label">Service<select className="lg-input" value={ch.serviceTypeId} onChange={(e) => setCh({ ...ch, serviceTypeId: e.target.value })}>
                <option value="">Choose a service</option>{lists.services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            </div>
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={ch.unassignedOnly} onChange={(e) => setCh({ ...ch, unassignedOnly: e.target.checked })} /> Only the properties that have no service yet</label>
            <div className="lg-fs-sm lg-text-muted">{zone ? `Bins go out on ${DAYS[zone.weekday]}, or on each bin's own day where the service sets one. ` : ''}Moving many properties to another zone needs System configuration, and there is no undo.</div>
          </>}
        </div>

        <div className="lg-property-bulk__change">
          {tick('cleanup', 'Scheduled kerbside clean-up dates')}
          {on.cleanup && <>
            <div className="lg-property-bulk__dates">
              {ch.cleanupDates.map((d: string, i: number) => (
                <DateInput key={i} type="date" aria-label={`Clean-up date ${i + 1}`} value={d} className="lg-input"
                  onChange={(e: any) => setCh({ ...ch, cleanupDates: ch.cleanupDates.map((x: string, j: number) => (j === i ? e.target.value : x)) })} />
              ))}
              {ch.cleanupDates.length < 12 && <button type="button" className="lg-btn--ghost" onClick={() => setCh({ ...ch, cleanupDates: [...ch.cleanupDates, ''] })}>+ Another date</button>}
            </div>
            <div className="lg-flex lg-gap-3 lg-wrap lg-mt-1">
              <label className="lg-fs-md"><input type="radio" name="pb-cl" checked={ch.cleanupMode === 'replace'} onChange={() => setCh({ ...ch, cleanupMode: 'replace' })} /> Replace each property's dates in those years</label>
              <label className="lg-fs-md"><input type="radio" name="pb-cl" checked={ch.cleanupMode === 'add'} onChange={() => setCh({ ...ch, cleanupMode: 'add' })} /> Add to the dates they already have</label>
            </div>
            <div className="lg-fs-sm lg-text-muted">Up to {limit} a year in {year} (Waste Bookings, Annual Parameters).</div>
          </>}
        </div>

        <div className="lg-property-bulk__change">
          {tick('parking', 'Resident parking area')}
          {on.parking && <select aria-label="Resident parking area" className="lg-input" value={ch.residentParkingArea} onChange={(e) => setCh({ ...ch, residentParkingArea: e.target.value })}>
            <option value="">Choose a parking area</option><option value={CLEAR}>Not in a resident permit area</option>{lists.parking.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}</select>}
        </div>

        <div className="lg-property-bulk__change">
          {tick('ward', 'Ward')}
          {on.ward && <select aria-label="Ward" className="lg-input" value={ch.ward} onChange={(e) => setCh({ ...ch, ward: e.target.value })}>
            <option value="">Choose a ward</option><option value={CLEAR}>No ward</option>{lists.wards.map((w) => <option key={w.code} value={w.code}>{w.label}</option>)}</select>}
        </div>
      </section>
    </Drawer>
  );
}

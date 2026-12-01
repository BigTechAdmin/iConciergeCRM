import { useEffect, useState } from 'react';
import { api } from './api';
import { DateInput } from './DateInput';
import { fmtDate, cssVars, cssPx } from './ui';
import './styles/screens/property-bulk.css';

/* =============================================================================
 * THE PROPERTY'S KERBSIDE COLLECTIONS, on the property form (build 36).
 *
 * The collection zone and service come from Waste Bookings (Setup and
 * Maintenance, Collection Zones). Each bin's day, how often and next collection
 * follow from them, shown as a council's own bin day table reads. The scheduled
 * kerbside clean-up dates are kept here for the property, up to the number a
 * year set in Annual Parameters.
 *
 * It replaces the free-text Collection Zone and Bin Collection Day lookups the
 * form used to show, which had nothing behind them.
 * ===========================================================================*/
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export type KerbsideValue = { zoneId: string; serviceTypeId: string; cleanupDates: string[]; dirty: boolean; years: number[] };

export function PropertyKerbside({ propertyId, value, onChange }: { propertyId: string | null; value: KerbsideValue | null; onChange: (v: KerbsideValue) => void }) {
  const [opts, setOpts] = useState<{ zones: any[]; services: any[]; cleanupsPerYear: Record<string, number> } | null>(null);
  const [current, setCurrent] = useState<any | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    (propertyId ? api.propertyCollection(propertyId) : api.propertyCollectionOptions()).then((r: any) => {
      setOpts({ zones: r.zones, services: r.services, cleanupsPerYear: r.cleanupsPerYear || {} });
      setCurrent(r.current || null);
      const dates: string[] = r.current?.cleanupDates || [];
      onChange({ zoneId: r.current?.zone?.id || '', serviceTypeId: r.current?.serviceType?.id || '', cleanupDates: dates, dirty: false,
        years: [...new Set(dates.map((d: string) => Number(d.slice(0, 4))))] as number[] });
    }).catch((e) => setProblem(String(e?.message || e)));
  }, [propertyId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (problem) return <div className="lg-hint">The kerbside collections could not be read: {problem}</div>;
  if (!opts || !value) return <div className="lg-hint">Reading the kerbside collections.</div>;
  const set = (patch: Partial<KerbsideValue>) => onChange({ ...value, ...patch, dirty: true });
  const year = new Date().getFullYear();
  const limit = opts.cleanupsPerYear[String(year)] || 4;
  const zone = opts.zones.find((z) => z.id === value.zoneId);
  const unchanged = current && value.zoneId === (current.zone?.id || '') && value.serviceTypeId === (current.serviceType?.id || '');
  const dates = value.cleanupDates.length ? value.cleanupDates : [''];

  return (
    <div className="lg-property-kerbside">
      <div className="lg-property-bulk__grid lg-property-kerbside__grid">
        <label className="lg-label" htmlFor="pk-zone">Collection zone
          <select id="pk-zone" className="lg-input" value={value.zoneId} onChange={(e) => set({ zoneId: e.target.value })}>
            <option value="">No collection zone</option>
            {opts.zones.map((z) => <option key={z.id} value={z.id}>{z.name} ({DAYS[z.weekday]})</option>)}
          </select></label>
        <label className="lg-label" htmlFor="pk-svc">Service
          <select id="pk-svc" className="lg-input" value={value.serviceTypeId} onChange={(e) => set({ serviceTypeId: e.target.value })}>
            <option value="">No service</option>
            {opts.services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></label>
      </div>
      {!opts.zones.length && <div className="lg-hint">No collection zones are set up yet. Add them under Waste Bookings, Setup and Maintenance, Collection Zones.</div>}
      {(value.zoneId && !value.serviceTypeId) || (!value.zoneId && value.serviceTypeId) ? <div className="lg-hint lg-text-danger">Choose both the zone and the service, or neither.</div> : null}

      {unchanged && current?.schedule?.length > 0 ? (
        <table className="lg-table lg-property-kerbside__table" aria-label="Bin collections">
          <thead><tr><th className="lg-th">Bin</th><th className="lg-th">Next collection</th><th className="lg-th">Day</th><th className="lg-th">Frequency</th></tr></thead>
          <tbody>
            {current.schedule.map((b: any) => (
              <tr key={b.binTypeId}>
                <td className="lg-td"><span className="lg-property-kerbside__lid" style={cssVars({ '--lg-property-kerbside-lid': cssPx(b.lidColour || '') })} aria-hidden="true" />{b.name}</td>
                <td className="lg-td">{b.next ? fmtDate(b.next) : 'None in the calendar'}</td>
                <td className="lg-td">{b.weekdayName}</td>
                <td className="lg-td">{b.frequency}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : value.zoneId && value.serviceTypeId ? (
        <div className="lg-hint">{zone ? `Bins go out on ${DAYS[zone.weekday]}, or each bin's own day where the service sets one. ` : ''}Each bin's next collection shows here once the property is saved.</div>
      ) : null}

      <div className="lg-label lg-mt-3">Scheduled kerbside clean-up dates</div>
      <div className="lg-property-bulk__dates">
        {dates.map((d, i) => (
          <span key={i} className="lg-flex lg-gap-1 lg-items-center">
            <DateInput type="date" aria-label={`Clean-up date ${i + 1}`} value={d} className="lg-input"
              onChange={(e: any) => set({ cleanupDates: dates.map((x, j) => (j === i ? e.target.value : x)).filter((x, j) => x || j < dates.length) })} />
            {d && <button type="button" className="lg-btn--ghost" aria-label={`Remove clean-up date ${i + 1}`} onClick={() => set({ cleanupDates: dates.filter((_, j) => j !== i) })}>Remove</button>}
          </span>
        ))}
        {dates.length < 12 && dates.every(Boolean) && <button type="button" className="lg-btn--ghost" onClick={() => onChange({ ...value, cleanupDates: [...dates, ''] })}>+ Another date</button>}
      </div>
      <div className="lg-hint">Up to {limit} a year in {year} and {opts.cleanupsPerYear[String(year + 1)] || 4} in {year + 1}, as set in Waste Bookings, Annual Parameters. Residents see them in the app.</div>
    </div>
  );
}

/** Save the panel after the property itself is saved (a new property has no id until then). */
export async function savePropertyKerbside(propertyId: string, v: KerbsideValue | null) {
  if (!v || !v.dirty) return;
  const dates = v.cleanupDates.filter(Boolean);
  const years = [...new Set([...v.years, ...dates.map((d) => Number(d.slice(0, 4)))])];
  await api.savePropertyCollection(propertyId, { zoneId: v.zoneId || null, serviceTypeId: v.serviceTypeId || null, cleanupDates: dates, years });
}

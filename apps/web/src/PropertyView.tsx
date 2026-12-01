import { ContentManagerDocuments } from './ContentManagerDocuments';
import { useEffect, useState } from 'react';
import { api, FieldDef, MapConfig } from './api';
import { chipColors, StatusChip, cssVars } from './ui';
import { MapView } from './MapView';
import './styles/screens/batch3.css';

/**
 * Read-only property overview. This is the "View" screen — it never shows an
 * input, a save button or a map you can edit. Just a clean summary of the record.
 */
export function PropertyView({ propertyId, onEdit }: { propertyId: string; onEdit: () => void; }) {
  const [p, setP] = useState<any>(null);
  const [fields, setFields] = useState<FieldDef[]>([]);
  const [lookups, setLookups] = useState<Record<string, Array<{ code: string; label: string }>>>({});
  const [config, setConfig] = useState<MapConfig | null>(null);
  const [das, setDas] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);

  /* The development applications on a property. This swallowed to an empty
     array and the block is then hidden entirely, so a failed read looked exactly
     like a property with no applications against it - on the screen a s10.7
     certificate is prepared from. */
  const [daErr, setDaErr] = useState<string | null>(null);
  useEffect(() => { api.planByProperty(propertyId).then((r) => { setDas(r); setDaErr(null); })
    .catch((e: any) => { setDas([]); setDaErr(`The development applications for this property could not be loaded. This is NOT the same as there being none. ${e?.message || String(e)}`.trim()); }); }, [propertyId]);

  useEffect(() => {
    (async () => {
      const [prop, { fields }, cfg] = await Promise.all([api.property(propertyId), api.fields('property'), api.config()]);
      setP(prop); setConfig(cfg.maps);
      const shown = fields.filter((f) => f.visible && f.storageKind !== 'virtual' && f.code !== 'formatted_address');
      setFields(shown);
      const sets = Array.from(new Set(shown.filter((f) => f.lookupSetCode).map((f) => f.lookupSetCode!)));
      const entries = await Promise.all(sets.map(async (s) => [s, await api.lookup(s)] as const));
      setLookups(Object.fromEntries(entries));
    })().catch((e) => setError(String(e.message || e)));
  }, [propertyId]);

  if (error) return <div className="lg-err" role="alert">{error}</div>;
  if (!p) return <div className="lg-text-muted lg-p-5">Loading…</div>;

  const cd = p.customData || {};
  const val = (f: FieldDef): string => {
    let raw: any;
    if (f.code === 'property_name') raw = p.propertyName;
    else if (f.code === 'rate_assessment_number') raw = p.rateAssessmentNumber;
    else if (f.code === 'classification') return p.classification || '—';
    else raw = cd[f.code];
    if (raw == null || raw === '') return '—';
    if (f.lookupSetCode) return (lookups[f.lookupSetCode] || []).find((o) => o.code === raw)?.label || String(raw);
    return String(raw);
  };

  // fields already surfaced in the overview card — don't repeat them below
  const inOverview = new Set(['classification', 'rate_assessment_number', 'property_name']);
  const detailFields = fields.filter((f) => !inOverview.has(f.code));
  // group the custom/register fields, dropping any that are empty for this property
  const groups = Array.from(new Set(detailFields.map((f) => f.fieldGroup || 'Details')));
  const owners = (p.roles || []).filter((r: any) => r.role === 'owner');
  const loc = p.geometry?.coordinates;
  const lat = Array.isArray(loc) ? loc[1] : null, lng = Array.isArray(loc) ? loc[0] : null;

  return (
    <div>
      {/* Overview card — the facts you want at a glance */}
      <div className="lg-mb-5 lg-property-view__box">
        <div className="lg-property-view__ruled">
          <div className="lg-fs-xl lg-fw-700 lg-text-brand">{p.address || 'Property'}</div>
          <div className="lg-fs-sm lg-text-muted lg-mt-1">Property No. {p.propertyNumber || '—'}
            {/* Retired, cancelled — the one thing this header says about a
                property that is not the ordinary case. It was one of the three
                screens carrying their OWN component called `StatusChip`, in its
                own grey at its own radius. */}
            {p.status && p.status !== 'active' ? <StatusChip status={p.status} /> : null}</div>
        </div>
        <div className="lg-grid lg-gap-0 lg-property-view__div-i1">
          <Row label="Classification" value={zoningText(p)} />
          <Row label="Rate assessment" value={p.rateAssessmentNumber || '—'} />
          {/* Build 37: every parcel's owners, each name once. */}
          <Row label="Current owner" value={p.ownerNames || (owners.length ? owners.map((o: any) => o.customer).join(', ') : 'No current owner')} span />
        </div>
      </div>

      {/* At a glance — counts that link into the tabs */}
      <div className="lg-flex lg-gap-3 lg-mb-5 lg-wrap">
        <Stat n={(p.parcels || []).length} label="Parcels / titles" />
        <Stat n={(p.attributes || []).length} label="Attributes" />
        <Stat n={(p.improvements || []).length} label="Buildings" />
      </div>

      {/* Property detail — read-only, empties hidden */}
      {groups.map((g) => {
        const gfields = detailFields.filter((f) => (f.fieldGroup || 'Details') === g && val(f) !== '—');
        if (!gfields.length) return null;
        return (
          <div key={g} className="lg-mb-2">
            <div className="lg-group-head">{g}</div>
            <div className="lg-grid lg-property-view__box-2 lg-property-view__div-i1">
              {gfields.map((f) => <Row key={f.code} label={f.formLabel} value={val(f)} />)}
            </div>
          </div>
        );
      })}

      {/* Development applications recorded against this property */}
      {daErr && <div className="lg-err lg-mt-3" role="alert">{daErr}</div>}
      {das.length > 0 && (
        <div className="lg-mb-2">
          <div className="lg-group-head">Development applications</div>
          <div className="lg-property-view__box-3">
            {das.map((d) => (
              <div key={d.id} className="lg-flex lg-items-center lg-gap-3 lg-fs-md lg-property-view__ruled-2">
                <span className="lg-fw-700 lg-text-brand lg-property-view__w-110">{d.applicationNumber}</span>
                <span title={`${d.typeName}${d.description ? ` · ${d.description}` : ''}`}
                      className="lg-flex-1 lg-nowrap lg-property-view__text">{d.typeName}{d.description ? ` · ${d.description}` : ''}</span>
                <span className="lg-fs-sm lg-fw-700 lg-nowrap lg-property-view__decision-chip" style={(() => { const c = chipColors(d.statusColor); return cssVars({ '--lg-chip-bg': c.background, '--lg-chip-fg': c.color }); })()}>{d.determination || d.statusName}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Location — static map, not editable */}
      {lat != null && config && (
        <div>
          <div className="lg-group-head">Location</div>
          <MapView config={config} lat={lat} lng={lng} height={210} />
        </div>
      )}

      <ContentManagerDocuments kind="property" id={propertyId} />

      <div className="lg-flex lg-justify-end lg-mt-5">
        <button className="lg-btn" onClick={onEdit}>Edit property</button>
      </div>
    </div>
  );
}

function Row({ label, value, span }: { label: string; value: string; span?: boolean }) {
  return (
    <div className={`lg-property-view__row-ruled ${(span) ? 'lg-property-view__div-i3--v1a' : ''}`}>
      <div className="lg-fs-xs lg-text-muted lg-uppercase lg-fw-600 lg-property-view__row-box">{label}</div>
      <div className="lg-fs-base lg-mt-1 lg-property-view__row-tone">{value}</div>
    </div>
  );
}
function Stat({ n, label }: { n: number; label: string }) {
  return (
    <div className="lg-flex-1 lg-property-view__stat-panel lg-property-view__div-i4">
      <div className="lg-fw-700 lg-text-brand lg-property-view__stat-box">{n}</div>
      <div className="lg-fs-sm lg-text-muted lg-mt-1">{label}</div>
    </div>
  );
}

/** Build 37: the property's zoning, and each parcel's when they differ. */
function zoningText(p: any): string {
  const z = (p.parcelZoning || []).filter((x: any) => x.zoning);
  const distinct = Array.from(new Set(z.map((x: any) => x.zoning)));
  if (distinct.length > 1) return z.map((x: any) => `${x.zoning} (${x.title})`).join('; ');
  return p.classification || '—';
}

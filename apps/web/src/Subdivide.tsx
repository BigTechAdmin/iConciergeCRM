import { useEffect, useState } from 'react';
import { api } from './api';
import { MUT } from './ui';
import { RequiredMark } from './Dialog';
import './styles/screens/batch6.css';

type Mode = 'torrens' | 'strata' | 'company' | 'part_strata';
const MODES: { key: Mode; label: string; plan: string; unit: string; agg: string | null }[] = [
  { key: 'torrens', label: 'Torrens lots', plan: 'Deposited Plan', unit: 'Land area (m²)', agg: null },
  { key: 'strata', label: 'Strata plan', plan: 'Strata Plan', unit: 'Unit entitlement', agg: 'Aggregate unit entitlement' },
  { key: 'company', label: 'Company title', plan: 'Company Title plan', unit: 'Shares', agg: 'Total shares' },
  { key: 'part_strata', label: 'Part-strata', plan: 'Strata Plan', unit: 'Unit entitlement', agg: 'Aggregate unit entitlement' },
];

/** Subdivide a property's parcel into Torrens lots, a Strata/Company plan, or a part-strata sub-scheme. */
export function Subdivide({ propertyId, onClose, onDone }: {
  propertyId: string; onClose: () => void; onDone: (msg: string) => void;
}) {
  const [parcelId, setParcelId] = useState<string | null>(null);
  const [parcelLabel, setParcelLabel] = useState('');
  const [isStrata, setIsStrata] = useState(false);
  const [mode, setMode] = useState<Mode>('torrens');
  const [planNumber, setPlanNumber] = useState('');
  const [aggregate, setAggregate] = useState('100');
  const [count, setCount] = useState(2);
  const [lots, setLots] = useState<{ lot: string; value: string }[]>([{ lot: '1', value: '' }, { lot: '2', value: '' }]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // post-subdivision: offer to raise a rates assessment for each new parcel
  const [result, setResult] = useState<{ label: string; outputs: any[] } | null>(null);
  const [ratCats, setRatCats] = useState<any[]>([]);
  const [ratCatsErr, setRatCatsErr] = useState<string | null>(null);
  const [ratCat, setRatCat] = useState('');
  const [rv, setRv] = useState('');
  const [assessMsg, setAssessMsg] = useState<string | null>(null);
  const cfg = MODES.find((m) => m.key === mode)!;

  useEffect(() => {
    api.property(propertyId).then((p) => {
      const parcel = p.parcels?.[0];
      if (parcel) { setParcelId(parcel.id); setParcelLabel(`${parcel.title || parcel.parcelNumber} — ${p.address}`); setIsStrata(!!parcel.isStrata); }
      else setError('This property has no parcel to subdivide.');
    }).catch((e) => setError(String(e.message || e)));
  }, [propertyId]);

  // Each subdivision type is completely independent: switching resets the lots
  // so lots you enter for one type never carry into another.
  function changeMode(m: Mode) {
    if (m === 'part_strata' && !isStrata) return; // greyed out for non-strata
    setMode(m); setPlanNumber(''); setCount(2); setAggregate('100');
    setLots([{ lot: '1', value: '' }, { lot: '2', value: '' }]);
  }

  function generate(n: number) {
    const c = Math.max(1, Math.min(50, n || 1));
    setCount(c);
    const rows = Array.from({ length: c }, (_, i) => ({ lot: String(i + 1), value: '' as string }));
    // auto-fill entitlements/shares evenly (remainder onto the last lot); user can change
    const agg = Number(aggregate) || 0;
    if (cfg.agg && agg > 0) {
      const base = Math.floor(agg / c);
      rows.forEach((r, i) => { r.value = String(i === c - 1 ? agg - base * (c - 1) : base); });
    }
    setLots(rows);
  }
  const setLot = (i: number, k: 'lot' | 'value', v: string) => setLots(lots.map((x, j) => j === i ? { ...x, [k]: v } : x));
  const valueSum = lots.reduce((a, l) => a + Number(l.value || 0), 0);
  const aggOk = !cfg.agg || valueSum === Number(aggregate);
  const namedLots = lots.filter((l) => l.lot.trim()).length;

  // Spell out exactly what still needs completing, so the Execute button is
  // never silently disabled with no explanation.
  const blockers: string[] = [];
  if (!parcelId) blockers.push('the parent parcel is still loading');
  if (!planNumber.trim()) blockers.push(`enter a ${cfg.plan} number`);
  if (namedLots < 2) blockers.push('give at least two lots a lot number');
  if (cfg.agg && !aggOk) blockers.push(`make the ${cfg.unit.toLowerCase()} total ${aggregate}`);
  const canSubmit = blockers.length === 0;

  async function submit() {
    if (!parcelId) return;
    setBusy(true); setError(null);
    try {
      let r: any, label: string;
      if (mode === 'torrens') {
        const children = lots.filter((l) => l.lot).map((l) => ({ lot: l.lot, landArea: l.value ? Number(l.value) : undefined }));
        r = await api.subdivideTorrens({ parcelId, planNumber, children });
        label = `Subdivided into ${r.outputs.length} Torrens lots (DP ${planNumber}).`;
      } else {
        const dto: any = { parcelId, planNumber, lots: lots.filter((l) => l.lot).map((l) => ({ lot: l.lot, value: Number(l.value || 0) })), aggregate: Number(aggregate) };
        const call = mode === 'strata' ? api.subdivideStrata : mode === 'company' ? api.subdivideCompany : api.subdividePartStrata;
        r = await call(dto);
        label = `Created ${cfg.label} plan ${planNumber} with ${r.outputs.length} lots.`;
      }
      // show the created lots and offer to raise an assessment for each
      setResult({ label, outputs: r.outputs || [] });
      /* Swallowed before. The rating categories are what the "Create
         assessments" write puts on every new parcel, so a failed read left the
         picker empty, reading as "this council has no rating categories", and
         the assessments would have been raised with none. */
      api.rateCategories().then((c) => { setRatCats(c); setRatCatsErr(null); }).catch((e: any) => { setRatCats([]); setRatCatsErr(String(e?.message || e)); });
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  async function raiseAssessments() {
    if (!result) return;
    setBusy(true); setError(null);
    try {
      const res = await api.createParcelAssessments(result.outputs.map((o) => ({ propertyId: o.propertyId, ratingCategoryCode: ratCat || undefined, rateableValue: rv ? Number(rv) : undefined })));
      setAssessMsg(`Raised a rates assessment for ${res.raised} parcel${res.raised === 1 ? '' : 's'}${res.skipped ? ` (${res.skipped} already had one)` : ''}.`);
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <div className="lg-overlay" onClick={onClose}>
      <div className="lg-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head"><span>Subdivide Property</span><button className="lg-close-x" aria-label="Close" onClick={onClose}><span aria-hidden="true">×</span></button></div>
        <div className="lg-drawer-body">
          {error && <div className="lg-err" role="alert">{error}</div>}

          {result ? (
            <div>
              <div className="lg-banner lg-mb-4 lg-subdivide__panel" role="status">{result.label}</div>
              <div className="lg-fw-700 lg-text-brand lg-mb-2">New parcels</div>
              <table className="lg-w-full lg-collapse lg-fs-md lg-mb-4">
                <thead><tr><th className="lg-text-left lg-text-muted lg-fw-600 lg-fs-sm lg-subdivide__head-cell lg-subdivide__th-i1">Parcel</th><th className="lg-text-left lg-text-muted lg-fw-600 lg-fs-sm lg-subdivide__head-cell lg-subdivide__th-i1">Title</th><th className="lg-text-left lg-text-muted lg-fw-600 lg-fs-sm lg-subdivide__head-cell lg-subdivide__th-i1">Address</th><th className="lg-text-left lg-text-muted lg-fw-600 lg-fs-sm lg-subdivide__head-cell lg-subdivide__th-i1">Assessment</th></tr></thead>
                <tbody>{result.outputs.map((o) => (
                  <tr key={o.parcelId}><td className="lg-subdivide__cell">{o.parcelNumber}</td><td className="lg-subdivide__cell">Lot {o.lot || ''} {planNumber}</td><td className="lg-subdivide__cell">{o.address}</td><td className={`lg-subdivide__cell ${(o.assessmentNumber) ? 'lg-subdivide__td-i5--v1a' : 'lg-subdivide__td-i5--v1b'}`}>{o.assessmentNumber || 'auto-created'}</td></tr>
                ))}</tbody>
              </table>

              {assessMsg ? <div className="lg-banner lg-subdivide__panel" role="status">{assessMsg}</div> : (
                <div className="lg-p-4 lg-subdivide__card">
                  <div className="lg-fw-700 lg-text-brand lg-mb-2">Create a rates assessment for each new parcel</div>
                  <div className="lg-fs-md lg-text-muted lg-mb-3">Every new parcel already has an assessment record — set the rating category and rateable value to apply to all {result.outputs.length} at once.</div>
                  <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
                    {ratCatsErr && <div className="lg-err lg-w-full" role="alert">The rating categories could not be read, so the picker below is empty rather than showing none. Creating assessments now would leave every new parcel without a rating category. {ratCatsErr}</div>}
                    <div><label className="lg-label">Rating category</label>
                      <select className="lg-input lg-mb-0" value={ratCat} onChange={(e) => setRatCat(e.target.value)}>
                        <option value="">— Leave unset —</option>
                        {ratCats.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
                      </select></div>
                    <div><label className="lg-label">Rateable value ($)</label>
                      <input className="lg-input lg-mb-0 lg-subdivide__input" type="number" value={rv} onChange={(e) => setRv(e.target.value)} placeholder="per lot" /></div>
                    <button className="lg-btn" disabled={busy} onClick={raiseAssessments}>{busy ? 'Working…' : 'Create assessments'}</button>
                  </div>
                </div>
              )}
            </div>
          ) : (<>
          <div className="lg-fs-md lg-mb-4 lg-subdivide__block">Parent parcel: <b>{parcelLabel || '…'}</b></div>

          <div className="lg-seg lg-wrap" >
            {MODES.map((m) => {
              const disabled = m.key === 'part_strata' && !isStrata;
              return (
                <button key={m.key} disabled={disabled}
                  title={disabled ? 'Only available when the property is an existing strata' : undefined}
                  className={`lg-seg-btn${mode === m.key ? ' lg-seg-btn--on' : ''} ${(disabled) ? 'lg-subdivide__button-i6--v1a' : 'lg-subdivide__button-i6--v1b'}`}
                  onClick={() => changeMode(m.key)}>{m.label}</button>
              );
            })}
          </div>
          {!isStrata && <div className="lg-hint lg-mb-2" >Part-strata is available only when the property is an existing strata scheme.</div>}
          {mode === 'part_strata' && <div className="lg-hint lg-mb-2" >Part-strata (strata-on-strata) subdivides a lot that already belongs to a strata scheme into a self-managed sub-scheme under the master owners corporation.</div>}
          {mode === 'company' && <div className="lg-hint lg-mb-2" >In a company title, owners hold shares in the company that owns the building (rather than a unit entitlement).</div>}

          <div className="lg-field">
            <label className="lg-label">New {cfg.plan} number<RequiredMark /></label>
            <input className="lg-input" value={planNumber} onChange={(e) => setPlanNumber(e.target.value)} placeholder="e.g. 1298765" />
          </div>

          {cfg.agg && (
            <div className="lg-field"><label className="lg-label">{cfg.agg}<RequiredMark /></label>
              <input className="lg-input" value={aggregate} onChange={(e) => setAggregate(e.target.value)} /></div>
          )}

          <div className="lg-lot-row lg-mb-3" >
            <label className="lg-label lg-m-0" >Number of lots</label>
            <input className="lg-input lg-mb-0 lg-subdivide__input-2" type="number" min={1} value={count} onChange={(e) => setCount(Number(e.target.value))} />
            <button className="lg-btn--sm" onClick={() => generate(count)}>Generate rows</button>
          </div>

          <label className="lg-label">Lots</label>
          {lots.map((l, i) => (
            <div key={i} className="lg-lot-row">
              <input className="lg-input lg-mb-0 lg-subdivide__input-2" placeholder="Lot" value={l.lot} onChange={(e) => setLot(i, 'lot', e.target.value)} />
              <input className="lg-input lg-mb-0" placeholder={cfg.unit} value={l.value} onChange={(e) => setLot(i, 'value', e.target.value)} />
              {lots.length > 1 && <button className="lg-btn--sm" aria-label={`Remove lot ${l.lot || i + 1}`} title="Remove this lot" onClick={() => setLots(lots.filter((_, j) => j !== i))}><span aria-hidden="true">✕</span></button>}
            </div>
          ))}
          <button className="lg-btn--sm" onClick={() => setLots([...lots, { lot: String(lots.length + 1), value: '' }])}>+ Add lot</button>

          {cfg.agg && (
            <div className={`lg-mt-3 lg-fs-md ${(aggOk) ? 'lg-subdivide__div-i7--v1a' : 'lg-subdivide__div-i7--v1b'}`}>
              {cfg.unit} totals <b>{valueSum}</b> / {aggregate} {aggOk ? '✓' : '(must match)'}
            </div>
          )}
          </>)}
        </div>
        <div className="lg-drawer-foot lg-col lg-items-stretch lg-gap-2" >
          {result ? (
            <div className="lg-flex lg-justify-end">
              <button className="lg-btn" onClick={() => onDone(result.label + (assessMsg ? ' ' + assessMsg : ''))}>Done</button>
            </div>
          ) : (<>
          {!canSubmit && (
            <div className="lg-fs-md lg-subdivide__card-2">
              To subdivide, please {blockers.join('; ')}.
            </div>
          )}
          <div className="lg-flex lg-justify-end lg-gap-2">
            <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
            <button className="lg-btn" disabled={busy || !canSubmit} onClick={submit}>{busy ? 'Working…' : 'Execute subdivision'}</button>
          </div>
          </>)}
        </div>
      </div>
    </div>
  );
}


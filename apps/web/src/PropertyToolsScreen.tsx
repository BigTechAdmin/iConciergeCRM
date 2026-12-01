import { useEffect, useRef, useState } from 'react';
import { PropertyBulkDrawer } from './PropertyBulk';
import { AddressAlignmentPanel } from './PropertyHubScreens';
import { MapSelection } from './GisLayers';
import { api } from './api';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { useDialogForm, RequiredMark } from './Dialog';
import './styles/screens/batch5.css';

/* Property Tools — adjoining-owner notifications (map/search-driven), parcel
 * maintenance (retiring or removing a parcel keyed in error) and the legacy
 * pipe-delimited flat-file extracts for external systems (mapping,
 * building/development, companion-animal, DataWorks). */

type Prop = { id: string; propertyNumber: string; address: string };

/** A parcel search hit. `removalEffect` is decided by the server, from the same
 *  expression the removal itself reads, so this screen can name the act before
 *  it happens instead of guessing at it. */
type Parcel = {
  id: string; parcelNumber: string; formattedTitle: string | null;
  address: string | null; status: string;
  removalEffect: 'blocked' | 'retire' | 'delete';
};

const DEFAULT_BODY =
  `Council is writing to advise you of a proposal affecting {{subject_address}}.\n\n` +
  `As the owner or occupier of a nearby property ({{address}}), you are invited to make a submission within 14 days.\n\n` +
  `Please quote your property number {{property_number}} in any correspondence.`;

export function PropertyToolsScreen({ canEdit = true }: { canEdit?: boolean }) {
  const [bulkIds, setBulkIds] = useState<string[] | null>(null);
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Property', 'Notifications, Parcels & Extracts')} />
      <div className="lg-p-5 lg-grid lg-gap-5 lg-property-tools-screen__box lg-property-tools-screen__div-i1">
        <NotificationsPanel canEdit={canEdit} />
        <ParcelMaintenancePanel canEdit={canEdit} />
        <AddressAlignmentPanel canEdit={canEdit} />
        <MapSelection onBulkUpdate={canEdit ? setBulkIds : undefined} />
        <ExtractsPanel />
        {bulkIds && <PropertyBulkDrawer propertyIds={bulkIds} onClose={() => setBulkIds(null)} />}
      </div>
    </div>
  );
}

function NotificationsPanel({ canEdit }: { canEdit: boolean }) {
  const [subject, setSubject] = useState<Prop | null>(null);
  const [affected, setAffected] = useState<Prop[]>([]);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Prop[]>([]);
  const [searchingFor, setSearchingFor] = useState<'subject' | 'affected' | null>(null);
  const [letterSubject, setLetterSubject] = useState('Notice of proposal affecting a nearby property');
  const form = useDialogForm();
  const [reference, setReference] = useState('');
  const [body, setBody] = useState(DEFAULT_BODY);
  const [includeOccupier, setIncludeOccupier] = useState(true);
  const [result, setResult] = useState<{ letters: number; properties: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function search(mode: 'subject' | 'affected') {
    setSearchingFor(mode); setError(null);
    try { setResults(await api.searchPropertiesTool(q)); } catch (e: any) { setError(e.message || String(e)); }
  }
  function pick(p: Prop) {
    if (searchingFor === 'subject') setSubject(p);
    else if (!affected.some((a) => a.id === p.id)) setAffected((xs) => [...xs, p]);
    setResults([]); setQ('');
  }
  async function send() {
    setError(null); setResult(null); setBusy(true);
    try {
      const r = await api.notifyAdjoining({
        subjectPropertyId: subject?.id, affectedPropertyIds: affected.map((a) => a.id),
        subject: letterSubject, body, includeOccupier, reference: reference || undefined,
      });
      setResult(r); setAffected([]);
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <div className="lg-property-tools-screen__card">
      <div className="lg-property-tools-screen__card-head">Adjoining-owner notifications</div>
      <p className="lg-fs-md lg-text-muted lg-mt-0">
        Pick the subject property, then search and add the adjoining / affected properties. Council generates an owner
        (and optional occupier) letter into each property’s communications timeline. Merge fields:
        <code className="lg-property-tools-screen__mono"> {'{{owner}}'} {'{{address}}'} {'{{subject_address}}'} {'{{property_number}}'}</code>.
      </p>
      {error && <div className="lg-err" role="alert">{error}</div>}
      {result && <div className="lg-banner lg-property-tools-screen__notifications-panel-box" role="status">Generated {result.letters} letter(s) across {result.properties} propert{result.properties === 1 ? 'y' : 'ies'} — see each property’s Notes / communications.</div>}

      <div className="lg-grid lg-gap-4 lg-property-tools-screen__div-i2">
        <div>
          <label className="lg-label">Subject property (the proposal site)</label>
          <div className="lg-flex lg-gap-2">
            <input className="lg-input lg-mb-2" placeholder="Search address / number…" value={searchingFor === 'subject' ? q : ''} onChange={(e) => { setQ(e.target.value); }} onFocus={() => setSearchingFor('subject')} onKeyDown={(e) => { if (e.key === 'Enter') search('subject'); }} />
            <button className="lg-btn--ghost" onClick={() => search('subject')}>Find</button>
          </div>
          {subject && <div className="lg-inline-flex lg-property-tools-screen__chip">{subject.address} <span className="lg-text-muted">#{subject.propertyNumber}</span> <button className="lg-property-tools-screen__x-btn" aria-label={`Clear the subject property, ${subject.address}`} title="Clear the subject property" onClick={() => setSubject(null)}><span aria-hidden="true">✕</span></button></div>}
        </div>
        <div>
          <label className="lg-label">Affected / adjoining properties</label>
          <div className="lg-flex lg-gap-2">
            <input className="lg-input lg-mb-2" placeholder="Search address / number…" value={searchingFor === 'affected' ? q : ''} onChange={(e) => setQ(e.target.value)} onFocus={() => setSearchingFor('affected')} onKeyDown={(e) => { if (e.key === 'Enter') search('affected'); }} />
            <button className="lg-btn--ghost" onClick={() => search('affected')}>Find</button>
          </div>
          <div className="lg-flex lg-wrap lg-gap-2">
            {affected.map((a) => <div key={a.id} className="lg-inline-flex lg-property-tools-screen__chip">{a.address} <button className="lg-property-tools-screen__x-btn" aria-label={`Remove ${a.address} from the affected properties`} title="Remove this property" onClick={() => setAffected((xs) => xs.filter((x) => x.id !== a.id))}><span aria-hidden="true">✕</span></button></div>)}
          </div>
        </div>
      </div>

      {results.length > 0 && (
        <div className="lg-mt-1 lg-mb-3 lg-property-tools-screen__notifications-panel-box-2">
          {results.map((p) => <div key={p.id} className="lg-property-tools-screen__result-row" onClick={() => pick(p)}><b>{p.address}</b> <span className="lg-text-muted lg-fs-sm">#{p.propertyNumber}</span></div>)}
        </div>
      )}

      <div className="lg-grid lg-gap-4 lg-mt-2 lg-property-tools-screen__div-i3">
        <div><label className="lg-label" htmlFor={form.id('letterSubject')}>Letter subject<RequiredMark /></label><input {...form.require('letterSubject', 'Letter subject', letterSubject)} className="lg-input" value={letterSubject} onChange={(e) => setLetterSubject(e.target.value)} /></div>
        <div><label className="lg-label">Reference (optional)</label><input className="lg-input" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. DA2026/123" /></div>
      </div>
      <label className="lg-label">Letter body</label>
      <textarea className="lg-input lg-property-tools-screen__notifications-panel-textarea" value={body} onChange={(e) => setBody(e.target.value)} />
      <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-property-tools-screen__notifications-panel-label">
        <input type="checkbox" checked={includeOccupier} onChange={(e) => setIncludeOccupier(e.target.checked)} /> Also address a letter “To the Occupier”
      </label>
      {form.banner}
      <div className="lg-flex lg-justify-end lg-items-center lg-gap-3">
        {form.whyDisabled}
        {/* `!affected.length` stays and is not a required field: the button's own
            label carries the count it would generate, so with nobody affected it
            reads "Generate letter(s)" with no number in it, and what is missing is
            the PROPERTY chosen above — whose neighbours are what the list is. */}
        <button {...form.saveButton(send, { busy: busy || !canEdit || !affected.length })} className="lg-btn">
          {busy ? 'Generating…' : `Generate ${affected.length ? affected.length * (includeOccupier ? 2 : 1) : ''} letter(s)`}
        </button>
      </div>
    </div>
  );
}

/**
 * Parcel maintenance — the only path to removing a parcel keyed in error.
 *
 * The server decides, and says, whether removing a given parcel RETIRES it (it
 * has a transaction history or a rate assessment, so it is marked inactive and
 * stays on the record) or DESTROYS it (nothing refers to it at all). Those are
 * different words to a records officer, so the confirmation uses the server's
 * own answer and never one word for the other. The consequence is in the
 * sentence, not in the colour of the button.
 */
function ParcelMaintenancePanel({ canEdit }: { canEdit: boolean }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Parcel[]>([]);
  const [searched, setSearched] = useState(false);
  const [confirming, setConfirming] = useState<Parcel | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const confirmRef = useRef<HTMLDivElement | null>(null);

  // Move focus onto the confirmation as it opens, so a keyboard or screen-reader
  // user meets the consequence before the buttons rather than after them.
  useEffect(() => { if (confirming) confirmRef.current?.focus(); }, [confirming]);

  async function search() {
    setError(null); setOutcome(null); setConfirming(null);
    try { setRows((await api.searchParcels(q)) as Parcel[]); setSearched(true); }
    catch (e: any) { setError(e.message || String(e)); }
  }
  async function remove(p: Parcel) {
    setBusy(true); setError(null);
    try {
      const r = await api.deleteParcelOp(p.id);
      // Report what actually happened, from the response's own flag. If a parcel
      // gained an assessment between the search and the press, the officer is told
      // it was retired, not told what the stale warning said.
      setOutcome(r?.deleted
        ? `Parcel ${r.parcelNumber || p.parcelNumber} was deleted permanently.`
        : `Parcel ${r?.parcelNumber || p.parcelNumber} was retired. It is now inactive and stays on the record.`);
      setConfirming(null);
      await search();
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="lg-property-tools-screen__card">
      <div className="lg-property-tools-screen__card-head">Parcel maintenance</div>
      <p className="lg-fs-md lg-text-muted lg-mt-0">
        Find a parcel and remove one keyed in error. A parcel with a transaction history or a rate assessment is
        <b> retired</b> (marked inactive and kept); a parcel nothing refers to is <b>deleted permanently</b>. The
        confirmation says which of the two applies before you commit to it.
      </p>
      {error && <div className="lg-err" role="alert">{error}</div>}
      {outcome && <div className="lg-banner lg-property-tools-screen__notifications-panel-box" role="status">{outcome}</div>}

      <label className="lg-label" htmlFor="parcel-search">Search parcels by number, title or address</label>
      <div className="lg-flex lg-gap-2">
        <input id="parcel-search" className="lg-input lg-mb-2" placeholder="e.g. 12345, DP 1024788, 9 Poplar Avenue" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') search(); }} />
        <button className="lg-btn--ghost" onClick={search}>Find</button>
      </div>

      {searched && rows.length === 0 && <div className="lg-fs-md lg-text-muted">No parcels match that search.</div>}
      {rows.length > 0 && (
        <table className="lg-w-full lg-collapse lg-fs-md">
          <caption className="lg-property-tools-screen__sr-only">Parcels matching your search, with the action available on each</caption>
          <thead><tr>{['Parcel', 'Title', 'Address', 'Status', 'Removal'].map((h) => (
            <th key={h} className="lg-text-left lg-p-2 lg-text-muted lg-property-tools-screen__parcel-maintenance-panel-head-cell">{h}</th>
          ))}</tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id}>
                <td className="lg-property-tools-screen__pcell">{p.parcelNumber}</td>
                <td className="lg-property-tools-screen__pcell">{p.formattedTitle || '—'}</td>
                <td className="lg-property-tools-screen__pcell">{p.address || '—'}</td>
                <td className="lg-capitalize lg-property-tools-screen__pcell">{p.status}</td>
                <td className="lg-nowrap lg-property-tools-screen__pcell">
                  {p.status === 'inactive'
                    ? <span className="lg-text-muted">Already retired</span>
                    : !canEdit
                      ? <span className="lg-text-muted">View only</span>
                      : <button className="lg-btn--ghost" onClick={() => { setOutcome(null); setConfirming(p); }}>
                          {p.removalEffect === 'delete' ? 'Delete parcel…' : 'Retire parcel…'}
                        </button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {confirming && (
        <div ref={confirmRef} tabIndex={-1} role="group" aria-labelledby="parcel-confirm-head"
             className="lg-p-4 lg-mt-3 lg-property-tools-screen__parcel-maintenance-panel-box">
          <div id="parcel-confirm-head" className="lg-fw-700 lg-mb-2">
            {confirming.removalEffect === 'delete'
              ? `Delete parcel ${confirming.parcelNumber} permanently?`
              : `Retire parcel ${confirming.parcelNumber}?`}
          </div>
          <p className="lg-fs-md lg-property-tools-screen__parcel-maintenance-panel-para">
            {confirming.removalEffect === 'delete'
              ? 'Nothing refers to this parcel: no transaction created it and no rate assessment stands against it. '
                + 'The record is destroyed and cannot be brought back.'
              : 'This parcel was created by a transaction or carries a rate assessment, so it is not destroyed. '
                + 'It is marked inactive and stays on the record, with its history intact.'}
          </p>
          <div className="lg-flex lg-gap-2">
            <button className="lg-btn--ghost" onClick={() => setConfirming(null)}>Cancel</button>
            <button className="lg-btn" disabled={busy} onClick={() => remove(confirming)}>
              {busy ? 'Working…' : confirming.removalEffect === 'delete' ? 'Delete permanently' : 'Retire parcel'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ExtractsPanel() {
  const extracts = [
    { kind: 'parcels', label: 'Parcels for mapping', desc: 'Lot/plan, land area, title type, status and centroid for GIS / IntraMaps.' },
    { kind: 'buildings', label: 'Building / development', desc: 'Improvements with type, classification, NCC class and construction.' },
    { kind: 'owners', label: 'Companion animal / owners', desc: 'Current owner + postal address per property for the animal register.' },
    { kind: 'dataworks', label: 'DataWorks / records', desc: 'Property, assessment number, classification and primary owner.' },
  ];
  return (
    <div className="lg-property-tools-screen__card">
      <div className="lg-property-tools-screen__card-head">Legacy flat-file extracts</div>
      <p className="lg-fs-md lg-text-muted lg-mt-0">Pipe-delimited (<code className="lg-property-tools-screen__mono">|</code>) text files with a header row, for loading into external mapping and records systems.</p>
      <div className="lg-grid lg-gap-3 lg-property-tools-screen__div-i2">
        {extracts.map((x) => (
          <div key={x.kind} className="lg-p-4 lg-property-tools-screen__extracts-panel-box">
            <div className="lg-fw-700 lg-text-brand lg-mb-1">{x.label}</div>
            <div className="lg-fs-md lg-text-muted lg-mb-3">{x.desc}</div>
            <a href={api.extractUrl(x.kind)} target="_blank" rel="noreferrer" className="lg-btn--ghost lg-inline-block lg-property-tools-screen__extracts-panel-link">Download extract</a>
          </div>
        ))}
      </div>
    </div>
  );
}


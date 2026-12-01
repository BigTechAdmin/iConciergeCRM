import { useState } from 'react';
import { readCsvFile, encodingNotice } from './csv-encoding.mjs';
import { civicaAuthority, downloadCivicaFile } from './api';
import { StatusChip } from './ui';
import './styles/screens/batch6.css';

/* =============================================================================
 * Moving from Civica Authority (CRM-14), on the Set Up Your Council screen.
 *
 * The council's Authority administrator produces the seven files the extract
 * specification describes. This panel reads them (in the file's own encoding:
 * an Authority export is usually Windows-1252), checks them without writing
 * anything, and then loads them through the same four loaders the steps on the
 * left use, so every row it writes is in those steps' batches and can be undone
 * from there. The reconciliation it shows is counted from the database after
 * the load, not taken from the loaders' own totals.
 * ===========================================================================*/
const FILES: Array<{ key: string; file: string; title: string }> = [
  { key: 'names', file: 'NAR_NAME.csv', title: 'Names' },
  { key: 'addresses', file: 'NAR_ADDRESS.csv', title: 'Addresses of names' },
  { key: 'contacts', file: 'NAR_CONTACT.csv', title: 'Contact details' },
  { key: 'associations', file: 'NAR_PROPERTY.csv', title: 'Name to property associations' },
  { key: 'requests', file: 'CRM_REQUEST.csv', title: 'Customer requests' },
  { key: 'actions', file: 'CRM_ACTION.csv', title: 'Request actions' },
  { key: 'notes', file: 'CRM_NOTE.csv', title: 'Request notes' },
];

/** "AUTH = OURS" lines into a map. Blank lines and lines with no "=" are ignored. */
function readMap(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}
const writeMap = (m: Record<string, string>) => Object.entries(m).map(([k, v]) => `${k} = ${v}`).join('\n');

export function CivicaAuthorityKit({ canRun }: { canRun: boolean }) {
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<Record<string, { name: string; text: string; note: string | null }>>({});
  const [statusText, setStatusText] = useState('');
  const [typeText, setTypeText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);

  const body = () => ({
    files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.text])),
    statusMap: readMap(statusText), typeMap: readMap(typeText),
  });
  const go = async (what: 'preview' | 'load') => {
    setBusy(what); setErr(null);
    try { setResult(await (what === 'preview' ? civicaAuthority.preview(body()) : civicaAuthority.load(body()))); }
    catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(null); }
  };
  const useSample = async () => {
    setBusy('sample'); setErr(null);
    try {
      const s = await civicaAuthority.sample();
      setFiles(Object.fromEntries(FILES.map((f) => [f.key, { name: `${f.file} (anonymised sample)`, text: s.files[f.key] || '', note: null }])));
      setTypeText(writeMap(s.typeMap));
      setResult(null);
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(null); }
  };
  const pick = async (key: string, f: File | undefined) => {
    if (!f) return;
    const read = await readCsvFile(f);
    setFiles((x) => ({ ...x, [key]: { name: f.name, text: read.text, note: encodingNotice(read) } }));
    setResult(null);
  };
  const dl = (key: string, sample: boolean) => downloadCivicaFile(key, sample).catch((e) => setErr(e?.message || String(e)));
  const haveFiles = Object.keys(files).length > 0;
  const rec = result?.reconciliation;

  return (
    <section aria-labelledby="civica-kit-h" className="lg-mb-4 lg-fs-md lg-text-ink lg-civica-authority-kit__section">
      <h2 id="civica-kit-h" className="lg-fs-base lg-m-0 lg-flex lg-items-center lg-gap-3">
        Moving from Civica Authority
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="lg-btn--ghost lg-fw-400 lg-civica-authority-kit__btn">
          {open ? 'Hide' : 'Show'} the migration kit
        </button>
      </h2>
      {open && (
        <div className="lg-mt-3">
          <p className="lg-text-muted lg-fs-md lg-civica-authority-kit__para">
            Brings the Name and Address Register (names, addresses, contact details and the names on each property) and the
            customer request history (requests, actions and notes) across from Authority. Load Properties and the request
            types and statuses first. Check the extract before loading it: nothing is written until you choose Load, and a second
            load of the same extract updates what is there rather than adding to it. The full specification, the matching
            rules and the cutover runbook are in the Civica Authority migration guide shipped in the docs folder.
          </p>

          <table className="lg-collapse lg-w-full lg-mb-3">
            <caption className="lg-text-left lg-fw-700 lg-civica-authority-kit__caption">The seven files of the extract</caption>
            <thead><tr>{['File', 'What it holds', 'Chosen', ''].map((h) => <th key={h} scope="col" className="lg-text-left lg-fs-sm lg-civica-authority-kit__btn lg-civica-authority-kit__th-i1">{h}</th>)}</tr></thead>
            <tbody>
              {FILES.map((f) => (
                <tr key={f.key}>
                  <td className="lg-nowrap lg-civica-authority-kit__btn"><code>{f.file}</code></td>
                  <td className="lg-civica-authority-kit__btn">{f.title}</td>
                  <td className="lg-civica-authority-kit__btn">
                    {files[f.key] ? files[f.key].name : <span className="lg-text-muted">Not chosen</span>}
                    {files[f.key]?.note && <div role="status" className="lg-text-muted lg-fs-sm">{files[f.key].note}</div>}
                  </td>
                  <td className="lg-nowrap lg-civica-authority-kit__btn">
                    {canRun && (
                      <label className="lg-btn--sm lg-inline-block lg-pointer lg-mr-2" >
                        Choose file
                        <input type="file" accept=".csv,text/csv" aria-label={`Choose ${f.file}`} className="lg-civica-authority-kit__input lg-civica-authority-kit__input-i2"
                          onChange={(e) => { void pick(f.key, e.target.files?.[0]); e.target.value = ''; }} />
                      </label>
                    )}
                    <button type="button" className="lg-btn--sm" onClick={() => dl(f.key, false)}>Blank file</button>{' '}
                    <button type="button" className="lg-btn--sm" onClick={() => dl(f.key, true)}>Sample</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="lg-flex lg-gap-3 lg-wrap lg-mb-3">
            <div className="lg-civica-authority-kit__div-i3">
              <label htmlFor="civica-status-map" className="lg-label">Status table additions (Authority code = status here)</label>
              <textarea id="civica-status-map" className="lg-input lg-civica-authority-kit__textarea" value={statusText} onChange={(e) => setStatusText(e.target.value)}
                placeholder={'RESOLVED = closed\nPEND = on_hold'} />
              <div className="lg-fs-sm lg-text-muted">The kit already knows the usual Authority codes (O, INPROG, COMP, CANC and others). Add any it reports as unknown.</div>
            </div>
            <div className="lg-civica-authority-kit__div-i3">
              <label htmlFor="civica-type-map" className="lg-label">Request types (Authority type = request type here)</label>
              <textarea id="civica-type-map" className="lg-input lg-civica-authority-kit__textarea" value={typeText} onChange={(e) => setTypeText(e.target.value)}
                placeholder={'RD-POTHOLE = POTHOLE'} />
              <div className="lg-fs-sm lg-text-muted">A type spelled the same way in both systems needs no line.</div>
            </div>
          </div>

          {canRun ? (
            <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3">
              <button type="button" className="lg-btn--ghost" onClick={() => void useSample()} aria-busy={busy === 'sample'}>Use the anonymised sample</button>
              {haveFiles && <button type="button" className="lg-btn--ghost" onClick={() => void go('preview')} aria-busy={busy === 'preview'}>{busy === 'preview' ? 'Checking' : 'Check the extract'}</button>}
              {haveFiles && <button type="button" className="lg-btn" onClick={() => void go('load')} aria-busy={busy === 'load'}>{busy === 'load' ? 'Loading' : 'Load into the register'}</button>}
            </div>
          ) : (
            <div role="status" className="lg-text-muted lg-mb-3">Loading an extract needs the migration.run permission.</div>
          )}
          {err && <div className="lg-err" role="alert">{err}</div>}

          {result && (
            <div aria-live="polite">
              <h3 className="lg-fs-base lg-civica-authority-kit__heading">{result.mode === 'load' ? 'What was loaded' : 'What a load would do'}</h3>
              <div className="lg-flex lg-gap-5 lg-wrap lg-mb-2">
                <span>Customers: <b>{result.willLoad.customers}</b> of {result.source.names} names</span>
                <span>Property associations: <b>{result.willLoad.associations}</b> of {result.source.associations}</span>
                <span>Requests: <b>{result.willLoad.requests}</b> of {result.source.requests}</span>
                <span>Actions and notes: <b>{result.willLoad.notes}</b> of {result.source.actions + result.source.notes}</span>
              </div>
              <div className="lg-text-muted lg-fs-md lg-mb-2">
                Properties found by number {result.propertyMatches['property number']}, by assessment {result.propertyMatches['assessment number']},
                by address {result.propertyMatches.address}, not found {result.propertyMatches['not found']}.
                {' '}{result.deceasedNames ? `${result.deceasedNames} deceased and ` : ''}{result.inactiveNames} inactive name(s) are loaded as they are.
                {result.contactsNotLoaded ? ` ${result.contactsNotLoaded} contact detail(s) of a type this product does not hold (fax, web) are left out.` : ''}
              </div>
              {result.missingColumns?.length > 0 && (
                <div className="lg-err" role="alert">Missing columns: {result.missingColumns.map((m: any) => `${m.file} ${m.column}`).join(', ')}.</div>
              )}
              {result.merges.length > 0 && (
                <details className="lg-mb-2"><summary>{result.merges.length} name(s) merged into another</summary>
                  <ul className="lg-civica-authority-kit__list">{result.merges.map((m: any) => <li key={m.from}>NAR {m.from} into NAR {m.into}: {m.why}</li>)}</ul>
                </details>
              )}
              {result.possibleDuplicates.length > 0 && (
                <details open className="lg-mb-2"><summary>{result.possibleDuplicates.length} possible duplicate(s) for an officer to decide</summary>
                  <ul className="lg-civica-authority-kit__list">{result.possibleDuplicates.map((d: any) => <li key={d.names.join('-')}>NAR {d.names.join(', ')}: {d.why}</li>)}</ul>
                </details>
              )}
              {result.excluded.length > 0 && (
                <details open className="lg-mb-2"><summary>{result.excluded.length} row(s) not loaded, with the reason</summary>
                  <ul className="lg-civica-authority-kit__list">{result.excluded.map((x: any, i: number) => <li key={i}><code>{x.file}</code> {x.key}: {x.reason}</li>)}</ul>
                </details>
              )}
              {result.customerDryRun?.errors?.length > 0 && (
                <div className="lg-err" role="alert">The customer loader would refuse {result.customerDryRun.errors.length} row(s): {result.customerDryRun.errors.slice(0, 5).map((e: any) => e.message).join(' ')}</div>
              )}

              {rec && (
                <>
                  <h3 className="lg-fs-base lg-flex lg-gap-2 lg-items-center lg-civica-authority-kit__heading">
                    Reconciliation <StatusChip label={rec.balances ? 'Balances' : 'Does not balance'} tone={rec.balances ? 'good' : 'bad'} />
                  </h3>
                  <p role="status" className="lg-civica-authority-kit__para-2">{rec.sentence}</p>
                  <table className="lg-collapse lg-w-full lg-mb-2">
                    <caption className="lg-text-left lg-fs-sm lg-text-muted lg-civica-authority-kit__caption">Counted from the register after the load</caption>
                    <thead><tr>{['', 'In the extract', 'In the register', 'Merged or collapsed', 'Not loaded', 'Refused by a loader', ''].map((h, i) => <th key={i} scope="col" className="lg-text-left lg-fs-sm lg-civica-authority-kit__btn lg-civica-authority-kit__th-i1">{h}</th>)}</tr></thead>
                    <tbody>{rec.lines.map((l: any) => (
                      <tr key={l.label}>
                        <th scope="row" className="lg-text-left lg-fw-600 lg-civica-authority-kit__btn">{l.label}</th>
                        <td className="lg-civica-authority-kit__btn">{l.source}</td><td className="lg-civica-authority-kit__btn">{l.loaded}</td>
                        <td className="lg-civica-authority-kit__btn">{l.mergedOrCollapsed}</td><td className="lg-civica-authority-kit__btn">{l.notLoaded}</td>
                        <td className="lg-civica-authority-kit__btn">{l.refusedByLoader}</td>
                        <td className="lg-civica-authority-kit__btn"><StatusChip label={l.balances ? 'Balances' : 'Check'} tone={l.balances ? 'good' : 'bad'} /></td>
                      </tr>
                    ))}</tbody>
                  </table>
                  <details><summary>Sampled records, compared field by field</summary>
                    {[...rec.samples.customers, ...rec.samples.requests].map((s: any) => (
                      <div key={s.key} className="lg-civica-authority-kit__box">
                        <b>{s.key}</b> <StatusChip label={s.same ? 'Matches' : 'Differs'} tone={s.same ? 'good' : 'bad'} />
                        <div className="lg-fs-md lg-text-muted">{s.checks.map((c: any) => `${c.field}: ${c.extract || '(blank)'}${c.same ? '' : ` but the register has ${c.register || '(blank)'}`}`).join('; ')}</div>
                      </div>
                    ))}
                  </details>
                  {result.steps && (
                    <div className="lg-fs-md lg-text-muted lg-mt-2">
                      Each step is a batch on its own step to the left, where its rows can be read and the step undone:{' '}
                      {result.steps.map((s: any) => `${s.entity} ${s.inserted} added, ${s.updated} updated${s.failed ? `, ${s.failed} refused` : ''}`).join('; ')}.
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

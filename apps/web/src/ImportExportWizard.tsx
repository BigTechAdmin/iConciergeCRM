import { useEffect, useState } from 'react';
import { readCsvFile, encodingNotice } from './csv-encoding.mjs';
import { DIcon } from './DashKit';
import { api, downloadCsv, ImportResult } from './api';
import { MUT } from './ui';
import { ScreenPage } from './ScreenChrome';
// The one browser-side CSV parser (csv.ts). This screen still parses in the
// browser because its endpoint takes ROWS — it is for a register exported to
// Excel, corrected and put back, a few thousand rows at a time. A cutover goes
// through the migration wizard, which uploads the raw file and lets the server
// parse it. Neither of them owns a parser of its own any more.
import { parseCsv, normHeader as norm } from './csv';
import './styles/screens/batch2.css';

type ImportField = { code: string; label: string; required: boolean; hint?: string | null };

type Step = 'choose' | 'export' | 'import';

/** Import / Export wizard — choose a direction, then export a CSV (all or the
 *  current filtered view) or import records from a CSV via a guided column map. */
export function ImportExportWizard({ viewCode, entity, entityLabel, filters, onClose, onDone }: {
  viewCode: string; entity: string; entityLabel: string;
  filters?: Record<string, string>; onClose: () => void; onDone: (msg: string) => void;
}) {
  const [step, setStep] = useState<Step>('choose');
  const [scope, setScope] = useState<'all' | 'filtered'>('all');
  const [importable, setImportable] = useState<ImportField[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [dataRows, setDataRows] = useState<string[][]>([]);
  const [fileName, setFileName] = useState('');
  const [mapping, setMapping] = useState<Record<number, string>>({});
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  /* What character set the opened file turned out to be, when it was not UTF-8.
     Shown rather than decided quietly — see csv-encoding.mjs. */
  const [encodingNote, setEncodingNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const hasFilters = !!filters && Object.values(filters).some((v) => v && v.trim());

  // Importable target fields come from the server so registers expose their
  // real reference fields (Street Type, Suburb) — not just plain columns.
  useEffect(() => {
    if (step !== 'import' || importable.length) return;
    api.importSchema(entity).then((r) => setImportable(r.fields)).catch((e) => setError(String(e.message || e)));
  }, [step, entity, importable.length]);

  function ingest(text: string, name: string) {
    const rows = parseCsv(text);
    if (rows.length < 1) { setError('That file has no rows.'); return; }
    const hdr = rows[0];
    setHeaders(hdr); setDataRows(rows.slice(1)); setFileName(name); setError(null);
    // auto-map each column to a field by matching header to code or label
    const map: Record<number, string> = {};
    hdr.forEach((h, i) => {
      const hit = importable.find((f) => norm(f.code) === norm(h) || norm(f.label) === norm(h));
      if (hit) map[i] = hit.code;
    });
    setMapping(map);
  }
  async function onFile(e: any) {
    const f = e.target.files?.[0]; if (!f) return;
    // readCsvFile, not FileReader.readAsText: see csv-encoding.mjs.
    const read = await readCsvFile(f);
    setEncodingNote(encodingNotice(read));
    ingest(read.text, f.name);
  }

  const mappedCols = Object.entries(mapping).filter(([, code]) => code);
  function buildRows(): Array<Record<string, any>> {
    return dataRows.map((r) => {
      const o: Record<string, any> = {};
      for (const [i, code] of mappedCols) { const v = r[Number(i)]; if (v !== undefined && v !== '') o[code] = v; }
      return o;
    });
  }

  async function doImport() {
    setBusy(true); setError(null);
    try {
      const res = await api.importRecords({ entity, rows: buildRows() });
      setResult(res);
      if (res.failed === 0) {
        const parts = [res.created ? `${res.created} added` : '', res.updated ? `${res.updated} updated` : ''].filter(Boolean);
        onDone(`Import complete — ${parts.join(', ') || 'nothing to import'} (${entityLabel}).`);
      }
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  function exportNow() {
    if (scope === 'filtered' && filters) {
      // filtered export uses the on-screen grid columns
      downloadCsv(viewCode, filters, `${entity}.csv`);
    } else {
      // full export: same columns as the import template (incl. custom fields), so
      // it round-trips cleanly back through Import.
      window.open(api.importExportUrl(entity), '_blank');
    }
    onDone(`Exported ${entityLabel} to ${entity}.csv (opened in your Downloads).`);
  }
  function template() {
    // Server-side template: header of field labels + one worked example row (for
    // property this shows the title Lot/Plan/Title Type alongside the details).
    window.open(api.importTemplateUrl(entity), '_blank');
  }

  return (
    <ScreenPage title={`Import / Export — ${entityLabel}`} footer={<>
      {step === 'choose' && <button className="lg-btn--ghost" onClick={onClose}>Close</button>}
      {step === 'export' && <>
        <button className="lg-btn--ghost" onClick={() => setStep('choose')}>‹ Back</button>
        <button className="lg-btn" onClick={exportNow}>Download CSV</button>
      </>}
      {step === 'import' && !result && <>
        <button className="lg-btn--ghost" onClick={() => setStep('choose')}>‹ Back</button>
        <button className="lg-btn" disabled={busy || dataRows.length === 0 || mappedCols.length === 0} onClick={doImport}>
          {busy ? 'Importing…' : `Import ${dataRows.length || ''} row${dataRows.length === 1 ? '' : 's'}`}
        </button>
      </>}
      {step === 'import' && result && <>
        <button className="lg-btn--ghost" onClick={() => { setResult(null); setHeaders([]); setDataRows([]); setFileName(''); }}>Import another file</button>
        <button className="lg-btn" onClick={onClose}>Done</button>
      </>}
    </>}>
      <div>
          {error && <div className="lg-err" role="alert">{error}</div>}
          {encodingNote && (
                      <div role="status" className="lg-fs-md lg-mb-3 lg-import-export-wizard__card">
                        {encodingNote}
                      </div>
                    )}

          {step === 'choose' && (
            <div className="lg-flex lg-gap-4">
              <button className="lg-flex-1 lg-import-export-wizard__choice-card" onClick={() => setStep('export')}>
                <div className="lg-text-muted lg-flex"><DIcon k="upload" size={28} /></div>
                <div className="lg-fw-700 lg-mt-2">Export</div>
                <div className="lg-fs-md lg-text-muted lg-mt-1">Download your {entityLabel} records as a CSV (opens in Excel).</div>
              </button>
              <button className="lg-flex-1 lg-import-export-wizard__choice-card" onClick={() => setStep('import')}>
                <div className="lg-text-muted lg-flex"><DIcon k="download" size={28} /></div>
                <div className="lg-fw-700 lg-mt-2">Import</div>
                <div className="lg-fs-md lg-text-muted lg-mt-1">Load records from a CSV. We’ll match the columns for you first.</div>
              </button>
            </div>
          )}

          {step === 'export' && (
            <div>
              <div className="lg-fs-md lg-mb-3 lg-import-export-wizard__color-blue-750">Choose what to export, then download.</div>
              <label className="lg-flex lg-import-export-wizard__radio-row"><input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} /> All {entityLabel} records</label>
              <label className={`lg-flex lg-import-export-wizard__radio-row ${(hasFilters) ? 'lg-import-export-wizard__label-i1--v1a' : 'lg-import-export-wizard__label-i1--v1b'}`}>
                <input type="radio" disabled={!hasFilters} checked={scope === 'filtered'} onChange={() => setScope('filtered')} />
                Only records matching the filters currently on screen {hasFilters ? '' : '(no filters set)'}
              </label>
              <div className="lg-mt-4 lg-fs-md lg-text-muted">
                A full export uses the <b>same columns as the import template — including any custom fields</b> you've
                added — so you can edit it in Excel and load it straight back in via <b>Import</b>.
              </div>
            </div>
          )}

          {step === 'import' && !result && (
            <div>
              <div className="lg-fs-md lg-mb-3 lg-import-export-wizard__color-blue-750">
                Upload a CSV (or <button className="lg-import-export-wizard__link-btn" onClick={template}>download a blank template</button> to fill in first).
              </div>
              <input type="file" aria-label="Choose a CSV file to import" accept=".csv,text/csv" onChange={onFile} className="lg-mb-2" />
              {fileName && <div className="lg-fs-md lg-mb-3 lg-import-export-wizard__color-green-750">Loaded <b>{fileName}</b> — {dataRows.length} row{dataRows.length === 1 ? '' : 's'}.</div>}

              {headers.length > 0 && (
                <>
                  <div className="lg-fw-600 lg-fs-md lg-import-export-wizard__margin-sp-3-0-sp-2">Match your columns to fields</div>
                  <table className="lg-w-full lg-collapse lg-fs-md">
                    <thead><tr><th className="lg-import-export-wizard__map-th">Your column</th><th className="lg-import-export-wizard__map-th">Imports into</th><th className="lg-import-export-wizard__map-th">First value</th></tr></thead>
                    <tbody>
                      {headers.map((h, i) => (
                        <tr key={i}>
                          <td className="lg-import-export-wizard__map-td"><b>{h || <span className="lg-text-muted">(blank)</span>}</b></td>
                          <td className="lg-import-export-wizard__map-td">
                            <select className="lg-input lg-mb-0" value={mapping[i] ?? ''} onChange={(e) => setMapping((m) => ({ ...m, [i]: e.target.value }))}>
                              <option value="">— Don’t import —</option>
                              {importable.map((f) => <option key={f.code} value={f.code}>{f.label}{f.required ? ' *' : ''}</option>)}
                            </select>
                            {mapping[i] && importable.find((f) => f.code === mapping[i])?.hint &&
                              <div className="lg-fs-xs lg-text-muted lg-mt-1">{importable.find((f) => f.code === mapping[i])!.hint}</div>}
                          </td>
                          <td className="lg-text-muted lg-import-export-wizard__map-td">{dataRows[0]?.[i] ?? ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="lg-fs-sm lg-text-muted lg-mt-2">
                    {mappedCols.length} of {headers.length} columns will be imported. Fields marked * are required.
                    Dropdown values can be the label (e.g. “Residential”) or its code.
                  </div>
                </>
              )}
            </div>
          )}

          {step === 'import' && result && (
            <div>
              <div className="lg-banner lg-mb-3" role="status">
                Processed <b>{result.total}</b> rows — <b>{result.created}</b> added{result.updated ? <> , <b>{result.updated}</b> updated</> : null}.
                {result.failed > 0 && <> <b className="lg-text-danger">{result.failed}</b> could not be imported.</>}
              </div>
              {result.failed > 0 && (
                <div className="lg-import-export-wizard__card-2">
                  <table className="lg-w-full lg-collapse lg-fs-md">
                    <thead><tr><th className="lg-import-export-wizard__map-th">Row</th><th className="lg-import-export-wizard__map-th">Problem</th></tr></thead>
                    <tbody>{result.errors.map((er, i) => (
                      <tr key={i}><td className="lg-import-export-wizard__map-td">{er.row}</td><td className="lg-text-danger lg-import-export-wizard__map-td">{er.message}</td></tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </div>
          )}
      </div>
    </ScreenPage>
  );
}


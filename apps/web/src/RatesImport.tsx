import { useState } from 'react';
import { readCsvFile, encodingNotice } from './csv-encoding.mjs';
import { PURPLE } from './ui';
import { Panel } from './RatesFunctions';

// The shared browser CSV helper (csv.ts). This screen keeps parsing in the
// browser because its endpoints take rows and its files are small — a payment
// or valuation file out of the agency, often pasted straight out of Excel, which
// is why it accepts tabs as well as commas. A council's cutover goes through the
// migration wizard, which uploads the raw file and lets the server parse it.
import { parseCsv, normHeader as norm, downloadText } from './csv';
import { RequiredMark } from './Dialog';
import './styles/screens/batch3.css';

type Field = { code: string; label: string; required?: boolean; aliases?: string[] };


/** File-based import with automatic column mapping — the same flow as the other
 *  modules' Import/Export. Upload a spreadsheet saved as CSV; we match the
 *  columns, you confirm the mapping, then import. */
export function FileImport({ title, blurb, fields, templateName, onImport, formatResult }: {
  title: string; blurb: string; fields: Field[]; templateName: string;
  onImport: (rows: Array<Record<string, any>>) => Promise<any>; formatResult: (r: any) => string;
}) {
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [fileName, setFileName] = useState('');
  const [mapping, setMapping] = useState<Record<string, number>>({}); // fieldCode -> column index
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /* What character set the opened file turned out to be, when it was not UTF-8.
     Shown rather than decided quietly — see csv-encoding.mjs. */
  const [encodingNote, setEncodingNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function ingest(text: string, name: string) {
    // Tabs as well as commas: these files are as often pasted out of Excel as saved from it.
    const parsed = parseCsv(text, [',', '\t']);
    if (parsed.length < 1) { setError('That file has no rows.'); return; }
    // detect a header row: if the first row has no numbers where amounts are expected, treat as header
    const looksHeader = parsed[0].some((c) => /[a-z]/i.test(c)) && !parsed[0].some((c) => /^\-?\d+(\.\d+)?$/.test(c.trim()));
    const hdr = looksHeader ? parsed[0] : parsed[0].map((_, i) => `Column ${i + 1}`);
    const body = looksHeader ? parsed.slice(1) : parsed;
    setHeaders(hdr); setRows(body); setFileName(name); setError(null); setResult(null);
    const map: Record<string, number> = {};
    fields.forEach((f) => {
      const idx = hdr.findIndex((h) => norm(h) === norm(f.code) || norm(h) === norm(f.label) || (f.aliases || []).some((a) => norm(a) === norm(h)));
      if (idx >= 0) map[f.code] = idx;
    });
    // if nothing matched (no header), fall back to positional mapping
    if (Object.keys(map).length === 0) fields.forEach((f, i) => { if (i < hdr.length) map[f.code] = i; });
    setMapping(map);
  }
  async function onFile(e: any) {
    const f = e.target.files?.[0]; if (!f) return;
    // readCsvFile, not FileReader.readAsText: see csv-encoding.mjs.
    const read = await readCsvFile(f);
    setEncodingNote(encodingNotice(read));
    ingest(read.text, f.name);
  }

  const ready = headers.length > 0 && fields.filter((f) => f.required).every((f) => mapping[f.code] != null);
  function buildRows() {
    return rows.map((r) => {
      const o: Record<string, any> = {};
      for (const f of fields) { const i = mapping[f.code]; if (i != null && r[i] !== undefined && r[i] !== '') o[f.code] = r[i]; }
      return o;
    }).filter((o) => fields.filter((f) => f.required).every((f) => o[f.code] != null && o[f.code] !== ''));
  }
  async function run() {
    setBusy(true); setError(null); setResult(null);
    try { const r = await onImport(buildRows()); setResult(formatResult(r)); } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  const validCount = headers.length ? buildRows().length : 0;

  return (
    <Panel title={title} blurb={blurb}>
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-4">
        <label className="lg-btn lg-pointer lg-inline-block" >
          Choose spreadsheet (CSV)
          <input type="file" accept=".csv,.tsv,.txt,text/csv" className="lg-rates-import__input-i1" onChange={onFile} />
        </label>
        <button className="lg-btn--ghost" onClick={() => downloadText(templateName, fields.map((f) => f.label).join(',') + '\n')}>Download template</button>
        {fileName && <span className="lg-hint">{fileName} · {rows.length} row{rows.length === 1 ? '' : 's'}</span>}
      </div>
      <div className="lg-hint lg-mb-4" >Export your spreadsheet from Excel as CSV (File → Save As → CSV), then choose it here. We match the columns automatically — confirm below.</div>

      {error && <div className="lg-err" role="alert">{error}</div>}
      {encodingNote && (
                  <div role="status" className="lg-fs-md lg-mb-3 lg-rates-import__file-import-callout">
                    {encodingNote}
                  </div>
                )}

      {headers.length > 0 && (
        <>
          <div className="lg-group-head">Match columns</div>
          <table className="lg-table lg-rates-import__file-import-max-w-620">
            <thead><tr><th className="lg-th--last">Field</th><th className="lg-th--last">Spreadsheet column</th></tr></thead>
            <tbody>
              {fields.map((f) => (
                <tr key={f.code}>
                  <td className="lg-td">{f.label}{f.required && <RequiredMark />}</td>
                  <td className="lg-td">
                    <select className="lg-input lg-mb-0" value={mapping[f.code] ?? ''} onChange={(e) => setMapping({ ...mapping, [f.code]: e.target.value === '' ? undefined as any : Number(e.target.value) })}>
                      <option value="">— not mapped —</option>
                      {headers.map((h, i) => <option key={i} value={i}>{h}{rows[0] ? ` (e.g. ${rows[0][i] ?? ''})` : ''}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="lg-flex lg-gap-3 lg-items-center lg-mt-4">
            {/* LEFT DEAD DELIBERATELY, and it is two of the recognised shapes at once: the
                button's own label counts the rows it would import, so with nothing parsed it
                reads "Import 0 rows"; and `ready` is the read-back — the file has to be
                parsed and checked before an import can be offered at all. */}
            <button className="lg-btn" title="Map the required columns (marked *) first." disabled={!ready || busy} onClick={run}>{busy ? 'Importing…' : `Import ${validCount} row${validCount === 1 ? '' : 's'}`}</button>
            {!ready && <span className="lg-hint lg-rates-import__file-import-tone">Map the required field(s) marked *.</span>}
          </div>
        </>
      )}
      {result && <div className="lg-banner lg-mt-4" role="status">{result}</div>}
    </Panel>
  );
}

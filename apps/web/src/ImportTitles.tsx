import { useEffect, useState } from 'react';
import { readCsvFile, encodingNotice } from './csv-encoding.mjs';
import { api } from './api';
import { ScreenPage } from './ScreenChrome';
import { useDialogForm, RequiredMark } from './Dialog';
import './styles/screens/batch5.css';

/** Title / LPI bulk import: choose a source format, provide the file, run it. */
export function ImportTitles({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void; }) {
  const [formats, setFormats] = useState<Array<{ code: string; name: string; matchKeyField: string; kind: string }>>([]);
  const [format, setFormat] = useState('GENERIC_TITLE_CSV');
  const [content, setContent] = useState('');
  const form = useDialogForm();
  const [fileName, setFileName] = useState('');
  const [createUnmatched, setCreateUnmatched] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  /* What character set the opened file turned out to be, when it was not UTF-8.
     Shown rather than decided quietly — see csv-encoding.mjs. */
  const [encodingNote, setEncodingNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { api.importFormats().then((f) => setFormats(f.filter((x) => x.kind === 'title_particular'))).catch((e) => setError(String(e.message || e))); }, []);

  async function run() {
    setBusy(true); setError(null); setResult(null);
    try { setResult(await api.runTitleImport({ sourceFormatCode: format, content, fileName, createUnmatched })); onDone('Import processed.'); }
    catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  const sample = 'lot_id,lot,plan,area,owner_name\n101001,12,758394,650,Smith John\n101002,3,245113,720,Citizen Jane';

  return (
    <ScreenPage title="Import Title / LPI Particulars" footer={<>
      <button className="lg-btn--ghost" onClick={onClose}>Close</button>
      {form.whyDisabled}
      <button {...form.saveButton(run, { busy })} className="lg-btn">{busy ? 'Importing…' : 'Run import'}</button>
    </>}>
      <div>
          {form.banner}
          {error && <div className="lg-err" role="alert">{error}</div>}
          {encodingNote && (
                      <div role="status" className="lg-fs-md lg-mb-3 lg-import-titles__box">
                        {encodingNote}
                      </div>
                    )}
          <div className="lg-field">
            <label className="lg-label">Source format</label>
            <select className="lg-input" value={format} onChange={(e) => setFormat(e.target.value)}>
              {formats.map((f) => <option key={f.code} value={f.code}>{f.name}</option>)}
            </select>
            <div className="lg-hint">Rows match a parcel by its LPI Lot ID. Columns map to parcel/title/owner via the configurable mapping.</div>
          </div>
          <div className="lg-field">
            <label className="lg-label">File</label>
            <input type="file" accept=".csv,.txt" onChange={async (e) => {
              const f = e.target.files?.[0];
              // readCsvFile, not f.text(): see csv-encoding.mjs.
              if (f) { const read = await readCsvFile(f); setFileName(f.name); setContent(read.text); setEncodingNote(encodingNotice(read)); }
            }} />
          </div>
          <div className="lg-field">
            {/* ONE REQUIREMENT ACROSS TWO CONTROLS: the file picker above fills
                this box, so the import wants CONTENT however it arrived, and the
                requirement is declared here because this is the control a refused
                press can put a cursor in. */}
            <label className="lg-label" htmlFor={form.id('content')}>…or paste the data<RequiredMark /></label>
            <textarea {...form.require('content', 'The data to import', content)} className="lg-input lg-fs-sm lg-import-titles__textarea" value={content} onChange={(e) => setContent(e.target.value)} placeholder={sample} />
            <button className="lg-btn--sm lg-mt-2" onClick={() => setContent(sample)}>Insert sample</button>
          </div>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-2">
            <input type="checkbox" checked={createUnmatched} onChange={(e) => setCreateUnmatched(e.target.checked)} />
            Create a new parcel for any LPI Lot ID that doesn’t match an existing parcel
          </label>
          <div className="lg-hint">The LPI Lot ID comes from NSW LPI and is the match key. New parcels get a system-generated, unique parcel number automatically.</div>
          {result && (
            <div className="lg-banner lg-mt-3" role="status">
              Processed {result.total} rows — <b>{result.matched}</b> matched &amp; updated, <b>{result.created}</b> new parcels created, {result.unmatched} unmatched{result.errors ? `, ${result.errors} errors` : ''}. ({result.status})
            </div>
          )}
      </div>
    </ScreenPage>
  );
}

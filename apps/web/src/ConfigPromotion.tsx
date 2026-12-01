import { useEffect, useState } from 'react';
import { api } from './api';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, type GridCol, type GridAction } from './DataGrid';
import { useConfirm } from './Dialog';
import { useFlash, fmtDateTime } from './ui';
import { ScreenTabs } from './ScreenTabs';
import { readCsvFile } from './csv-encoding.mjs';
import './styles/screens/sr-workflow.css';

/* =============================================================================
 * ADMINISTRATION → CONFIGURATION PROMOTION (build 33, CRM compliance pack item 18)
 *
 * Export a package of the council's configuration from one environment (test,
 * say), and import it into another (production). Before anything changes the
 * screen shows, section by section, what would be added and changed; anything
 * not in the package is left alone. The import is all or nothing, recorded with
 * who exported it, from where, and who imported it, and can be reversed from
 * the history. Items are matched by code, never by internal id.
 * ===========================================================================*/
export function ConfigPromotion() {
  const [tab, setTab] = useState('export');
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Configuration Promotion')} />
      <div className="lg-p-5">
        <ScreenTabs remember="config-promotion" value={tab} onChange={setTab} tabs={[
          { key: 'export', label: 'Export a package', render: () => <ExportPanel /> },
          { key: 'import', label: 'Import a package', render: () => <ImportPanel onDone={() => setTab('history')} /> },
          { key: 'history', label: 'Imports and reversals', render: () => <HistoryPanel /> },
        ]} />
      </div>
    </div>
  );
}

function ExportPanel() {
  const [sections, setSections] = useState<any[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-2');
  useEffect(() => { api.cfgSections().then((s) => { setSections(s); setChosen(s.map((x: any) => x.key)); }).catch((e) => setErr(String(e?.message || e))); }, []);
  const download = async () => {
    setErr(null);
    if (!chosen.length) { setErr('Choose at least one part of the configuration.'); return; }
    setBusy(true);
    try {
      const pkg = await api.cfgExport(chosen.length === sections.length ? undefined : chosen);
      const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `Configuration ${String(pkg.sourceEnvironment || '').replace(/[^A-Za-z0-9 _-]/g, '')} ${pkg.exportedAt.slice(0, 10)}.json`; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      const n = Object.values(pkg.sections).reduce((t: number, v: any) => t + v.length, 0);
      setFlash(`The package is downloaded: ${n} item${n === 1 ? '' : 's'} from ${pkg.sourceEnvironment}.`);
    } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); }
  };
  return (
    <div>
      {flashRegion}
      {err && <div className="lg-err lg-mb-2" role="alert">{err}</div>}
      <p className="lg-fs-md lg-mt-0">Choose what to carry. The package is a file you keep, then import in the other environment. It holds codes, never internal ids, and no credentials.</p>
      <fieldset className="lg-srwf__card">
        <legend className="lg-fs-md lg-fw-700">Parts of the configuration</legend>
        <div className="lg-flex lg-gap-3 lg-mb-2">
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setChosen(sections.map((s) => s.key))}>Choose all</button>
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setChosen([])}>Choose none</button>
        </div>
        <div className="lg-srrel__found">{sections.map((s) => (
          <label key={s.key} className="lg-flex lg-gap-2 lg-items-center lg-fs-md">
            <input type="checkbox" checked={chosen.includes(s.key)} onChange={(e) => setChosen((c) => (e.target.checked ? [...c, s.key] : c.filter((x) => x !== s.key)))} /> {s.label}
          </label>))}</div>
      </fieldset>
      <button type="button" className="lg-btn lg-mt-3" disabled={busy} onClick={download}>{busy ? 'Preparing…' : 'Download the package'}</button>
    </div>
  );
}

function ImportPanel({ onDone }: { onDone: () => void }) {
  const [pkg, setPkg] = useState<any>(null);
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { ask, node } = useConfirm();
  const { setFlash, flashRegion } = useFlash('lg-mb-2');
  const choose = async (f?: File) => {
    setErr(null); setPreview(null); setPkg(null);
    if (!f) return;
    try {
      const p = JSON.parse((await readCsvFile(f)).text);
      setPkg(p); setFileName(f.name); setBusy(true);
      setPreview(await api.cfgPreview(p));
    } catch (e: any) { setErr(e instanceof SyntaxError ? 'That file is not a configuration package.' : String(e?.message || e)); } finally { setBusy(false); }
  };
  const apply = async () => {
    if (!pkg || !preview) return;
    const added = preview.sections.reduce((t: number, s: any) => t + s.added, 0), changed = preview.sections.reduce((t: number, s: any) => t + s.changed, 0);
    if (await ask({ title: 'Apply this configuration package?', confirmLabel: 'Apply',
      consequence: `${added} item${added === 1 ? '' : 's'} will be added and ${changed} changed, all at once. Anything not in the package is left alone. The import is recorded and can be reversed from Imports and reversals.` }) === null) return;
    setBusy(true); setErr(null);
    try { await api.cfgImport(pkg); setFlash('The package is applied.'); setPkg(null); setPreview(null); onDone(); }
    catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); }
  };
  const nothing = preview && preview.sections.every((s: any) => !s.added && !s.changed);
  return (
    <div>
      {node}{flashRegion}
      {err && <div className="lg-err lg-mb-2" role="alert">{err}</div>}
      <label className="lg-label" htmlFor="cfg-file">The package file</label>
      <input id="cfg-file" type="file" accept=".json,application/json" className="lg-input lg-mb-3" onChange={(e) => void choose(e.target.files?.[0])} />
      {busy && !preview && <div className="lg-text-muted">Checking the package…</div>}
      {preview && <>
        <div className="lg-fs-md lg-mb-2"><b>{fileName}</b>, exported from {preview.source.environment || 'an unnamed environment'}{preview.source.exportedBy ? ` by ${preview.source.exportedBy}` : ''}{preview.source.exportedAt ? ` on ${fmtDateTime(preview.source.exportedAt)}` : ''}.</div>
        {preview.problems.length > 0 && <div className="lg-err lg-mb-2" role="alert"><b>This package cannot be applied here yet:</b><ul>{preview.problems.map((p: string, i: number) => <li key={i}>{p}</li>)}</ul></div>}
        <table className="lg-table lg-mb-3">
          <thead><tr><th scope="col">Part</th><th scope="col">Added</th><th scope="col">Changed</th><th scope="col">Already the same</th></tr></thead>
          <tbody>{preview.sections.map((s: any) => <tr key={s.key}><td className="lg-td">{s.label}</td><td className="lg-td">{s.added}</td><td className="lg-td">{s.changed}</td><td className="lg-td">{s.unchanged}</td></tr>)}</tbody>
        </table>
        {preview.sections.some((s: any) => s.items.length) && <details className="lg-mb-3"><summary className="lg-fs-md">Every item that would be added or changed</summary>
          <ul className="lg-fs-md">{preview.sections.flatMap((s: any) => s.items.map((x: any, i: number) => <li key={`${s.key}-${i}`}>{s.label}: {x.key}, {x.action === 'added' ? 'added' : `changed (${(x.fields || []).join(', ').replace(/_/g, ' ')})`}</li>))}</ul></details>}
        {nothing ? <div className="lg-fs-md">This environment already has everything in the package, so there is nothing to apply.</div>
          : <button type="button" className="lg-btn" disabled={busy || preview.problems.length > 0} title={preview.problems.length ? 'Fix the problems above first.' : undefined} onClick={apply}>{busy ? 'Applying…' : 'Apply the package'}</button>}
      </>}
    </div>
  );
}

function HistoryPanel() {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const { ask, node } = useConfirm();
  const { setFlash, flashRegion } = useFlash('lg-mb-2');
  const load = () => api.cfgHistory().then((r) => { setErr(null); setRows(r); }).catch((e) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const total = (r: any, k: string) => (Array.isArray(r.summary) ? r.summary.reduce((t: number, s: any) => t + Number(s[k] || 0), 0) : 0);
  const cols: GridCol[] = [
    { key: 'importedAt', label: 'Imported', render: (r: any) => fmtDateTime(r.importedAt) }, { key: 'importedBy', label: 'By' },
    { key: 'sourceEnvironment', label: 'From' }, { key: 'exportedBy', label: 'Exported by' },
    { key: 'added', label: 'Added', align: 'right', render: (r: any) => total(r, 'added') }, { key: 'changed', label: 'Changed', align: 'right', render: (r: any) => total(r, 'changed') },
    { key: 'status', label: 'State', render: (r: any) => (r.status === 'reversed' ? `Reversed ${fmtDateTime(r.reversedAt)}${r.reversedBy ? ` by ${r.reversedBy}` : ''}` : 'Applied') },
  ];
  const actions: GridAction[] = [{ label: 'Reverse', hide: (r: any) => r.status !== 'applied', onClick: async (r: any) => {
    if (await ask({ title: 'Reverse this import?', confirmLabel: 'Reverse', consequence: 'Every item the import changed goes back to what it was, and everything it added is removed (or switched off, if something now uses it). The reversal is recorded.' }) === null) return;
    try { const res = await api.cfgReverse(r.id); setFlash(`The import is reversed.${res.notes?.length ? ` ${res.notes.join(' ')}` : ''}`); load(); } catch (e: any) { setErr(String(e?.message || e)); }
  } }];
  return (
    <div>{node}{flashRegion}
      <DataGrid gridId="admin:config-transfers" columns={cols} rows={rows} actions={actions} error={err} empty="No package has been imported into this environment yet. Export one from the other environment, then import it on the Import a package tab." />
    </div>
  );
}

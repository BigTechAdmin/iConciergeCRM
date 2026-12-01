import { useEffect, useState } from 'react';
import { api } from './api';
import { readCsvFile } from './csv-encoding.mjs';
import { fmtMoney } from './ui';
import './styles/screens/batch4.css';

/* =============================================================================
 * BANK STATEMENT FILES AND BANK RULES (M08 WP07.05, WP07.12)
 *
 * Inside a bank reconciliation: choose the bank's statement file (OFX, QIF,
 * CAMT.053, BAI2 or CSV), see what will load and what is already there, load
 * it, then apply the bank rules and auto-match. The rules themselves are kept
 * below: the text the bank puts in the description, the direction, an amount
 * range, and the account the item belongs to.
 * ========================================================================== */
export function BankFilesPanel({ recId, canEdit, onLoaded }: { recId: string; canEdit: boolean; onLoaded: () => void }) {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [pv, setPv] = useState<any>(null);
  const [files, setFiles] = useState<any[]>([]);
  const [rules, setRules] = useState<any[]>([]);
  const [r, setR] = useState<any>({ name: '', matchText: '', direction: 'out', accountCode: '', amountMin: '', amountMax: '', gstInclusive: false });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { setFiles(await api.bankStatementFiles(recId).catch(() => [])); setRules(await api.bankRules().catch(() => [])); };
  useEffect(() => { load(); }, [recId]);
  const act = async (fn: () => Promise<any>, ok: (x: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const x = await fn(); setMsg(ok(x)); await load(); onLoaded(); return x; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); } };
  const choose = async (f: File | undefined) => {
    setPv(null); setFile(null); if (!f) return;
    const text = (await readCsvFile(f)).text;
    setFile({ name: f.name, text });
    try { setPv(await api.bankStatementPreview(recId, { content: text, fileName: f.name })); } catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="lg-p-4 lg-mb-4 lg-bank-files-panel__card">
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-mb-2">The bank's statement file</div>
      {canEdit && <label className="lg-label">OFX, QIF, CAMT.053, BAI2 or the bank's CSV export<input type="file" accept=".ofx,.qfx,.qif,.xml,.bai,.bai2,.csv,.txt" onChange={(e) => choose(e.target.files?.[0])} /></label>}
      {pv && <div className="lg-fs-md lg-mt-2">
        <div>{pv.format}{pv.account ? `, account ${pv.account}` : ''}: {pv.lines.length} transactions, net {fmtMoney(pv.total)}; {pv.lines.filter((l: any) => l.duplicate).length} already loaded.{pv.errors.length ? ` ${pv.errors.length} could not be read (first: line ${pv.errors[0].line}, ${pv.errors[0].message}).` : ''}{pv.alreadyLoaded ? ' This exact file has been loaded before.' : ''}</div>
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <button type="button" className="lg-btn" disabled={busy} onClick={async () => { if (!file) return; const x = await act(() => api.bankStatementUpload(recId, { content: file.text, fileName: file.name, applyRules: true, autoMatch: true }), (y) => `Loaded ${y.loaded} lines (${y.duplicates} already there). Rules raised ${y.rules?.applied || 0} entries; auto-match matched ${y.matched || 0}.`); if (x) { setPv(null); setFile(null); } }}>Load, apply rules and auto-match</button>
        </div>
      </div>}
      {files.length > 0 && <div className="lg-hint lg-mt-2" >Loaded: {files.map((f) => `${f.fileName || f.format} (${f.lines} lines, ${f.duplicates} skipped)`).join('; ')}.</div>}
      {canEdit && <button type="button" className="lg-btn--ghost lg-mt-2" disabled={busy} onClick={() => act(() => api.bankApplyRules(recId), (x) => `Rules raised and matched ${x.applied} entries${x.failed ? `; ${x.failed} could not be posted` : ''}.`)}>Apply the bank rules</button>}

      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-bank-files-panel__box">Bank rules</div>
      <table className="lg-table"><thead><tr>{['Rule', 'Looks for', 'Direction', 'Account', 'GST', 'Used'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{rules.map((x) => <tr key={x.id}><td className="lg-td">{x.name}</td><td className="lg-td">{x.matchText}{x.amountMin != null || x.amountMax != null ? ` (${x.amountMin ?? 0} to ${x.amountMax ?? 'any'})` : ''}</td><td className="lg-td">{x.direction === 'out' ? 'Money out' : x.direction === 'in' ? 'Money in' : 'Either'}</td><td className="lg-td">{x.accountCode} {x.accountName}</td><td className="lg-td">{x.gstInclusive ? 'Includes GST' : ''}</td><td className="lg-td">{x.timesApplied}</td></tr>)}</tbody></table>
      {canEdit && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
        <label className="lg-label">Name<input className="lg-input" value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} /></label>
        <label className="lg-label">Text in the description<input className="lg-input" value={r.matchText} onChange={(e) => setR({ ...r, matchText: e.target.value })} /></label>
        <label className="lg-label">Direction<select className="lg-input" value={r.direction} onChange={(e) => setR({ ...r, direction: e.target.value })}><option value="out">Money out</option><option value="in">Money in</option><option value="either">Either</option></select></label>
        <label className="lg-label">Account code<input className="lg-input lg-bank-files-panel__w90" value={r.accountCode} onChange={(e) => setR({ ...r, accountCode: e.target.value })} /></label>
        <label className="lg-label">From $<input className="lg-input lg-bank-files-panel__w80" inputMode="decimal" value={r.amountMin} onChange={(e) => setR({ ...r, amountMin: e.target.value })} /></label>
        <label className="lg-label">To $<input className="lg-input lg-bank-files-panel__w80" inputMode="decimal" value={r.amountMax} onChange={(e) => setR({ ...r, amountMax: e.target.value })} /></label>
        <label className="lg-fs-md"><input type="checkbox" checked={r.gstInclusive} onChange={(e) => setR({ ...r, gstInclusive: e.target.checked })} /> Amount includes GST</label>
        <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.saveBankRule(r), () => `${r.name} saved.`)}>Add rule</button>
      </div>}
    </div>
  );
}

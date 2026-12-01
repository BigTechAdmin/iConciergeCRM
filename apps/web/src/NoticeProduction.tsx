import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney } from './ui';
import { readCsvFile } from './csv-encoding.mjs';
import './styles/screens/batch2.css';

/* =============================================================================
 * NOTICES THROUGH THE NOTICE PRODUCTION SUPPLIER (M06 WP01.01, WP01.27)
 *
 * Send: the notices raised above, as a print file for the supplier (Zipform).
 * Receive: the supplier's status file, and each notice's PDF, which the
 * ratepayer then sees in the resident app. Both layouts are proposed until the
 * supplier confirms its field list.
 * ========================================================================== */
/* readCsvFile decides the character set (UTF-8, UTF-16 or Windows-1252) instead of assuming UTF-8. */
const fileText = async (f: File): Promise<string> => (await readCsvFile(f)).text;
const fileB64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(f); });

export function NoticeProductionPanel({ yearId, canEdit, instCount }: { yearId: string; canEdit: boolean; instCount: number }) {
  const [type, setType] = useState('annual');
  const [seq, setSeq] = useState(1);
  const [layout, setLayout] = useState('zipform_records');
  const [again, setAgain] = useState(false);
  const [presort, setPresort] = useState(true);
  const [runs, setRuns] = useState<any[]>([]);
  const [returns, setReturns] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => { api.noticeExtractRuns().then(setRuns).catch((e: any) => setErr(e.message || String(e))); api.noticeReturnRuns().then(setReturns).catch(() => undefined); };
  useEffect(() => { load(); }, []);

  async function extract() {
    if (!yearId) { setErr('Choose the rating year above first.'); return; }
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api.noticeExtract({ financialYearId: yearId, noticeType: type, instalmentSeq: type === 'instalment' ? seq : undefined, layout, includeExtracted: again, presort });
      const blob = new Blob([r.content], { type: layout === 'flat_csv' ? 'text/csv' : 'text/plain' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = r.fileName; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      setMsg(`${r.noticeCount} notices in ${r.fileName}, ${r.byEmail} of them by email, totalling ${fmtMoney(r.total)}. Send the file to the supplier.`);
      load();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function status(f: File | undefined) {
    if (!f) return; setBusy(true); setErr(null); setMsg(null);
    try { const r = await api.noticeReturnStatus(f.name, await fileText(f)); setMsg(`${r.matched} of ${r.rows} rows matched a notice.${r.unmatched ? ` ${r.unmatched} did not: ${r.problems.slice(0, 5).map((p: any) => `${p.noticeNumber} (${p.problem})`).join('; ')}.` : ''}`); load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function documents(files: FileList | null) {
    if (!files?.length) return; setBusy(true); setErr(null); setMsg(null);
    let done = 0; const bad: string[] = [];
    for (const f of Array.from(files)) {
      try { await api.noticeReturnDocument(f.name, await fileB64(f)); done++; } catch (e: any) { bad.push(`${f.name}: ${e.message || e}`); }
    }
    setMsg(`${done} notice PDFs filed and shown to their ratepayers.${bad.length ? ` ${bad.length} not filed: ${bad.slice(0, 5).join('; ')}` : ''}`);
    load(); setBusy(false);
  }

  return (
    <div className="lg-p-4 lg-mt-5 lg-notice-production__notice-production-panel-card">
      <h3 className="lg-fs-lg lg-text-brand lg-notice-production__margin-0-0-sp-1">Notice production supplier</h3>
      <div className="lg-hint lg-mb-3" >Send the notices raised above to the council's notice supplier (Zipform) as a print file, then bring back its status file and the finished PDFs. Each PDF is filed against its assessment and shown to that ratepayer in the resident app. Ratepayers who asked for email are marked for email in the file. The file carries the emergency services levy and deferred rates for WA notices and the Australia Post barcode for addresses with a DPID; the print-ready paper notices are presorted with the barcode above the address.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {canEdit && (
        <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-3">
          <select aria-label="Notices to send" className="lg-input lg-mb-0 lg-notice-production__max-width-170px" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="annual">Annual</option><option value="instalment">Instalment</option><option value="supplementary">Interim</option><option value="reminder">Reminder</option><option value="final">Final</option>
          </select>
          {type === 'instalment' && <select aria-label="Instalment to send" className="lg-input lg-mb-0 lg-notice-production__max-width-150px" value={seq} onChange={(e) => setSeq(Number(e.target.value))}>{Array.from({ length: Math.max(1, instCount) }, (_, i) => i + 1).map((n) => <option key={n} value={n}>Instalment {n}</option>)}</select>}
          <select aria-label="Print file layout" className="lg-input lg-mb-0 lg-notice-production__max-width-230px" value={layout} onChange={(e) => setLayout(e.target.value)}>
            <option value="zipform_records">Record file (header, notices, lines, trailer)</option><option value="flat_csv">Flat CSV, one row per notice</option>
          </select>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={again} onChange={(e) => setAgain(e.target.checked)} />Include notices already sent</label>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={presort} onChange={(e) => setPresort(e.target.checked)} />Presort for the mail house (barcoded by postcode first)</label>
          <button type="button" className="lg-btn" disabled={busy} onClick={extract}>{busy ? 'Working…' : 'Make the print file'}</button>
          <button type="button" className="lg-btn--ghost" onClick={() => { if (!yearId) { setErr('Choose the rating year above first.'); return; } window.open(api.noticePrintBatchUrl(yearId, type, type === 'instalment' ? seq : undefined), '_blank'); }}>Print-ready paper notices</button>
          <button type="button" className="lg-btn--ghost" onClick={() => { if (!yearId) { setErr('Choose the rating year above first.'); return; } window.open(api.noticePrintBatchUrl(yearId, type, type === 'instalment' ? seq : undefined, true), '_blank'); }}>As a PDF</button>
        </div>
      )}
      {canEdit && (
        <div className="lg-flex lg-gap-4 lg-wrap lg-mb-3">
          <label className="lg-fs-md">Status file from the supplier (CSV)<br /><input type="file" accept=".csv,text/csv" disabled={busy} onChange={(e) => { status(e.target.files?.[0]); e.currentTarget.value = ''; }} /></label>
          <label className="lg-fs-md">Notice PDFs, each named with its notice number<br /><input type="file" accept="application/pdf" multiple disabled={busy} onChange={(e) => { documents(e.target.files); e.currentTarget.value = ''; }} /></label>
        </div>
      )}
      <table className="lg-table">
        <caption className="lg-text-left lg-fs-md lg-fw-600 lg-notice-production__padding-sp-1-0">Print files sent</caption>
        <thead><tr><th className="lg-th--last">When</th><th className="lg-th--last">Year</th><th className="lg-th--last">Notices</th><th className="lg-th--last">Layout</th><th className="lg-th--last lg-text-right" >Count</th><th className="lg-th--last lg-text-right" >Total due</th><th className="lg-th--last lg-text-right" >Returned</th><th className="lg-th--last lg-text-right" >PDFs</th></tr></thead>
        <tbody>
          {runs.map((r) => <tr key={r.id}><td className="lg-td">{fmtDate(r.runAt)}</td><td className="lg-td">{r.yearCode}</td><td className="lg-td lg-capitalize" >{r.noticeType === 'supplementary' ? 'Interim' : r.noticeType}</td><td className="lg-td">{r.layout === 'flat_csv' ? 'Flat CSV' : 'Record file'}</td><td className="lg-td lg-text-right" >{r.noticeCount}</td><td className="lg-td lg-text-right" >{fmtMoney(r.totalDue)}</td><td className="lg-td lg-text-right" >{r.returned}</td><td className="lg-td lg-text-right" >{r.documents}</td></tr>)}
          {runs.length === 0 && <tr><td className="lg-td" colSpan={8}>No print file has been made yet.</td></tr>}
        </tbody>
      </table>
      {returns.length > 0 && <p className="lg-fs-md lg-text-muted lg-mt-2">Last return {fmtDate(returns[0].runAt)}: {returns[0].kind === 'status' ? `status file, ${returns[0].matched} matched, ${returns[0].unmatched} not` : 'a notice PDF'}.</p>}
    </div>
  );
}

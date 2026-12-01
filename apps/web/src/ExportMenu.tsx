import { useState } from 'react';
import { api } from './api';

/* =============================================================================
 * EXCEL, WORD, PDF OR CSV, FROM ANY LIST (11 November, Changes for Claude v1: "All
 * lists and reports should have a button to export to EXCEL, PDF or CSV").
 *
 * `get` returns what is on the screen at the moment the button is pressed: the
 * columns shown and the rows as filtered. The server turns them into the file
 * (POST /api/export/table) and the browser saves it.
 * ===========================================================================*/
/* Build 33 (item 17): Word as well, and the filters applied, which the Word and
   PDF copies print under the title. */
/* Build 34 (item 27): fullRegister says the rows are the whole register, unfiltered. */
export type ExportTable = { title: string; columns: string[]; rows: Array<Array<string | number | null>>; filters?: string[]; fullRegister?: boolean;
  /** Build 38: every column of the register, for Excel and CSV (Word and PDF print what is on screen). */
  allColumns?: string[]; allRows?: Array<Array<string | number | null>> };

/** Build 38: a register that pages on the server is exported whole, not the page on screen.
 *  Reads every page (up to ten thousand rows) and returns the table for ExportMenu. */
export async function wholeServerGrid(title: string, fetchPage: (page: number) => Promise<{ columns: Array<{ code: string; label: string }>; rows: any[]; totalPages: number }>, filters?: Record<string, string>): Promise<ExportTable> {
  const first = await fetchPage(1);
  const rows = [...first.rows];
  for (let p = 2; p <= Math.min(first.totalPages || 1, 500) && rows.length < 10_000; p++) rows.push(...(await fetchPage(p)).rows);
  const cols = first.columns.filter((c) => c.label);
  const cell = (v: any) => v == null ? null : typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v);
  const used = Object.entries(filters || {}).filter(([, v]) => String(v || '').trim());
  return {
    title, columns: cols.map((c) => c.label), rows: rows.map((r) => cols.map((c) => cell(r[c.code]))),
    filters: used.map(([k, v]) => `${cols.find((c) => c.code === k)?.label || k} contains "${String(v).trim()}"`),
    fullRegister: !used.length,
  };
}

export function ExportMenu({ get, className }: { get: () => ExportTable | Promise<ExportTable>; className?: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const go = async (format: 'xlsx' | 'docx' | 'pdf' | 'csv') => {
    setBusy(format); setErr(null); setNote(null);
    try {
      const { allColumns, allRows, ...t } = await get();
      const whole = (format === 'xlsx' || format === 'csv') && allColumns && allRows;
      const file: any = await api.exportTable({ ...t, ...(whole ? { columns: allColumns, rows: allRows } : {}), format });
      /* Build 34 (item 27): a large export waits for approval instead of downloading. */
      if (file?.pendingApproval) { setNote(file.message || 'This export has been sent for approval.'); return; }
      const bin = atob(file.contentBase64); const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: file.contentType }));
      const a = document.createElement('a'); a.href = url; a.download = file.filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(null); }
  };
  return (
    <span className={`lg-export-menu${className ? ' ' + className : ''}`} role="group" aria-label="Export this list">
      <span className="lg-export-menu__label">Export</span>
      <button type="button" className="lg-btn--ghost lg-export-menu__btn" title={busy ? 'An export is being prepared.' : undefined} disabled={busy !== null} onClick={() => go('xlsx')}>{busy === 'xlsx' ? 'Excel…' : 'Excel'}</button>
      <button type="button" className="lg-btn--ghost lg-export-menu__btn" title={busy ? 'An export is being prepared.' : undefined} disabled={busy !== null} onClick={() => go('docx')}>{busy === 'docx' ? 'Word…' : 'Word'}</button>
      <button type="button" className="lg-btn--ghost lg-export-menu__btn" title={busy ? 'An export is being prepared.' : undefined} disabled={busy !== null} onClick={() => go('pdf')}>{busy === 'pdf' ? 'PDF…' : 'PDF'}</button>
      <button type="button" className="lg-btn--ghost lg-export-menu__btn" title={busy ? 'An export is being prepared.' : undefined} disabled={busy !== null} onClick={() => go('csv')}>{busy === 'csv' ? 'CSV…' : 'CSV'}</button>
      {err && <span className="lg-text-danger lg-fs-sm" role="alert">{err}</span>}
      <span className="lg-fs-sm lg-export-menu__note" role="status">{note}</span>
    </span>
  );
}

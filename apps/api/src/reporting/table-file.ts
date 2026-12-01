import { BadRequestException } from '@nestjs/common';
import type { TenantService } from '../database/tenant.service';
import { buildXlsx } from '../common/xlsx';
import { buildPdf, type Block } from '../common/pdf';
import { buildDocx, DOCX_CONTENT_TYPE } from '../common/docx';

/* =============================================================================
 * A LIST ON THE SCREEN AS A FILE: Excel, Word, PDF or CSV.
 *
 * Moved out of table-export.controller.ts in build 34 so the same code makes
 * the file whether it is downloaded straight away or, for a large export, after
 * it has been approved (item 27). The classification marking (item 26) is
 * printed by the builders themselves.
 * ===========================================================================*/
export const MAX_ROWS = 50000;
const MAX_COLS = 80;
const csvCell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export type TableInput = { format: 'csv' | 'pdf' | 'xlsx' | 'docx'; title: string; columns: string[]; rows: Array<Array<string | number | null>>; filters: string[]; fullRegister: boolean };

export function readTableInput(b: any): TableInput {
  const format = b?.format === 'csv' ? 'csv' : b?.format === 'pdf' ? 'pdf' : b?.format === 'xlsx' ? 'xlsx' : b?.format === 'docx' ? 'docx' : null;
  if (!format) throw new BadRequestException('Choose Excel, Word, PDF or CSV.');
  /* Build 33 (item 17): the filters the officer applied, written on the Word and PDF copies. */
  const filters: string[] = Array.isArray(b?.filters) ? b.filters.slice(0, 20).map((f: any) => String(f ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean) : [];
  const columns: string[] = Array.isArray(b?.columns) ? b.columns.slice(0, MAX_COLS).map((c: any) => String(c ?? '').slice(0, 200)) : [];
  if (!columns.length) throw new BadRequestException('There are no columns to export.');
  if (!Array.isArray(b?.rows)) throw new BadRequestException('There are no rows to export.');
  if (b.rows.length > MAX_ROWS) throw new BadRequestException(`That is more than ${MAX_ROWS.toLocaleString('en-AU')} rows. Filter the list first.`);
  const rows: Array<Array<string | number | null>> = b.rows.map((r: any) => (Array.isArray(r) ? r : []).slice(0, columns.length)
    .map((v: any) => (v == null ? null : typeof v === 'number' && Number.isFinite(v) ? v : String(v).slice(0, 5000))));
  const title = String(b?.title || 'Export').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Export';
  /* Build 34 (item 27): the screen says when the rows are the whole register, unfiltered. */
  const fullRegister = b?.fullRegister === true && filters.length === 0;
  return { format, title, columns, rows, filters, fullRegister };
}

export async function buildTableFile(tenant: TenantService, council: string, input: TableInput) {
  const { format, title, columns, rows, filters } = input;
    const stamp = new Date().toISOString().slice(0, 10);
    const base = `${title.replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'Export'} ${stamp}`;
    if (format === 'csv') {
      const text = '﻿' + [columns.map(csvCell).join(','), ...rows.map((r) => columns.map((_, i) => csvCell(r[i])).join(','))].join('\r\n');
      return { filename: `${base}.csv`, contentType: 'text/csv', contentBase64: Buffer.from(text, 'utf8').toString('base64') };
    }
    if (format === 'xlsx') {
      /* Each column as wide as what is in it (13 November staff testing: dates and
         times exported as "########" because the column was only as wide as its
         heading). The longest of the heading and the first 500 values decides. */
      const widths = columns.map((h, i) => Math.min(60, Math.max(10, h.length + 4, ...rows.slice(0, 500).map((r) => String(r[i] ?? '').length + 2))));
      const bytes = buildXlsx([{ name: title.slice(0, 31), columns: columns.map((h, i) => ({ header: h, width: widths[i] })), rows }]);
      return { filename: `${base}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', contentBase64: bytes.toString('base64') };
    }
    const [cn] = await tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`).catch(() => [] as any[]);
    const filterLine = filters.length ? `Filtered by: ${filters.join('; ')}.` : 'No filters applied.';
    if (format === 'docx') {
      const numericD = columns.map((_, i) => rows.length > 0 && rows.every((r) => r[i] == null || typeof r[i] === 'number' || /^-?[\d,]+(\.\d+)?$/.test(String(r[i]))));
      const bytes = buildDocx({ masthead: cn?.name || undefined, title, lines: [`${rows.length.toLocaleString('en-AU')} row(s), exported on ${stamp}.`, filterLine],
        table: { head: columns, rows, align: numericD.map((n) => (n ? 'right' : 'left')) }, emptyText: 'The list has no rows.' });
      return { filename: `${base}.docx`, contentType: DOCX_CONTENT_TYPE, contentBase64: bytes.toString('base64') };
    }
    const numeric = columns.map((_, i) => rows.length > 0 && rows.every((r) => r[i] == null || typeof r[i] === 'number' || /^-?[\d,]+(\.\d+)?$/.test(String(r[i]))));
    const blocks: Block[] = [
      { kind: 'para', runs: [{ text: `${rows.length.toLocaleString('en-AU')} row(s), exported on ${stamp}. ${filterLine}`, style: 'italic' }] },
      { kind: 'spacer', height: 6 },
      rows.length
        ? { kind: 'table', head: columns, rows: rows.map((r) => columns.map((_, i) => [{ text: r[i] == null ? '' : String(r[i]) }])), align: numeric.map((n) => (n ? 'right' : 'left')) }
        : { kind: 'para', runs: [{ text: 'The list has no rows.' }] },
    ];
    const pdf = buildPdf(blocks, { title, masthead: cn?.name || null, footer: `${title}, ${stamp}` });
    return { filename: `${base}.pdf`, contentType: 'application/pdf', contentBase64: pdf.toString('base64') };
}

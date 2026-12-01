/* =============================================================================
 * dc-common.ts: the small pieces the developer contributions services share.
 *
 * Money is rounded to the cent in one place, a financial year is worked out in
 * one place (1 July to 30 June, written '2026/27'), and a CSV from another
 * system is read in one place, so the import, the forecast and the reports
 * cannot each have their own idea of any of the three.
 * ===========================================================================*/

import { round2 } from '../common/money';
export { round2 };
export const ymd = (d: any): string => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d || '').slice(0, 10));
export const todayYmd = () => new Date().toISOString().slice(0, 10);
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: any) => UUID_RE.test(String(v || ''));
export const isYmd = (v: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
export const FY_RE = /^[0-9]{4}\/[0-9]{2}$/;

/** The financial year a date falls in, as '2026/27'. */
export function fyOf(date: string | Date): string {
  const d = typeof date === 'string' ? new Date(date + 'T00:00:00Z') : date;
  const y = d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return fyLabel(y);
}
export const fyLabel = (startYear: number) => `${startYear}/${String((startYear + 1) % 100).padStart(2, '0')}`;
export const fyStartYear = (label: string) => Number(String(label).slice(0, 4));
export function fyBounds(label?: string | null) {
  const y = label && FY_RE.test(label) ? fyStartYear(label) : fyStartYear(fyOf(todayYmd()));
  return { label: fyLabel(y), start: `${y}-07-01`, end: `${y + 1}-06-30`, startYear: y };
}
/** The next `n` financial years starting with the one `from` is in. */
export function fyRange(n: number, from = todayYmd()): string[] {
  const y0 = fyStartYear(fyOf(from));
  return Array.from({ length: n }, (_, i) => fyLabel(y0 + i));
}
export function addMonths(date: string, months: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}
export function addDays(date: string, days: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function daysBetween(a: string, b: string): number {
  return Math.round((new Date(b + 'T00:00:00Z').getTime() - new Date(a + 'T00:00:00Z').getTime()) / 86400000);
}

/**
 * Read a CSV as another system writes it: a header row, quoted fields that may
 * hold commas, doubled quotes and line breaks, CRLF or LF, and a byte order mark
 * on the front. Headings are folded to lower_snake so 'Receipt Number',
 * 'receipt_number' and 'RECEIPT NUMBER' are the same column.
 */
export function parseCsv(text: string): Array<Record<string, string>> {
  const s = String(text || '').replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
      continue;
    }
    if (ch === '"') { q = true; continue; }
    if (ch === ',') { row.push(cell); cell = ''; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
    cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const nonEmpty = rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  if (!nonEmpty.length) return [];
  const head = nonEmpty[0].map((h) => String(h).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  return nonEmpty.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, String(r[i] ?? '').trim()])));
}

export const csvCell = (v: any) => {
  const s = v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (head: string[], rows: any[][]) =>
  [head.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n') + '\r\n';

export const money = (n: any) => '$' + Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[m]);
export const words = (v: any) => String(v ?? '').replace(/_/g, ' ').replace(/^\w/, (m) => m.toUpperCase());

/**
 * The index factor between two dates, from the council's published index series
 * (the latest value on or before each date), exactly as a levy is indexed when it
 * is paid. 1 when the series is empty or either date is before it starts.
 */
export async function indexFactorBetween(run: (sql: string, p: any[]) => Promise<any[]>, from: string, to: string): Promise<number> {
  if (!from || !to) return 1;
  const at = async (d: string) => Number((await run(
    `SELECT index_value FROM property.contribution_index WHERE period_date <= $1 ORDER BY period_date DESC LIMIT 1`, [d]))[0]?.index_value || 0);
  const [f, t] = await Promise.all([at(from), at(to)]);
  if (!f || !t) return 1;
  return Math.round((t / f) * 1e8) / 1e8;   // the same eight places a levy is indexed to at the counter
}

/** A plain report a screen draws, prints and exports, so all three agree. */
export interface DcReport {
  key: string;
  title: string;
  subtitle?: string;
  columns: Array<{ key: string; label: string; money?: boolean }>;
  rows: any[];
  totals?: Record<string, number>;
  note?: string;
}

/**
 * SETTLEMENT FILE PARSERS (WP17.04, migration 0333).
 *
 * Two formats per channel, because banks hand councils both:
 *
 *   BPAY FIXED WIDTH. The BPAY biller file: a header record '00', a detail
 *   record '50' per payment, and a trailer '99'. The detail layout read here
 *   is the common one:
 *     1-2   record type '50'
 *     3-12  biller code
 *     13-32 customer reference number (CRN)
 *     33-34 payment instruction type: 05 payment, 15 error correction, 25 reversal
 *     35-55 transaction reference number
 *     56-76 original reference number (for a correction or reversal)
 *     77-79 error correction reason
 *     80-91 amount, in cents
 *     92-99 payment date, YYYYMMDD
 *   Banks vary at the edges, which is why every load is previewed first and
 *   the preview shows what was read from each line.
 *
 *   DELIMITED (CSV). What a bank's portal exports, and what Australia Post
 *   Billpay provides: a header row naming the columns. The columns are found
 *   by their names (reference, amount, date, receipt), so the order does not
 *   matter.
 *
 * Each parser returns the payments it read and, separately, every line it
 * could not read, with why. A line that cannot be read is never silently
 * skipped: it is the line somebody will ring about.
 */
export type SettlementItem = { line: number; receiptRef: string; customerRef: string; amount: number; paidOn: string; kind: 'payment' | 'reversal' };
export type ParseResult = { format: string; items: SettlementItem[]; errors: Array<{ line: number; message: string }>; trailer?: { count?: number; total?: number } };

const ymd = (s: string) => (/^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null);
function dateOf(v: string): string | null {
  const t = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  if (/^\d{8}$/.test(t)) return ymd(t);
  const m = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/);
  if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  return null;
}
function moneyOf(v: string): number | null {
  const t = String(v || '').replace(/[$,\s]/g, '');
  if (!/^-?\d+(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100) / 100;
}

export function parseBpayFixed(text: string): ParseResult {
  const out: ParseResult = { format: 'BPAY biller file (fixed width)', items: [], errors: [] };
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    if (!raw.trim()) return;
    const rt = raw.slice(0, 2);
    if (rt === '00') return;
    if (rt === '99') {
      const n = Number(raw.slice(12, 21)); const t = Number(raw.slice(21, 36));
      out.trailer = { count: Number.isFinite(n) ? n : undefined, total: Number.isFinite(t) ? t / 100 : undefined };
      return;
    }
    if (rt !== '50') { out.errors.push({ line, message: `Record type "${rt}" is not a BPAY detail, header or trailer record.` }); return; }
    if (raw.length < 99) { out.errors.push({ line, message: `The detail record is ${raw.length} characters, shorter than the 99 the layout needs.` }); return; }
    const crn = raw.slice(12, 32).trim();
    const type = raw.slice(32, 34);
    const ref = raw.slice(34, 55).trim();
    const cents = raw.slice(79, 91);
    const date = ymd(raw.slice(91, 99));
    if (!/^\d{12}$/.test(cents)) { out.errors.push({ line, message: 'The amount is not twelve digits of cents.' }); return; }
    if (!date) { out.errors.push({ line, message: 'The payment date is not YYYYMMDD.' }); return; }
    if (!crn || !ref) { out.errors.push({ line, message: 'The record has no customer reference or no transaction reference.' }); return; }
    if (!['05', '15', '25'].includes(type)) { out.errors.push({ line, message: `Payment instruction type "${type}" is not a payment (05), a correction (15) or a reversal (25).` }); return; }
    out.items.push({ line, receiptRef: ref, customerRef: crn, amount: Number(cents) / 100, paidOn: date, kind: type === '25' ? 'reversal' : 'payment' });
  });
  return out;
}

function splitCsv(line: string): string[] {
  const out: string[] = []; let f = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { f += '"'; i++; } else if (ch === '"') q = false; else f += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { out.push(f); f = ''; }
    else f += ch;
  }
  out.push(f);
  return out.map((x) => x.trim());
}

export function parseDelimited(text: string, label: string): ParseResult {
  const out: ParseResult = { format: `${label} (delimited, with a header row)`, items: [], errors: [] };
  const lines = text.split(/\r?\n/);
  const hi = lines.findIndex((l) => l.trim());
  if (hi < 0) { out.errors.push({ line: 1, message: 'The file is empty.' }); return out; }
  const head = splitCsv(lines[hi]).map((h) => h.toLowerCase());
  const find = (...names: RegExp[]) => head.findIndex((h) => names.some((n) => n.test(h)));
  const cRef = find(/^crn$/, /^crn ?1$/, /customer ref/, /billpay ref/, /biller ref/, /^reference$/, /assessment/, /customer reference number/);
  const cAmt = find(/amount/, /^value$/, /deduction/);
  const cDate = find(/payment date/, /paid/, /^date$/, /transaction date/, /^txn ?date$/, /settlement date/, /processed/);
  const cRcpt = find(/receipt/, /transaction ref/, /trans(action)? ?(no|number|id)/, /bpay ref/, /^id$/, /^txn ?number$/, /deduction (id|reference)/);
  const cType = find(/^type$/, /instruction/, /reversal/);
  const missing = [cRef < 0 && 'customer reference', cAmt < 0 && 'amount', cDate < 0 && 'payment date', cRcpt < 0 && 'receipt or transaction reference'].filter(Boolean);
  if (missing.length) { out.errors.push({ line: hi + 1, message: `The header row has no column for ${missing.join(', ')}. Found: ${head.join(', ')}.` }); return out; }
  for (let i = hi + 1; i < lines.length; i++) {
    const raw = lines[i]; const line = i + 1;
    if (!raw.trim()) continue;
    const f = splitCsv(raw);
    const amount = moneyOf(f[cAmt]); const date = dateOf(f[cDate]);
    const ref = String(f[cRef] || '').trim(); const rc = String(f[cRcpt] || '').trim();
    if (/^(total|count|trailer)/i.test(f[0] || '')) continue;
    if (amount == null) { out.errors.push({ line, message: `"${f[cAmt] ?? ''}" is not an amount.` }); continue; }
    if (!date) { out.errors.push({ line, message: `"${f[cDate] ?? ''}" is not a date.` }); continue; }
    if (!ref || !rc) { out.errors.push({ line, message: 'The row has no customer reference or no receipt reference.' }); continue; }
    const t = cType >= 0 ? String(f[cType] || '').toLowerCase() : '';
    const reversal = amount < 0 || /revers|refund|25/.test(t);
    out.items.push({ line, receiptRef: rc, customerRef: ref, amount: Math.abs(amount), paidOn: date, kind: reversal ? 'reversal' : 'payment' });
  }
  return out;
}

export function parseSettlement(channel: 'bpay' | 'auspost' | 'bpoint' | 'centrelink', text: string): ParseResult {
  const first = (text.split(/\r?\n/).find((l) => l.trim()) || '');
  if (channel === 'bpay' && /^(00|50)/.test(first) && !first.includes(',')) return parseBpayFixed(text);
  /* BPOINT's transaction export and Centrelink's Centrepay deduction schedule
     are both delimited with a header row; their column names (Crn1, Txn Date,
     Txn Number; Customer Reference Number, Deduction Amount, Payment Date) are
     among those the delimited reader looks for (M08 WP07.04). */
  const label = { bpay: 'BPAY', auspost: 'Australia Post Billpay', bpoint: 'BPOINT', centrelink: 'Centrelink Centrepay' }[channel];
  return parseDelimited(text, label);
}

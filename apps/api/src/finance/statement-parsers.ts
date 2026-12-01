import { round2 } from '../common/money';
/* =============================================================================
 * BANK STATEMENT FILE PARSERS (M08 WP07.05)
 *
 * The formats Australian banks give a council to download: OFX (also sold as
 * QFX and "Money"), QIF, ISO 20022 CAMT.053, BAI2 (the cash management format
 * the majors offer business customers) and the bank's own CSV export. Each
 * gives back the same shape: date, description, reference, signed amount
 * (money in positive) and the bank's own transaction id where it has one.
 * A line that cannot be read is reported with its line number and the rest
 * of the file still loads.
 * ========================================================================== */
export interface StatementLine { date: string; description: string; reference: string | null; amount: number; externalId: string | null }
export interface ParsedStatement { format: string; account: string | null; lines: StatementLine[]; errors: Array<{ line: number; message: string }> }


/** dd/mm/yyyy, yyyy-mm-dd, yyyymmdd, dd-mm-yy, dd Mon yyyy. Australian order first. */
export function parseDate(s: string): string | null {
  const t = String(s || '').trim();
  let m = t.match(/^(\d{4})-?(\d{2})-?(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-'](\d{2,4})$/);
  if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  m = t.match(/^(\d{1,2})[ \-]([A-Za-z]{3})[a-z]*[ \-](\d{2,4})$/);
  if (m) {
    const mi = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase());
    if (mi >= 0) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${String(mi + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  }
  return null;
}
const money = (s: string) => {
  const t = String(s ?? '').replace(/[$,\s]/g, '');
  if (!t) return NaN;
  const neg = /^\(.*\)$/.test(t) || /DR$/i.test(t);
  const n = Number(t.replace(/[()]|CR$|DR$/gi, ''));
  return isFinite(n) ? (neg ? -Math.abs(n) : n) : NaN;
};

function ofx(text: string): ParsedStatement {
  const out: ParsedStatement = { format: 'OFX', account: null, lines: [], errors: [] };
  const tag = (blk: string, name: string) => { const m = blk.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i')); return m ? m[1].trim() : ''; };
  out.account = tag(text, 'ACCTID') || null;
  const blocks = text.split(/<STMTTRN>/i).slice(1);
  blocks.forEach((b, i) => {
    const date = parseDate(tag(b, 'DTPOSTED').slice(0, 8)); const amt = Number(tag(b, 'TRNAMT'));
    if (!date || !isFinite(amt)) { out.errors.push({ line: i + 1, message: 'A transaction has no readable date or amount.' }); return; }
    out.lines.push({ date, amount: round2(amt), description: [tag(b, 'NAME'), tag(b, 'MEMO')].filter(Boolean).join(' ') || tag(b, 'TRNTYPE'), reference: tag(b, 'CHECKNUM') || tag(b, 'REFNUM') || null, externalId: tag(b, 'FITID') || null });
  });
  return out;
}

function qif(text: string): ParsedStatement {
  const out: ParsedStatement = { format: 'QIF', account: null, lines: [], errors: [] };
  let cur: any = {}; let n = 0;
  const rows = text.split(/\r?\n/);
  rows.forEach((raw, i) => {
    const line = raw.trimEnd(); if (!line || line.startsWith('!')) return;
    const k = line[0], v = line.slice(1).trim();
    if (k === '^') {
      n++;
      const date = parseDate(String(cur.D || '').replace(/'/g, '/')); const amt = money(cur.T ?? cur.U);
      if (!date || !isFinite(amt)) out.errors.push({ line: i + 1, message: `Transaction ${n} has no readable date or amount.` });
      else out.lines.push({ date, amount: round2(amt), description: [cur.P, cur.M].filter(Boolean).join(' '), reference: cur.N || null, externalId: null });
      cur = {};
    } else cur[k] = v;
  });
  return out;
}

function camt(text: string): ParsedStatement {
  const out: ParsedStatement = { format: 'CAMT.053', account: null, lines: [], errors: [] };
  const acct = text.match(/<Acct>[\s\S]*?<(?:IBAN|Id)>\s*(?:<Othr>\s*<Id>)?([^<\s]+)/); out.account = acct ? acct[1] : null;
  const pick = (b: string, re: RegExp) => { const m = b.match(re); return m ? m[1].trim() : ''; };
  text.split(/<Ntry>/).slice(1).forEach((b, i) => {
    const amt = Number(pick(b, /<Amt[^>]*>([^<]+)<\/Amt>/)); const cd = pick(b, /<CdtDbtInd>([^<]+)</);
    const date = parseDate(pick(b, /<BookgDt>\s*<Dt(?:Tm)?>([^<]+)</) || pick(b, /<ValDt>\s*<Dt(?:Tm)?>([^<]+)</));
    if (!date || !isFinite(amt)) { out.errors.push({ line: i + 1, message: 'An entry has no readable date or amount.' }); return; }
    out.lines.push({ date, amount: round2(cd === 'DBIT' ? -amt : amt), description: pick(b, /<Ustrd>([^<]+)</) || pick(b, /<AddtlNtryInf>([^<]+)</) || pick(b, /<Nm>([^<]+)</),
      reference: pick(b, /<EndToEndId>([^<]+)</) || pick(b, /<NtryRef>([^<]+)</) || null, externalId: pick(b, /<AcctSvcrRef>([^<]+)</) || null });
  });
  return out;
}

/** BAI2: 03 account record, 16 transaction detail (type code, amount in cents,
 *  funds type, bank ref, customer ref, text), 88 continuation. Type codes
 *  100 to 399 are credits, 400 to 699 debits. */
function bai2(text: string): ParsedStatement {
  const out: ParsedStatement = { format: 'BAI2', account: null, lines: [], errors: [] };
  let asOf: string | null = null; let last: StatementLine | null = null;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim().replace(/\/$/, ''); if (!line) return;
    const f = line.split(',');
    if (f[0] === '02') asOf = parseDate(`20${f[4]}`.slice(0, 8)) || asOf;
    else if (f[0] === '03') out.account = f[1] || out.account;
    else if (f[0] === '16') {
      const code = Number(f[1]), cents = Number(f[2]);
      if (!isFinite(code) || !isFinite(cents) || !asOf) { out.errors.push({ line: i + 1, message: 'A detail record has no readable type, amount or date.' }); last = null; return; }
      /* Funds type S, V and D carry extra fields before the references. */
      let k = 4; if (f[3] === 'S') k = 7; else if (f[3] === 'V') k = 6; else if (f[3] === 'D') k = 5 + 2 * Number(f[4] || 0);
      last = { date: asOf, amount: round2((code >= 400 && code < 700 ? -1 : 1) * cents / 100), externalId: f[k] || null, reference: f[k + 1] || null, description: f.slice(k + 2).join(',') };
      out.lines.push(last);
    } else if (f[0] === '88' && last) last.description = `${last.description} ${f.slice(1).join(',')}`.trim();
  });
  return out;
}

export function splitCsv(line: string): string[] {
  const out: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur); return out.map((s) => s.trim());
}

/** The bank's CSV: a header with a date, a description and either a signed
 *  amount or separate debit and credit columns. Without a header, the common
 *  Australian layout of date, amount, description (and balance) is assumed. */
function csv(text: string): ParsedStatement {
  const out: ParsedStatement = { format: 'CSV', account: null, lines: [], errors: [] };
  const rows = text.split(/\r?\n/).filter((r) => r.trim());
  if (!rows.length) return out;
  const h = splitCsv(rows[0]).map((x) => x.toLowerCase().replace(/[^a-z]/g, ''));
  const find = (...names: string[]) => h.findIndex((x) => names.includes(x));
  let iD = find('date', 'transactiondate', 'postingdate', 'valuedate', 'effectivedate', 'processeddate');
  let iA = find('amount', 'transactionamount', 'amountaud', 'value');
  const iDr = find('debit', 'debitamount', 'withdrawal', 'withdrawals', 'debits');
  const iCr = find('credit', 'creditamount', 'deposit', 'deposits', 'credits');
  let iDesc = find('description', 'narrative', 'details', 'transactiondetails', 'particulars', 'memo', 'transactiondescription');
  const iRef = find('reference', 'ref', 'chequenumber', 'serial', 'transactionreference');
  const iId = find('transactionid', 'id', 'banktransactionid', 'fitid');
  let start = 1;
  if (iD < 0) { if (!parseDate(splitCsv(rows[0])[0])) { out.errors.push({ line: 1, message: 'The CSV has no date column.' }); return out; } iD = 0; iA = 1; iDesc = 2; start = 0; }
  for (let r = start; r < rows.length; r++) {
    const f = splitCsv(rows[r]);
    const date = parseDate(f[iD]);
    let amt = iA >= 0 ? money(f[iA]) : NaN;
    if (!isFinite(amt) && (iDr >= 0 || iCr >= 0)) { const dr = iDr >= 0 && f[iDr] ? Math.abs(money(f[iDr])) : 0; const cr = iCr >= 0 && f[iCr] ? Math.abs(money(f[iCr])) : 0; amt = (isFinite(cr) ? cr : 0) - (isFinite(dr) ? dr : 0); }
    if (!date || !isFinite(amt)) { out.errors.push({ line: r + 1, message: 'This row has no readable date or amount.' }); continue; }
    out.lines.push({ date, amount: round2(amt), description: iDesc >= 0 ? f[iDesc] || '' : '', reference: iRef >= 0 ? f[iRef] || null : null, externalId: iId >= 0 ? f[iId] || null : null });
  }
  return out;
}

export function parseStatement(content: string, fileName?: string | null): ParsedStatement {
  const t = String(content || '').replace(/^﻿/, '');
  const name = String(fileName || '').toLowerCase();
  if (/<OFX>|OFXHEADER/i.test(t) || /\.(ofx|qfx)$/.test(name)) return ofx(t);
  if (/<BkToCstmrStmt>|camt\.053/i.test(t)) return camt(t);
  if (/^!Type:/im.test(t) || name.endsWith('.qif')) return qif(t);
  if (/^01,/.test(t.trim()) || name.endsWith('.bai') || name.endsWith('.bai2')) return bai2(t);
  return csv(t);
}

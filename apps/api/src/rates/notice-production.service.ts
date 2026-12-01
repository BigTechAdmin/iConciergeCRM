import { PROFILES } from '../config/jurisdiction-profiles';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { encodeCustomerBarcode, barcodeSvg } from '../auspost/barcode';
import { TenantService } from '../database/tenant.service';
import { RatesService } from './rates.service';
import { AttachmentsService } from '../attachments/attachments.service';

import { round2 } from '../common/money';
/* =============================================================================
 * RATES NOTICES THROUGH A NOTICE PRODUCTION SUPPLIER (M06 WP01.01, WP01.27;
 * migration 0355)
 *
 * OUT: the notices LGERP has raised, as a print file the supplier (Zipform)
 * merges into its notice design. Two layouts: a record file (a header, one
 * record per notice, one per charge line, one per instalment and a trailer
 * carrying the counts and total, so the supplier can prove it received the
 * whole run), and a flat CSV with one row per notice. Both are PROPOSED: the
 * supplier confirms its field list before the first live run.
 *
 * BACK: the supplier's status file (printed, emailed, returned mail, failed)
 * and the finished PDF of each notice. Each is matched to its notice by notice
 * number. The PDF is filed against the assessment like any other document and
 * the resident app shows it to the ratepayer, and only to them.
 * ========================================================================== */
const TYPE_CODE: Record<string, string> = { annual: 'A', instalment: 'I', supplementary: 'S', reminder: 'R', final: 'F' };
const TYPE_LABEL: Record<string, string> = { annual: 'Annual', instalment: 'Instalment', supplementary: 'Interim', reminder: 'Reminder', final: 'Final' };
const ymd = (v: any) => (v ? new Date(v).toISOString().slice(0, 10).replace(/-/g, '') : '');
const amt = (v: any) => round2(Number(v || 0)).toFixed(2);
/** A field never carries the delimiter, a quote or a line break into the file. */
const clean = (v: any) => String(v ?? '').replace(/[|\r\n\t]+/g, ' ').trim();
const csv = (v: any) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const MAX_LINES = 12, MAX_INST = 4;

@Injectable()
export class NoticeProductionService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService, private readonly attachments: AttachmentsService) {}

  /* ---- The data one notice carries ------------------------------------------ */
  private async noticeData(council: string, n: any, cfg: any) {
    const a = await this.rates.getAssessment(council, n.assessmentId);
    const pos = await this.rates.instalmentPosition(council, n.assessmentId, n.yearId);
    const year = (a.years || []).find((y: any) => y.yearCode === n.yearCode) || { lines: [], total: 0, rebate: 0, net: 0 };
    const [cust] = a.ratepayerId ? await this.tenant.query<any>(council,
      `SELECT full_name, email, rates_notice_by_email, postal_line1, postal_line2, postal_suburb, postal_state, postal_postcode, postal_dpid
         FROM property.customer WHERE id=$1`, [a.ratepayerId]) : [];
    /* WA content (WP01.32): the emergency services levy on its own line and the
       rates deferred on the land; and the Australia Post 4-state barcode from
       the address's DPID, for a mail house to print. */
    /* The levy's own name, from the council's state pack (13d): the WA wording is unchanged. */
    const [st] = await this.tenant.query<any>(council, `SELECT property.council_state_code() AS s`).catch(() => [] as any[]);
    const levyName = PROFILES[String(st?.s || '').toUpperCase()]?.levy.noticeName || 'emergency services levy';
    const esl = round2((year.lines || []).filter((l: any) => l.chargeKind === 'esl').reduce((t: number, l: any) => t + Number(l.amount || 0) - Number(l.rebateAmount || 0), 0));
    const deferred = round2(Number((await this.tenant.query<any>(council, `SELECT COALESCE(sum(amount),0) AS v FROM property.rate_deferment WHERE assessment_id=$1`, [n.assessmentId]))[0]?.v || 0));
    const dpid = String(cust?.postal_dpid || '').replace(/\D/g, '');
    const barcode = /^\d{8}$/.test(dpid) ? encodeCustomerBarcode(dpid) : null;
    const buckets = Object.fromEntries(((a.balanceBreakdown?.buckets) || []).map((b: any) => [b.key, b.outstanding]));
    const coupon = n.type === 'instalment' && n.instalmentSeq != null ? pos.instalments.find((i: any) => i.seq === Number(n.instalmentSeq)) : null;
    const first = pos.instalments[0] || null;
    const due = coupon || first;
    const byEmail = !!(cust?.rates_notice_by_email && cust?.email);
    return {
      noticeId: n.id, noticeNumber: n.noticeNumber, type: n.type, typeCode: TYPE_CODE[n.type] || 'A', typeLabel: TYPE_LABEL[n.type] || n.type,
      issued: n.issuedDate, dueDate: due?.dueDate || null, yearCode: n.yearCode,
      assessmentNumber: a.assessmentNumber, property: a.address || '', category: a.category || '',
      name: cust?.full_name || a.ratepayer || '', addr1: cust?.postal_line1 || '', addr2: cust?.postal_line2 || '',
      suburb: cust?.postal_suburb || '', state: cust?.postal_state || '', postcode: cust?.postal_postcode || '',
      delivery: byEmail ? 'email' : 'mail', deliveryEmail: byEmail ? String(cust.email) : null,
      valuation: a.rateableValue ?? '', levy: round2(year.total), rebate: round2(year.rebate),
      arrears: round2(buckets.arrears || 0), interest: round2(buckets.interest || 0), legal: round2(buckets.legal || 0),
      totalDue: round2(a.balance), amountNow: round2(coupon ? coupon.amountDueNow : (n.amount ?? a.balance)),
      bpayBiller: cfg.bpayBillerCode || '', bpayRef: a.assessmentNumber,
      lines: (year.lines || []).map((l: any, i: number) => ({ seq: i + 1, name: l.chargeName + (l.minimumApplied ? ' (minimum)' : ''), rate: l.rateInDollar ?? '', value: l.valueUsed ?? l.serviceCount ?? '', amount: round2(l.amount) })),
      instalments: pos.instalments.map((i: any) => ({ seq: i.seq, dueDate: i.dueDate, amount: round2(i.amount) })),
      esl, levyName, deferred, dpid: barcode ? dpid : '', fcc: barcode?.fcc || '', bars: barcode?.bars || '',
    };
  }

  /* ---- Print-ready batch for the mail house (WP01.32) ----------------------- */
  /** Every paper notice of a kind for a year, presorted (barcoded by postcode
   *  first), a page each, with the 4-state barcode above the address. HTML, and
   *  a PDF with ?format=pdf. Notices going by email are left out: they are not
   *  posted. */
  async printBatch(council: string, q: { financialYearId?: string; noticeType?: string; instalmentSeq?: string }) {
    const yearId = String(q.financialYearId || '');
    const type = String(q.noticeType || 'annual');
    if (!yearId) throw new BadRequestException('Choose the financial year of the notices.');
    if (!TYPE_CODE[type]) throw new BadRequestException('Choose annual, instalment, interim (supplementary), reminder or final notices.');
    const params: any[] = [yearId, type];
    let where = `n.financial_year_id=$1 AND n.notice_type=$2`;
    if (q.instalmentSeq != null && q.instalmentSeq !== '') { params.push(Number(q.instalmentSeq)); where += ` AND n.instalment_seq=$${params.length}`; }
    const notices = await this.tenant.query<any>(council,
      `SELECT n.id, n.notice_number AS "noticeNumber", n.notice_type AS type, n.issued_date AS "issuedDate", n.amount, n.instalment_seq AS "instalmentSeq",
              n.assessment_id AS "assessmentId", n.financial_year_id AS "yearId", fy.code AS "yearCode"
         FROM property.rate_notice n JOIN property.financial_year fy ON fy.id=n.financial_year_id WHERE ${where} ORDER BY n.notice_number`, params);
    const cfg = await this.rates.getNoticeConfig(council).catch(() => ({} as any));
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council WHERE code=$1`, [council]).catch(() => [] as any[]);
    const data: any[] = [];
    for (const n of notices) { const d = await this.noticeData(council, n, cfg); if (d.delivery !== 'email') data.push(d); }
    data.sort((x, y) => (x.bars ? 0 : 1) - (y.bars ? 0 : 1) || String(x.postcode).localeCompare(String(y.postcode)) || String(x.noticeNumber).localeCompare(String(y.noticeNumber)));
    const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[m]);
    const money = (v: any) => `$${Number(v || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const dmy = (v: any) => (v ? new Date(v).toLocaleDateString('en-AU', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '');
    const page = (d: any) => `<section class="notice">
  <div class="council">${esc(cn?.name || council)}</div><div class="title">${esc(d.typeLabel)} rates notice ${esc(d.yearCode)}</div>
  <div class="addr">${d.bars ? `<div class="bc" aria-label="Australia Post barcode">${barcodeSvg(d.bars)}</div>` : ''}<div>${esc(d.name)}</div>${d.addr1 ? `<div>${esc(d.addr1)}</div>` : ''}${d.addr2 ? `<div>${esc(d.addr2)}</div>` : ''}<div>${esc([d.suburb, d.state, d.postcode].filter(Boolean).join(' '))}</div></div>
  <div class="meta">Notice ${esc(d.noticeNumber)}. Assessment ${esc(d.assessmentNumber)}. Issued ${dmy(d.issued)}. Property ${esc(d.property)}${d.category ? `, ${esc(d.category)}` : ''}.</div>
  <table><thead><tr><th>Charge</th><th class="r">Amount</th></tr></thead><tbody>
    ${d.lines.map((l: any) => `<tr><td>${esc(l.name)}</td><td class="r">${money(l.amount)}</td></tr>`).join('')}
    ${d.rebate ? `<tr><td>Less pensioner or seniors rebate</td><td class="r">-${money(d.rebate)}</td></tr>` : ''}
    ${d.arrears ? `<tr><td>Arrears</td><td class="r">${money(d.arrears)}</td></tr>` : ''}
    ${d.interest ? `<tr><td>Interest</td><td class="r">${money(d.interest)}</td></tr>` : ''}
  </tbody><tfoot><tr><td>Total payable</td><td class="r">${money(d.totalDue)}</td></tr></tfoot></table>
  ${d.esl ? `<p>The ${esc(d.levyName || 'emergency services levy')} included above is ${money(d.esl)}. It is collected by the council for the State.</p>` : ''}
  ${d.deferred ? `<p>Rates deferred on this land: ${money(d.deferred)}. Deferred rates are payable when the land is sold.</p>` : ''}
  ${d.instalments.length > 1 ? `<p>Instalments: ${d.instalments.map((i: any) => `${dmy(i.dueDate)} ${money(i.amount)}`).join('; ')}.</p>` : d.dueDate ? `<p>Due by ${dmy(d.dueDate)}.</p>` : ''}
  ${d.bpayBiller ? `<p>BPAY biller code ${esc(d.bpayBiller)}, reference ${esc(d.bpayRef)}.</p>` : ''}
</section>`;
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(TYPE_LABEL[type])} rates notices for mailing</title>
<style>
  body{font-family:"Segoe UI",system-ui,Arial,sans-serif;color:#222;max-width:720px;margin:0 auto;padding:0 20px;font-size:13px;line-height:1.45}
  .notice{page-break-after:always;padding:18px 0;border-bottom:1px dashed #ccc} .notice:last-of-type{page-break-after:auto;border-bottom:0}
  .council{font-weight:700;font-size:15px} .title{color:#555;margin-bottom:12px}
  .addr{margin:10px 0 14px 0;min-height:90px} .bc{margin-bottom:4px} .meta{color:#555;font-size:12px;margin-bottom:8px}
  table{border-collapse:collapse;width:100%} th,td{padding:5px 8px;border-bottom:1px solid #eee;text-align:left} td.r,th.r{text-align:right}
  tfoot td{font-weight:800;border-top:2px solid #222}
</style></head><body>${data.map(page).join('') || '<p>There are no paper notices of that kind for that year.</p>'}</body></html>`;
  }

  /* ---- The print file ------------------------------------------------------- */
  async extract(council: string, user: string | null, dto: any) {
    const yearId = String(dto.financialYearId || '');
    if (!yearId) throw new BadRequestException('Choose the financial year of the notices.');
    const type = String(dto.noticeType || 'annual');
    if (!TYPE_CODE[type]) throw new BadRequestException('Choose annual, instalment, interim (supplementary), reminder or final notices.');
    const [settings] = await this.tenant.query<any>(council, `SELECT notice_layout, notice_supplier FROM property.rates_settings LIMIT 1`).catch(() => [] as any[]);
    const layout = ['zipform_records', 'flat_csv'].includes(dto.layout) ? dto.layout : (settings?.notice_layout || 'zipform_records');
    const params: any[] = [yearId, type];
    let where = `n.financial_year_id=$1 AND n.notice_type=$2`;
    if (dto.instalmentSeq != null && dto.instalmentSeq !== '') { params.push(Number(dto.instalmentSeq)); where += ` AND n.instalment_seq=$${params.length}`; }
    if (dto.includeExtracted !== true) where += ` AND n.extract_run_id IS NULL`;
    const notices = await this.tenant.query<any>(council,
      `SELECT n.id, n.notice_number AS "noticeNumber", n.notice_type AS type, n.issued_date AS "issuedDate", n.amount, n.instalment_seq AS "instalmentSeq",
              n.assessment_id AS "assessmentId", n.financial_year_id AS "yearId", fy.code AS "yearCode"
         FROM property.rate_notice n JOIN property.financial_year fy ON fy.id=n.financial_year_id
        WHERE ${where} ORDER BY n.notice_number`, params);
    if (!notices.length) throw new BadRequestException(dto.includeExtracted === true ? 'There are no notices of that kind for that year.' : 'Every notice of that kind for that year has already been extracted. Tick "include notices already extracted" to send them again.');
    const cfg = await this.rates.getNoticeConfig(council).catch(() => ({} as any));
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council WHERE code=$1`, [council]).catch(() => [] as any[]);
    const data: any[] = [];
    for (const n of notices) data.push(await this.noticeData(council, n, cfg));
    /* Presorted for the mail house: paper notices with a barcode by postcode,
       then paper without one by postcode, then those going by email. */
    if (dto.presort === true) {
      const rank = (d: any) => (d.delivery === 'email' ? 2 : d.bars ? 0 : 1);
      data.sort((x, y) => rank(x) - rank(y) || String(x.postcode).localeCompare(String(y.postcode)) || String(x.noticeNumber).localeCompare(String(y.noticeNumber)));
    }
    const total = round2(data.reduce((s, d) => s + d.totalDue, 0));
    const lineCount = data.reduce((s, d) => s + d.lines.length, 0);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    let content: string; let fileName: string;
    if (layout === 'zipform_records') {
      const out: string[] = [];
      out.push(['H', 'LGERP', clean(council), clean(cn?.name || council), stamp, TYPE_LABEL[type], clean(notices[0].yearCode), String(data.length)].join('|'));
      for (const d of data) {
        out.push(['N', d.noticeNumber, d.assessmentNumber, d.typeCode, ymd(d.issued), ymd(d.dueDate), d.name, d.addr1, d.addr2, d.suburb, d.state, d.postcode,
          d.property, d.delivery === 'email' ? 'E' : 'P', (d.deliveryEmail || ''), d.category, d.valuation, amt(d.levy), amt(d.rebate), amt(d.arrears), amt(d.interest), amt(d.legal),
          amt(d.totalDue), amt(d.amountNow), d.bpayBiller, d.bpayRef, String(d.instalments.length)].map(clean).join('|'));
        for (const l of d.lines) out.push(['L', d.noticeNumber, String(l.seq), l.name, String(l.rate), String(l.value), amt(l.amount)].map(clean).join('|'));
        for (const i of d.instalments) out.push(['I', d.noticeNumber, String(i.seq), ymd(i.dueDate), amt(i.amount)].map(clean).join('|'));
        if (d.esl || d.deferred) out.push(['W', d.noticeNumber, amt(d.esl), amt(d.deferred)].map(clean).join('|'));
        if (d.bars) out.push(['B', d.noticeNumber, d.fcc, d.dpid, d.bars].map(clean).join('|'));
      }
      out.push(['T', String(data.length), String(lineCount), amt(total)].join('|'));
      content = out.join('\r\n') + '\r\n';
      fileName = `rates-notices-${type}-${notices[0].yearCode}-${stamp}.txt`;
    } else {
      const head = ['notice_number', 'assessment_number', 'notice_type', 'issue_date', 'due_date', 'name', 'address_1', 'address_2', 'suburb', 'state', 'postcode',
        'property_address', 'delivery', 'email', 'category', 'valuation', 'levy', 'rebate', 'arrears', 'interest', 'legal', 'total_due', 'amount_due_now', 'bpay_biller', 'bpay_reference'];
      const extra = ['esl', 'deferred_rates', 'dpid', 'barcode'];
      for (let i = 1; i <= MAX_LINES; i++) head.push(`line_${i}_description`, `line_${i}_amount`);
      for (let i = 1; i <= MAX_INST; i++) head.push(`instalment_${i}_due`, `instalment_${i}_amount`);
      head.push(...extra);
      const rows = [head.join(',')];
      for (const d of data) {
        if (d.lines.length > MAX_LINES) throw new BadRequestException(`Notice ${d.noticeNumber} has ${d.lines.length} charge lines, more than the flat layout's ${MAX_LINES}. Use the record layout.`);
        const r: any[] = [d.noticeNumber, d.assessmentNumber, d.typeLabel, ymd(d.issued), ymd(d.dueDate), d.name, d.addr1, d.addr2, d.suburb, d.state, d.postcode,
          d.property, d.delivery, (d.deliveryEmail || ''), d.category, d.valuation, amt(d.levy), amt(d.rebate), amt(d.arrears), amt(d.interest), amt(d.legal), amt(d.totalDue), amt(d.amountNow), d.bpayBiller, d.bpayRef];
        for (let i = 0; i < MAX_LINES; i++) r.push(d.lines[i]?.name ?? '', d.lines[i] ? amt(d.lines[i].amount) : '');
        for (let i = 0; i < MAX_INST; i++) r.push(d.instalments[i] ? ymd(d.instalments[i].dueDate) : '', d.instalments[i] ? amt(d.instalments[i].amount) : '');
        r.push(amt(d.esl), amt(d.deferred), d.dpid, d.bars);
        rows.push(r.map(csv).join(','));
      }
      content = rows.join('\r\n') + '\r\n';
      fileName = `rates-notices-${type}-${notices[0].yearCode}-${stamp}.csv`;
    }
    const sha = createHash('sha256').update(content, 'utf8').digest('hex');
    const runId = await this.tenant.withUser(council, user, async (c) => {
      const id = (await c.query(
        `INSERT INTO property.notice_extract_run (run_by, financial_year_id, notice_type, layout, notice_count, line_count, total_due, file_name, file_sha256)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [user, yearId, type, layout, data.length, lineCount, total, fileName, sha])).rows[0].id;
      await c.query(`UPDATE property.rate_notice SET extract_run_id=$1, delivery_channel=d.ch
                       FROM (SELECT unnest($2::uuid[]) AS id, unnest($3::text[]) AS ch) d WHERE rate_notice.id=d.id`,
        [id, data.map((d) => d.noticeId), data.map((d) => d.delivery)]);
      return id;
    });
    return { runId, fileName, layout, noticeCount: data.length, lineCount, total, byEmail: data.filter((d) => d.delivery === 'email').length, sha256: sha, content };
  }

  async runs(council: string) {
    return this.tenant.query<any>(council,
      `SELECT r.id, r.run_at AS "runAt", u.display_name AS "runBy", fy.code AS "yearCode", r.notice_type AS "noticeType", r.layout,
              r.notice_count AS "noticeCount", r.line_count AS "lineCount", r.total_due AS "totalDue", r.file_name AS "fileName", r.file_sha256 AS "sha256",
              (SELECT count(*)::int FROM property.rate_notice n WHERE n.extract_run_id=r.id AND n.production_status IS NOT NULL) AS "returned",
              (SELECT count(*)::int FROM property.rate_notice n WHERE n.extract_run_id=r.id AND n.document_attachment_id IS NOT NULL) AS "documents"
         FROM property.notice_extract_run r LEFT JOIN property.financial_year fy ON fy.id=r.financial_year_id
         LEFT JOIN platform.app_user u ON u.id=r.run_by ORDER BY r.run_at DESC LIMIT 100`);
  }

  /* ---- What the supplier sends back ----------------------------------------- */
  private parseCsv(text: string): string[][] {
    const rows: string[][] = []; let row: string[] = []; let f = ''; let q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; continue; }
      if (ch === '"') q = true; else if (ch === ',') { row.push(f); f = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; if (row.some((x) => x.trim())) rows.push(row); row = []; } else f += ch;
    }
    row.push(f); if (row.some((x) => x.trim())) rows.push(row);
    return rows;
  }

  /** The status file: notice_number, status, channel, date, note. */
  async importStatus(council: string, user: string | null, dto: any) {
    const text = String(dto.content || '');
    if (!text.trim()) throw new BadRequestException('The status file is empty.');
    if (text.length > 20 * 1024 * 1024) throw new BadRequestException('The status file is larger than 20 MB.');
    const rows = this.parseCsv(text.replace(/^﻿/, ''));
    const head = rows.shift()!.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
    const col = (n: string) => head.indexOf(n);
    if (col('notice_number') < 0 || col('status') < 0) throw new BadRequestException('The status file needs a header row with at least notice_number and status.');
    const STATUS: Record<string, string> = { printed: 'printed', mailed: 'printed', posted: 'printed', emailed: 'emailed', email: 'emailed', returned: 'returned', rts: 'returned', failed: 'failed', bounced: 'failed', error: 'failed' };
    const detail: any[] = []; let matched = 0;
    await this.tenant.withUser(council, user, async (c) => {
      for (const r of rows) {
        const num = String(r[col('notice_number')] || '').trim();
        const st = STATUS[String(r[col('status')] || '').trim().toLowerCase()];
        if (!num) continue;
        if (!st) { detail.push({ noticeNumber: num, problem: `"${r[col('status')]}" is not a status LGERP knows (printed, emailed, returned, failed)` }); continue; }
        const when = col('date') >= 0 && /^\d{4}-?\d{2}-?\d{2}/.test(r[col('date')] || '') ? String(r[col('date')]).replace(/^(\d{4})-?(\d{2})-?(\d{2}).*$/, '$1-$2-$3') : null;
        const ch = col('channel') >= 0 ? String(r[col('channel')] || '').trim().toLowerCase() : '';
        const res = await c.query(
          `UPDATE property.rate_notice SET production_status=$2, produced_at=COALESCE($3::date, now()), production_note=$4,
                  delivery_channel=COALESCE($5, delivery_channel), status=CASE WHEN $2 IN ('printed','emailed') THEN 'sent' ELSE status END
            WHERE notice_number=$1 RETURNING id`,
          [num, st, when, col('note') >= 0 ? (String(r[col('note')] || '').slice(0, 300) || null) : null, ch === 'email' || ch === 'mail' ? ch : (st === 'emailed' ? 'email' : null)]);
        if (res.rowCount) matched++; else detail.push({ noticeNumber: num, problem: 'No notice has this number' });
      }
      await c.query(`INSERT INTO property.notice_return_run (run_by, kind, file_name, rows, matched, unmatched, detail) VALUES ($1,'status',$2,$3,$4,$5,$6::jsonb)`,
        [user, String(dto.fileName || 'status.csv').slice(0, 200), rows.length, matched, rows.length - matched, JSON.stringify(detail.slice(0, 500))]);
    });
    const [ret] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.rate_notice WHERE production_status IN ('returned','failed') AND produced_at > now() - interval '1 day'`);
    return { rows: rows.length, matched, unmatched: rows.length - matched, problems: detail, returnedOrFailed: ret?.n ?? 0 };
  }

  /** The finished PDF of one notice. Its notice number is given, or is in the file name. */
  async attachDocument(council: string, user: string | null, dto: any) {
    const fileName = String(dto.fileName || '').trim();
    const b64 = String(dto.dataBase64 || '');
    if (!b64) throw new BadRequestException('Attach the notice PDF.');
    const buf = Buffer.from(b64, 'base64');
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new BadRequestException(`${fileName || 'That file'} is not a PDF.`);
    let num = String(dto.noticeNumber || '').trim();
    let notice: any;
    if (num) notice = (await this.tenant.query<any>(council, `SELECT id, assessment_id, notice_number FROM property.rate_notice WHERE notice_number=$1`, [num]))[0];
    else {
      /* The longest notice number found in the file name, so "RN10" never wins over "RN100". */
      const cands = (fileName.match(/[A-Za-z0-9-]+/g) || []).filter((x) => x.length >= 2);
      if (cands.length) {
        const rows = await this.tenant.query<any>(council, `SELECT id, assessment_id, notice_number FROM property.rate_notice WHERE notice_number = ANY($1::text[]) ORDER BY length(notice_number) DESC LIMIT 1`, [cands]);
        notice = rows[0];
      }
    }
    if (!notice) throw new BadRequestException(`No notice matches ${num ? `number ${num}` : `the file name ${fileName}`}. Name each PDF with its notice number.`);
    const up = await this.attachments.upload(council, user, {
      entityCode: 'rate_assessment', recordId: notice.assessment_id, docType: 'rates_notice',
      fileName: fileName || `${notice.notice_number}.pdf`, contentType: 'application/pdf', dataBase64: b64,
    });
    await this.tenant.withUser(council, user, async (c) => {
      const prev = (await c.query(`SELECT document_attachment_id FROM property.rate_notice WHERE id=$1`, [notice.id])).rows[0]?.document_attachment_id;
      await c.query(`UPDATE property.rate_notice SET document_attachment_id=$2 WHERE id=$1`, [notice.id, up.id]);
      await c.query(`INSERT INTO property.notice_return_run (run_by, kind, file_name, rows, matched, unmatched, detail) VALUES ($1,'documents',$2,1,1,0,$3::jsonb)`,
        [user, fileName.slice(0, 200) || null, JSON.stringify([{ noticeNumber: notice.notice_number, replaced: prev || null }])]);
    });
    return { noticeNumber: notice.notice_number, attachmentId: up.id };
  }

  async returnRuns(council: string) {
    return this.tenant.query<any>(council,
      `SELECT r.id, r.run_at AS "runAt", u.display_name AS "runBy", r.kind, r.file_name AS "fileName", r.rows, r.matched, r.unmatched, r.detail
         FROM property.notice_return_run r LEFT JOIN platform.app_user u ON u.id=r.run_by ORDER BY r.run_at DESC LIMIT 100`);
  }

  /** A rates officer records the ratepayer's choice, on their word. */
  async setDelivery(council: string, user: string | null, customerId: string, byEmail: boolean) {
    const [c] = await this.tenant.query<any>(council, `SELECT email FROM property.customer WHERE id=$1`, [customerId]);
    if (!c) throw new NotFoundException('Customer not found');
    if (byEmail && !c.email) throw new BadRequestException('Add an email address to the customer before sending their notices by email.');
    await this.tenant.withUser(council, user, (q) => q.query(`UPDATE property.customer SET rates_notice_by_email=$2 WHERE id=$1`, [customerId, !!byEmail]));
    return { customerId, byEmail: !!byEmail };
  }

  /* ---- The ratepayer, in the resident app ----------------------------------- */
  /** Their notices for one of THEIR assessments. The caller has proved ownership. */
  async residentNotices(council: string, assessmentId: string) {
    return this.tenant.query<any>(council,
      `SELECT n.id, n.notice_number AS "noticeNumber", n.notice_type AS "type", n.issued_date AS "issuedDate", n.amount,
              n.instalment_seq AS "instalmentSeq", fy.code AS "yearCode", n.delivery_channel AS "delivery",
              (n.document_attachment_id IS NOT NULL) AS "hasDocument"
         FROM property.rate_notice n LEFT JOIN property.financial_year fy ON fy.id=n.financial_year_id
        WHERE n.assessment_id=$1 ORDER BY n.issued_date DESC, n.notice_number DESC LIMIT 60`, [assessmentId]);
  }

  /** The notice's PDF, for the resident who owns the assessment it is on. */
  async residentDocument(council: string, noticeId: string, ownsAssessment: (id: string) => Promise<boolean>) {
    if (!/^[0-9a-f-]{36}$/i.test(noticeId)) throw new NotFoundException('Notice not found');
    const [n] = await this.tenant.query<any>(council, `SELECT assessment_id, document_attachment_id, notice_number FROM property.rate_notice WHERE id=$1`, [noticeId]);
    /* The same answer for a notice that does not exist and one that is somebody
       else's, so the route cannot be used to learn which notice numbers exist. */
    if (!n || !(await ownsAssessment(n.assessment_id))) throw new NotFoundException('Notice not found');
    if (!n.document_attachment_id) throw new NotFoundException('This notice has no document yet.');
    const g = await this.attachments.get(council, n.document_attachment_id);
    return { fileName: g.fileName || `${n.notice_number}.pdf`, contentType: 'application/pdf', data: g.data };
  }

  async residentDelivery(council: string, customerId: string) {
    const [c] = await this.tenant.query<any>(council, `SELECT rates_notice_by_email AS "byEmail", (email IS NOT NULL AND email <> '') AS "hasEmail" FROM property.customer WHERE id=$1`, [customerId]);
    return c || { byEmail: false, hasEmail: false };
  }

  async setResidentDelivery(council: string, customerId: string, byEmail: boolean) {
    const cur = await this.residentDelivery(council, customerId);
    if (byEmail && !cur.hasEmail) throw new BadRequestException('Add an email address to your account first.');
    await this.tenant.withUser(council, null, (q) => q.query(`UPDATE property.customer SET rates_notice_by_email=$2 WHERE id=$1`, [customerId, !!byEmail]));
    return { byEmail: !!byEmail, hasEmail: cur.hasEmail };
  }
}

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { buildXlsx } from '../common/xlsx';
import { buildPdf, Block } from '../common/pdf';
import { buildDocx } from '../common/docx';

import { round2 } from '../common/money';
/* =============================================================================
 * RATES REPORTS AS AT ANY DATE (M06 WP01.14, WP01.21, WP01.26; migration 0366)
 *
 * One catalogue of rates reports, each run as at a date the officer chooses
 * (today, or any earlier day), each shown on screen and downloaded as a native
 * Excel workbook, a PDF or a CSV from the same figures.
 *
 * ============================ HOW "AS AT" IS READ ===========================
 *
 * An assessment's balance today is this year's charges, plus the arrears rows
 * carried forward at each year end, plus every ledger transaction. As at an
 * earlier date it is the same sum as it stood then:
 *
 *   the charge lines of the financial year the date falls in, raised on or
 *   before the date,
 *   + the arrears rows from years that had ended by the date (and opening
 *     balances brought in at migration, once their due date had passed),
 *   + every transaction effective on or before the date.
 *
 * Charges of earlier years are not added again: what was left of them is the
 * arrears row. Run for today, that is the stored balance exactly; the
 * balances report says how many assessments differ if any ever do, so a gap
 * cannot hide.
 * ========================================================================== */
/** An arrears row counts from the date its origin year had ended (before the
 *  start of the year being reported); an opening balance with no origin year,
 *  from its due date. $1 is the date, $3 the reported year's start. */
const ARREARS_BY = `(CASE WHEN oy.id IS NOT NULL THEN oy.end_date < $3::date ELSE COALESCE(aa.due_date, '1900-01-01') <= $1::date END)`;
type Kind = 'text' | 'money' | 'int' | 'rate' | 'date';
type Col = { header: string; kind: Kind; width?: number };
export type Report = { key: string; title: string; asAt: string; subtitle: string; columns: Col[]; rows: any[][]; totals?: any[] | null; notes: string[] };

const CATALOGUE = [
  { key: 'balances', title: 'Assessment balances', about: 'Every active assessment and what it owed, or held in credit, on the day.' },
  { key: 'aged', title: 'Aged rates debt', about: 'What was owed on the day, by how old it was: this year, last year, two years, three or more. Payments are applied oldest first.' },
  { key: 'credits', title: 'Credit balances', about: 'Assessments in credit on the day.' },
  { key: 'transactions', title: 'Rates ledger transactions', about: 'Every ledger transaction from the start of the financial year to the day, with totals by type.' },
  { key: 'levy', title: 'Levy by category and charge', about: 'What was levied in the financial year up to the day, by rating category and by charge, with rebates.' },
  { key: 'revenue', title: 'Rates revenue', about: 'By rating type: the rate in the dollar, the count, rate revenue, interim revenue, service charges, what was received, the budget and last year\'s actual.' },
  { key: 'arrangements', title: 'Arrears instalment arrangements reconciliation', about: 'Each payment arrangement: what was due to the day, what the rates ledger shows paid, what the arrangement record shows, and the assessment\'s ledger balance.' },
];

@Injectable()
export class RatesReportsService {
  constructor(private readonly tenant: TenantService) {}

  catalogue() { return CATALOGUE; }

  private asAtOf(v?: string) {
    const d = v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : new Date().toISOString().slice(0, 10);
    if (d > new Date(Date.now() + 86400000).toISOString().slice(0, 10)) throw new BadRequestException('A report is run as at today or an earlier day.');
    return d;
  }

  private async yearOf(council: string, asAt: string) {
    if (asAt === new Date().toISOString().slice(0, 10)) {
      const [c] = await this.tenant.query<any>(council, `SELECT id, code, to_char(start_date,'YYYY-MM-DD') AS start, to_char(end_date,'YYYY-MM-DD') AS "end" FROM property.financial_year WHERE is_current LIMIT 1`);
      if (c) return c;
    }
    const [fy] = await this.tenant.query<any>(council,
      `SELECT id, code, to_char(start_date,'YYYY-MM-DD') AS start, to_char(end_date,'YYYY-MM-DD') AS "end" FROM property.financial_year WHERE $1::date BETWEEN start_date AND end_date ORDER BY start_date DESC LIMIT 1`, [asAt]);
    if (fy) return fy;
    const [cur] = await this.tenant.query<any>(council, `SELECT id, code, to_char(start_date,'YYYY-MM-DD') AS start, to_char(end_date,'YYYY-MM-DD') AS "end" FROM property.financial_year WHERE is_current LIMIT 1`);
    if (!cur) throw new BadRequestException('There is no financial year set up.');
    return cur;
  }

  /** Every active assessment's balance as at the date (see the header). */
  private async balancesAt(council: string, asAt: string) {
    const fy = await this.yearOf(council, asAt);
    return this.tenant.query<any>(council,
      `SELECT ra.id, ra.assessment_number AS n, p.formatted_address AS address, cu.full_name AS ratepayer, cat.name AS category, ra.balance AS stored,
              COALESCE((SELECT sum(ac.amount - ac.rebate_amount) FROM property.assessment_charge ac WHERE ac.assessment_id=ra.id AND ac.financial_year_id=$2 AND ac.raised_at::date <= $1::date),0)
            + COALESCE((SELECT sum(aa.amount) FROM property.assessment_arrears aa LEFT JOIN property.financial_year oy ON oy.id=aa.origin_financial_year_id
                         WHERE aa.assessment_id=ra.id AND ${ARREARS_BY}),0)
            + COALESCE((SELECT sum(t.amount) FROM property.assessment_transaction t WHERE t.assessment_id=ra.id AND t.effective_date <= $1::date),0) AS balance
         FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.customer cu ON cu.id=ra.ratepayer_customer_id
         LEFT JOIN property.rating_category cat ON cat.id=ra.rating_category_id
        WHERE ra.status='active'
        ORDER BY ra.assessment_number`, [asAt, fy.id, fy.start]);
  }

  async run(council: string, key: string, asAtIn?: string): Promise<Report> {
    const asAt = this.asAtOf(asAtIn);
    const today = new Date().toISOString().slice(0, 10);
    const def = CATALOGUE.find((c) => c.key === key);
    if (!def) throw new NotFoundException('There is no such rates report.');
    const base = { key, title: def.title, asAt, notes: [] as string[] };

    if (key === 'balances' || key === 'credits') {
      const rows = (await this.balancesAt(council, asAt)).map((r) => ({ ...r, balance: round2(r.balance) }));
      const pick = key === 'credits' ? rows.filter((r) => r.balance < 0) : rows.filter((r) => r.balance !== 0);
      const notes: string[] = [];
      if (asAt === today) {
        const differ = rows.filter((r) => Math.abs(r.balance - round2(r.stored)) > 0.005).length;
        notes.push(differ ? `${differ} assessment${differ === 1 ? '' : 's'} differ from the stored balance today; the ledger should be checked.` : 'Run for today, every balance agrees with the stored balance.');
      }
      const total = round2(pick.reduce((t, r) => t + r.balance, 0));
      return { ...base, subtitle: `${pick.length} assessments ${key === 'credits' ? 'in credit' : 'with a balance'} as at ${asAt}`, notes,
        columns: [{ header: 'Assessment', kind: 'text', width: 14 }, { header: 'Address', kind: 'text', width: 40 }, { header: 'Ratepayer', kind: 'text', width: 28 }, { header: 'Category', kind: 'text', width: 20 }, { header: key === 'credits' ? 'Credit' : 'Balance', kind: 'money', width: 14 }],
        rows: pick.map((r) => [r.n, r.address, r.ratepayer, r.category, key === 'credits' ? -r.balance : r.balance]),
        totals: ['Total', null, null, null, key === 'credits' ? -total : total] };
    }

    if (key === 'aged') {
      const years = await this.tenant.query<any>(council, `SELECT id, to_char(start_date,'YYYY-MM-DD') AS s, to_char(end_date,'YYYY-MM-DD') AS e FROM property.financial_year ORDER BY start_date`);
      const idxOfDate = (d: string) => { const i = years.findIndex((y) => d >= y.s && d <= y.e); return i >= 0 ? i : (years.length && d < years[0].s ? -99 : years.length - 1); };
      const idxOfYear = new Map(years.map((y, i) => [y.id, i]));
      const fyA = await this.yearOf(council, asAt);
      const now = idxOfYear.get(fyA.id) ?? idxOfDate(asAt);
      const items = await this.tenant.query<any>(council,
        `SELECT ac.assessment_id AS a, ac.financial_year_id AS y, NULL::text AS d, sum(ac.amount - ac.rebate_amount) AS amt
           FROM property.assessment_charge ac JOIN property.rate_assessment ra ON ra.id=ac.assessment_id AND ra.status='active'
          WHERE ac.financial_year_id=$2 AND ac.raised_at::date <= $1::date GROUP BY 1,2
         UNION ALL
         SELECT aa.assessment_id, aa.origin_financial_year_id, to_char(COALESCE(aa.due_date,'1900-01-01'),'YYYY-MM-DD'), aa.amount
           FROM property.assessment_arrears aa JOIN property.rate_assessment ra ON ra.id=aa.assessment_id AND ra.status='active'
           LEFT JOIN property.financial_year oy ON oy.id=aa.origin_financial_year_id
          WHERE ${ARREARS_BY}
         UNION ALL
         SELECT t.assessment_id, NULL, to_char(t.effective_date,'YYYY-MM-DD'), t.amount
           FROM property.assessment_transaction t JOIN property.rate_assessment ra ON ra.id=t.assessment_id AND ra.status='active'
          WHERE t.effective_date <= $1::date`, [asAt, fyA.id, fyA.start]);
      const by = new Map<string, { gross: number[]; credit: number }>();
      for (const it of items) {
        const e = by.get(it.a) || { gross: [0, 0, 0, 0], credit: 0 }; by.set(it.a, e);
        const amt = Number(it.amt);
        if (amt < 0) { e.credit += -amt; continue; }
        const yi = it.y ? (idxOfYear.get(it.y) ?? 0) : idxOfDate(it.d);
        const age = Math.max(0, Math.min(3, now - yi));
        e.gross[age] += amt;
      }
      const info = new Map((await this.balancesAt(council, asAt)).map((r) => [r.id, r]));
      const rows: any[][] = []; const tot = [0, 0, 0, 0, 0];
      for (const [a, e] of by) {
        let credit = e.credit; const out = [0, 0, 0, 0];
        for (const age of [3, 2, 1, 0]) { const take = Math.min(credit, e.gross[age]); out[age] = round2(e.gross[age] - take); credit -= take; }
        const total = round2(out.reduce((t, x) => t + x, 0));
        if (total <= 0) continue;
        const r = info.get(a); if (!r) continue;
        rows.push([r.n, r.address, out[0], out[1], out[2], out[3], total]);
        out.forEach((x, i) => { tot[i] += x; }); tot[4] += total;
      }
      rows.sort((x, y) => String(x[0]).localeCompare(String(y[0])));
      return { ...base, subtitle: `${rows.length} assessments owing as at ${asAt}`,
        columns: [{ header: 'Assessment', kind: 'text', width: 14 }, { header: 'Address', kind: 'text', width: 40 }, { header: 'This year', kind: 'money' }, { header: '1 year', kind: 'money' }, { header: '2 years', kind: 'money' }, { header: '3 years or more', kind: 'money' }, { header: 'Total owed', kind: 'money' }],
        rows, totals: ['Total', null, ...tot.map(round2)], notes: ['Credits on an assessment are applied to its oldest debt first.'] };
    }

    const fy = await this.yearOf(council, asAt);

    if (key === 'transactions') {
      const rows = await this.tenant.query<any>(council,
        `SELECT to_char(t.effective_date,'YYYY-MM-DD') AS d, ra.assessment_number AS n, t.txn_type AS type, t.amount, t.method, t.reference, t.reason
           FROM property.assessment_transaction t JOIN property.rate_assessment ra ON ra.id=t.assessment_id
          WHERE t.effective_date BETWEEN $1::date AND $2::date ORDER BY t.effective_date, ra.assessment_number`, [fy.start, asAt]);
      const byType = new Map<string, number>();
      for (const r of rows) byType.set(r.type, round2((byType.get(r.type) || 0) + Number(r.amount)));
      return { ...base, subtitle: `${fy.code}, ${fy.start} to ${asAt}: ${rows.length} transactions`,
        notes: [...byType.entries()].map(([t, v]) => `${t.replace('_', ' ')}: ${v.toFixed(2)}`),
        columns: [{ header: 'Date', kind: 'date', width: 12 }, { header: 'Assessment', kind: 'text', width: 14 }, { header: 'Type', kind: 'text', width: 14 }, { header: 'Amount', kind: 'money' }, { header: 'Method', kind: 'text' }, { header: 'Reference', kind: 'text', width: 16 }, { header: 'Reason', kind: 'text', width: 40 }],
        rows: rows.map((r) => [r.d, r.n, r.type.replace('_', ' '), round2(r.amount), r.method, r.reference, r.reason]),
        totals: ['Net', null, null, round2(rows.reduce((t, r) => t + Number(r.amount), 0)), null, null, null] };
    }

    if (key === 'levy') {
      const rows = await this.tenant.query<any>(council,
        `SELECT COALESCE(cat.name,'No category') AS cat, ch.name AS charge, count(DISTINCT ac.assessment_id)::int AS n, sum(ac.amount) AS levied, sum(ac.rebate_amount) AS rebate
           FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id
           LEFT JOIN property.rating_category cat ON cat.id=ac.rating_category_id
          WHERE ac.financial_year_id=$1 AND ac.raised_at::date <= $2::date
          GROUP BY 1,2 ORDER BY 1,2`, [fy.id, asAt]);
      const t = rows.reduce((a, r) => [a[0] + Number(r.levied), a[1] + Number(r.rebate)], [0, 0]);
      return { ...base, subtitle: `${fy.code}, levied up to ${asAt}`, notes: [],
        columns: [{ header: 'Category', kind: 'text', width: 24 }, { header: 'Charge', kind: 'text', width: 28 }, { header: 'Assessments', kind: 'int' }, { header: 'Levied', kind: 'money' }, { header: 'Rebates', kind: 'money' }, { header: 'Net', kind: 'money' }],
        rows: rows.map((r) => [r.cat, r.charge, r.n, round2(r.levied), round2(r.rebate), round2(Number(r.levied) - Number(r.rebate))]),
        totals: ['Total', null, null, round2(t[0]), round2(t[1]), round2(t[0] - t[1])] };
    }

    if (key === 'revenue') {
      const RATE_KINDS = `('general','differential','municipal','special','environmental')`;
      const [prior] = await this.tenant.query<any>(council, `SELECT id, code FROM property.financial_year WHERE end_date < $1::date ORDER BY end_date DESC LIMIT 1`, [fy.start]);
      const rows = await this.tenant.query<any>(council,
        `WITH cats AS (SELECT id, name FROM property.rating_category),
         cur AS (
           SELECT ac.rating_category_id AS c, count(DISTINCT ac.assessment_id)::int AS n,
                  string_agg(DISTINCT CASE WHEN ch.charge_kind IN ${RATE_KINDS} AND ac.rate_in_dollar IS NOT NULL THEN trim(to_char(ac.rate_in_dollar,'FM0.0000000')) END, ' / ') AS rid,
                  COALESCE(sum(ac.amount - ac.rebate_amount) FILTER (WHERE ch.charge_kind IN ${RATE_KINDS} AND NOT ac.is_supplementary),0) AS rate_rev,
                  COALESCE(sum(ac.amount - ac.rebate_amount) FILTER (WHERE ch.charge_kind IN ${RATE_KINDS} AND ac.is_supplementary),0) AS interim_rev,
                  COALESCE(sum(ac.amount - ac.rebate_amount) FILTER (WHERE ch.charge_kind NOT IN ${RATE_KINDS}),0) AS service
             FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id
            WHERE ac.financial_year_id=$1 AND ac.raised_at::date <= $2::date GROUP BY 1),
         pri AS (
           SELECT ac.rating_category_id AS c, COALESCE(sum(ac.amount - ac.rebate_amount) FILTER (WHERE ch.charge_kind IN ${RATE_KINDS}),0) AS actual
             FROM property.assessment_charge ac JOIN property.rate_charge ch ON ch.id=ac.rate_charge_id
            WHERE ac.financial_year_id=$3 GROUP BY 1),
         rec AS (
           SELECT ra.rating_category_id AS c, COALESCE(sum(-t.amount),0) AS received
             FROM property.assessment_transaction t JOIN property.rate_assessment ra ON ra.id=t.assessment_id
            WHERE t.txn_type='payment' AND t.effective_date BETWEEN $4::date AND $2::date GROUP BY 1),
         bud AS (SELECT rating_category_id AS c, budget_amount AS budget FROM property.rate_revenue_budget WHERE financial_year_id=$1)
         SELECT cats.name AS cat, cur.rid, COALESCE(cur.n,0) AS n, COALESCE(cur.rate_rev,0) AS rate_rev, COALESCE(cur.interim_rev,0) AS interim_rev,
                COALESCE(cur.service,0) AS service, COALESCE(rec.received,0) AS received, bud.budget, pri.actual
           FROM cats LEFT JOIN cur ON cur.c=cats.id LEFT JOIN pri ON pri.c=cats.id LEFT JOIN rec ON rec.c=cats.id LEFT JOIN bud ON bud.c=cats.id
          WHERE cur.c IS NOT NULL OR pri.c IS NOT NULL OR rec.c IS NOT NULL OR bud.c IS NOT NULL
          ORDER BY cats.name`, [fy.id, asAt, prior?.id || null, fy.start]);
      const out = rows.map((r) => {
        const total = round2(Number(r.rate_rev) + Number(r.interim_rev));
        return [r.cat, r.rid || '', Number(r.n), round2(r.rate_rev), round2(r.interim_rev), total, round2(r.service), round2(r.received), r.budget == null ? null : round2(r.budget), r.budget == null ? null : round2(total - Number(r.budget)), r.actual == null ? null : round2(r.actual)];
      });
      const sum = (i: number) => round2(out.reduce((t, r) => t + (Number(r[i]) || 0), 0));
      return { ...base, subtitle: `${fy.code} to ${asAt}${prior ? `; last year's actual is ${prior.code}` : ''}`,
        notes: ['Rate revenue is the annual levy of general, differential, municipal, special and environmental rates, net of rebates; interim revenue is the same charges raised as interim or supplementary rates during the year; service charges are every other charge. Received is payments on assessments in the category in the year to the day.'],
        columns: [{ header: 'Rating type', kind: 'text', width: 24 }, { header: 'Rate in the dollar', kind: 'rate', width: 18 }, { header: 'Count', kind: 'int' }, { header: 'Rate revenue', kind: 'money' }, { header: 'Interim revenue', kind: 'money' }, { header: 'Total rates', kind: 'money' }, { header: 'Service charges', kind: 'money' }, { header: 'Received', kind: 'money' }, { header: 'Budget', kind: 'money' }, { header: 'Against budget', kind: 'money' }, { header: 'Last year actual', kind: 'money' }],
        rows: out, totals: ['Total', null, sum(2), sum(3), sum(4), sum(5), sum(6), sum(7), sum(8), sum(9), sum(10)] };
    }

    if (key === 'arrangements') {
      const rows = await this.tenant.query<any>(council,
        `SELECT pa.id, ra.assessment_number AS n, pa.kind, pa.status, pa.amount, pa.frequency, to_char(pa.start_date,'YYYY-MM-DD') AS start, pa.target_amount AS target, pa.paid_to_date AS record_paid,
                COALESCE((SELECT sum(-t.amount) FROM property.assessment_transaction t WHERE t.assessment_id=pa.assessment_id AND t.txn_type='payment'
                            AND t.method IN ('Arrangement','Direct debit') AND t.effective_date BETWEEN pa.start_date AND $1::date),0) AS ledger_paid
           FROM property.payment_arrangement pa JOIN property.rate_assessment ra ON ra.id=pa.assessment_id
          WHERE pa.start_date <= $1::date AND pa.status <> 'cancelled'
          ORDER BY ra.assessment_number`, [asAt]);
      const bal = new Map((await this.balancesAt(council, asAt)).map((r) => [r.n, round2(r.balance)]));
      const days = (a: string, b: string) => Math.floor((Date.parse(b) - Date.parse(a)) / 86400000);
      const months = (a: string, b: string) => { const x = new Date(a), y = new Date(b); return (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + (y.getUTCMonth() - x.getUTCMonth()) - (y.getUTCDate() < x.getUTCDate() ? 1 : 0); };
      const periods = (f: string, s: string) => f === 'weekly' ? Math.floor(days(s, asAt) / 7) + 1 : f === 'fortnightly' ? Math.floor(days(s, asAt) / 14) + 1 : f === 'monthly' ? months(s, asAt) + 1 : Math.floor(months(s, asAt) / 3) + 1;
      let mismatched = 0;
      const out = rows.map((r) => {
        let due = round2(periods(r.frequency, r.start) * Number(r.amount));
        if (r.target != null) due = Math.min(due, round2(r.target));
        const ledger = round2(r.ledger_paid), record = round2(r.record_paid);
        const behind = round2(Math.max(0, due - ledger));
        const diff = asAt === today ? round2(record - ledger) : null;
        if (diff) mismatched++;
        return [r.n, r.kind === 'direct_debit' ? 'Direct debit' : 'Arrangement', r.status, round2(r.amount), r.frequency, r.start, due, ledger, behind, asAt === today ? record : null, diff, bal.get(r.n) ?? null];
      });
      const sum = (i: number) => round2(out.reduce((t, r) => t + (Number(r[i]) || 0), 0));
      return { ...base, subtitle: `${out.length} arrangements as at ${asAt}`,
        notes: [asAt === today ? (mismatched ? `${mismatched} arrangement record${mismatched === 1 ? '' : 's'} disagree with the rates ledger.` : 'Every arrangement record agrees with the rates ledger.') : 'The arrangement record holds only today\'s figure, so the comparison with it is shown when the report is run for today.'],
        columns: [{ header: 'Assessment', kind: 'text', width: 14 }, { header: 'Kind', kind: 'text' }, { header: 'Status', kind: 'text' }, { header: 'Instalment', kind: 'money' }, { header: 'Frequency', kind: 'text' }, { header: 'Started', kind: 'date' }, { header: 'Due to date', kind: 'money' }, { header: 'Paid per ledger', kind: 'money' }, { header: 'Behind', kind: 'money' }, { header: 'Paid per arrangement', kind: 'money' }, { header: 'Difference', kind: 'money' }, { header: 'Ledger balance', kind: 'money' }],
        rows: out, totals: ['Total', null, null, null, null, null, sum(6), sum(7), sum(8), asAt === today ? sum(9) : null, asAt === today ? sum(10) : null, sum(11)] };
    }
    throw new NotFoundException('There is no such rates report.');
  }

  /* ---- Output ------------------------------------------------------------ */
  private cell(v: any, k: Kind) { return v == null ? '' : k === 'money' ? Number(v).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(v); }

  csv(r: Report) {
    const esc = (v: any) => { const s = v == null ? '' : String(v); return /^[=+\-@\t\r]/.test(s) && isNaN(Number(s)) ? `'${s}` : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    return [r.columns.map((c) => esc(c.header)).join(','), ...r.rows.map((x) => x.map(esc).join(',')), ...(r.totals ? [r.totals.map(esc).join(',')] : [])].join('\r\n') + '\r\n';
  }

  xlsx(r: Report) {
    const rows: any[][] = [...r.rows];
    if (r.totals) rows.push(r.totals);
    rows.push([]);
    rows.push([`As at ${r.asAt}. ${r.subtitle}.`]);
    for (const n of r.notes) rows.push([n]);
    return buildXlsx([{ name: r.title.slice(0, 31), columns: r.columns.map((c) => ({ header: c.header, width: c.width })), rows }]);
  }

  async councilName(council: string): Promise<string | undefined> {
    return (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`).catch(() => [] as any[]))[0]?.name || undefined;
  }
  /** Build 33 (item 17): the same report as Word. */
  docx(r: Report, masthead?: string) {
    const align = r.columns.map((c) => (c.kind === 'money' || c.kind === 'int' ? 'right' : 'left') as 'left' | 'right');
    const rows = [...r.rows, ...(r.totals ? [r.totals] : [])].map((x) => x.map((v, i) => this.cell(v, r.columns[i].kind)));
    return buildDocx({ masthead, title: r.title, lines: [`As at ${r.asAt}. ${r.subtitle}.`, ...r.notes], table: { head: r.columns.map((c) => c.header), rows, align } });
  }

  pdf(r: Report) {
    const align = r.columns.map((c) => (c.kind === 'money' || c.kind === 'int' ? 'right' : 'left') as 'left' | 'right');
    const toRuns = (x: any[], bold = false) => x.map((v, i) => [{ text: this.cell(v, r.columns[i].kind), style: bold ? 'bold' as const : 'regular' as const }]);
    const blocks: Block[] = [
      { kind: 'para', runs: [{ text: `As at ${r.asAt}. ${r.subtitle}.` }] },
      { kind: 'table', head: r.columns.map((c) => c.header), rows: [...r.rows.map((x) => toRuns(x)), ...(r.totals ? [toRuns(r.totals, true)] : [])], align },
      ...r.notes.map((n) => ({ kind: 'para' as const, runs: [{ text: n }] })),
    ];
    return buildPdf(blocks, { title: r.title, author: 'iConciergeCRM', masthead: null, footer: `${r.title}, as at ${r.asAt}` });
  }

  /* ---- The revenue budget -------------------------------------------------- */
  budget(council: string, yearId: string) {
    return this.tenant.query(council,
      `SELECT cat.id AS "ratingCategoryId", cat.name AS category, b.budget_amount AS "budgetAmount"
         FROM property.rating_category cat LEFT JOIN property.rate_revenue_budget b ON b.rating_category_id=cat.id AND b.financial_year_id=$1
        ORDER BY cat.name`, [yearId]);
  }

  async saveBudget(council: string, user: string | null, dto: any) {
    if (!dto.yearId || !Array.isArray(dto.lines)) throw new BadRequestException('Give the year and a budget for each category.');
    return this.tenant.withUser(council, user, async (c) => {
      let n = 0;
      for (const l of dto.lines) {
        if (l.budgetAmount === '' || l.budgetAmount == null) { await c.query(`DELETE FROM property.rate_revenue_budget WHERE financial_year_id=$1 AND rating_category_id=$2`, [dto.yearId, l.ratingCategoryId]); continue; }
        const v = Number(l.budgetAmount);
        if (!(v >= 0)) throw new BadRequestException('A budget cannot be negative.');
        await c.query(
          `INSERT INTO property.rate_revenue_budget (financial_year_id, rating_category_id, budget_amount) VALUES ($1,$2,$3)
           ON CONFLICT (financial_year_id, rating_category_id) DO UPDATE SET budget_amount=EXCLUDED.budget_amount, updated_at=now()`,
          [dto.yearId, l.ratingCategoryId, round2(v)]);
        n++;
      }
      return { saved: n };
    });
  }
}

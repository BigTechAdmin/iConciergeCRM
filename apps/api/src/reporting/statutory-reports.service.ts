import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * STATUTORY AND MANAGEMENT FINANCIAL REPORTS (M20 WP16.01 to WP16.17;
 * migration 0400)
 *
 * Every figure here is read from the general ledger (or, for payments, from
 * the payment records the ledger was posted from), so each report agrees with
 * the trial balance, and every row carries what is needed to drill down to the
 * transactions behind it. Layouts follow the WA Local Government (Financial
 * Management) Regulations 1996 and are proposals for the council to confirm.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]);
const money = (n: any) => Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const csvCell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export const NATURES: Array<{ code: string; label: string; side: 'revenue' | 'expense' | 'nonop_revenue' | 'nonop_expense' }> = [
  { code: 'rates', label: 'Rates', side: 'revenue' },
  { code: 'grants_operating', label: 'Grants, subsidies and contributions (operating)', side: 'revenue' },
  { code: 'fees_charges', label: 'Fees and charges', side: 'revenue' },
  { code: 'interest', label: 'Interest revenue', side: 'revenue' },
  { code: 'other_revenue', label: 'Other revenue', side: 'revenue' },
  { code: 'employee_costs', label: 'Employee costs', side: 'expense' },
  { code: 'materials_contracts', label: 'Materials and contracts', side: 'expense' },
  { code: 'utilities', label: 'Utility charges', side: 'expense' },
  { code: 'depreciation', label: 'Depreciation', side: 'expense' },
  { code: 'finance_costs', label: 'Finance costs', side: 'expense' },
  { code: 'insurance', label: 'Insurance', side: 'expense' },
  { code: 'other_expenditure', label: 'Other expenditure', side: 'expense' },
  { code: 'grants_capital', label: 'Capital grants, subsidies and contributions', side: 'nonop_revenue' },
  { code: 'profit_disposal', label: 'Profit on asset disposals', side: 'nonop_revenue' },
  { code: 'loss_disposal', label: 'Loss on asset disposals', side: 'nonop_expense' },
];
export const PROGRAMS: Array<{ code: string; label: string }> = [
  { code: 'governance', label: 'Governance' }, { code: 'general_purpose_funding', label: 'General purpose funding' },
  { code: 'law_order_public_safety', label: 'Law, order, public safety' }, { code: 'health', label: 'Health' },
  { code: 'education_welfare', label: 'Education and welfare' }, { code: 'housing', label: 'Housing' },
  { code: 'community_amenities', label: 'Community amenities' }, { code: 'recreation_culture', label: 'Recreation and culture' },
  { code: 'transport', label: 'Transport' }, { code: 'economic_services', label: 'Economic services' },
  { code: 'other_property_services', label: 'Other property and services' },
];
export const MEASURES: Record<string, { label: string; kind: 'flow' | 'balance'; accounts: string }> = {
  income_ytd: { label: 'Income this year', kind: 'flow', accounts: `a.account_type='income'` },
  expense_ytd: { label: 'Expenditure this year', kind: 'flow', accounts: `a.account_type='expense'` },
  operating_result_ytd: { label: 'Operating result this year', kind: 'flow', accounts: `a.account_type IN ('income','expense') AND COALESCE(a.wa_nature,'') NOT IN ('grants_capital','profit_disposal','loss_disposal')` },
  rates_income_ytd: { label: 'Rates income this year', kind: 'flow', accounts: `a.wa_nature='rates'` },
  employee_costs_ytd: { label: 'Employee costs this year', kind: 'flow', accounts: `a.wa_nature='employee_costs'` },
  capital_grants_ytd: { label: 'Capital grants this year', kind: 'flow', accounts: `a.wa_nature='grants_capital'` },
  interest_ytd: { label: 'Interest received this year', kind: 'flow', accounts: `a.is_interest_income` },
  cash_at_bank: { label: 'Cash at bank', kind: 'balance', accounts: `a.code IN ('1100','1110','1120')` },
  rates_debtors: { label: 'Rates owing', kind: 'balance', accounts: `a.code='1200'` },
  creditors: { label: 'Creditors owing', kind: 'balance', accounts: `a.code='2100'` },
};

@Injectable()
export class StatutoryReportsService {
  constructor(private readonly tenant: TenantService) {}

  private async fy(council: string, id?: string) {
    const [f] = id ? await this.tenant.query<any>(council, `SELECT id, code, start_date::text AS start, end_date::text AS "end" FROM property.financial_year WHERE id=$1`, [id])
      : await this.tenant.query<any>(council, `SELECT id, code, start_date::text AS start, end_date::text AS "end" FROM property.financial_year WHERE is_current LIMIT 1`);
    if (!f) throw new BadRequestException('There is no such financial year.');
    return f;
  }
  private range(q: any, f?: any) {
    const from = D.test(q.from || '') ? q.from : f?.start || `${new Date().getFullYear()}-07-01`;
    const to = D.test(q.to || '') ? q.to : new Date().toISOString().slice(0, 10);
    if (from > to) throw new BadRequestException('The period starts after it ends.');
    return { from, to };
  }
  private shell(title: string, sub: string, body: string, note?: string) {
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font-family:Arial,sans-serif;margin:24px;color:#111}h1{font-size:20px;margin:0}h2{font-size:15px;margin-top:18px;color:#2A878E}.sub{color:#555;margin:4px 0 14px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:5px 6px;font-size:12px;text-align:left}.r{text-align:right}tr.t td{font-weight:bold;border-top:2px solid #333}.m{color:#b91c1c;font-weight:bold}</style></head><body><h1>${esc(title)}</h1><div class="sub">${esc(sub)}</div>${body}${note ? `<p class="sub">${esc(note)}</p>` : ''}</body></html>`;
  }

  /* ---- WP16.01, WP16.06: the list of payments (Regulation 13) -------------------------- */
  async listOfPayments(council: string, q: any) {
    const { from, to } = this.range(q);
    const ap = await this.tenant.query<any>(council,
      `SELECT p.payment_date::text AS date, p.payment_number AS reference, cr.name AS payee, p.method, p.bank_account_code AS fund, p.amount,
              COALESCE((SELECT string_agg(CASE WHEN i.supplier_ref IS NOT NULL AND i.supplier_ref <> '' THEN i.supplier_ref || COALESCE(' (' || i.bill_number || ')', '') ELSE COALESCE(i.bill_number, '') END, ', ') FROM property.ap_allocation al JOIN property.ap_invoice i ON i.id=al.invoice_id WHERE al.payment_id=p.id), '') AS invoices,
              COALESCE((SELECT string_agg(DISTINCT COALESCE(i.description, ''), '; ') FROM property.ap_allocation al JOIN property.ap_invoice i ON i.id=al.invoice_id WHERE al.payment_id=p.id), '') AS description
         FROM property.ap_payment p JOIN property.ap_creditor cr ON cr.id=p.creditor_id
        WHERE p.payment_date BETWEEN $1 AND $2 AND COALESCE(p.status,'paid')='paid' ORDER BY p.payment_date, p.payment_number`, [from, to]).catch(() => [] as any[]);
    const cards = await this.tenant.query<any>(council,
      `SELECT t.txn_date::text AS date, t.bank_ref AS reference, t.supplier AS payee, c.holder_name AS cardholder, c.card_last4 AS last4, COALESCE(t.business_purpose, t.description, '') AS description, t.amount
         FROM property.pcard_txn t JOIN property.pcard_card c ON c.id=t.card_id WHERE t.txn_date BETWEEN $1 AND $2 AND t.status='posted' ORDER BY t.txn_date, t.bank_ref`, [from, to]).catch(() => [] as any[]);
    const payroll = await this.tenant.query<any>(council,
      `SELECT COALESCE(r.payment_date, r.period_end)::text AS date, r.reference, 'Payroll: net pay for ' || r.period_start::text || ' to ' || r.period_end::text AS description, COALESCE(sum(s.net),0) AS amount
         FROM property.pay_run r JOIN property.payslip s ON s.pay_run_id=r.id WHERE r.status='paid' AND COALESCE(r.payment_date, r.period_end) BETWEEN $1 AND $2 GROUP BY r.id ORDER BY 1`, [from, to]).catch(() => [] as any[]);
    const loans = await this.tenant.query<any>(council,
      `SELECT rp.paid_date::text AS date, b.reference, b.lender AS payee, 'Loan repayment ' || rp.seq AS description, rp.total AS amount
         FROM property.borrowing_repayment rp JOIN property.borrowing b ON b.id=rp.borrowing_id WHERE rp.is_paid AND rp.paid_date BETWEEN $1 AND $2 ORDER BY rp.paid_date`, [from, to]).catch(() => [] as any[]);
    const fix = (rows: any[]) => rows.map((r) => ({ ...r, amount: r2(r.amount) }));
    const sections = [
      { key: 'creditors', title: 'Payments to suppliers (EFT and cheque)', rows: fix(ap) },
      { key: 'cards', title: 'Purchasing card transactions', rows: fix(cards) },
      { key: 'payroll', title: 'Payroll', rows: fix(payroll) },
      { key: 'loans', title: 'Loan repayments', rows: fix(loans) },
    ].map((s) => ({ ...s, total: r2(s.rows.reduce((t, r) => t + r.amount, 0)) }));
    return { from, to, sections, total: r2(sections.reduce((t, s) => t + s.total, 0)) };
  }
  async listOfPaymentsHtml(council: string, q: any) {
    const l = await this.listOfPayments(council, q);
    const [s] = await this.tenant.query<any>(council, `SELECT list_of_payments_note FROM property.reporting_settings WHERE id=1`).catch(() => [] as any[]);
    const body = l.sections.map((sec) => `<h2>${esc(sec.title)}</h2><table><tr><th>Date</th><th>Reference</th><th>Payee</th><th>Description</th><th class="r">Amount</th></tr>${sec.rows.map((r: any) => `<tr><td>${esc(r.date)}</td><td>${esc(r.reference)}</td><td>${esc(r.payee || (r.cardholder ? `${r.cardholder} (card ending ${r.last4})` : ''))}</td><td>${esc([r.description, r.invoices ? `Invoices ${r.invoices}` : '', r.cardholder && r.payee ? `Cardholder ${r.cardholder}` : ''].filter(Boolean).join('. '))}</td><td class="r">${money(r.amount)}</td></tr>`).join('')}<tr class="t"><td colspan="4">Total</td><td class="r">${money(sec.total)}</td></tr></table>`).join('');
    return this.shell('List of payments', `Payments made from ${l.from} to ${l.to}, for presentation to Council (Local Government (Financial Management) Regulations 1996, r. 13)`, `${body}<table><tr class="t"><td>Total of all payments</td><td class="r">${money(l.total)}</td></tr></table>`, s?.list_of_payments_note || undefined);
  }
  async listOfPaymentsCsv(council: string, q: any) {
    const l = await this.listOfPayments(council, q);
    const out = [['Section', 'Date', 'Reference', 'Payee', 'Description', 'Amount']];
    for (const sec of l.sections) for (const r of sec.rows) out.push([sec.title, r.date, r.reference, r.payee || r.cardholder || '', [r.description, r.invoices].filter(Boolean).join(' '), r.amount.toFixed(2)]);
    return out.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  /* ---- WP16.03: creditors payment listing ---------------------------------------------- */
  async creditorPayments(council: string, q: any) {
    const { from, to } = this.range(q);
    const rows = await this.tenant.query<any>(council,
      `SELECT cr.id, cr.creditor_number AS "creditorNumber", cr.name, count(p.*)::int AS payments, COALESCE(sum(p.amount),0) AS total,
              json_agg(json_build_object('date', p.payment_date, 'reference', p.payment_number, 'method', p.method, 'amount', p.amount) ORDER BY p.payment_date) AS detail
         FROM property.ap_payment p JOIN property.ap_creditor cr ON cr.id=p.creditor_id
        WHERE p.payment_date BETWEEN $1 AND $2 AND COALESCE(p.status,'paid')='paid' ${q.creditorId ? 'AND cr.id=$3' : ''} GROUP BY cr.id ORDER BY cr.name`, q.creditorId ? [from, to, q.creditorId] : [from, to]);
    const out = rows.map((r) => ({ ...r, total: r2(r.total) }));
    return { from, to, rows: out, total: r2(out.reduce((t, r) => t + r.total, 0)), payments: out.reduce((t, r) => t + r.payments, 0) };
  }

  /* ---- WP16.04: income and expenditure for a program or cost centre -------------------- */
  async programReport(council: string, q: any) {
    const f = await this.fy(council, q.financialYearId);
    const { from, to } = this.range(q, f);
    if (!q.costCentreId && !q.waProgram) throw new BadRequestException('Choose a cost centre (with those under it) or a WA program.');
    const ccs = q.costCentreId
      ? (await this.tenant.query<any>(council, `WITH RECURSIVE t AS (SELECT id FROM property.gl_cost_centre WHERE id=$1 UNION SELECT c.id FROM property.gl_cost_centre c JOIN t ON c.parent_id=t.id) SELECT id FROM t`, [q.costCentreId])).map((r) => r.id)
      : (await this.tenant.query<any>(council, `SELECT id FROM property.gl_cost_centre WHERE wa_program=$1`, [q.waProgram])).map((r) => r.id);
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id AS "accountId", a.code, a.name, a.account_type AS type,
              COALESCE(sum(CASE WHEN a.normal_side='credit' THEN e.credit-e.debit ELSE e.debit-e.credit END),0) AS actual
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE e.cost_centre_id = ANY($1::uuid[]) AND j.status<>'draft' AND j.journal_date BETWEEN $2 AND $3 AND a.account_type IN ('income','expense')
        GROUP BY a.id ORDER BY a.account_type DESC, a.code`, [ccs, from, to]);
    const months = Math.max(1, Math.round((new Date(to).getTime() - new Date(from).getTime()) / (30.44 * 86400000)));
    const bud = await this.tenant.query<any>(council,
      `SELECT l.account_id, sum(l.amount) AS amount FROM property.budget_line l JOIN property.budget_version v ON v.id=l.version_id
        WHERE v.financial_year_id=$1 AND v.round='budget' AND l.cost_centre_id = ANY($2::uuid[])
          AND v.id = (SELECT id FROM property.budget_version WHERE financial_year_id=$1 AND round='budget' ORDER BY pushed_at DESC NULLS LAST, created_at DESC LIMIT 1)
        GROUP BY l.account_id`, [f.id, ccs]).catch(() => [] as any[]);
    const bmap = new Map(bud.map((b) => [b.account_id, Number(b.amount)]));
    const out = rows.map((r) => { const annual = r2(bmap.get(r.accountId) || 0); return { ...r, actual: r2(r.actual), budgetAnnual: annual, budgetPeriod: r2(annual * Math.min(12, months) / 12) }; });
    const inc = r2(out.filter((r) => r.type === 'income').reduce((t, r) => t + r.actual, 0)), exp = r2(out.filter((r) => r.type === 'expense').reduce((t, r) => t + r.actual, 0));
    return { from, to, costCentres: ccs.length, rows: out, income: inc, expenditure: exp, net: r2(inc - exp) };
  }

  /* ---- WP16.05: interest received by account ------------------------------------------ */
  async interestByAccount(council: string, q: any) {
    const { from, to } = this.range(q);
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id AS "accountId", a.code, a.name, COALESCE(sum(e.credit-e.debit),0) AS amount,
              json_agg(json_build_object('date', j.journal_date, 'journal', j.journal_number, 'narration', COALESCE(e.narration, j.narration), 'amount', e.credit-e.debit) ORDER BY j.journal_date) AS detail
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE a.is_interest_income AND j.status<>'draft' AND j.journal_date BETWEEN $1 AND $2 GROUP BY a.id ORDER BY a.code`, [from, to]);
    const out = rows.map((r) => ({ ...r, amount: r2(r.amount) }));
    return { from, to, rows: out, total: r2(out.reduce((t, r) => t + r.amount, 0)) };
  }

  /* ---- Ledger sums by nature ----------------------------------------------------------- */
  private async byNature(council: string, from: string, to: string, extra = '', params: any[] = []) {
    const rows = await this.tenant.query<any>(council,
      `SELECT a.wa_nature AS nature, COALESCE(sum(CASE WHEN a.normal_side='credit' THEN e.credit-e.debit ELSE e.debit-e.credit END),0) AS amount, array_agg(DISTINCT a.id) AS accounts
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE a.wa_nature IS NOT NULL AND j.status<>'draft' AND j.source<>'close' AND j.journal_date BETWEEN $1 AND $2 ${extra} GROUP BY a.wa_nature`, [from, to, ...params]);
    return new Map(rows.map((r) => [r.nature, { amount: r2(r.amount), accounts: r.accounts }]));
  }
  /** The prior-year ledger brought across from the old system (migration 0401)
   *  sits beside the live ledger, before go-live, so it never overlaps it: a
   *  prior-year comparative is the live figure plus the history for the range. */
  private async historyByNature(council: string, from: string, to: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT a.wa_nature AS nature, COALESCE(sum(CASE WHEN a.normal_side='credit' THEN h.credit-h.debit ELSE h.debit-h.credit END),0) AS amount
         FROM property.gl_history_line h JOIN property.gl_account a ON a.id=h.account_id
        WHERE a.wa_nature IS NOT NULL AND h.txn_date BETWEEN $1 AND $2 GROUP BY a.wa_nature`, [from, to]);
    return new Map(rows.map((r) => [r.nature, r2(r.amount)]));
  }
  private async budgetByNature(council: string, fyId: string, toPeriod: number | null) {
    const rows = await this.tenant.query<any>(council,
      `SELECT a.wa_nature AS nature,
              COALESCE(sum(b.amount) FILTER (WHERE b.period_no IS NULL),0) AS annual,
              COALESCE(sum(b.amount) FILTER (WHERE b.period_no IS NOT NULL AND ($2::int IS NULL OR b.period_no <= $2)),0) AS ytd,
              count(*) FILTER (WHERE b.period_no IS NOT NULL) AS phased
         FROM property.gl_budget b JOIN property.gl_account a ON a.id=b.account_id WHERE b.financial_year_id=$1 AND a.wa_nature IS NOT NULL GROUP BY a.wa_nature`, [fyId, toPeriod]);
    return new Map(rows.map((r) => [r.nature, { annual: r2(r.annual), ytd: Number(r.phased) > 0 ? r2(r.ytd) : r2(Number(r.annual) * (toPeriod || 12) / 12) }]));
  }

  /* ---- WP16.07, WP16.10: the monthly Statement of Financial Activity ------------------ */
  async sfa(council: string, q: any) {
    const f = await this.fy(council, q.financialYearId);
    const period = Math.min(12, Math.max(1, Number(q.period) || this.periodOf(f.start, new Date().toISOString().slice(0, 10))));
    const to = this.periodEnd(f.start, period);
    const [set] = await this.tenant.query<any>(council, `SELECT material_variance_percent AS pct, material_variance_amount AS amt FROM property.reporting_settings WHERE id=1`);
    const act = await this.byNature(council, f.start, to);
    const bud = await this.budgetByNature(council, f.id, period);
    const line = (code: string, label: string, sign = 1) => {
      const a = (act.get(code)?.amount || 0) * sign, b = bud.get(code) || { annual: 0, ytd: 0 };
      const variance = r2(a - b.ytd * sign);
      const pct = b.ytd ? r2((variance / Math.abs(b.ytd)) * 100) : null;
      const material = Math.abs(variance) >= Number(set?.amt ?? 10000) && (pct == null || Math.abs(pct) >= Number(set?.pct ?? 10));
      return { code, label, annualBudget: r2(b.annual * sign), ytdBudget: r2(b.ytd * sign), ytdActual: r2(a), variance, variancePct: pct, material, accounts: act.get(code)?.accounts || [] };
    };
    const rev = NATURES.filter((n) => n.side === 'revenue').map((n) => line(n.code, n.label));
    const expn = NATURES.filter((n) => n.side === 'expense').map((n) => line(n.code, n.label, -1));
    const sum = (rows: any[], k: string) => r2(rows.reduce((t, r) => t + r[k], 0));
    const nonCash = [line('depreciation', 'Add back depreciation'), { ...line('profit_disposal', 'Less profit on asset disposals', -1) }, line('loss_disposal', 'Add back loss on asset disposals')];
    const opTotal = (k: string) => r2(sum(rev, k) + sum(expn, k) + sum(nonCash, k));
    const capex = await this.tenant.query<any>(council, `SELECT COALESCE(sum(t.amount),0) AS a FROM property.asset_transaction t WHERE t.txn_type IN ('acquisition','addition','capitalisation') AND t.txn_date BETWEEN $1 AND $2`, [f.start, to]).catch(() => [{ a: 0 }]);
    const proceeds = await this.tenant.query<any>(council, `SELECT COALESCE(sum(disposal_proceeds),0) AS a FROM property.asset WHERE disposed_date BETWEEN $1 AND $2`, [f.start, to]).catch(() => [{ a: 0 }]);
    const res = await this.tenant.query<any>(council, `SELECT COALESCE(sum(amount) FILTER (WHERE movement_type='transfer_to'),0) AS "to", COALESCE(sum(amount) FILTER (WHERE movement_type='transfer_from'),0) AS "from" FROM property.reserve_movement WHERE movement_date BETWEEN $1 AND $2`, [f.start, to]).catch(() => [{ to: 0, from: 0 }]);
    const loans = await this.tenant.query<any>(council, `SELECT COALESCE(sum(principal) FILTER (WHERE drawdown_date BETWEEN $1 AND $2),0) AS drawn FROM property.borrowing`, [f.start, to]).catch(() => [{ drawn: 0 }]);
    const repaid = await this.tenant.query<any>(council, `SELECT COALESCE(sum(principal),0) AS p FROM property.borrowing_repayment WHERE is_paid AND paid_date BETWEEN $1 AND $2`, [f.start, to]).catch(() => [{ p: 0 }]);
    const investing = { capitalGrants: line('grants_capital', 'Capital grants, subsidies and contributions'), proceedsFromDisposal: r2(proceeds[0].a), capitalExpenditure: r2(-Number(capex[0].a)) };
    const financing = { newBorrowings: r2(loans[0].drawn), repaymentOfBorrowings: r2(-Number(repaid[0].p)), transfersToReserves: r2(-Number(res[0].to)), transfersFromReserves: r2(Number(res[0].from)) };
    const opening = r2(Number(q.openingSurplus || 0));
    const netInvesting = r2(investing.capitalGrants.ytdActual + investing.proceedsFromDisposal + investing.capitalExpenditure);
    const netFinancing = r2(Object.values(financing).reduce((t: number, v: any) => t + v, 0));
    return { financialYear: f.code, period, from: f.start, to, materialThreshold: { percent: Number(set?.pct ?? 10), amount: Number(set?.amt ?? 10000) },
      operating: { revenue: rev, expenditure: expn, nonCash, totals: { annualBudget: opTotal('annualBudget'), ytdBudget: opTotal('ytdBudget'), ytdActual: opTotal('ytdActual') } },
      investing: { ...investing, net: netInvesting }, financing: { ...financing, net: netFinancing },
      openingSurplus: opening, closingSurplus: r2(opening + opTotal('ytdActual') + netInvesting + netFinancing),
      materialVariances: [...rev, ...expn].filter((l) => l.material).map((l) => ({ label: l.label, variance: l.variance, variancePct: l.variancePct })) };
  }
  private periodOf(fyStart: string, d: string) { const a = new Date(fyStart + 'T00:00:00Z'), b = new Date(d + 'T00:00:00Z'); return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth() + 1; }
  private periodEnd(fyStart: string, p: number) { const a = new Date(fyStart + 'T00:00:00Z'); return new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + p, 0)).toISOString().slice(0, 10); }
  async sfaHtml(council: string, q: any) {
    const s = await this.sfa(council, q);
    const row = (l: any) => `<tr><td>${esc(l.label)}</td><td class="r">${money(l.annualBudget)}</td><td class="r">${money(l.ytdBudget)}</td><td class="r">${money(l.ytdActual)}</td><td class="r">${money(l.variance)}</td><td class="r">${l.variancePct == null ? '' : l.variancePct + '%'}</td><td class="m">${l.material ? 'Material' : ''}</td></tr>`;
    const head = `<tr><th></th><th class="r">Adopted annual budget</th><th class="r">YTD budget</th><th class="r">YTD actual</th><th class="r">Variance</th><th class="r">%</th><th></th></tr>`;
    return this.shell('Statement of Financial Activity', `${s.financialYear}, to the end of month ${s.period} (${s.to}). By nature or type. Material variances are those over ${s.materialThreshold.percent}% and $${money(s.materialThreshold.amount)}.`,
      `<h2>Operating activities</h2><table>${head}<tr><td colspan="7"><b>Revenue</b></td></tr>${s.operating.revenue.map(row).join('')}<tr><td colspan="7"><b>Expenditure</b></td></tr>${s.operating.expenditure.map(row).join('')}<tr><td colspan="7"><b>Non-cash amounts excluded</b></td></tr>${s.operating.nonCash.map(row).join('')}
<tr class="t"><td>Amount attributable to operating activities</td><td class="r">${money(s.operating.totals.annualBudget)}</td><td class="r">${money(s.operating.totals.ytdBudget)}</td><td class="r">${money(s.operating.totals.ytdActual)}</td><td colspan="3"></td></tr></table>
<h2>Investing activities</h2><table><tr><td>${esc(s.investing.capitalGrants.label)}</td><td class="r">${money(s.investing.capitalGrants.ytdActual)}</td></tr><tr><td>Proceeds from disposal of assets</td><td class="r">${money(s.investing.proceedsFromDisposal)}</td></tr><tr><td>Payments for property, plant, equipment and infrastructure</td><td class="r">${money(s.investing.capitalExpenditure)}</td></tr><tr class="t"><td>Amount attributable to investing activities</td><td class="r">${money(s.investing.net)}</td></tr></table>
<h2>Financing activities</h2><table><tr><td>New borrowings</td><td class="r">${money(s.financing.newBorrowings)}</td></tr><tr><td>Repayment of borrowings</td><td class="r">${money(s.financing.repaymentOfBorrowings)}</td></tr><tr><td>Transfers to reserves</td><td class="r">${money(s.financing.transfersToReserves)}</td></tr><tr><td>Transfers from reserves</td><td class="r">${money(s.financing.transfersFromReserves)}</td></tr><tr class="t"><td>Amount attributable to financing activities</td><td class="r">${money(s.financing.net)}</td></tr></table>
<table><tr><td>Surplus or deficit at the start of the year</td><td class="r">${money(s.openingSurplus)}</td></tr><tr class="t"><td>Surplus or deficit to date</td><td class="r">${money(s.closingSurplus)}</td></tr></table>`,
      'Layout follows Regulation 34 of the Local Government (Financial Management) Regulations 1996; a proposal for the council to confirm against its annual budget presentation.');
  }

  /* ---- WP16.11: statement of comprehensive income by nature or type ------------------- */
  async natureType(council: string, q: any) {
    const f = await this.fy(council, q.financialYearId);
    const { from, to } = this.range(q, f);
    const shift = (d: string) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCFullYear(x.getUTCFullYear() - 1); return x.toISOString().slice(0, 10); };
    const cur = await this.byNature(council, from, to), prior = await this.byNature(council, shift(from), shift(to));
    const hist = await this.historyByNature(council, shift(from), shift(to));
    const bud = await this.budgetByNature(council, f.id, this.periodOf(f.start, to));
    const rows = NATURES.map((n) => ({ code: n.code, label: n.label, side: n.side, actual: cur.get(n.code)?.amount || 0, budget: (bud.get(n.code)?.ytd) || 0, priorYear: r2((prior.get(n.code)?.amount || 0) + (hist.get(n.code) || 0)), accounts: cur.get(n.code)?.accounts || [] }));
    const tot = (side: string, k: 'actual' | 'budget' | 'priorYear') => r2(rows.filter((r) => r.side === side).reduce((t, r) => t + r[k], 0));
    const res = (k: 'actual' | 'budget' | 'priorYear') => ({ revenue: tot('revenue', k), expenses: tot('expense', k), operating: r2(tot('revenue', k) - tot('expense', k)), net: r2(tot('revenue', k) - tot('expense', k) + tot('nonop_revenue', k) - tot('nonop_expense', k)) });
    return { from, to, rows, totals: { actual: res('actual'), budget: res('budget'), priorYear: res('priorYear') } };
  }

  /* ---- WP16.12, WP16.13: by function and activity, and assets by function ----------- */
  async functionActivity(council: string, q: any) {
    const f = await this.fy(council, q.financialYearId);
    const { from, to } = this.range(q, f);
    const flows = await this.tenant.query<any>(council,
      `SELECT COALESCE(cc.wa_program, 'unassigned') AS program,
              COALESCE(sum(e.credit-e.debit) FILTER (WHERE a.account_type='income' AND COALESCE(a.wa_nature,'') NOT IN ('grants_capital','profit_disposal')),0) AS "operatingIncome",
              COALESCE(sum(e.debit-e.credit) FILTER (WHERE a.account_type='expense' AND COALESCE(a.wa_nature,'') <> 'loss_disposal'),0) AS "operatingExpenditure",
              COALESCE(sum(e.credit-e.debit) FILTER (WHERE a.wa_nature='grants_capital'),0) AS "capitalIncome"
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id LEFT JOIN property.gl_cost_centre cc ON cc.id=e.cost_centre_id
        WHERE j.status<>'draft' AND j.source<>'close' AND j.journal_date BETWEEN $1 AND $2 GROUP BY 1`, [from, to]);
    const assets = await this.assetsByFunction(council, { ...q, from, to, financialYearId: f.id });
    const rows = [...PROGRAMS, { code: 'unassigned', label: 'Not assigned to a program' }].map((p) => {
      const fl: any = flows.find((x) => x.program === p.code) || {};
      const as: any = assets.byProgram.find((x: any) => x.program === p.code) || {};
      return { program: p.code, label: p.label, operatingIncome: r2(fl.operatingIncome), operatingExpenditure: r2(fl.operatingExpenditure), capitalIncome: r2(fl.capitalIncome), capitalExpenditure: r2(as.capitalExpenditure), assets: r2(as.carryingAmount) };
    }).filter((r) => r.program !== 'unassigned' || r.operatingIncome || r.operatingExpenditure || r.capitalIncome || r.capitalExpenditure || r.assets);
    const t = (k: string) => r2(rows.reduce((s, r: any) => s + r[k], 0));
    return { from, to, rows, totals: { operatingIncome: t('operatingIncome'), operatingExpenditure: t('operatingExpenditure'), capitalIncome: t('capitalIncome'), capitalExpenditure: t('capitalExpenditure'), assets: t('assets') } };
  }
  async assetsByFunction(council: string, q: any) {
    const f = await this.fy(council, q.financialYearId);
    const { from, to } = this.range(q, f);
    const rows = await this.tenant.query<any>(council,
      `SELECT COALESCE(cc.wa_program, 'unassigned') AS program, ac.name AS class,
              COALESCE(sum(t.carrying_change) FILTER (WHERE t.txn_date <= $2),0) AS "carryingAmount",
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_type='depreciation' AND t.txn_date BETWEEN $1 AND $2),0) AS depreciation,
              COALESCE(sum(t.amount) FILTER (WHERE t.txn_type IN ('acquisition','addition','capitalisation') AND t.txn_date BETWEEN $1 AND $2),0) AS "capitalExpenditure"
         FROM property.asset a JOIN property.asset_class ac ON ac.id=a.class_id LEFT JOIN property.asset_transaction t ON t.asset_id=a.id
         LEFT JOIN property.gl_cost_centre cc ON cc.id=COALESCE(a.cost_centre_id, ac.cost_centre_id)
        GROUP BY 1, 2 ORDER BY 1, 2`, [from, to]).catch(() => [] as any[]);
    const out = rows.map((r) => ({ ...r, carryingAmount: r2(r.carryingAmount), depreciation: r2(r.depreciation), capitalExpenditure: r2(r.capitalExpenditure) }));
    const byProgram = [...PROGRAMS, { code: 'unassigned', label: 'Not assigned to a program' }].map((p) => {
      const x = out.filter((r) => r.program === p.code);
      return { program: p.code, label: p.label, carryingAmount: r2(x.reduce((t, r) => t + r.carryingAmount, 0)), depreciation: r2(x.reduce((t, r) => t + r.depreciation, 0)), capitalExpenditure: r2(x.reduce((t, r) => t + r.capitalExpenditure, 0)), classes: x };
    }).filter((p) => p.classes.length);
    return { from, to, byProgram, totals: { carryingAmount: r2(out.reduce((t, r) => t + r.carryingAmount, 0)), depreciation: r2(out.reduce((t, r) => t + r.depreciation, 0)) } };
  }

  /* ---- WP16.14: reserves with budget and prior year ----------------------------------- */
  async reserves(council: string, q: any) {
    const f = await this.fy(council, q.financialYearId);
    const [pf] = await this.tenant.query<any>(council, `SELECT id, start_date::text AS start, end_date::text AS "end" FROM property.financial_year WHERE end_date < $1::date ORDER BY end_date DESC LIMIT 1`, [f.start]);
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.code, r.name, r.reserve_type AS type, r.opening_balance AS "openingBase",
              COALESCE((SELECT sum(CASE WHEN m.movement_type='transfer_to' THEN m.amount ELSE -m.amount END) FROM property.reserve_movement m WHERE m.reserve_id=r.id AND m.movement_date < $1),0) AS before,
              COALESCE((SELECT sum(m.amount) FROM property.reserve_movement m WHERE m.reserve_id=r.id AND m.movement_type='transfer_to' AND m.movement_date BETWEEN $1 AND $2),0) AS "transfersTo",
              COALESCE((SELECT sum(m.amount) FROM property.reserve_movement m WHERE m.reserve_id=r.id AND m.movement_type='transfer_from' AND m.movement_date BETWEEN $1 AND $2),0) AS "transfersFrom",
              COALESCE((SELECT sum(m.amount) FROM property.reserve_movement m WHERE m.reserve_id=r.id AND m.movement_type='transfer_to' AND m.movement_date BETWEEN $3 AND $4),0) AS "priorTo",
              COALESCE((SELECT sum(m.amount) FROM property.reserve_movement m WHERE m.reserve_id=r.id AND m.movement_type='transfer_from' AND m.movement_date BETWEEN $3 AND $4),0) AS "priorFrom",
              rb.transfers_to AS "budgetTo", rb.transfers_from AS "budgetFrom", rb.interest AS "budgetInterest"
         FROM property.reserve r LEFT JOIN property.reserve_budget rb ON rb.reserve_id=r.id AND rb.financial_year_id=$5
        WHERE r.status <> 'closed' ORDER BY r.reserve_type, r.code`, [f.start, f.end, pf?.start || '1900-01-01', pf?.end || '1900-01-01', f.id]);
    const out = rows.map((r) => {
      const opening = r2(Number(r.openingBase) + Number(r.before));
      const actual = { opening, transfersTo: r2(r.transfersTo), transfersFrom: r2(r.transfersFrom), closing: r2(opening + Number(r.transfersTo) - Number(r.transfersFrom)) };
      const budget = { opening, transfersTo: r2(Number(r.budgetTo || 0) + Number(r.budgetInterest || 0)), transfersFrom: r2(r.budgetFrom || 0), closing: r2(opening + Number(r.budgetTo || 0) + Number(r.budgetInterest || 0) - Number(r.budgetFrom || 0)) };
      const priorOpening = r2(opening - Number(r.priorTo) + Number(r.priorFrom));
      const priorYear = { opening: priorOpening, transfersTo: r2(r.priorTo), transfersFrom: r2(r.priorFrom), closing: opening };
      return { id: r.id, code: r.code, name: r.name, type: r.type, actual, budget, priorYear };
    });
    const sum = (k: 'actual' | 'budget' | 'priorYear', f2: string) => r2(out.reduce((t, r: any) => t + r[k][f2], 0));
    return { financialYear: f.code, rows: out, totals: Object.fromEntries((['actual', 'budget', 'priorYear'] as const).map((k) => [k, { opening: sum(k, 'opening'), transfersTo: sum(k, 'transfersTo'), transfersFrom: sum(k, 'transfersFrom'), closing: sum(k, 'closing') }])) };
  }

  /* ---- WP16.15: the transactions behind any figure ---------------------------------- */
  async drill(council: string, q: any) {
    const { from, to } = this.range(q);
    const where: string[] = [`j.status<>'draft'`, `j.journal_date BETWEEN $1 AND $2`];
    const params: any[] = [from, to];
    if (q.accountIds) { params.push(String(q.accountIds).split(',').filter(Boolean)); where.push(`e.account_id = ANY($${params.length}::uuid[])`); }
    if (q.nature) { params.push(q.nature); where.push(`a.wa_nature=$${params.length}`); }
    if (q.program) { params.push(q.program); where.push(`cc.wa_program=$${params.length}`); }
    if (q.costCentreId) { params.push(q.costCentreId); where.push(`e.cost_centre_id=$${params.length}`); }
    if (q.measure) { const m = MEASURES[q.measure]; if (!m) throw new BadRequestException('There is no such measure.'); where.push(m.accounts); }
    if (params.length === 2 && !q.measure) throw new BadRequestException('Say what to drill into: accounts, a nature, a program, a cost centre or a measure.');
    const rows = await this.tenant.query<any>(council,
      `SELECT j.journal_date::text AS date, j.journal_number AS journal, j.source, COALESCE(e.narration, j.narration) AS narration, a.code AS account, a.name AS "accountName", cc.code AS "costCentre", e.debit, e.credit
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id LEFT JOIN property.gl_cost_centre cc ON cc.id=e.cost_centre_id
        WHERE ${where.join(' AND ')} ORDER BY j.journal_date, j.journal_number LIMIT 5000`, params);
    return { from, to, rows: rows.map((r) => ({ ...r, debit: r2(r.debit), credit: r2(r.credit) })), count: rows.length };
  }

  /* ---- WP16.16, WP16.17: finance dashboards an officer builds ------------------------ */
  measures() { return Object.entries(MEASURES).map(([code, m]) => ({ code, label: m.label, kind: m.kind })); }
  async measureValue(council: string, code: string, fy: any) {
    const m = MEASURES[code]; if (!m) throw new BadRequestException(`There is no measure ${code}.`);
    const sign = `CASE WHEN a.account_type IN ('income','liability','equity') THEN e.credit-e.debit ELSE e.debit-e.credit END`;
    const val = code === 'operating_result_ytd' ? `CASE WHEN a.account_type='income' THEN e.credit-e.debit ELSE -(e.debit-e.credit) END` : sign;
    const range = m.kind === 'flow' ? `AND j.journal_date BETWEEN $1 AND $2` : `AND j.journal_date <= $2::date AND $1::date IS NOT NULL`;
    const [t] = await this.tenant.query<any>(council, `SELECT COALESCE(sum(${val}),0) AS v FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id WHERE j.status<>'draft' AND j.source<>'close' AND ${m.accounts} ${range}`, [fy.start, new Date().toISOString().slice(0, 10)]);
    const monthly = m.kind === 'flow' ? await this.tenant.query<any>(council,
      `SELECT to_char(date_trunc('month', j.journal_date), 'YYYY-MM') AS month, COALESCE(sum(${val}),0) AS v FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE j.status<>'draft' AND j.source<>'close' AND ${m.accounts} AND j.journal_date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1`, [fy.start, new Date().toISOString().slice(0, 10)]) : [];
    return { code, label: m.label, value: r2(t.v), monthly: monthly.map((x: any) => ({ month: x.month, value: r2(x.v) })), drill: { measure: code, from: m.kind === 'flow' ? fy.start : '1900-01-01', to: new Date().toISOString().slice(0, 10) } };
  }
  dashboards(council: string, user: string | null) {
    return this.tenant.query(council, `SELECT d.id, d.name, d.tiles, d.is_shared AS "isShared", d.owner_id = $1 AS mine, u.display_name AS owner FROM property.finance_dashboard d LEFT JOIN platform.app_user u ON u.id=d.owner_id WHERE d.owner_id=$1 OR d.is_shared ORDER BY d.name`, [user]);
  }
  async saveDashboard(council: string, user: string | null, dto: any) {
    if (!String(dto.name || '').trim()) throw new BadRequestException('Name the dashboard.');
    const tiles = (Array.isArray(dto.tiles) ? dto.tiles : []).map((t: any) => ({ measure: String(t.measure || ''), label: t.label ? String(t.label).slice(0, 80) : null, chart: t.chart === 'monthly' ? 'monthly' : 'number' }));
    if (!tiles.length) throw new BadRequestException('Add at least one tile.');
    const bad = tiles.find((t: any) => !MEASURES[t.measure]); if (bad) throw new BadRequestException(`There is no measure ${bad.measure}.`);
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(`UPDATE property.finance_dashboard SET name=$3, tiles=$4, is_shared=$5, updated_at=now() WHERE id=$1 AND owner_id=$2`, [dto.id, user, String(dto.name).trim(), JSON.stringify(tiles), !!dto.isShared]);
        if (!r.rowCount) throw new NotFoundException('That dashboard is not yours to change.');
        return { id: dto.id };
      }
      return { id: (await c.query(`INSERT INTO property.finance_dashboard (owner_id, name, tiles, is_shared) VALUES ($1,$2,$3,$4) RETURNING id`, [user, String(dto.name).trim(), JSON.stringify(tiles), !!dto.isShared])).rows[0].id };
    });
  }
  async renderDashboard(council: string, user: string | null, id: string) {
    const [d] = await this.tenant.query<any>(council, `SELECT * FROM property.finance_dashboard WHERE id=$1 AND (owner_id=$2 OR is_shared)`, [id, user]);
    if (!d) throw new NotFoundException('There is no such dashboard.');
    const fy = await this.fy(council);
    const tiles: any[] = [];
    for (const t of d.tiles || []) { const v = await this.measureValue(council, t.measure, fy); tiles.push({ ...v, label: t.label || v.label, chart: t.chart }); }
    return { id: d.id, name: d.name, financialYear: fy.code, tiles };
  }

  /* ---- Settings and classifications ------------------------------------------------- */
  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT material_variance_percent AS "materialVariancePercent", material_variance_amount AS "materialVarianceAmount", list_of_payments_note AS "listOfPaymentsNote" FROM property.reporting_settings WHERE id=1`);
    const accounts = await this.tenant.query(council, `SELECT id, code, name, account_type AS type, wa_nature AS "waNature", is_interest_income AS "isInterestIncome" FROM property.gl_account WHERE account_type IN ('income','expense') AND parent_code IS NOT NULL ORDER BY code`);
    const costCentres = await this.tenant.query(council, `SELECT id, code, name, wa_program AS "waProgram" FROM property.gl_cost_centre ORDER BY sort_order, code`);
    return { ...s, natures: NATURES, programs: PROGRAMS, accounts, costCentres, unclassifiedAccounts: (accounts as any[]).filter((a) => !a.waNature).length };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    await this.tenant.withUser(council, user, async (c) => {
      if (dto.materialVariancePercent != null || dto.materialVarianceAmount != null || dto.listOfPaymentsNote !== undefined) {
        const p = dto.materialVariancePercent == null ? null : Number(dto.materialVariancePercent), a = dto.materialVarianceAmount == null ? null : Number(dto.materialVarianceAmount);
        if ((p != null && !(p >= 0 && p <= 100)) || (a != null && !(a >= 0))) throw new BadRequestException('The material variance is a percentage and an amount.');
        await c.query(`UPDATE property.reporting_settings SET material_variance_percent=COALESCE($1, material_variance_percent), material_variance_amount=COALESCE($2, material_variance_amount), list_of_payments_note=CASE WHEN $3::boolean THEN $4 ELSE list_of_payments_note END, updated_at=now() WHERE id=1`,
          [p, a, dto.listOfPaymentsNote !== undefined, dto.listOfPaymentsNote || null]);
      }
      for (const x of Array.isArray(dto.accounts) ? dto.accounts : []) {
        if (x.waNature && !NATURES.some((n) => n.code === x.waNature)) throw new BadRequestException(`"${x.waNature}" is not a nature or type.`);
        await c.query(`UPDATE property.gl_account SET wa_nature=$2, is_interest_income=COALESCE($3, is_interest_income) WHERE id=$1`, [x.id, x.waNature || null, x.isInterestIncome == null ? null : !!x.isInterestIncome]);
      }
      for (const x of Array.isArray(dto.costCentres) ? dto.costCentres : []) {
        if (x.waProgram && !PROGRAMS.some((n) => n.code === x.waProgram)) throw new BadRequestException(`"${x.waProgram}" is not a WA program.`);
        await c.query(`UPDATE property.gl_cost_centre SET wa_program=$2 WHERE id=$1`, [x.id, x.waProgram || null]);
      }
    });
    /* Read back after the transaction commits: a read inside it runs on another
       connection and sees the values from before the save. */
    return this.settings(council);
  }
}

import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ModulesService } from '../config/modules.service';
import { hasPermission } from '../auth/auth.decorators';

/* =============================================================================
 * DRILL-DOWN: FROM ANY SUMMARY FIGURE TO THE TRANSACTIONS BEHIND IT
 *
 * Requirements list v0.1, M03: WP18.01 and WP18.06. A figure on a dashboard or
 * a report is only worth trusting if an officer can open it and see the rows
 * that make it up, over the date range they chose, and add them up.
 *
 * Every summary figure that drills is a MEASURE here. A measure is one FROM and
 * WHERE, one amount expression and a list of columns. The total and the rows
 * are drawn from the SAME FROM and WHERE, so the rows always add up to the
 * figure; db/drilltest.js checks that against each module's own summary.
 *
 * Permission and module switches are checked per measure, because one route
 * serves every module: an officer who cannot open Payroll cannot drill a
 * payroll figure either, and a module the council has switched off answers
 * the same refusal here as it does everywhere else.
 * ========================================================================== */

type Ctx = { from?: string; to?: string; params: Record<string, string> };
type Col = { key: string; label: string; kind?: 'money' | 'date' | 'text' | 'int' };
type Measure = {
  key: string;
  label: string;
  module: string;           // the staff module switch
  perm: string;             // permission needed to drill it
  dated: boolean;           // whether From/To apply
  kind: 'money' | 'count';
  /** Where the officer goes to work on these rows (shell nav and tab). */
  open?: { nav: string; tab?: string };
  columns: Col[];
  /** For the Reports list: fixed choices when the measure needs a parameter,
      or `[]` when it can only be reached from a screen that supplies one. */
  presets?: Array<{ label: string; params: Record<string, string> }>;
  build: (c: Ctx, p: any[]) => { from: string; where: string[]; amount: string; select: string; order: string; title?: string };
};

const PAGE = 500;
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const add = (p: any[], v: any) => { p.push(v); return `$${p.length}`; };
function range(c: Ctx, p: any[], col: string, where: string[]) {
  if (isDate(c.from)) where.push(`${col}>=${add(p, c.from)}::date`);
  if (isDate(c.to)) where.push(`${col}<=${add(p, c.to)}::date`);
}

const GL_COLS: Col[] = [
  { key: 'date', label: 'Date', kind: 'date' },
  { key: 'journal', label: 'Journal' },
  { key: 'account', label: 'Account' },
  { key: 'source', label: 'Source' },
  { key: 'narration', label: 'Narration' },
  { key: 'debit', label: 'Debit', kind: 'money' },
  { key: 'credit', label: 'Credit', kind: 'money' },
];
const GL_SELECT = `j.journal_date AS date, j.journal_number AS journal, a.code || ' ' || a.name AS account, j.source,
                   COALESCE(e.narration, j.narration) AS narration, e.debit, e.credit`;
const GL_FROM = `property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id`;

/** The year an income or expense figure is for: the one asked, or the current one. */
function yearOrRange(c: Ctx, p: any[], where: string[]) {
  if (isDate(c.from) || isDate(c.to)) { range(c, p, 'j.journal_date', where); return; }
  if (c.params.yearId) where.push(`j.financial_year_id=${add(p, c.params.yearId)}::uuid`);
  else where.push(`j.financial_year_id=(SELECT id FROM property.financial_year WHERE is_current LIMIT 1)`);
}

const MEASURES: Measure[] = [
  /* ---- Financials ------------------------------------------------------ */
  {
    key: 'gl.account', label: 'Ledger lines on an account', module: 'finance', perm: 'finance.view', dated: true, kind: 'money',
    open: { nav: 'finance', tab: 'accounts' }, columns: GL_COLS, presets: [],
    build: (c, p) => {
      const where = [`j.status<>'draft'`];
      if (c.params.account) where.push(`a.id=${add(p, c.params.account)}::uuid`);
      else if (c.params.code) where.push(`a.code=${add(p, c.params.code)}`);
      else throw new BadRequestException('Name the account to drill into.');
      range(c, p, 'j.journal_date', where);
      return { from: GL_FROM, where, amount: 'e.debit - e.credit', select: GL_SELECT, order: 'j.journal_date, j.posted_at, e.id' };
    },
  },
  {
    key: 'finance.income', label: 'Income for the year', module: 'finance', perm: 'finance.view', dated: true, kind: 'money',
    open: { nav: 'finance', tab: 'statements' }, columns: GL_COLS,
    build: (c, p) => {
      const where = [`j.status<>'draft'`, `j.source<>'close'`, `a.account_type='income'`];
      yearOrRange(c, p, where);
      return { from: GL_FROM, where, amount: 'e.credit - e.debit', select: GL_SELECT, order: 'j.journal_date, j.posted_at, e.id' };
    },
  },
  {
    key: 'finance.expenses', label: 'Expenses for the year', module: 'finance', perm: 'finance.view', dated: true, kind: 'money',
    open: { nav: 'finance', tab: 'statements' }, columns: GL_COLS,
    build: (c, p) => {
      const where = [`j.status<>'draft'`, `j.source<>'close'`, `a.account_type='expense'`];
      yearOrRange(c, p, where);
      return { from: GL_FROM, where, amount: 'e.debit - e.credit', select: GL_SELECT, order: 'j.journal_date, j.posted_at, e.id' };
    },
  },
  {
    key: 'finance.result', label: 'Operating result for the year', module: 'finance', perm: 'finance.view', dated: true, kind: 'money',
    open: { nav: 'finance', tab: 'statements' }, columns: GL_COLS,
    build: (c, p) => {
      const where = [`j.status<>'draft'`, `j.source<>'close'`, `a.account_type IN ('income','expense')`];
      yearOrRange(c, p, where);
      return { from: GL_FROM, where, amount: 'e.credit - e.debit', select: GL_SELECT, order: 'j.journal_date, j.posted_at, e.id' };
    },
  },
  {
    /* A balance sheet total: every posted line on accounts of one type, to a
       date or to today. The sign is the type's normal side, as the balance
       sheet reports it. */
    key: 'finance.balance', label: 'Balance sheet lines', module: 'finance', perm: 'finance.view', dated: true, kind: 'money',
    open: { nav: 'finance', tab: 'statements' }, columns: GL_COLS,
    presets: [
      { label: 'Total assets', params: { type: 'asset' } },
      { label: 'Total liabilities', params: { type: 'liability' } },
      { label: 'Equity accounts', params: { type: 'equity' } },
    ],
    build: (c, p) => {
      const type = c.params.type;
      if (!['asset', 'liability', 'equity'].includes(type)) throw new BadRequestException('Say which part of the balance sheet: asset, liability or equity.');
      const where = [`j.status<>'draft'`, `a.account_type=${add(p, type)}`];
      range(c, p, 'j.journal_date', where);
      const label = type === 'asset' ? 'Total assets' : type === 'liability' ? 'Total liabilities' : 'Equity accounts';
      return { from: GL_FROM, where, amount: type === 'asset' ? 'e.debit - e.credit' : 'e.credit - e.debit', select: GL_SELECT, order: 'j.journal_date, j.posted_at, e.id', title: label };
    },
  },
  {
    key: 'finance.journals', label: 'Posted journals', module: 'finance', perm: 'finance.view', dated: true, kind: 'count',
    open: { nav: 'finance', tab: 'journals' },
    columns: [
      { key: 'date', label: 'Date', kind: 'date' }, { key: 'journal', label: 'Journal' }, { key: 'source', label: 'Source' },
      { key: 'narration', label: 'Narration' }, { key: 'total', label: 'Total', kind: 'money' },
    ],
    build: (c, p) => {
      const where = [`j.status<>'draft'`];
      range(c, p, 'j.journal_date', where);
      return { from: 'property.gl_journal j', where, amount: '1', select: 'j.journal_date AS date, j.journal_number AS journal, j.source, j.narration, j.total_debit AS total', order: 'j.journal_date, j.journal_number' };
    },
  },
  /* ---- Accounts receivable -------------------------------------------- */
  {
    key: 'ar.open', label: 'Open debtor invoices', module: 'finance', perm: 'receivables.view', dated: true, kind: 'money',
    presets: [{ label: 'Open debtor invoices', params: {} }, { label: 'Overdue debtor invoices', params: { overdue: '1' } }],
    open: { nav: 'ar', tab: 'invoices' },
    columns: [
      { key: 'invoice', label: 'Invoice' }, { key: 'debtor', label: 'Debtor' }, { key: 'invoiceDate', label: 'Dated', kind: 'date' },
      { key: 'dueDate', label: 'Due', kind: 'date' }, { key: 'total', label: 'Total', kind: 'money' }, { key: 'balance', label: 'Outstanding', kind: 'money' },
    ],
    build: (c, p) => {
      const where = [`i.balance>0.005`, `i.status<>'cancelled'`];
      if (c.params.overdue === '1') where.push(`i.due_date<current_date`);
      range(c, p, 'i.invoice_date', where);
      return {
        from: 'property.ar_invoice i JOIN property.ar_debtor d ON d.id=i.debtor_id', where, amount: 'i.balance',
        select: 'i.invoice_number AS invoice, d.debtor_number || \' \' || d.name AS debtor, i.invoice_date AS "invoiceDate", i.due_date AS "dueDate", i.total, i.balance',
        order: 'i.due_date, i.invoice_number', title: c.params.overdue === '1' ? 'Overdue debtor invoices' : undefined,
      };
    },
  },
  /* ---- Accounts payable ----------------------------------------------- */
  {
    key: 'ap.open', label: 'Unpaid supplier bills', module: 'finance', perm: 'finance.view', dated: true, kind: 'money',
    presets: [{ label: 'Unpaid supplier bills', params: {} }, { label: 'Supplier bills due now', params: { due: '1' } }],
    open: { nav: 'ap', tab: 'bills' },
    columns: [
      { key: 'bill', label: 'Bill' }, { key: 'supplierRef', label: 'Supplier ref' }, { key: 'creditor', label: 'Creditor' },
      { key: 'invoiceDate', label: 'Dated', kind: 'date' }, { key: 'dueDate', label: 'Due', kind: 'date' },
      { key: 'total', label: 'Total', kind: 'money' }, { key: 'balance', label: 'Outstanding', kind: 'money' },
    ],
    build: (c, p) => {
      const where = [`b.balance>0.005`, `b.status<>'cancelled'`];
      if (c.params.due === '1') where.push(`b.due_date<=current_date`);
      range(c, p, 'b.invoice_date', where);
      return {
        from: 'property.ap_invoice b JOIN property.ap_creditor cr ON cr.id=b.creditor_id', where, amount: 'b.balance',
        select: 'b.bill_number AS bill, b.supplier_ref AS "supplierRef", cr.creditor_number || \' \' || cr.name AS creditor, b.invoice_date AS "invoiceDate", b.due_date AS "dueDate", b.total, b.balance',
        order: 'b.due_date, b.bill_number', title: c.params.due === '1' ? 'Supplier bills due now' : undefined,
      };
    },
  },
  {
    key: 'ap.payments', label: 'Supplier payments', module: 'finance', perm: 'finance.view', dated: true, kind: 'money',
    open: { nav: 'ap', tab: 'payments' },
    columns: [
      { key: 'date', label: 'Paid', kind: 'date' }, { key: 'payment', label: 'Payment' }, { key: 'creditor', label: 'Creditor' },
      { key: 'method', label: 'Method' }, { key: 'reference', label: 'Reference' }, { key: 'amount', label: 'Amount', kind: 'money' },
    ],
    build: (c, p) => {
      const where: string[] = [];
      range(c, p, 'pm.payment_date', where);
      return {
        from: 'property.ap_payment pm JOIN property.ap_creditor cr ON cr.id=pm.creditor_id', where, amount: 'pm.amount',
        select: 'pm.payment_date AS date, pm.payment_number AS payment, cr.name AS creditor, pm.method, pm.reference, pm.amount',
        order: 'pm.payment_date, pm.payment_number',
      };
    },
  },
  /* ---- Rates ------------------------------------------------------------ */
  {
    key: 'rates.arrears', label: 'Assessments in arrears', module: 'rates', perm: 'rates.view', dated: false, kind: 'money',
    open: { nav: 'rates' },
    columns: [
      { key: 'assessment', label: 'Assessment' }, { key: 'address', label: 'Property' }, { key: 'category', label: 'Category' },
      { key: 'balance', label: 'Balance', kind: 'money' },
    ],
    build: (_c, _p) => ({
      from: 'property.rate_assessment ra LEFT JOIN property.property pr ON pr.id=ra.property_id',
      where: [`ra.is_active`, `ra.balance>0.005`], amount: 'ra.balance',
      select: 'ra.assessment_number AS assessment, pr.formatted_address AS address, ra.rating_category AS category, ra.balance',
      order: 'ra.balance DESC, ra.assessment_number',
    }),
  },
  {
    key: 'rates.transactions', label: 'Rates transactions', module: 'rates', perm: 'rates.view', dated: true, kind: 'money',
    open: { nav: 'rates' },
    columns: [
      { key: 'date', label: 'Effective', kind: 'date' }, { key: 'assessment', label: 'Assessment' }, { key: 'type', label: 'Type' },
      { key: 'method', label: 'Method' }, { key: 'reference', label: 'Reference' }, { key: 'amount', label: 'Amount', kind: 'money' },
    ],
    build: (c, p) => {
      const where: string[] = [];
      if (c.params.type) where.push(`t.txn_type=${add(p, c.params.type)}`);
      range(c, p, 't.effective_date', where);
      return {
        from: 'property.assessment_transaction t JOIN property.rate_assessment ra ON ra.id=t.assessment_id', where, amount: 't.amount',
        select: 't.effective_date AS date, ra.assessment_number AS assessment, t.txn_type AS type, t.method, t.reference, t.amount',
        order: 't.effective_date, t.created_at',
      };
    },
  },
  /* ---- Assets ----------------------------------------------------------- */
  {
    key: 'assets.carrying', label: 'Assets at carrying amount', module: 'assets', perm: 'assets.view', dated: false, kind: 'money',
    presets: [{ label: 'Assets at carrying amount', params: {} }, { label: 'Assets at gross cost', params: { show: 'cost' } }, { label: 'Accumulated depreciation by asset', params: { show: 'accumulated' } }],
    open: { nav: 'assets', tab: 'register' },
    columns: [
      { key: 'asset', label: 'Asset' }, { key: 'name', label: 'Name' }, { key: 'class', label: 'Class' },
      { key: 'cost', label: 'Cost', kind: 'money' }, { key: 'accumulated', label: 'Accumulated depreciation', kind: 'money' },
      { key: 'carrying', label: 'Carrying amount', kind: 'money' },
    ],
    build: (c, p) => {
      const where = [`x.status<>'disposed'`];
      if (c.params.classId) where.push(`x.class_id=${add(p, c.params.classId)}::uuid`);
      const show = c.params.show;
      return {
        from: 'property.asset x LEFT JOIN property.asset_class k ON k.id=x.class_id', where,
        amount: show === 'cost' ? 'x.acquisition_cost' : show === 'accumulated' ? 'x.accumulated_depreciation' : 'x.acquisition_cost - x.accumulated_depreciation',
        title: show === 'cost' ? 'Assets at gross cost' : show === 'accumulated' ? 'Accumulated depreciation by asset' : undefined,
        select: 'x.asset_number AS asset, x.name, k.name AS class, x.acquisition_cost AS cost, x.accumulated_depreciation AS accumulated, x.acquisition_cost - x.accumulated_depreciation AS carrying',
        order: 'x.asset_number',
      };
    },
  },
  /* ---- Job costing ------------------------------------------------------ */
  {
    key: 'jobs.cost', label: 'Costs charged to jobs', module: 'jobs', perm: 'jobs.view', dated: true, kind: 'money',
    presets: [{ label: 'Costs charged to jobs this financial year', params: { year: 'current' } }, { label: 'Costs charged to jobs, any year', params: {} }],
    open: { nav: 'jobcosting' },
    columns: [
      { key: 'date', label: 'Date', kind: 'date' }, { key: 'job', label: 'Job' }, { key: 'journal', label: 'Journal' },
      { key: 'account', label: 'Account' }, { key: 'narration', label: 'Narration' }, { key: 'amount', label: 'Amount', kind: 'money' },
    ],
    build: (c, p) => {
      const where = [`j.status<>'draft'`, `e.job_id IS NOT NULL`];
      if (c.params.job) {
        /* A job and every job beneath it, the same subtree the job screen totals. */
        where.push(`e.job_id IN (WITH RECURSIVE t AS (SELECT id FROM property.job WHERE id=${add(p, c.params.job)}::uuid
                     UNION ALL SELECT k.id FROM property.job k JOIN t ON k.parent_id=t.id) SELECT id FROM t)`);
      }
      if (c.params.year === 'current' && !isDate(c.from) && !isDate(c.to)) {
        where.push(`j.financial_year_id=(SELECT id FROM property.financial_year WHERE is_current LIMIT 1)`);
      }
      range(c, p, 'j.journal_date', where);
      return {
        from: `${GL_FROM} JOIN property.job jb ON jb.id=e.job_id`, where, amount: 'e.debit - e.credit',
        select: `j.journal_date AS date, jb.job_number || ' ' || jb.name AS job, j.journal_number AS journal, a.code || ' ' || a.name AS account,
                 COALESCE(e.narration, j.narration) AS narration, e.debit - e.credit AS amount`,
        order: 'j.journal_date, j.posted_at, e.id',
      };
    },
  },
  {
    key: 'jobs.committed', label: 'Committed to jobs and not yet spent', module: 'jobs', perm: 'jobs.view', dated: true, kind: 'money',
    open: { nav: 'jobcosting', tab: 'positions' },
    columns: [
      { key: 'date', label: 'Committed', kind: 'date' }, { key: 'job', label: 'Job' }, { key: 'reference', label: 'Reference' },
      { key: 'account', label: 'Account' }, { key: 'description', label: 'Description' }, { key: 'amount', label: 'Open amount', kind: 'money' },
    ],
    build: (c, p) => {
      const where = [`cm.status='open'`, `cm.job_id IS NOT NULL`];
      range(c, p, 'cm.committed_date', where);
      return {
        from: 'property.gl_commitment cm JOIN property.job jb ON jb.id=cm.job_id JOIN property.gl_account a ON a.id=cm.account_id', where, amount: 'cm.amount',
        select: `cm.committed_date AS date, jb.job_number || ' ' || jb.name AS job, cm.reference, a.code || ' ' || a.name AS account, cm.description, cm.amount`,
        order: 'cm.committed_date, jb.job_number',
      };
    },
  },
  /* ---- Payroll ---------------------------------------------------------- */
  {
    key: 'payroll.gross', label: 'Gross pay', module: 'people', perm: 'people.view', dated: true, kind: 'money',
    open: { nav: 'payroll' },
    columns: [
      { key: 'date', label: 'Paid', kind: 'date' }, { key: 'run', label: 'Pay run' }, { key: 'employee', label: 'Employee' },
      { key: 'gross', label: 'Gross', kind: 'money' }, { key: 'deductions', label: 'Deductions', kind: 'money' },
      { key: 'super', label: 'Super', kind: 'money' }, { key: 'net', label: 'Net', kind: 'money' },
    ],
    build: (c, p) => {
      const where = [`r.status IN ('approved','paid')`];
      range(c, p, 'COALESCE(r.payment_date, r.period_end)', where);
      return {
        from: 'property.payslip s JOIN property.pay_run r ON r.id=s.pay_run_id JOIN property.employee em ON em.id=s.employee_id', where, amount: 's.gross',
        select: `COALESCE(r.payment_date, r.period_end) AS date, r.reference AS run, em.employee_number || ' ' || COALESCE(em.preferred_name, em.first_name) || ' ' || em.last_name AS employee,
                 s.gross, s.deductions, s.super_amount AS super, s.net`,
        order: 'COALESCE(r.payment_date, r.period_end), r.reference, em.employee_number',
      };
    },
  },
  /* ---- Procurement ------------------------------------------------------ */
  {
    key: 'procurement.committed', label: 'Committed on purchase orders', module: 'procurement', perm: 'procurement.view', dated: true, kind: 'money',
    open: { nav: 'procurement', tab: 'orders' },
    columns: [
      { key: 'date', label: 'Committed', kind: 'date' }, { key: 'po', label: 'Purchase order' }, { key: 'account', label: 'Account' },
      { key: 'description', label: 'Description' }, { key: 'amount', label: 'Open amount', kind: 'money' },
    ],
    build: (c, p) => {
      const where = [`cm.status='open'`, `cm.purchase_order_id IS NOT NULL`];
      range(c, p, 'cm.committed_date', where);
      return {
        from: 'property.gl_commitment cm JOIN property.purchase_order po ON po.id=cm.purchase_order_id JOIN property.gl_account a ON a.id=cm.account_id',
        where, amount: 'cm.amount',
        select: `cm.committed_date AS date, po.po_number AS po, a.code || ' ' || a.name AS account, cm.description, cm.amount`,
        order: 'cm.committed_date, po.po_number',
      };
    },
  },
  {
    key: 'procurement.open', label: 'Open purchase orders', module: 'procurement', perm: 'procurement.view', dated: true, kind: 'count',
    open: { nav: 'procurement', tab: 'orders' },
    columns: [
      { key: 'date', label: 'Ordered', kind: 'date' }, { key: 'po', label: 'Purchase order' }, { key: 'creditor', label: 'Supplier' },
      { key: 'status', label: 'Status' }, { key: 'total', label: 'Total', kind: 'money' },
    ],
    build: (c, p) => {
      const where = [`po.status IN ('approved','sent','part_received','received','part_invoiced')`];
      range(c, p, 'po.order_date', where);
      return {
        from: 'property.purchase_order po JOIN property.ap_creditor cr ON cr.id=po.creditor_id', where, amount: '1',
        select: 'po.order_date AS date, po.po_number AS po, cr.name AS creditor, po.status, po.total', order: 'po.order_date, po.po_number',
      };
    },
  },
  /* ---- Service requests ------------------------------------------------ */
  /* ---- Customers -------------------------------------------------------
     Every tile on the Customers dashboard opens the customers it counts, by the
     same definitions the dashboard counts them with (customers.service.ts,
     dashboard()). Contact details are not shown in the list: the rows are there
     to be counted and opened, and the 360 view is where a person's details are
     read. */
  {
    key: 'customers.list', label: 'Customers', module: 'customers', perm: 'customers.view', dated: true, kind: 'count',
    open: { nav: 'customers' },
    presets: [
      { label: 'All active customers', params: {} },
      { label: 'Organisations', params: { segment: 'organisations' } },
      { label: 'Pensioners', params: { segment: 'pensioners' } },
      { label: 'Registered on the resident app', params: { segment: 'portal' } },
      { label: 'Customers with no email or mobile', params: { segment: 'missing_contact' } },
    ],
    columns: [
      { key: 'number', label: 'Customer reference' }, { key: 'name', label: 'Name' }, { key: 'kind', label: 'Kind' },
      { key: 'created', label: 'Added', kind: 'date' },
    ],
    build: (c, p) => {
      const where = ['cu.is_active'];
      const seg = c.params.segment || '';
      if (seg === 'organisations') where.push(`cu.kind='organisation'`);
      else if (seg === 'pensioners') where.push('cu.is_pensioner');
      else if (seg === 'portal') where.push('EXISTS (SELECT 1 FROM property.portal_account pa WHERE pa.customer_id=cu.id)');
      else if (seg === 'missing_contact') where.push(`(cu.email IS NULL OR cu.email::text='') AND (cu.mobile IS NULL OR cu.mobile='')`);
      if (seg === 'new') range(c, p, 'cu.created_at::date', where);
      const title = seg === 'new' ? 'New customers this period' : seg === 'organisations' ? 'Organisations' : seg === 'pensioners' ? 'Pensioners'
        : seg === 'portal' ? 'Customers registered on the resident app' : seg === 'missing_contact' ? 'Customers with no email or mobile' : 'All active customers';
      return {
        from: 'property.customer cu', where, amount: '1', title,
        select: `cu.customer_number AS number, cu.full_name AS name, initcap(cu.kind) AS kind, cu.created_at::date AS created`,
        order: 'cu.full_name',
      };
    },
  },
  {
    key: 'requests.open', label: 'Open service requests', module: 'requests', perm: 'requests.view', dated: true, kind: 'count',
    presets: [{ label: 'Open service requests', params: {} }, { label: 'Overdue service requests', params: { overdue: '1' } }],
    open: { nav: 'servicerequests' },
    columns: [
      { key: 'reference', label: 'Reference' }, { key: 'type', label: 'Type' }, { key: 'status', label: 'Status' },
      { key: 'received', label: 'Received', kind: 'date' }, { key: 'due', label: 'Due', kind: 'date' }, { key: 'officer', label: 'Officer' },
    ],
    /* No customer and no description: a figure on a dashboard is opened by
       anybody who can see the dashboard, and the rows are there to be counted
       and opened, not read as a list of who complained about what. */
    build: (c, p) => {
      const where = [`sr.is_draft=false`, `sr.deleted_at IS NULL`, `st.is_open`];
      if (c.params.overdue === '1') where.push(`sr.due_date<now()`);
      range(c, p, 'sr.received_date::date', where);
      return {
        from: 'property.service_request sr JOIN property.sr_status st ON st.id=sr.status_id LEFT JOIN property.sr_request_type ty ON ty.id=sr.type_id',
        where, amount: '1',
        select: 'sr.reference_number AS reference, ty.name AS type, st.name AS status, sr.received_date::date AS received, sr.due_date::date AS due, sr.officer_name AS officer',
        order: 'sr.received_date, sr.reference_number', title: c.params.overdue === '1' ? 'Overdue service requests' : undefined,
      };
    },
  },
];

@Injectable()
export class DrillService {
  constructor(private readonly tenant: TenantService, private readonly modules: ModulesService) {}

  /** The measures this officer may drill, for the drill picker and the API contract. */
  async catalogue(council: string, perms: string[]) {
    const out: any[] = [];
    for (const m of MEASURES) {
      if (!hasPermission(perms, m.perm)) continue;
      if (!(await this.modules.staffOn(council, m.module))) continue;
      const base = { key: m.key, module: this.modules.staffLabel(m.module), kind: m.kind, dated: m.dated, open: m.open || null };
      if (!m.presets) out.push({ ...base, label: m.label, params: {} });
      else for (const pr of m.presets) out.push({ ...base, label: pr.label, params: pr.params });
    }
    return out;
  }

  private async measure(council: string, perms: string[], key: string) {
    const m = MEASURES.find((x) => x.key === key);
    if (!m) throw new NotFoundException('There is no drill-down called that.');
    if (!(await this.modules.staffOn(council, m.module))) {
      throw new ForbiddenException(`${this.modules.staffLabel(m.module)} is switched off for this council.`);
    }
    if (!hasPermission(perms, m.perm)) throw new ForbiddenException('You do not have access to the records behind this figure.');
    return m;
  }

  private parse(q: Record<string, any>): Ctx {
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(q || {})) {
      if (['from', 'to', 'page', 'q'].includes(k) || v == null) continue;
      params[k] = String(v).slice(0, 80);
    }
    for (const k of ['from', 'to']) if (q?.[k] && !isDate(q[k])) throw new BadRequestException(`${k} must be a date written YYYY-MM-DD.`);
    return { from: q?.from || undefined, to: q?.to || undefined, params };
  }

  private plan(m: Measure, c: Ctx) {
    const p: any[] = [];
    const b = m.build(c, p);
    const where = b.where.length ? `WHERE ${b.where.join(' AND ')}` : '';
    return { p, b, where };
  }

  /** The figure, and one page of the rows that make it up. */
  async drill(council: string, perms: string[], key: string, q: Record<string, any>) {
    const m = await this.measure(council, perms, key);
    const c = this.parse(q);
    const { p, b, where } = this.plan(m, c);
    const tot = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(${b.amount}),0)::numeric(16,2) AS total FROM ${b.from} ${where}`, p))[0];
    const page = Math.max(0, Math.min(10000, Number(q?.page) || 0));
    const rows = await this.tenant.query<any>(council,
      `SELECT ${b.select} FROM ${b.from} ${where} ORDER BY ${b.order} LIMIT ${PAGE} OFFSET ${page * PAGE}`, p);
    for (const r of rows) for (const col of m.columns) if (col.kind === 'money' && r[col.key] != null) r[col.key] = Number(r[col.key]);
    return {
      measure: m.key, label: b.title || m.label, kind: m.kind, dated: m.dated,
      from: c.from || null, to: c.to || null, params: c.params,
      count: tot.n, total: m.kind === 'money' ? Number(tot.total) : tot.n,
      page, pageSize: PAGE, pages: Math.max(1, Math.ceil(tot.n / PAGE)),
      columns: m.columns, rows, open: m.open || null,
    };
  }

  /** Every row, as CSV, for checking the figure in a spreadsheet. */
  async csv(council: string, perms: string[], key: string, q: Record<string, any>) {
    const m = await this.measure(council, perms, key);
    const c = this.parse(q);
    const { p, b, where } = this.plan(m, c);
    const rows = await this.tenant.query<any>(council, `SELECT ${b.select} FROM ${b.from} ${where} ORDER BY ${b.order} LIMIT 200000`, p);
    const esc = (v: any) => {
      if (v == null) return '';
      let s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
      if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;   // no formulas in a spreadsheet
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [m.columns.map((x) => esc(x.label)).join(',')];
    for (const r of rows) lines.push(m.columns.map((x) => esc(r[x.key])).join(','));
    return { name: `${m.key.replace(/\./g, '-')}${c.from ? `-${c.from}` : ''}${c.to ? `-to-${c.to}` : ''}.csv`, body: '﻿' + lines.join('\r\n') + '\r\n' };
  }
}

export const DRILL_MEASURE_KEYS = MEASURES.map((m) => m.key);

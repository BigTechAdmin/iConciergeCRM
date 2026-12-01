import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { hasPermission } from '../auth/auth.decorators';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * THE HISTORY BROUGHT ACROSS FROM THE OLD SYSTEM, READ-ONLY (M21, migration 0401).
 *
 *   the prior-year ledger   Finance: by year and account, then the lines
 *   pay history             People: an employee's payslips from the old system
 *   the archive             anyone, but only the modules they may see
 *
 * Nothing here writes. History is loaded and reverted through the migration
 * wizard only, and a council cannot delete its records.
 *
 * WHO SEES AN ARCHIVE RECORD. A record says which module it came from, and is
 * shown only to staff who may see that module in LGERP: a rates notice history
 * to rates staff, an old dog register to animal management, an old payslip
 * register to the payroll officers. A record from a module LGERP has no
 * permission for is shown to configuration administrators only.
 * ========================================================================== */
const MODULE_PERMISSION: Record<string, string> = {
  rates: 'rates.view', property: 'property.view', customers: 'customers.view', customer: 'customers.view',
  finance: 'finance.view', receivables: 'receivables.view', payables: 'finance.view', assets: 'assets.view',
  people: 'people.view', payroll: 'payroll.approve', requests: 'requests.view', planning: 'planning.view',
  permits: 'permits.view', health: 'health.view', animals: 'animals.view', parking: 'parking.view',
  infringements: 'infringements.view', venue: 'venue.view', waste: 'waste.view', water: 'water.view',
  governance: 'governance.view', contracts: 'contracts.view', procurement: 'procurement.view', jobs: 'jobs.view',
  plant: 'plant.view', stores: 'stores.view', registers: 'registers.view', records: 'disposal.view',
  community: 'community.view', appointments: 'appointments.view', poolfire: 'poolfire.view',
};
export function archivePermission(module: string): string {
  return MODULE_PERMISSION[String(module || '').toLowerCase()] || 'admin.config';
}

@Injectable()
export class LegacyHistoryService {
  constructor(private readonly tenant: TenantService) {}

  /* ---- the prior-year ledger ---------------------------------------------- */
  async glHistorySummary(council: string, q: any) {
    const years = await this.tenant.query<any>(council,
      `SELECT financial_year AS "financialYear", count(DISTINCT journal_ref)::int AS journals, count(*)::int AS lines,
              COALESCE(sum(debit),0) AS debits, COALESCE(sum(credit),0) AS credits
         FROM property.gl_history_line GROUP BY financial_year ORDER BY financial_year DESC`);
    const fy = q.financialYear || years[0]?.financialYear || null;
    const accounts = fy ? await this.tenant.query<any>(council,
      `SELECT COALESCE(a.code, h.legacy_account) AS code, a.name, a.account_type AS "accountType", (h.account_id IS NULL) AS unmapped,
              COALESCE(sum(h.debit),0) AS debits, COALESCE(sum(h.credit),0) AS credits, count(*)::int AS lines
         FROM property.gl_history_line h LEFT JOIN property.gl_account a ON a.id=h.account_id
        WHERE h.financial_year=$1 GROUP BY COALESCE(a.code, h.legacy_account), a.name, a.account_type, (h.account_id IS NULL) ORDER BY 1`, [fy]) : [];
    return {
      financialYear: fy,
      years: years.map((y) => ({ ...y, debits: r2(y.debits), credits: r2(y.credits) })),
      accounts: accounts.map((a) => ({ ...a, debits: r2(a.debits), credits: r2(a.credits), net: r2(Number(a.debits) - Number(a.credits)) })),
    };
  }

  async glHistoryLines(council: string, q: any) {
    if (!q.financialYear) throw new BadRequestException('Choose a financial year');
    const params: any[] = [q.financialYear];
    let where = 'h.financial_year=$1';
    if (q.account) { params.push(q.account); where += ` AND (a.code=$${params.length} OR (h.account_id IS NULL AND h.legacy_account=$${params.length}))`; }
    if (q.journal) { params.push(q.journal); where += ` AND lower(h.journal_ref)=lower($${params.length})`; }
    const rows = await this.tenant.query<any>(council,
      `SELECT h.id, h.journal_ref AS "journalRef", h.line_no AS "lineNo", h.txn_date AS date, h.period_no AS period,
              h.legacy_account AS "legacyAccount", a.code AS "accountCode", a.name AS "accountName", cc.code AS "costCentre",
              h.debit, h.credit, h.narration, h.source_module AS "sourceModule", h.source_system AS "sourceSystem"
         FROM property.gl_history_line h LEFT JOIN property.gl_account a ON a.id=h.account_id LEFT JOIN property.gl_cost_centre cc ON cc.id=h.cost_centre_id
        WHERE ${where} ORDER BY h.txn_date, h.journal_ref, h.line_no LIMIT 2000`, params);
    return rows.map((r) => ({ ...r, date: String(r.date instanceof Date ? r.date.toISOString() : r.date).slice(0, 10), debit: r2(r.debit), credit: r2(r.credit) }));
  }

  /* ---- pay history -------------------------------------------------------- */
  async payrollHistory(council: string, q: any) {
    if (!q.employeeId && !q.employeeNumber) throw new BadRequestException('Choose an employee');
    const rows = await this.tenant.query<any>(council,
      `SELECT h.id, h.legacy_ref AS "legacyRef", h.employee_number AS "employeeNumber", h.pay_date AS "payDate",
              h.period_start AS "periodStart", h.period_end AS "periodEnd", h.gross, h.tax, h.super_amount AS super,
              h.deductions, h.net, h.hours, h.lines, e.first_name || ' ' || e.last_name AS "employeeName"
         FROM property.payroll_history h LEFT JOIN property.employee e ON e.id=h.employee_id
        WHERE ($1::uuid IS NULL OR h.employee_id=$1::uuid) AND ($2::text IS NULL OR lower(h.employee_number)=lower($2::text))
        ORDER BY h.pay_date DESC LIMIT 1000`, [q.employeeId || null, q.employeeNumber || null]);
    const d = (v: any) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
    const payslips = rows.map((r) => ({ ...r, payDate: d(r.payDate), periodStart: d(r.periodStart), periodEnd: d(r.periodEnd),
      gross: r2(r.gross), tax: r2(r.tax), super: r2(r.super), deductions: r2(r.deductions), net: r2(r.net), hours: r.hours === null ? null : Number(r.hours) }));
    const t = (k: 'gross' | 'tax' | 'super' | 'net') => r2(payslips.reduce((s, p) => s + p[k], 0));
    return { payslips, totals: { count: payslips.length, gross: t('gross'), tax: t('tax'), super: t('super'), net: t('net') } };
  }

  /* ---- the archive -------------------------------------------------------- */
  private visibleModules(user: any, modules: string[]) {
    const perms: string[] = user?.permissions || [];
    return modules.filter((m) => hasPermission(perms, archivePermission(m)));
  }

  async archiveModules(council: string, user: any) {
    const rows = await this.tenant.query<any>(council,
      `SELECT module, record_type AS "recordType", count(*)::int AS n FROM property.legacy_archive_record GROUP BY 1,2 ORDER BY 1,2`);
    const ok = new Set(this.visibleModules(user, [...new Set(rows.map((r) => r.module))]));
    return rows.filter((r) => ok.has(r.module));
  }

  async archiveSearch(council: string, user: any, q: any) {
    const all = (await this.tenant.query<any>(council, `SELECT DISTINCT module FROM property.legacy_archive_record`)).map((r) => r.module);
    let mods = this.visibleModules(user, all);
    if (q.module) mods = mods.filter((m) => m === String(q.module).toLowerCase());
    if (!mods.length) return { rows: [], total: 0 };
    const params: any[] = [mods];
    let where = 'r.module = ANY($1::text[])';
    if (q.q) { params.push(`%${String(q.q).trim()}%`); where += ` AND (r.search_text ILIKE $${params.length} OR r.title ILIKE $${params.length} OR r.legacy_ref ILIKE $${params.length})`; }
    if (q.recordType) { params.push(q.recordType); where += ` AND r.record_type=$${params.length}`; }
    if (q.from) { params.push(q.from); where += ` AND r.record_date >= $${params.length}::date`; }
    if (q.to) { params.push(q.to); where += ` AND r.record_date <= $${params.length}::date`; }
    if (q.propertyId) { params.push(q.propertyId); where += ` AND r.property_id = $${params.length}::uuid`; }
    if (q.customerId) { params.push(q.customerId); where += ` AND r.customer_id = $${params.length}::uuid`; }
    const total = Number((await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.legacy_archive_record r WHERE ${where}`, params))[0]?.n || 0);
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.source_system AS "sourceSystem", r.module, r.record_type AS "recordType", r.legacy_ref AS "legacyRef", r.title,
              r.record_date AS "recordDate", r.property_ref AS "propertyRef", r.customer_ref AS "customerRef",
              p.property_number AS "propertyNumber", c.full_name AS "customerName"
         FROM property.legacy_archive_record r LEFT JOIN property.property p ON p.id=r.property_id LEFT JOIN property.customer c ON c.id=r.customer_id
        WHERE ${where} ORDER BY r.record_date DESC NULLS LAST, r.legacy_ref LIMIT 200`, params);
    return { total, rows: rows.map((r) => ({ ...r, recordDate: r.recordDate ? String(r.recordDate instanceof Date ? r.recordDate.toISOString() : r.recordDate).slice(0, 10) : null })) };
  }

  async archiveRecord(council: string, user: any, id: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT r.id, r.source_system AS "sourceSystem", r.module, r.record_type AS "recordType", r.legacy_ref AS "legacyRef", r.title,
              r.record_date AS "recordDate", r.property_ref AS "propertyRef", r.customer_ref AS "customerRef", r.property_id AS "propertyId",
              r.customer_id AS "customerId", r.data, r.created_at AS "loadedAt"
         FROM property.legacy_archive_record r WHERE r.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('That archive record does not exist');
    if (!hasPermission(user?.permissions || [], archivePermission(r.module))) {
      throw new ForbiddenException(`This record came from the old system's ${r.module} module. Seeing it needs ${archivePermission(r.module)}.`);
    }
    return { ...r, recordDate: r.recordDate ? String(r.recordDate instanceof Date ? r.recordDate.toISOString() : r.recordDate).slice(0, 10) : null };
  }
}

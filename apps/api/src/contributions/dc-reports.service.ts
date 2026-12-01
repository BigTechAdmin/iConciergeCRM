import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { BrandService } from '../brand/brand.service';
import { printTheme, printButton } from '../common/print-theme';
import { buildXlsx } from '../common/xlsx';
import { ReportScheduleService } from '../reporting/report-schedule.service';
import { DcInsightService } from './dc-insight.service';
import { DcT1Service } from './dc-t1.service';
import { DcReport, round2, ymd, todayYmd, isUuid, isYmd, fyBounds, money, esc, words } from './dc-common';

/* =============================================================================
 * THE REPORTING SUITE AND THE AUDIT HISTORY (BTC-SPEC-DC-01: DC-15, DC-16).
 *
 * Nine standard reports. Each one is built once, as rows and columns, and the
 * screen, the Excel file and the printed page (and its PDF) are all drawn from
 * that one result, so the three cannot disagree. Each has a published list of
 * the same name in the Query Builder (migration 0462), which is what a schedule
 * sends: "email this to me monthly" creates a scheduled report on that list, run
 * with each recipient's own permissions.
 * ===========================================================================*/

export const REPORTS: Record<string, { title: string; list: string; needs: Array<'period' | 'plan'> }> = {
  received: { title: 'Contributions received by plan and period', list: 'dc_received', needs: ['period', 'plan'] },
  outstanding_by_development: { title: 'Outstanding contributions by development', list: 'dc_outstanding_by_development', needs: ['plan'] },
  restricted_balances: { title: 'Restricted balances by plan', list: 'dc_restricted_balances', needs: ['period', 'plan'] },
  expenditure_by_project: { title: 'Expenditure by infrastructure project', list: 'dc_expenditure_by_project', needs: ['period', 'plan'] },
  works_delivery: { title: 'Works schedule and delivery status', list: 'dc_works_delivery', needs: ['plan'] },
  obligations: { title: 'Planning agreement obligations', list: 'dc_obligations', needs: ['period'] },
  securities: { title: 'Securities held', list: 'dc_securities', needs: [] },
  forecast_vs_actual: { title: 'Forecast against actual', list: 'dc_forecast_vs_actual', needs: ['plan'] },
  reconciliation: { title: 'Reconciliation with TechnologyOne', list: 'dc_reconciliation', needs: ['period', 'plan'] },
};

/** Which tables a record's history is drawn from, and how a child row is tied
 *  to its parent. */
const HISTORY: Record<string, { main: string; children: Array<{ table: string; fk: string }> }> = {
  plan: { main: 'contribution_plan', children: [{ table: 'contribution_rate', fk: 'plan_id' }, { table: 'contribution_interest', fk: 'plan_id' }, { table: 'contribution_expenditure', fk: 'plan_id' }] },
  levy: { main: 'contribution_levy', children: [{ table: 'contribution_levy_arrangement', fk: 'levy_id' }, { table: 'contribution_refund', fk: 'levy_id' }] },
  agreement: { main: 'planning_agreement', children: [
    { table: 'planning_agreement_party', fk: 'agreement_id' }, { table: 'planning_agreement_application', fk: 'agreement_id' },
    { table: 'planning_agreement_land', fk: 'agreement_id' }, { table: 'planning_agreement_plan', fk: 'agreement_id' },
    { table: 'planning_agreement_obligation', fk: 'agreement_id' }] },
  obligation: { main: 'planning_agreement_obligation', children: [{ table: 'contribution_refund', fk: 'obligation_id' }] },
  security: { main: 'contribution_security', children: [{ table: 'contribution_security_event', fk: 'security_id' }] },
  project: { main: 'infrastructure_project', children: [{ table: 'infrastructure_project_funding', fk: 'project_id' }, { table: 'infrastructure_project_spend', fk: 'project_id' }] },
  work: { main: 'contribution_work', children: [{ table: 'contribution_work_event', fk: 'work_id' }] },
  wik: { main: 'contribution_wik', children: [] },
};
const NOISE = new Set(['updated_at', 'updated_by', 'created_at', 'created_by', 'row_version']);

@Injectable()
export class DcReportsService {
  constructor(
    private readonly tenant: TenantService,
    private readonly brand: BrandService,
    private readonly insight: DcInsightService,
    private readonly t1: DcT1Service,
    private readonly schedules: ReportScheduleService,
  ) {}

  private q<T = any>(council: string, sql: string, p: any[] = []) { return this.tenant.query<T>(council, sql, p); }

  list() {
    return Object.entries(REPORTS).map(([key, r]) => ({ key, ...r }));
  }

  private period(q: any) {
    const fy = fyBounds(q.year);
    return { from: isYmd(q.from) ? q.from : fy.start, to: isYmd(q.to) ? q.to : (fy.end < todayYmd() ? fy.end : todayYmd()) };
  }

  async run(council: string, key: string, q: any = {}): Promise<DcReport> {
    const def = REPORTS[key];
    if (!def) throw new NotFoundException('There is no contributions report by that name.');
    const { from, to } = this.period(q);
    const planId = isUuid(q.planId) ? q.planId : null;
    const pw = planId ? ' AND pl.id=$3' : '';
    const pp = planId ? [from, to, planId] : [from, to];
    const tot = (rows: any[], keys: string[]) => Object.fromEntries(keys.map((k) => [k, round2(rows.reduce((t, r) => t + Number(r[k] || 0), 0))]));
    const sub = `${from} to ${to}`;
    switch (key) {
      case 'received': {
        const rows = (await this.q<any>(council,
          `SELECT pl.code AS "planCode", l.levy_number AS reference, a.application_number AS "applicationNumber", l.description, l.paid_date AS date,
                  l.amount AS levied, COALESCE(l.paid_amount, l.amount) AS received, l.t1_receipt_number AS "t1Receipt"
             FROM property.contribution_levy l JOIN property.contribution_plan pl ON pl.id=l.plan_id LEFT JOIN property.da_application a ON a.id=l.application_id
            WHERE l.status='paid' AND l.paid_date BETWEEN $1 AND $2${pw}
           UNION ALL
           SELECT COALESCE(pl.code, 'PA'), o.reference, NULL, o.description, o.received_date, o.value, o.received_amount, o.t1_receipt_number
             FROM property.planning_agreement_obligation o LEFT JOIN property.contribution_plan pl ON pl.id=o.plan_id
            WHERE o.received_amount > 0 AND o.received_date BETWEEN $1 AND $2${pw}
           ORDER BY 1, 5`, pp)).map((r) => ({ ...r, date: ymd(r.date), levied: round2(r.levied), received: round2(r.received) }));
        return { key, title: def.title, subtitle: sub, rows, totals: tot(rows, ['levied', 'received']),
          columns: [{ key: 'planCode', label: 'Plan' }, { key: 'reference', label: 'Reference' }, { key: 'applicationNumber', label: 'Application' }, { key: 'description', label: 'Contribution' }, { key: 'date', label: 'Paid' }, { key: 'levied', label: 'Levied', money: true }, { key: 'received', label: 'Received', money: true }, { key: 't1Receipt', label: 'TechnologyOne receipt' }] };
      }
      case 'outstanding_by_development': {
        const o = await this.insight.outstanding(council, { planId });
        const map = new Map<string, any>();
        for (const r of o.rows) {
          const k = r.applicationId || 'none';
          if (!map.has(k)) map.set(k, { applicationNumber: r.applicationNumber || 'No application', developer: r.developer, address: r.address, levies: 0, outstanding: 0, payableToday: 0, oldestDue: r.effectiveDue });
          const g = map.get(k); g.levies++; g.outstanding = round2(g.outstanding + r.base); g.payableToday = round2(g.payableToday + r.payableToday);
          if (r.effectiveDue && (!g.oldestDue || r.effectiveDue < g.oldestDue)) g.oldestDue = r.effectiveDue;
        }
        const rows = [...map.values()].sort((a, b) => b.outstanding - a.outstanding);
        return { key, title: def.title, subtitle: `As at ${todayYmd()}`, rows, totals: tot(rows, ['outstanding', 'payableToday']),
          columns: [{ key: 'applicationNumber', label: 'Application' }, { key: 'developer', label: 'Developer' }, { key: 'address', label: 'Property' }, { key: 'levies', label: 'Levies' }, { key: 'oldestDue', label: 'Oldest due' }, { key: 'outstanding', label: 'Outstanding', money: true }, { key: 'payableToday', label: 'Payable today', money: true }],
          note: `These totals equal the register's outstanding total for the same plan: ${money(o.registerTotal)} across ${o.registerCount} levies.` };
      }
      case 'restricted_balances': {
        const plans = await this.q<any>(council, `SELECT pl.id, pl.code, pl.name, pl.expected_spend_years FROM property.contribution_plan pl WHERE true${planId ? ' AND pl.id=$1' : ''} ORDER BY pl.code`, planId ? [planId] : []);
        const s = (await this.q<any>(council, `SELECT funds_held_warn_years FROM property.contribution_settings WHERE id=1`))[0];
        const rows: any[] = [];
        for (const p of plans) {
          const [pos] = await this.q<any>(council, `SELECT * FROM property.contribution_plan_position($1)`, [p.id]);
          rows.push({ planCode: p.code, planName: p.name, received: round2(pos.received), interest: round2(pos.interest), spent: round2(pos.spent), held: round2(pos.held),
            committed: round2(pos.committed), heldBeyond: await this.insight.heldBeyond(council, p.id, Number(p.expected_spend_years || s?.funds_held_warn_years || 5)) });
        }
        return { key, title: def.title, subtitle: `As at ${todayYmd()}`, rows, totals: tot(rows, ['received', 'interest', 'spent', 'held', 'committed', 'heldBeyond']),
          columns: [{ key: 'planCode', label: 'Plan' }, { key: 'planName', label: 'Name' }, { key: 'received', label: 'Received', money: true }, { key: 'interest', label: 'Interest', money: true }, { key: 'spent', label: 'Spent', money: true }, { key: 'held', label: 'Held (restricted)', money: true }, { key: 'committed', label: 'Committed to works', money: true }, { key: 'heldBeyond', label: 'Held beyond spend period', money: true }] };
      }
      case 'expenditure_by_project': {
        const rows = (await this.q<any>(council,
          `SELECT COALESCE(pr.code, 'No project') AS "projectCode", COALESCE(pr.name, '') AS "projectName", pr.t1_project_number AS "t1Project",
                  pl.code AS "planCode", count(e.id)::int AS items, sum(e.amount) AS spent
             FROM property.contribution_expenditure e JOIN property.contribution_plan pl ON pl.id=e.plan_id
             LEFT JOIN property.infrastructure_project pr ON pr.id=e.project_id
            WHERE e.spent_date BETWEEN $1 AND $2${pw} GROUP BY pr.code, pr.name, pr.t1_project_number, pl.code ORDER BY 1, 4`, pp))
          .map((r) => ({ ...r, spent: round2(r.spent) }));
        return { key, title: def.title, subtitle: sub, rows, totals: tot(rows, ['spent']),
          columns: [{ key: 'projectCode', label: 'Project' }, { key: 'projectName', label: 'Name' }, { key: 't1Project', label: 'TechnologyOne project' }, { key: 'planCode', label: 'Plan drawn' }, { key: 'items', label: 'Items' }, { key: 'spent', label: 'Spent', money: true }] };
      }
      case 'works_delivery': {
        const cur = fyBounds().label;
        const rows = (await this.q<any>(council,
          `SELECT pl.code AS "planCode", w.work_ref AS "workRef", w.description, w.status, w.programme_year AS "programmeYear",
                  COALESCE(w.revised_year, w.programme_year) AS "currentYear", pr.code AS "projectCode", w.contribution_funded AS "contributionFunded",
                  COALESCE((SELECT sum(e.amount) FROM property.contribution_expenditure e WHERE e.work_id=w.id),0) AS spent
             FROM property.contribution_work w JOIN property.contribution_plan pl ON pl.id=w.plan_id LEFT JOIN property.infrastructure_project pr ON pr.id=w.project_id
            WHERE true${planId ? ' AND pl.id=$1' : ''} ORDER BY COALESCE(w.revised_year, w.programme_year) NULLS LAST, pl.code`, planId ? [planId] : []))
          .map((r) => ({ ...r, status: words(r.status), contributionFunded: round2(r.contributionFunded), spent: round2(r.spent),
            behind: !['Completed', 'Abandoned'].includes(words(r.status)) && r.currentYear && r.currentYear < cur ? 'Behind' : '' }));
        return { key, title: def.title, subtitle: `As at ${todayYmd()}`, rows, totals: tot(rows, ['contributionFunded', 'spent']),
          columns: [{ key: 'planCode', label: 'Plan' }, { key: 'workRef', label: 'Ref' }, { key: 'description', label: 'Work' }, { key: 'projectCode', label: 'Project' }, { key: 'programmeYear', label: 'Programmed' }, { key: 'currentYear', label: 'Current year' }, { key: 'status', label: 'Status' }, { key: 'behind', label: 'Delivery' }, { key: 'contributionFunded', label: 'Contribution-funded', money: true }, { key: 'spent', label: 'Spent', money: true }] };
      }
      case 'obligations': {
        const rows = (await this.q<any>(council,
          `SELECT a.reference AS "agreementReference", o.reference, o.obligation_type AS type, o.description, o.trigger_type AS trigger,
                  o.due_date AS "dueDate", CASE WHEN o.status IN ('due','not_triggered') AND o.due_date < current_date THEN 'overdue' ELSE o.status END AS status,
                  o.value, o.received_amount AS received, o.accepted_value AS accepted
             FROM property.planning_agreement_obligation o JOIN property.planning_agreement a ON a.id=o.agreement_id
            WHERE (o.due_date IS NULL OR o.due_date <= $1::date) ORDER BY a.reference, o.seq`, [to]))
          .map((r) => ({ ...r, type: words(r.type), trigger: words(r.trigger), status: words(r.status), dueDate: r.dueDate ? ymd(r.dueDate) : null, value: round2(r.value), received: round2(r.received), accepted: r.accepted == null ? null : round2(r.accepted) }));
        return { key, title: def.title, subtitle: `Due on or before ${to}, and those with no due date`, rows, totals: tot(rows, ['value', 'received', 'accepted']),
          columns: [{ key: 'agreementReference', label: 'Agreement' }, { key: 'reference', label: 'Obligation' }, { key: 'type', label: 'Type' }, { key: 'description', label: 'Description' }, { key: 'trigger', label: 'Trigger' }, { key: 'dueDate', label: 'Due' }, { key: 'status', label: 'Status' }, { key: 'value', label: 'Value', money: true }, { key: 'received', label: 'Received', money: true }, { key: 'accepted', label: 'Accepted at', money: true }] };
      }
      case 'securities': {
        const rows = (await this.q<any>(council,
          `SELECT s.security_number AS "securityNumber", s.security_type AS type, s.issuer, s.issuer_reference AS "issuerReference", a.reference AS "agreementReference",
                  s.received_date AS received, s.expiry_date AS expiry, s.held_location AS location, s.status, s.original_amount AS original, s.held_amount AS held
             FROM property.contribution_security s LEFT JOIN property.planning_agreement a ON a.id=s.agreement_id
            WHERE s.status IN ('held','partly_released') ORDER BY s.expiry_date NULLS LAST`))
          .map((r) => ({ ...r, type: words(r.type), status: words(r.status), received: ymd(r.received), expiry: r.expiry ? ymd(r.expiry) : null, original: round2(r.original), held: round2(r.held) }));
        return { key, title: def.title, subtitle: `As at ${todayYmd()}`, rows, totals: tot(rows, ['original', 'held']),
          columns: [{ key: 'securityNumber', label: 'Security' }, { key: 'type', label: 'Type' }, { key: 'issuer', label: 'Issuer' }, { key: 'issuerReference', label: 'Number' }, { key: 'agreementReference', label: 'Agreement' }, { key: 'received', label: 'Received' }, { key: 'expiry', label: 'Expires' }, { key: 'location', label: 'Held at' }, { key: 'status', label: 'Status' }, { key: 'original', label: 'Original', money: true }, { key: 'held', label: 'Held', money: true }] };
      }
      case 'forecast_vs_actual': {
        const a = await this.insight.actualVsForecast(council, { planId });
        const rows = a.rows.map((r: any) => ({ ...r, toDate: r.toDate ? 'Year to date' : '' }));
        return { key, title: def.title, subtitle: a.snapshot ? `Forecast saved ${a.snapshot.savedOn}: ${a.snapshot.label}` : 'No forecast has been saved yet', rows, totals: tot(rows, ['actual', 'forecast', 'variance']),
          columns: [{ key: 'financialYear', label: 'Year' }, { key: 'toDate', label: '' }, { key: 'forecast', label: 'Forecast', money: true }, { key: 'actual', label: 'Actual', money: true }, { key: 'variance', label: 'Actual less forecast', money: true }] };
      }
      case 'reconciliation': {
        const plans = await this.q<any>(council, `SELECT id FROM property.contribution_plan WHERE is_active${planId ? ' AND id=$1' : ''} ORDER BY code`, planId ? [planId] : []);
        const rows: any[] = [];
        for (const p of plans) {
          const r = await this.t1.reconcile(council, { planId: p.id, from, to });
          rows.push({ planCode: r.plan.code, account: r.plan.reserveAccountCode || 'Not set', register: r.registerTotal, t1: r.t1Total, difference: r.difference,
            matched: r.matched, matchedVariance: r.matchedVariance, exceptions: r.exceptions.length, result: r.reconciled ? 'Reconciled' : r.note ? 'No account' : 'Exceptions' });
        }
        return { key, title: def.title, subtitle: sub, rows, totals: tot(rows, ['register', 't1', 'difference', 'matchedVariance']),
          columns: [{ key: 'planCode', label: 'Plan' }, { key: 'account', label: 'Reserve account' }, { key: 'register', label: 'Register movement', money: true }, { key: 't1', label: 'TechnologyOne movement', money: true }, { key: 'difference', label: 'Difference', money: true }, { key: 'matched', label: 'Matched' }, { key: 'matchedVariance', label: 'Variance after matching', money: true }, { key: 'exceptions', label: 'Exceptions' }, { key: 'result', label: 'Result' }] };
      }
    }
    throw new NotFoundException('There is no contributions report by that name.');
  }

  async xlsx(council: string, key: string, q: any) {
    const r = await this.run(council, key, q);
    const body = r.rows.map((row) => r.columns.map((c) => (row[c.key] == null ? null : c.money ? Number(row[c.key]) : row[c.key])));
    if (r.totals) body.push([], r.columns.map((c, i) => (i === 0 ? 'Total' : c.money && r.totals![c.key] != null ? r.totals![c.key] : null)));
    return { name: `${key}-${todayYmd()}.xlsx`, buf: buildXlsx([{ name: r.title.slice(0, 31), columns: r.columns.map((c) => ({ header: c.label })), rows: body }]) };
  }

  async html(council: string, key: string, q: any): Promise<string> {
    const r = await this.run(council, key, q);
    const councilName = (await this.q<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'Council';
    const T = printTheme(await this.brand.tokens(council));
    const cell = (c: any, v: any) => (c.money ? (v == null ? '' : money(v)) : esc(v ?? ''));
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.title)}</title><style>
      body{font-family:Arial,sans-serif;color:#222;margin:28px;font-size:12px} h1{color:${T.brand};font-size:18px;margin:0 0 4px}
      .sub{color:#666;margin-bottom:12px} table{width:100%;border-collapse:collapse} th{text-align:left;font-size:10.5px;color:#555;border-bottom:2px solid ${T.edge};padding:5px}
      td{padding:5px;border-bottom:1px solid ${T.edge}} .r{text-align:right} tfoot td{font-weight:700;border-top:2px solid ${T.brand}} @media print{body{margin:0}}</style></head><body>
      <h1>${esc(councilName)}: ${esc(r.title)}</h1><div class="sub">${esc(r.subtitle || '')}</div>
      <table><thead><tr>${r.columns.map((c) => `<th${c.money ? ' class="r"' : ''}>${esc(c.label)}</th>`).join('')}</tr></thead>
      <tbody>${r.rows.map((row) => `<tr>${r.columns.map((c) => `<td${c.money ? ' class="r"' : ''}>${cell(c, row[c.key])}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${r.columns.length}">Nothing to report.</td></tr>`}</tbody>
      ${r.totals ? `<tfoot><tr>${r.columns.map((c, i) => `<td${c.money ? ' class="r"' : ''}>${i === 0 ? 'Total' : c.money && r.totals![c.key] != null ? money(r.totals![c.key]) : ''}</td>`).join('')}</tr></tfoot>` : ''}</table>
      ${r.note ? `<p class="sub">${esc(r.note)}</p>` : ''}${printButton(T)}</body></html>`;
  }

  /** Email this report on a schedule: a scheduled report on its published list,
   *  sent to the officers chosen (the caller by default), run with each one's
   *  own permissions. */
  async schedule(council: string, user: any, key: string, dto: any) {
    const def = REPORTS[key];
    if (!def) throw new NotFoundException('There is no contributions report by that name.');
    const recipients = Array.isArray(dto?.recipients) && dto.recipients.length ? dto.recipients : user?.id ? [user.id] : [];
    if (!recipients.length) throw new BadRequestException('Choose who it is sent to.');
    return this.schedules.save(council, user, {
      name: String(dto?.name || def.title).slice(0, 120), queryKey: def.list, frequency: dto?.frequency || 'monthly',
      dayOfMonth: dto?.dayOfMonth ?? 1, dayOfWeek: dto?.dayOfWeek ?? 1, hour: dto?.hour ?? 7, format: dto?.format || 'xlsx', recipients,
    });
  }

  // ===========================================================================
  // DC-15: who changed what, and when, on one record
  // ===========================================================================
  async history(council: string, kind: string, id: string) {
    const h = HISTORY[kind];
    if (!h) throw new NotFoundException('There is no history for that kind of record.');
    if (!isUuid(id)) throw new NotFoundException('That record does not exist.');
    const p: any[] = [h.main, id];
    const ors = [`(a.entity_table=$1 AND a.record_id=$2)`];
    for (const c of h.children) {
      p.push(c.table, c.fk);
      ors.push(`(a.entity_table=$${p.length - 1} AND (a.new_data->>$${p.length}=$2 OR a.old_data->>$${p.length}=$2))`);
    }
    const rows = await this.q<any>(council,
      `SELECT a.id, a.entity_table AS "table", a.record_id AS "recordId", a.action, a.changed_at AS "changedAt",
              a.changed_by AS "userId", u.display_name AS "userName", a.old_data AS before, a.new_data AS after, a.changed_keys AS keys
         FROM audit.audit_log a LEFT JOIN platform.app_user u ON u.id=a.changed_by
        WHERE a.entity_schema='property' AND (${ors.join(' OR ')})
        ORDER BY a.changed_at DESC, a.id DESC LIMIT 500`, p);
    const show = (v: any) => (v == null ? null : typeof v === 'string' ? v : JSON.stringify(v));
    return rows.map((r) => {
      const keys: string[] = r.action === 'update' ? (r.keys || []).filter((k: string) => !NOISE.has(k))
        : Object.keys((r.action === 'delete' ? r.before : r.after) || {}).filter((k) => !NOISE.has(k) && k !== 'id' && ((r.action === 'delete' ? r.before : r.after) || {})[k] != null);
      return {
        id: Number(r.id), table: r.table, recordId: r.recordId, action: r.action, changedAt: r.changedAt,
        user: r.userName || (r.userId ? 'Unknown user' : 'System'),
        changes: keys.slice(0, 40).map((k) => ({ field: k, before: r.action === 'insert' ? null : show(r.before?.[k]), after: r.action === 'delete' ? null : show(r.after?.[k]) })),
      };
    }).filter((r) => r.action !== 'update' || r.changes.length);
  }
}

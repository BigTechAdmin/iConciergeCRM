import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * THE AUDIT TRAIL: enquiry, export, formatted reports and the integrity check.
 *
 * Requirements WP04.13 (system-wide audit enquiry with export), WP04.14 to
 * WP04.16 (formatted AP, purchasing approvals and payroll audit reports), WF-G2
 * (audit export, exports logged) and BR-15 (append-only, hash-chained). The
 * storage half is migration 0326; this is the reading half.
 *
 * Every export and every integrity check is written to audit.audit_access, so
 * the question "who took a copy of the audit trail, and of what" has an answer.
 * ========================================================================== */

/** The formatted reports. Each is a fixed set of audited tables, so a report
 *  means the same thing at every council and in every year. */
export const AUDIT_REPORTS: Record<string, { title: string; tables: string[]; covers: string }> = {
  ap: {
    title: 'Accounts payable audit report',
    tables: ['ap_creditor', 'held_change', 'ap_creditor_category', 'ap_invoice', 'ap_invoice_line', 'ap_payment', 'ap_allocation', 'ap_transaction'],
    covers: 'Suppliers (including bank details), supplier categories, supplier invoices and their lines, payments, allocations and transactions.',
  },
  purchasing: {
    title: 'Purchasing approvals audit report',
    tables: ['purchase_requisition', 'purchase_requisition_line', 'purchase_order', 'purchase_order_line', 'goods_receipt', 'goods_receipt_line', 'approval_request', 'approval_kind', 'approval_delegation', 'procurement_settings', 'procurement_tender', 'procurement_tender_response', 'procurement_contract'],
    covers: 'Requisitions, purchase orders and their first and second approvals, goods receipts, approval requests, tenders, procurement contracts and the purchasing thresholds themselves.',
  },
  /* WP04.04: the journals, who prepared each and who approved it, the chart
     they were posted to, the periods and the finance controls. */
  journals: {
    title: 'Journals and general ledger audit report',
    tables: ['gl_journal', 'gl_entry', 'gl_account', 'gl_cost_centre', 'gl_period', 'gl_standing_journal', 'gl_budget', 'gl_posting_rule', 'gl_commitment'],
    covers: 'Journals (with the preparer and the approver of each), their lines, the chart of accounts, cost centres, periods opened and closed, standing journals, budgets and posting rules.',
  },
  /* Who can do what: roles, who holds them, the roles lent for a while, and the
     accounts a role may journal to. */
  access: {
    title: 'Access and permissions audit report',
    tables: ['app_role', 'app_user', 'access_grant', 'role_gl_scope', 'access_review'],
    covers: 'Roles and their permissions, users and the role each holds, temporary access lent to somebody acting in another role, the account ranges a role is limited to, and every access review and its outcome.',
  },
  /* BTC-SPEC-DC-01 DC-15: every developer contributions table carries the
     trigger from migration 0461, and this is the formatted report over them. */
  contributions: {
    title: 'Developer contributions audit report',
    tables: ['contribution_plan', 'contribution_rate', 'contribution_levy', 'contribution_expenditure', 'contribution_work', 'contribution_interest',
      'contribution_index', 'contribution_wik', 'contribution_settings', 'contribution_levy_arrangement', 'contribution_refund',
      'planning_agreement', 'planning_agreement_party', 'planning_agreement_plan', 'planning_agreement_obligation', 'contribution_security',
      'contribution_security_event', 'infrastructure_project', 'infrastructure_project_funding', 'infrastructure_project_spend',
      'contribution_t1_settings', 'contribution_t1_receipt', 'contribution_levy_proposal', 'contribution_alert_setting'],
    covers: 'Contribution plans and rates, levies (raised, paid, waived, deferred and refunded), expenditure, the works schedule, interest, indexation, works in kind, planning agreements and their obligations, securities and every release or call, infrastructure projects and their funding, the TechnologyOne interface and the alert settings.',
  },
  /* Community grants (build 42): every score and change, eligibility, moderation, decisions and payments. */
  community_grants: {
    title: 'Community grants audit report',
    tables: ['cgrant_program', 'cgrant_round', 'cgrant_round_category', 'cgrant_criterion', 'cgrant_panel_member', 'cgrant_application',
      'cgrant_assignment', 'cgrant_score', 'cgrant_award', 'cgrant_milestone', 'cgrant_report', 'cgrant_org_member'],
    covers: 'Grant programs and rounds with their budgets and criteria, the assessment panel, applications, eligibility decisions, assessor declarations and every score and change to one, moderation, recommendations and decisions, awards, milestone payments, progress reports and acquittals, and the members of applicant organisations.',
  },
  /* Bookings (build 43): fleet drivers and keys, sportsground seasons, internal rooms and library loans. */
  bookings_43: {
    title: 'Fleet, sportsground, room and library bookings audit report',
    tables: ['fleet_settings', 'fleet_driver', 'fleet_key_event', 'sg_season', 'sg_season_ground', 'sg_application', 'sg_team', 'sg_allocation', 'sg_ground_condition', 'room_booking', 'library_settings', 'library_item', 'library_loan'],
    covers: 'The register of drivers and every licence verification, key cabinet and manual key events, sportsground seasons with their grounds, club applications, every allocation and issue, ground condition records, internal room bookings with check-in and release, and library loan settings, items and loans.',
  },
  /* Surveys and sub-brands (build 44). Responses and answers are not audited row by row: they are the respondents' words, kept in their own tables. */
  surveys_44: {
    title: 'Surveys and sub-brands audit report',
    tables: ['sub_brand', 'sub_brand_admin', 'svy_settings', 'svy_survey', 'svy_page', 'svy_question', 'svy_library_question', 'svy_trigger', 'svy_invitation'],
    covers: 'Every sub-brand and change to its livery and sender, who was made a brand\'s only manager, survey settings, every survey, page and question with its logic and translations, the question library, triggers, and every invitation with its outcome.',
  },
  /* Signatures, form processing, mail-out approval and identity providers (build 45). */
  signing_45: {
    title: 'Signatures, mail-out approval and sign-in providers audit report',
    tables: ['sign_settings', 'sign_request', 'sign_party', 'community_campaign_comment', 'email_suppression'],
    covers: 'Signing settings, every document sent for signature with each party, when they signed or declined and the hashes, every mail-out submission, approval, return and test, and every address suppressed or released. Identity provider changes are in the platform audit.',
  },
  payroll: {
    title: 'Payroll audit report',
    tables: ['employee', 'position', 'held_change', 'pay_run', 'award_rule', 'payg_coefficient', 'timesheet', 'timesheet_cost'],
    covers: 'Employee master records (including pay rates and bank details), positions, pay runs and their approval, award rules, PAYG coefficients and timesheets.',
  },
};

/** Columns never shown in full in an audit report, whoever is reading it. */
const MASK = /(bsb|account_number|account_no|bank_account|tfn|tax_file|card_number|password|secret|token|api_key)/i;
/** Housekeeping columns that change on every save and say nothing. */
const NOISE = new Set(['updated_at', 'updated_by', 'created_at', 'created_by', 'row_version']);

function show(key: string, v: any): string {
  if (v === null || v === undefined) return '(empty)';
  let s = typeof v === 'string' ? v : JSON.stringify(v);
  if (MASK.test(key) && s.length > 3) s = '•••' + s.slice(-3);
  return s.length > 120 ? s.slice(0, 117) + '...' : s;
}

/** One line a person can read: what changed, from what, to what. */
export function describeChange(action: string, oldData: any, newData: any, changedKeys: string[] | null): string {
  if (action === 'insert') {
    const keys = Object.keys(newData || {}).filter((k) => !NOISE.has(k) && k !== 'id' && newData[k] !== null).slice(0, 8);
    return 'Created' + (keys.length ? ': ' + keys.map((k) => `${k} ${show(k, newData[k])}`).join('; ') : '');
  }
  if (action === 'delete') {
    const keys = Object.keys(oldData || {}).filter((k) => !NOISE.has(k) && k !== 'id' && oldData[k] !== null).slice(0, 8);
    return 'Deleted' + (keys.length ? ': ' + keys.map((k) => `${k} was ${show(k, oldData[k])}`).join('; ') : '');
  }
  const keys = (changedKeys || []).filter((k) => !NOISE.has(k));
  if (!keys.length) return 'Saved with no change to its content';
  return keys.slice(0, 12).map((k) => `${k}: ${show(k, oldData?.[k])} → ${show(k, newData?.[k])}`).join('; ')
    + (keys.length > 12 ? `; and ${keys.length - 12} more` : '');
}

function csvCell(v: any): string {
  const s = v === null || v === undefined ? '' : String(v);
  // A leading = + - @ is a formula to a spreadsheet; an audit export must not run anything.
  const safe = /^[=+\-@]/.test(s) ? "'" + s : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export interface AuditFilter {
  tables?: string[];
  recordId?: string;
  userId?: string;
  action?: string;
  from?: string;
  to?: string;
  q?: string;
}

@Injectable()
export class AuditTrailService {
  constructor(private readonly tenant: TenantService) {}

  private where(f: AuditFilter, params: any[]): string {
    const w: string[] = [];
    if (f.tables?.length) { params.push(f.tables); w.push(`a.entity_table = ANY($${params.length}::text[])`); }
    if (f.recordId) { params.push(String(f.recordId).trim()); w.push(`a.record_id = $${params.length}`); }
    if (f.userId) {
      if (f.userId === 'system') w.push(`a.changed_by IS NULL`);
      else { params.push(f.userId); w.push(`a.changed_by = $${params.length}::uuid`); }
    }
    if (f.action) {
      if (!['insert', 'update', 'delete'].includes(f.action)) throw new BadRequestException('The action must be created, changed or deleted');
      params.push(f.action); w.push(`a.action = $${params.length}`);
    }
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (f.from) { if (!day.test(f.from)) throw new BadRequestException('Give the from date as YYYY-MM-DD'); params.push(f.from); w.push(`a.changed_at >= ($${params.length}::date)::timestamp AT TIME ZONE 'Australia/Sydney'`); }
    if (f.to) { if (!day.test(f.to)) throw new BadRequestException('Give the to date as YYYY-MM-DD'); params.push(f.to); w.push(`a.changed_at < (($${params.length}::date) + 1)::timestamp AT TIME ZONE 'Australia/Sydney'`); }
    if (f.q) { params.push(`%${String(f.q).trim()}%`); w.push(`(a.old_data::text ILIKE $${params.length} OR a.new_data::text ILIKE $${params.length})`); }
    return w.length ? 'WHERE ' + w.join(' AND ') : '';
  }

  private async rows(council: string, f: AuditFilter, limit: number, offset: number) {
    const params: any[] = [];
    const where = this.where(f, params);
    params.push(limit, offset);
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id, a.chain_seq AS "sequence", a.entity_schema AS "schema", a.entity_table AS "table",
              a.record_id AS "recordId", a.action, a.changed_at AS "changedAt",
              a.changed_by AS "userId", u.display_name AS "userName",
              a.old_data AS "before", a.new_data AS "after", a.changed_keys AS "changedKeys",
              (a.chain_seq IS NOT NULL) AS sealed, (a.redacted_at IS NOT NULL) AS redacted
         FROM audit.audit_log a
         LEFT JOIN platform.app_user u ON u.id = a.changed_by
        ${where}
        ORDER BY a.changed_at DESC, a.id DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return rows.map((r) => ({
      id: Number(r.id), sequence: r.sequence == null ? null : Number(r.sequence),
      schema: r.schema, table: r.table, recordId: r.recordId, action: r.action, changedAt: r.changedAt,
      userId: r.userId, userName: r.userName || (r.userId ? 'Unknown user' : 'System'),
      change: describeChange(r.action, r.before, r.after, r.changedKeys),
      sealed: r.sealed, redacted: r.redacted,
    }));
  }

  private async count(council: string, f: AuditFilter): Promise<number> {
    const params: any[] = [];
    const where = this.where(f, params);
    return Number((await this.tenant.query<any>(council, `SELECT count(*)::bigint AS n FROM audit.audit_log a ${where}`, params))[0]?.n || 0);
  }

  /** WP04.13: the enquiry screen. */
  async enquiry(council: string, f: AuditFilter, limit = 100, offset = 0) {
    const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const off = Math.max(Number(offset) || 0, 0);
    const [rows, total] = await Promise.all([this.rows(council, f, lim, off), this.count(council, f)]);
    return { rows, total, limit: lim, offset: off };
  }

  /** One record's whole history, oldest first, for a drill-down. */
  async recordHistory(council: string, table: string, recordId: string) {
    if (!table || !recordId) throw new BadRequestException('Name the table and the record');
    const rows = await this.rows(council, { tables: [table], recordId }, 500, 0);
    return rows.reverse();
  }

  /** The tables that appear in the trail, with how many rows each, for the filter. */
  async tables(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT entity_table AS "table", count(*)::bigint AS rows, max(changed_at) AS "lastChange"
         FROM audit.audit_log GROUP BY entity_table ORDER BY entity_table`);
    return rows.map((r) => ({ table: r.table, rows: Number(r.rows), lastChange: r.lastChange }));
  }

  /** The people who appear in the trail, for the filter. */
  async users(council: string) {
    return this.tenant.query(council,
      `SELECT u.id, u.display_name AS name, u.username FROM platform.app_user u
        WHERE EXISTS (SELECT 1 FROM audit.audit_log a WHERE a.changed_by = u.id)
        ORDER BY u.display_name`);
  }

  private async logAccess(council: string, userId: string | null, kind: string, detail: any, rowCount: number | null) {
    await this.tenant.query(council,
      `INSERT INTO audit.audit_access (user_id, kind, detail, row_count) VALUES ($1,$2,$3,$4)`,
      [userId, kind, JSON.stringify(detail || {}), rowCount]);
  }

  private toCsv(rows: any[]): string {
    const head = ['Sequence', 'When (Sydney)', 'Who', 'Table', 'Record', 'Action', 'What changed', 'Sealed', 'Redacted under a privacy erasure'];
    const lines = [head.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push([
        r.sequence ?? '', new Date(r.changedAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' }),
        r.userName, r.table, r.recordId, r.action === 'insert' ? 'Created' : r.action === 'delete' ? 'Deleted' : 'Changed',
        r.change, r.sealed ? 'Yes' : 'Not yet', r.redacted ? 'Yes' : '',
      ].map(csvCell).join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }

  /** WP04.13 / WF-G2: the export, which is itself recorded. */
  async exportCsv(council: string, userId: string | null, f: AuditFilter) {
    const rows = await this.rows(council, f, 50000, 0);
    await this.logAccess(council, userId, 'enquiry_export', { filter: f }, rows.length);
    return this.toCsv(rows);
  }

  /** WP04.14 to WP04.16: the formatted reports. */
  async report(council: string, key: string, f: { from?: string; to?: string; userId?: string }, limit = 500) {
    const def = AUDIT_REPORTS[key];
    if (!def) throw new NotFoundException('There is no audit report by that name');
    const filter: AuditFilter = { tables: def.tables, from: f.from, to: f.to, userId: f.userId };
    const rows = await this.rows(council, filter, Math.min(Math.max(Number(limit) || 500, 1), 5000), 0);
    const total = await this.count(council, filter);
    const byTable: Record<string, number> = {};
    for (const t of def.tables) byTable[t] = 0;
    const counts = await this.tenant.query<any>(council,
      `SELECT entity_table AS t, count(*)::int AS n FROM audit.audit_log WHERE entity_table = ANY($1::text[]) GROUP BY entity_table`, [def.tables]);
    for (const c of counts) byTable[c.t] = c.n;
    return { key, title: def.title, covers: def.covers, tables: def.tables, from: f.from || null, to: f.to || null, total, rows, allTimeByTable: byTable };
  }

  async reportCsv(council: string, userId: string | null, key: string, f: { from?: string; to?: string; userId?: string }) {
    const def = AUDIT_REPORTS[key];
    if (!def) throw new NotFoundException('There is no audit report by that name');
    const rows = await this.rows(council, { tables: def.tables, from: f.from, to: f.to, userId: f.userId }, 50000, 0);
    await this.logAccess(council, userId, 'report_export', { report: key, from: f.from || null, to: f.to || null }, rows.length);
    return `${csvCell(def.title)}\r\n${csvCell('Covers: ' + def.covers)}\r\n${csvCell(`Period: ${f.from || 'the start of the trail'} to ${f.to || 'today'}`)}\r\n\r\n` + this.toCsv(rows);
  }

  /** WF-H9: sign-in, sign-out and failed sign-in events for a period, as CSV, for an auditor. */
  async signInsCsv(council: string, userId: string | null, f: { from?: string; to?: string; q?: string; privileged?: boolean }) {
    const params: any[] = []; const where: string[] = [];
    if (f.from) { params.push(f.from); where.push(`at >= $${params.length}::date`); }
    if (f.to) { params.push(f.to); where.push(`at < $${params.length}::date + 1`); }
    if (f.q) { params.push(`%${f.q}%`); where.push(`login_name ILIKE $${params.length}`); }
    // WF-H8: privileged access on its own. A privileged account is one whose role
    // holds everything, any administration permission, or sealing the audit trail.
    if (f.privileged) where.push(`user_id IN (SELECT u.id FROM platform.app_user u JOIN platform.app_role r ON r.id = u.role_id
      WHERE '*' = ANY(r.permissions) OR 'audit.admin' = ANY(r.permissions) OR EXISTS (SELECT 1 FROM unnest(r.permissions) p WHERE p LIKE 'admin.%'))`);
    const rows = await this.tenant.query<any>(council,
      `SELECT at, login_name, full_name, event, ip, user_agent FROM platform.login_event
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY at LIMIT 200000`, params);
    await this.logAccess(council, userId, 'signin_export', { from: f.from || null, to: f.to || null, q: f.q || null, privileged: !!f.privileged }, rows.length);
    const label: Record<string, string> = { login: 'Sign in', logout: 'Sign out', login_failed: 'Failed sign in' };
    const lines = [['When (UTC)', 'Login name', 'User', 'Event', 'IP address', 'Browser'].map(csvCell).join(',')];
    for (const r of rows) lines.push([r.at instanceof Date ? r.at.toISOString() : r.at, r.login_name, r.full_name, label[r.event] || r.event, r.ip, r.user_agent].map(csvCell).join(','));
    return `${csvCell(f.privileged ? 'Sign-in and sign-out events of privileged accounts' : 'Sign-in and sign-out events')}\r\n${csvCell(`Period: ${f.from || 'the start of the log'} to ${f.to || 'today'}`)}\r\n\r\n` + lines.join('\r\n') + '\r\n';
  }

  /** BR-15: walk the whole chain. Recorded, because checking is itself an act an auditor may want to see. */
  async integrity(council: string, userId: string | null) {
    const r = (await this.tenant.query<any>(council, `SELECT audit.verify() AS v`))[0]?.v || {};
    const seals = await this.tenant.query<any>(council,
      `SELECT sealed_at AS "sealedAt", from_seq AS "fromSeq", to_seq AS "toSeq", head_hash AS "headHash"
         FROM audit.audit_seal ORDER BY id DESC LIMIT 10`);
    await this.logAccess(council, userId, 'integrity_check', { ok: r.ok, lastSeq: r.lastSeq }, null);
    return { ...r, recentSeals: seals.map((s) => ({ ...s, fromSeq: Number(s.fromSeq), toSeq: Number(s.toSeq) })) };
  }

  /** Seal now rather than at the next maintenance tick. */
  async sealNow(council: string, userId: string | null) {
    const n = Number((await this.tenant.query<any>(council, `SELECT audit.seal(100000) AS n`))[0]?.n || 0);
    await this.logAccess(council, userId, 'seal', {}, n);
    return { sealed: n };
  }

  /** Who exported or checked the trail. */
  async accessLog(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT x.id, x.at, x.kind, x.detail, x.row_count AS "rowCount", u.display_name AS "userName"
         FROM audit.audit_access x LEFT JOIN platform.app_user u ON u.id = x.user_id
        ORDER BY x.at DESC, x.id DESC LIMIT 200`);
    return rows.map((r) => ({ ...r, id: Number(r.id) }));
  }

  listReports() {
    return Object.entries(AUDIT_REPORTS).map(([key, d]) => ({ key, title: d.title, covers: d.covers, tables: d.tables }));
  }
}

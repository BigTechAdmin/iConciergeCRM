import { prepareLines, checkValueBalance, saveTracking, copyTracking, trackingOf } from './tracking';
import { Injectable, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { NONE, resolveAccountString } from './account-string';
import { ApprovalsService } from '../org/approvals.service';
import { ApprovalAuthorityService } from '../org/approval-authority.service';
import { hasPermission } from '../auth/auth.decorators';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { BrandService } from '../brand/brand.service';
import { printTheme, escPrint } from '../common/print-theme';


import { round2 } from '../common/money';
/**
 * Finance — General Ledger. The council's central double-entry ledger: chart of
 * accounts, manual journals, fiscal periods, budgets, and the financial
 * statements (trial balance, income statement, balance sheet, budget vs actual).
 * The rates module already posts here; AR and AP will too. Every journal must
 * balance (total debits = total credits).
 */
@Injectable()
export class FinanceService {
  constructor(
    private readonly tenant: TenantService,
    private readonly brand: BrandService,
    private readonly approvals: ApprovalsService,
    private readonly authority: ApprovalAuthorityService,
  ) {}

  // ===========================================================================
  //  FINANCE CONTROLS (WP04.02, WP04.04, WP04.18)
  // ===========================================================================

  /** The council's journal approval rule, and the account ranges the signed-in
   *  officer is held to (null when they are not limited). */
  async controls(council: string, user: string | null) {
    const row = (await this.tenant.query<any>(council,
      `SELECT settings->'financeControls' AS s, platform.user_gl_scope($1::uuid) AS scope
         FROM platform.council ORDER BY created_at LIMIT 1`, [user && /^[0-9a-f-]{36}$/i.test(user) ? user : null]))[0];
    return { ...this.readControls(row?.s), myAccountRanges: row?.scope || null };
  }

  private readControls(s: any) {
    const mode = s?.journalApproval === 'all' || s?.journalApproval === 'over' ? s.journalApproval : 'off';
    const over = s?.journalApprovalOver != null && Number.isFinite(Number(s.journalApprovalOver)) ? Number(s.journalApprovalOver) : null;
    return { journalApproval: mode as 'off' | 'all' | 'over', journalApprovalOver: mode === 'over' ? over : null };
  }

  async saveControls(council: string, user: string | null, body: any) {
    const mode = body?.journalApproval;
    if (!['off', 'all', 'over'].includes(mode)) throw new BadRequestException('Journal approval is off, all, or over an amount.');
    const over = body?.journalApprovalOver;
    if (mode === 'over' && !(Number(over) > 0)) throw new BadRequestException('Say the amount journals at or over need approval.');
    const patch = { journalApproval: mode, journalApprovalOver: mode === 'over' ? round2(Number(over)) : null };
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE platform.council
          SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{financeControls}',
                COALESCE(settings->'financeControls','{}'::jsonb) || $1::jsonb, true)`,
      [JSON.stringify(patch)]));
    return this.controls(council, user);
  }

  /** Does a journal of this value have to be approved before it posts? */
  private async journalNeedsApproval(c: PoolClient, total: number): Promise<boolean> {
    const s = this.readControls((await c.query(`SELECT settings->'financeControls' AS s FROM platform.council ORDER BY created_at LIMIT 1`)).rows[0]?.s);
    if (s.journalApproval === 'all') return true;
    if (s.journalApproval === 'over') return s.journalApprovalOver != null && total >= s.journalApprovalOver;
    return false;
  }

  /**
   * ACCOUNT RANGES (WP04.02). A role can be limited to journals on accounts
   * whose code starts with one of its ranges. The refusal names the account,
   * so the officer knows which line to take out rather than which rule they
   * broke. Applies to journals an officer prepares (manual, batch, standing
   * templates), not to the postings a subledger makes on their behalf.
   */
  private async assertAccountRanges(c: PoolClient, user: string | null, accountIds: string[]) {
    if (!user || !/^[0-9a-f-]{36}$/i.test(user)) return;
    const scope: string[] | null = (await c.query(`SELECT platform.user_gl_scope($1::uuid) AS s`, [user])).rows[0]?.s || null;
    if (!scope) return;
    const accts = (await c.query(`SELECT code, name FROM property.gl_account WHERE id = ANY($1::uuid[])`, [accountIds])).rows;
    const outside = accts.filter((a: any) => !scope.some((p) => String(a.code).startsWith(p)));
    if (outside.length) {
      throw new ForbiddenException(`Your access is limited to accounts starting ${scope.join(', ')}, so you cannot put ${outside.map((a: any) => `${a.code} ${a.name}`).join(', ')} on a journal. Ask somebody who looks after that account.`);
    }
  }

  /**
   * HOLD A JOURNAL FOR APPROVAL (WP04.04, WP04.18). The journal is written as
   * a draft, so it reaches no balance and no report, and a request is raised
   * in the same transaction, routed by value: the first position up the
   * preparer's line whose financial delegation covers the total. The approver
   * cannot be the person who prepared it, whatever the council's raise and
   * approve setting says.
   */
  private async holdForApproval(c: PoolClient, council: string, user: string | null, journalIds: string[], what: string, total: number) {
    const actor = await this.authority.actorEmployee(c, user);
    if (!actor.id) {
      throw new BadRequestException('Journals here are approved before they post, and they are routed from the preparer\'s position. Your sign-in is not linked to a staff profile, so this one has nowhere to go. Ask an administrator to link your account to your employee record (People, Staff).');
    }
    const raised = await this.approvals.raiseWithin(c, council, user, {
      kind: 'journal', title: what, amount: total, requesterEmployeeId: actor.id,
      detail: `Prepared by ${actor.name || 'the preparer'}. It posts when it is approved.`,
    });
    await c.query(
      `UPDATE property.gl_journal SET approval_id=$2, approval_status='pending' WHERE id = ANY($1::uuid[])`,
      [journalIds, raised.result.id]);
    return raised;
  }

  /** The preparer withdraws a journal waiting for approval. */
  async withdrawJournal(council: string, user: string | null, id: string, reason: string | undefined, perms: string[] = []) {
    const why = (reason || '').trim();
    if (!why) throw new BadRequestException('Please say why the journal is being withdrawn.');
    return this.tenant.withUser(council, user, async (c) => {
      const j = (await c.query(`SELECT id, journal_number, status, approval_status, approval_id, prepared_by FROM property.gl_journal WHERE id::text=$1 FOR UPDATE`, [id])).rows[0];
      if (!j) throw new NotFoundException('Journal not found');
      if (j.status !== 'draft' || j.approval_status !== 'pending') throw new BadRequestException('Only a journal waiting for approval can be withdrawn.');
      if (j.prepared_by !== user && !hasPermission(perms, 'finance.admin')) throw new ForbiddenException('Only the officer who prepared this journal can withdraw it.');
      await c.query(`UPDATE property.gl_journal SET approval_status='withdrawn' WHERE approval_id=$1 AND status='draft'`, [j.approval_id]);
      if (j.approval_id) await this.approvals.withdrawWithin(c, j.approval_id, user, why);
      return { ok: true, journalNumber: j.journal_number, status: 'withdrawn' };
    });
  }

  // ---- Chart of accounts ----------------------------------------------------
  listAccounts(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, account_type AS "accountType", normal_side AS "normalSide",
              is_control AS "isControl", is_active AS "isActive", parent_code AS "parentCode", sort_order AS "sortOrder", fund
         FROM property.gl_account ORDER BY sort_order, code`);
  }

  // ---- Configurable GL cost-code format (mask) ------------------------------
  async codeFormat(council: string, code = 'GL_COST_CODE') {
    const r = (await this.tenant.query<any>(council,
      `SELECT code, name, separator, segments, enforce, is_active AS "isActive" FROM meta.code_format WHERE code=$1`, [code]))[0];
    return r || { code, name: 'General Ledger Cost Code', separator: '-', segments: [], enforce: false, isActive: true };
  }
  async saveCodeFormat(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const code = dto.code || 'GL_COST_CODE';
      const segs = Array.isArray(dto.segments) ? dto.segments.filter((s: any) => s?.name && Number(s.width) > 0)
        .map((s: any) => ({ name: String(s.name), width: Number(s.width), kind: ['numeric', 'alpha', 'alnum'].includes(s.kind) ? s.kind : 'numeric' })) : [];
      await c.query(
        `INSERT INTO meta.code_format (code, name, separator, segments, enforce, is_active)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, separator=EXCLUDED.separator, segments=EXCLUDED.segments, enforce=EXCLUDED.enforce, is_active=EXCLUDED.is_active`,
        [code, dto.name || 'General Ledger Cost Code', dto.separator ?? '-', JSON.stringify(segs), !!dto.enforce, dto.isActive !== false]);
      return { ok: true, example: this.formatExample(dto.separator ?? '-', segs) };
    });
  }
  /** A sample code for a given format (for the live preview). */
  private formatExample(separator: string, segments: any[]): string {
    const sample = (kind: string, w: number) => (kind === 'alpha' ? 'A'.repeat(w) : kind === 'alnum' ? ('A9'.repeat(w)).slice(0, w) : '0'.repeat(w - 1) + '1');
    return segments.map((s) => sample(s.kind, s.width)).join(separator || '');
  }
  /** Validate a code against a format. Returns null if OK, else a message. */
  private checkCodeFormat(code: string, fmt: any): string | null {
    if (!fmt || !fmt.isActive || !fmt.enforce || !Array.isArray(fmt.segments) || fmt.segments.length === 0) return null;
    const kindOk = (kind: string, part: string) => kind === 'numeric' ? /^\d+$/.test(part) : kind === 'alpha' ? /^[A-Za-z]+$/.test(part) : /^[A-Za-z0-9]+$/.test(part);
    const shape = fmt.segments.map((s: any) => `${s.name}(${s.width})`).join(fmt.separator || '');
    if (fmt.separator) {
      const parts = String(code).split(fmt.separator);
      if (parts.length !== fmt.segments.length) return `Account code must match the cost-code format ${shape}`;
      for (let i = 0; i < parts.length; i++) {
        const s = fmt.segments[i];
        if (parts[i].length !== s.width || !kindOk(s.kind, parts[i])) return `The "${s.name}" segment must be ${s.width} ${s.kind} character(s) — expected format ${shape}`;
      }
    } else {
      const total = fmt.segments.reduce((n: number, s: any) => n + s.width, 0);
      if (String(code).length !== total) return `Account code must be ${total} characters to match the cost-code format ${shape}`;
      let pos = 0;
      for (const s of fmt.segments) { const part = String(code).slice(pos, pos + s.width); if (!kindOk(s.kind, part)) return `The "${s.name}" segment must be ${s.kind} — expected format ${shape}`; pos += s.width; }
    }
    return null;
  }

  async saveAccount(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto.code || !dto.name) throw new BadRequestException('An account needs a code and a name');
      // enforce the council's cost-code format when they've turned it on
      const fmt = (await c.query(`SELECT separator, segments, enforce, is_active AS "isActive" FROM meta.code_format WHERE code='GL_COST_CODE'`)).rows[0];
      const msg = this.checkCodeFormat(String(dto.code).trim(), fmt);
      if (msg) throw new BadRequestException(msg);
      const type = dto.accountType || 'asset';
      const side = dto.normalSide || (['liability', 'income', 'equity'].includes(type) ? 'credit' : 'debit');
      if (dto.id) {
        await c.query(
          `UPDATE property.gl_account SET code=$2, name=$3, account_type=$4, normal_side=$5, is_control=$6, is_active=$7, parent_code=$8, sort_order=$9,
                  fund = CASE WHEN $10::boolean THEN $11 ELSE fund END WHERE id=$1`,
          [dto.id, dto.code, dto.name, type, side, !!dto.isControl, dto.isActive !== false, dto.parentCode || null, dto.sortOrder ?? 100,
           Object.prototype.hasOwnProperty.call(dto, 'fund'), FinanceService.FUNDS.includes(dto.fund) ? dto.fund : null]);
        return { id: dto.id };
      }
      const dup = (await c.query(`SELECT 1 FROM property.gl_account WHERE code=$1`, [dto.code])).rows[0];
      if (dup) throw new BadRequestException(`Account code ${dto.code} already exists`);
      const r = await c.query(
        `INSERT INTO property.gl_account (code, name, account_type, normal_side, is_control, is_active, parent_code, sort_order, fund)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [dto.code, dto.name, type, side, !!dto.isControl, dto.isActive !== false, dto.parentCode || null, dto.sortOrder ?? 100, FinanceService.FUNDS.includes(dto.fund) ? dto.fund : null]);
      return { id: r.rows[0].id };
    });
  }

  async deleteAccount(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const used = (await c.query(`SELECT 1 FROM property.gl_entry WHERE account_id=$1 LIMIT 1`, [id])).rows[0];
      if (used) throw new BadRequestException('This account has transactions and cannot be deleted — deactivate it instead.');
      await c.query(`DELETE FROM property.gl_account WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  // ---- Cost centres / functions ---------------------------------------------
  listCostCentres(council: string) {
    return this.tenant.query(council,
      `SELECT cc.id, cc.code, cc.name, cc.kind, cc.is_active AS "isActive", cc.sort_order AS "sortOrder", cc.legacy_code AS "legacyCode",
              cc.org_unit_id AS "orgUnitId", o.name AS "orgUnit",
              /* Build 58: the unit's level, in the level names of the structure it belongs to. */
              CASE WHEN o.id IS NULL THEN NULL ELSE property.org_level_name(o.structure_id, o.kind) END AS "orgUnitLevel", st.name AS "orgStructure"
         FROM property.gl_cost_centre cc LEFT JOIN property.org_unit o ON o.id = cc.org_unit_id LEFT JOIN property.org_structure st ON st.id = o.structure_id ORDER BY cc.code`);
  }

  /* ---- Build 50: the four-part account number ------------------------------
     Cost Centre-Natural Account-Project-Sub Project. These are what every
     coding screen offers, so a line is entered the same way everywhere. */
  async codingSegments(council: string) {
    const [costCentres, accounts, projects, subProjects] = await Promise.all([
      this.tenant.query(council, `SELECT id, code, name, org_unit_id AS "orgUnitId" FROM property.gl_cost_centre WHERE is_active ORDER BY code`),
      this.tenant.query(council, `SELECT id, code, name, account_type AS "type" FROM property.gl_account WHERE is_active AND NOT is_control ORDER BY code`),
      this.tenant.query(council, `SELECT id, code, name, kind, cost_centre_id AS "costCentreId" FROM property.gl_project WHERE is_active ORDER BY code`),
      this.tenant.query(council, `SELECT s.id, s.code, s.name, s.project_id AS "projectId", p.code AS "projectCode" FROM property.gl_sub_project s JOIN property.gl_project p ON p.id=s.project_id WHERE s.is_active ORDER BY p.code, s.code`),
    ]);
    /* Build 52: what this council calls the four parts. */
    const [n] = await this.tenant.query<any>(council, `SELECT segment1_name AS "costCentre", segment2_name AS account, segment3_name AS project, segment4_name AS "subProject" FROM property.finance_setting WHERE id`).catch(() => [] as any[]);
    const names = n || { costCentre: 'Cost Centre', account: 'Natural Account', project: 'Project', subProject: 'Sub Project' };
    return { format: '9999-9999-9999-9999', none: NONE, names, costCentres, accounts, projects, subProjects };
  }
  async checkAccountString(council: string, text: string) {
    return this.tenant.withUser(council, null, async (c) => {
      try {
        const r = await resolveAccountString(c, text);
        const names = (await c.query(
          `SELECT (SELECT name FROM property.gl_cost_centre WHERE id=$1) AS cc, (SELECT name FROM property.gl_account WHERE id=$2) AS acct,
                  (SELECT name FROM property.gl_project WHERE id=$3) AS proj, (SELECT name FROM property.gl_sub_project WHERE id=$4) AS sub`,
          [r.costCentreId, r.accountId, r.projectId, r.subProjectId])).rows[0];
        return { valid: true, text: r.text, costCentreId: r.costCentreId, accountId: r.accountId, projectId: r.projectId, subProjectId: r.subProjectId,
                 names: { costCentre: names.cc, account: names.acct, project: names.proj, subProject: names.sub } };
      } catch (e: any) { return { valid: false, message: e.message }; }
    });
  }
  /** A line's project and sub project, by id or by code, checked against each other. */
  async projectCoding(c: any, l: any): Promise<{ projectId: string | null; subProjectId: string | null }> {
    let projectId: string | null = l.projectId || null, subProjectId: string | null = l.subProjectId || null;
    const pc = String(l.projectCode ?? '').trim(), sc = String(l.subProjectCode ?? '').trim();
    if (!projectId && pc && pc !== NONE) {
      projectId = (await c.query(`SELECT id FROM property.gl_project WHERE code=$1`, [pc.padStart(4, '0')])).rows[0]?.id || null;
      if (!projectId) throw new BadRequestException(`There is no project ${pc}.`);
    }
    if (!subProjectId && sc && sc !== NONE) {
      if (!projectId) throw new BadRequestException('A sub project belongs to a project: give the project as well.');
      subProjectId = (await c.query(`SELECT id FROM property.gl_sub_project WHERE project_id=$1 AND code=$2`, [projectId, sc.padStart(4, '0')])).rows[0]?.id || null;
      if (!subProjectId) throw new BadRequestException(`That project has no sub project ${sc}.`);
    }
    if (subProjectId) {
      const owner = (await c.query(`SELECT project_id FROM property.gl_sub_project WHERE id=$1`, [subProjectId])).rows[0]?.project_id;
      if (!owner) throw new BadRequestException('That sub project does not exist.');
      if (projectId && owner !== projectId) throw new BadRequestException('That sub project belongs to a different project.');
      projectId = owner;
    }
    return { projectId, subProjectId };
  }
  async listProjects(council: string) {
    const projects = await this.tenant.query<any>(council,
      `SELECT p.id, p.code, p.name, p.kind, p.status, p.is_active AS "isActive", p.cost_centre_id AS "costCentreId", cc.code AS "costCentre",
              p.infrastructure_project_id AS "infrastructureProjectId", ip.name AS "infrastructureProject", p.job_id AS "jobId", j.job_number AS "jobNumber",
              p.responsible_user_id AS "responsibleUserId", u.display_name AS "responsibleOfficer", p.approved_budget AS "approvedBudget",
              p.start_date AS "startDate", p.end_date AS "endDate", p.notes, p.capital_category AS "capitalCategory", p.funding_source AS "fundingSource", p.status_comment AS "statusComment",
              COALESCE((SELECT sum(e.debit - e.credit) FROM property.gl_entry e JOIN property.gl_journal jn ON jn.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
                         WHERE e.project_id=p.id AND jn.status <> 'draft' AND a.account_type IN ('expense','asset')), 0)::numeric AS "spentToDate",
              COALESCE((SELECT sum(m.amount) FROM property.gl_commitment m WHERE m.project_id=p.id AND m.status='open'), 0)::numeric AS committed
         FROM property.gl_project p LEFT JOIN property.gl_cost_centre cc ON cc.id=p.cost_centre_id LEFT JOIN property.infrastructure_project ip ON ip.id=p.infrastructure_project_id
         LEFT JOIN property.job j ON j.id=p.job_id LEFT JOIN platform.app_user u ON u.id=p.responsible_user_id ORDER BY p.code`);
    const subs = await this.tenant.query<any>(council,
      `SELECT s.id, s.project_id AS "projectId", s.code, s.name, s.kind, s.approved_budget AS "approvedBudget", s.is_active AS "isActive",
              COALESCE((SELECT sum(e.debit - e.credit) FROM property.gl_entry e JOIN property.gl_journal jn ON jn.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
                         WHERE e.sub_project_id=s.id AND jn.status <> 'draft' AND a.account_type IN ('expense','asset')), 0)::numeric AS "spentToDate"
         FROM property.gl_sub_project s ORDER BY s.code`);
    return projects.map((p) => ({ ...p, approvedBudget: p.approvedBudget == null ? null : Number(p.approvedBudget), spentToDate: Number(p.spentToDate), committed: Number(p.committed),
      subProjects: subs.filter((s) => s.projectId === p.id).map((s) => ({ ...s, approvedBudget: s.approvedBudget == null ? null : Number(s.approvedBudget), spentToDate: Number(s.spentToDate) })) }));
  }
  /** Build 51: what the Quarterly Budget Review Statement needs to know about a
   *  capital project: new or renewal (or work in progress), how it is funded, and
   *  a line on where it is up to. Only what was sent is changed. */
  private async saveProjectCapital(c: any, id: string, dto: any) {
    const cats = ['wip', 'new', 'renewal', 'other']; const funds = ['rates_untied', 'grants_contributions', 'reserves_external', 'reserves_internal', 'new_loans', 'asset_sales', 'other'];
    if (dto.capitalCategory !== undefined && dto.capitalCategory && !cats.includes(dto.capitalCategory)) throw new BadRequestException('A capital category is work in progress, new assets, asset renewal or other.');
    if (dto.fundingSource !== undefined && dto.fundingSource && !funds.includes(dto.fundingSource)) throw new BadRequestException('That is not a funding source the statement reports.');
    if (dto.capitalCategory !== undefined) await c.query(`UPDATE property.gl_project SET capital_category=$2 WHERE id=$1`, [id, dto.capitalCategory || null]);
    if (dto.fundingSource !== undefined) await c.query(`UPDATE property.gl_project SET funding_source=$2 WHERE id=$1`, [id, dto.fundingSource || null]);
    if (dto.statusComment !== undefined) await c.query(`UPDATE property.gl_project SET status_comment=$2 WHERE id=$1`, [id, String(dto.statusComment || '').trim() || null]);
  }
  async saveProject(council: string, user: string | null, dto: any) {
    const code = String(dto.code ?? '').trim();
    if (!/^[0-9]{1,4}$/.test(code) || Number(code) === 0) throw new BadRequestException('A project code is a number from 0001 to 9999. 0000 means "no project".');
    if (!String(dto.name || '').trim()) throw new BadRequestException('Give the project a name.');
    const kind = ['operating', 'capital', 'grant', 'program'].includes(dto.kind) ? dto.kind : 'operating';
    const status = ['proposed', 'active', 'complete', 'closed'].includes(dto.status) ? dto.status : 'active';
    const vals = [code.padStart(4, '0'), String(dto.name).trim(), kind, dto.costCentreId || null, dto.infrastructureProjectId || null, dto.jobId || null,
      dto.responsibleUserId || null, dto.approvedBudget === '' || dto.approvedBudget == null ? null : Number(dto.approvedBudget), dto.startDate || null, dto.endDate || null,
      status, status !== 'closed' && dto.isActive !== false, dto.notes || null];
    return this.tenant.withUser(council, user, async (c) => {
      try {
        if (dto.id) {
          const r = await c.query(`UPDATE property.gl_project SET code=$2, name=$3, kind=$4, cost_centre_id=$5, infrastructure_project_id=$6, job_id=$7, responsible_user_id=$8,
                                    approved_budget=$9, start_date=$10, end_date=$11, status=$12, is_active=$13, notes=$14, updated_at=now() WHERE id=$1 RETURNING id`, [dto.id, ...vals]);
          if (!r.rowCount) throw new NotFoundException('There is no such project.');
          await this.saveProjectCapital(c, dto.id, dto);
          return { id: dto.id, code: vals[0] };
        }
        const r = await c.query(`INSERT INTO property.gl_project (code, name, kind, cost_centre_id, infrastructure_project_id, job_id, responsible_user_id, approved_budget, start_date, end_date, status, is_active, notes, created_by)
                                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`, [...vals, user]);
        await this.saveProjectCapital(c, r.rows[0].id, dto);
        return { id: r.rows[0].id, code: vals[0] };
      } catch (e: any) {
        if (e?.code === '23505') throw new BadRequestException(`Project ${vals[0]} already exists.`);
        throw e;
      }
    });
  }
  async saveSubProject(council: string, user: string | null, projectId: string, dto: any) {
    const code = String(dto.code ?? '').trim();
    if (!/^[0-9]{1,4}$/.test(code) || Number(code) === 0) throw new BadRequestException('A sub project code is a number from 0001 to 9999. 0000 means "no sub project".');
    if (!String(dto.name || '').trim()) throw new BadRequestException('Give the sub project a name.');
    const kind = ['stage', 'package', 'asset', 'activity', 'funding'].includes(dto.kind) ? dto.kind : 'stage';
    const vals = [code.padStart(4, '0'), String(dto.name).trim(), kind, dto.approvedBudget === '' || dto.approvedBudget == null ? null : Number(dto.approvedBudget), dto.isActive !== false];
    return this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.gl_project WHERE id=$1`, [projectId])).rowCount) throw new NotFoundException('There is no such project.');
      try {
        if (dto.id) {
          await c.query(`UPDATE property.gl_sub_project SET code=$3, name=$4, kind=$5, approved_budget=$6, is_active=$7 WHERE id=$1 AND project_id=$2`, [dto.id, projectId, ...vals]);
          return { id: dto.id, code: vals[0] };
        }
        const r = await c.query(`INSERT INTO property.gl_sub_project (project_id, code, name, kind, approved_budget, is_active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [projectId, ...vals]);
        return { id: r.rows[0].id, code: vals[0] };
      } catch (e: any) {
        if (e?.code === '23505') throw new BadRequestException(`That project already has a sub project ${vals[0]}.`);
        throw e;
      }
    });
  }

  async saveCostCentre(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto.code || !dto.name) throw new BadRequestException('A cost centre needs a code and a name');
      /* Build 50: a cost centre is the first part of the account number, four digits. */
      const code = String(dto.code).trim();
      if (!/^[0-9]{1,4}$/.test(code) || Number(code) === 0) throw new BadRequestException('A cost centre code is a number from 0001 to 9999, the first part of the account number.');
      dto = { ...dto, code: code.padStart(4, '0') };
      if (dto.id) {
        await c.query(`UPDATE property.gl_cost_centre SET code=$2, name=$3, kind=$4, is_active=$5, sort_order=$6, org_unit_id=CASE WHEN $7::boolean THEN $8::uuid ELSE org_unit_id END WHERE id=$1`,
          [dto.id, dto.code, dto.name, dto.kind || 'function', dto.isActive !== false, dto.sortOrder ?? 100, 'orgUnitId' in dto, dto.orgUnitId || null]);
        return { id: dto.id };
      }
      const dup = (await c.query(`SELECT 1 FROM property.gl_cost_centre WHERE code=$1`, [dto.code])).rows[0];
      if (dup) throw new BadRequestException(`Cost centre code ${dto.code} already exists`);
      const r = await c.query(`INSERT INTO property.gl_cost_centre (code, name, kind, is_active, sort_order, org_unit_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [dto.code, dto.name, dto.kind || 'function', dto.isActive !== false, dto.sortOrder ?? 100, dto.orgUnitId || null]);
      return { id: r.rows[0].id };
    });
  }

  async deleteCostCentre(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const used = (await c.query(`SELECT 1 FROM property.gl_entry WHERE cost_centre_id=$1 LIMIT 1`, [id])).rows[0];
      if (used) throw new BadRequestException('This cost centre has transactions and cannot be deleted — deactivate it instead.');
      await c.query(`DELETE FROM property.gl_cost_centre WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  /** Income & expense by function (cost centre) — the NSW "by function" view.
   *  Amounts follow each account's natural sign (income credit-normal, expense
   *  debit-normal). Untagged postings roll into an "Unassigned" bucket. */
  async byFunction(council: string, yearId?: string) {
    if (!yearId) { const cur = (await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0]; yearId = cur?.id; }
    const rows = await this.tenant.query<any>(council,
      `SELECT COALESCE(cc.code,'—') AS "code", COALESCE(cc.name,'Unassigned / general purpose') AS "name", cc.sort_order AS "sortOrder",
              a.account_type AS "accountType",
              COALESCE(sum(e.debit),0) AS debit, COALESCE(sum(e.credit),0) AS credit
         FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' AND j.source<>'close'
         JOIN property.gl_account a ON a.id=e.account_id
         LEFT JOIN property.gl_cost_centre cc ON cc.id=e.cost_centre_id
        WHERE a.account_type IN ('income','expense') AND j.financial_year_id=$1
        GROUP BY cc.code, cc.name, cc.sort_order, a.account_type`, [yearId]);
    const map = new Map<string, any>();
    for (const r of rows) {
      const key = r.code;
      let g = map.get(key);
      if (!g) { g = { code: r.code, name: r.name, sortOrder: r.sortOrder ?? 999, income: 0, expenses: 0, net: 0 }; map.set(key, g); }
      if (r.accountType === 'income') g.income = round2(g.income + (Number(r.credit) - Number(r.debit)));
      else g.expenses = round2(g.expenses + (Number(r.debit) - Number(r.credit)));
    }
    const functions = [...map.values()].map((g) => ({ ...g, net: round2(g.income - g.expenses) }))
      .filter((g) => g.income !== 0 || g.expenses !== 0)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
    const totals = functions.reduce((t, g) => ({ income: round2(t.income + g.income), expenses: round2(t.expenses + g.expenses), net: round2(t.net + g.net) }), { income: 0, expenses: 0, net: 0 });
    return { functions, totals };
  }

  // ---- Fiscal periods -------------------------------------------------------
  listPeriods(council: string, yearId?: string) {
    return this.tenant.query(council,
      `SELECT p.id, p.financial_year_id AS "financialYearId", f.code AS "yearCode", p.period_no AS "periodNo",
              p.name, p.start_date AS "startDate", p.end_date AS "endDate", p.status
         FROM property.gl_period p JOIN property.financial_year f ON f.id=p.financial_year_id
        ${yearId ? 'WHERE p.financial_year_id=$1' : ''}
        ORDER BY p.start_date`, yearId ? [yearId] : []);
  }

  async setPeriodStatus(council: string, user: string | null, id: string, status: string) {
    if (!['open', 'closed'].includes(status)) throw new BadRequestException('Status must be open or closed');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.gl_period SET status=$2 WHERE id=$1`, [id, status]);
      /* Reopening the old way reopens every module too (migration 0346), so a
         module closed by the per-module close is not left shut behind an open
         period. Closing the old way closes the period outright, as it did. */
      if (status === 'open') await c.query(`UPDATE property.gl_period_module SET status='open', closed_at=NULL, closed_by=NULL WHERE period_id=$1`, [id]);
      else await c.query(`DELETE FROM property.gl_period_module WHERE period_id=$1`, [id]);
      return { id, status };
    });
  }

  // ---- Journals -------------------------------------------------------------
  journalCategories(council: string) {
    return this.tenant.query(council,
      `SELECT code, name, description, allows_control AS "allowsControl", is_active AS "isActive" FROM property.gl_journal_category ORDER BY sort_order, name`);
  }
  async listJournals(council: string, opts: { yearId?: string; source?: string; limit?: number } = {}) {
    const where: string[] = []; const params: any[] = [];
    if (opts.yearId) { params.push(opts.yearId); where.push(`j.financial_year_id=$${params.length}`); }
    if (opts.source) { params.push(opts.source); where.push(`j.source=$${params.length}`); }
    params.push(Math.max(1, Math.min(Number(opts.limit) || 200, 1000)));
    return this.tenant.query(council,
      `SELECT j.id, j.journal_number AS "journalNumber", j.journal_date AS "journalDate", j.source, j.journal_type AS "journalType",
              j.status, j.narration, j.total_debit AS "totalDebit", j.total_credit AS "totalCredit", j.period_code AS "periodCode",
              j.reversed, j.posted_by AS "postedBy", j.posted_at AS "postedAt",
              j.approval_status AS "approvalStatus", j.approval_id AS "approvalId",
              (SELECT reference FROM property.approval_request ar WHERE ar.id = j.approval_id) AS "approvalReference",
              COALESCE((SELECT display_name FROM platform.app_user u WHERE u.id::text = j.prepared_by), j.prepared_by) AS "preparedBy",
              COALESCE((SELECT display_name FROM platform.app_user u WHERE u.id::text = j.approved_by), j.approved_by) AS "approvedBy",
              j.approved_at AS "approvedAt", j.category_code AS "category",
              (SELECT name FROM property.gl_journal_category k WHERE k.code=j.category_code) AS "categoryName"
         FROM property.gl_journal j
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY j.journal_date DESC, j.posted_at DESC LIMIT $${params.length}`, params);
  }

  async getJournal(council: string, id: string) {
    const head = (await this.tenant.query<any>(council,
      `SELECT j.id, j.journal_number AS "journalNumber", j.journal_date AS "journalDate", j.source, j.journal_type AS "journalType",
              j.status, j.narration, j.total_debit AS "totalDebit", j.total_credit AS "totalCredit", j.reversed,
              j.reverses_journal_id AS "reversesJournalId", j.posted_by AS "postedBy", j.posted_at AS "postedAt",
              j.approval_status AS "approvalStatus", j.approval_id AS "approvalId", j.prepared_by AS "preparedById",
              (SELECT reference FROM property.approval_request ar WHERE ar.id = j.approval_id) AS "approvalReference",
              COALESCE((SELECT display_name FROM platform.app_user u WHERE u.id::text = j.prepared_by), j.prepared_by) AS "preparedBy",
              COALESCE((SELECT display_name FROM platform.app_user u WHERE u.id::text = j.approved_by), j.approved_by) AS "approvedBy",
              j.approved_at AS "approvedAt", j.approved_via AS "approvedVia", j.category_code AS "category",
              (SELECT name FROM property.gl_journal_category k WHERE k.code=j.category_code) AS "categoryName",
              j.period_code AS "periodCode", j.period_no AS "periodNo", j.fund
         FROM property.gl_journal j WHERE j.id=$1`, [id]))[0];
    if (!head) throw new NotFoundException('Journal not found');
    head.lines = await this.tenant.query(council,
      `SELECT e.id, a.code AS "accountCode", a.name AS "accountName", e.debit, e.credit, e.narration,
              cc.code AS "costCentreCode", cc.name AS "costCentreName",
              e.job_id AS "jobId", jb.job_number AS "jobNumber", jb.name AS "jobName"
         FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id
         LEFT JOIN property.gl_cost_centre cc ON cc.id=e.cost_centre_id
         LEFT JOIN property.job jb ON jb.id=e.job_id
        WHERE e.journal_id=$1 ORDER BY e.debit DESC, e.credit DESC`, [id]);
    /* Build 52: each line's tracking tags, CATEGORY: VALUE. */
    const tg = await this.tenant.withUser(council, null, (c) => trackingOf(c, 'GL', head.lines.map((l: any) => l.id))).catch(() => new Map());
    for (const l of head.lines) l.tracking = tg.get(l.id) || {};
    return head;
  }

  /** Create a manual journal. Must balance. `post` = true posts it immediately. */
  async createJournal(council: string, user: string | null, dto: any) {
    const lines = (dto.lines || []).filter((l: any) => Number(l.debit) || Number(l.credit));
    if (lines.length < 2) throw new BadRequestException('A journal needs at least two lines');
    let totalDebit = 0, totalCredit = 0;
    for (const l of lines) {
      const d = round2(l.debit), cr = round2(l.credit);
      if (d < 0 || cr < 0) throw new BadRequestException('Amounts cannot be negative');
      if (d > 0 && cr > 0) throw new BadRequestException('A line is either a debit or a credit, not both');
      totalDebit = round2(totalDebit + d); totalCredit = round2(totalCredit + cr);
    }
    if (totalDebit <= 0) throw new BadRequestException('The journal has no amounts');
    if (totalDebit !== totalCredit) throw new BadRequestException(`The journal is out of balance — debits ${totalDebit.toFixed(2)} ≠ credits ${totalCredit.toFixed(2)}`);
    /* WP03.04: every journal says why. There is no default reason: a journal
       called "Manual journal" tells the auditor nothing. */
    const reason = String(dto.narration || '').trim();
    if (reason.length < 3) throw new BadRequestException('Give the reason for this journal, so whoever reads the ledger later knows why it was made.');

    let mail: any[] = [];
    const out = await this.tenant.withUser(council, user, async (c) => {
      /* WP03.03: one process, the category a field in it. A category that
         allows control accounts is the way into them; the old allowControl
         flag still means the control category. */
      const catCode = String(dto.category || (dto.allowControl ? 'control' : 'general')).trim().toLowerCase();
      const cat = (await c.query(`SELECT code, name, allows_control, is_active FROM property.gl_journal_category WHERE code=$1`, [catCode])).rows[0];
      if (!cat || !cat.is_active) throw new BadRequestException(`"${catCode}" is not a journal category in use. Choose one from the list.`);
      dto = { ...dto, narration: reason, allowControl: !!cat.allows_control };
      const resolved = await this.resolveLines(c, lines);
      await this.assertAccountRanges(c, user, resolved.map((l: any) => l.accountId));
      const wantsPost = dto.post !== false;
      const hold = wantsPost && await this.journalNeedsApproval(c, totalDebit);
      // Control accounts are protected from ordinary journals; a deliberate
      // "control account journal" (allowControl) is the explicit way in.
      const posted = await this.postJournal(c, user, { date: dto.date, narration: dto.narration || 'Manual journal', source: dto.allowControl ? 'control-journal' : 'manual', journalType: 'manual', lines: resolved, post: wantsPost && !hold, enforceControl: !dto.allowControl, autoReverseDate: dto.reverseAccrualDate || null, fund: dto.fund });
      await c.query(`UPDATE property.gl_journal SET prepared_by=$2, category_code=$3 WHERE id=$1`, [posted.id, user, cat.code]);
      // Reverse accrual: immediately post the opposite journal dated to the
      // chosen future period, so the accrual self-reverses next month. Held
      // for approval, the reversal waits with it and posts with it.
      let rev: any = null;
      if (dto.reverseAccrualDate && (posted.status === 'posted' || hold)) {
        const flipped = resolved.map((l: any) => ({ accountId: l.accountId, debit: l.credit, credit: l.debit, narration: l.narration, costCentreId: l.costCentreId, jobId: l.jobId, projectId: l.projectId, subProjectId: l.subProjectId, fund: l.fund, _tracking: l._tracking }));
        rev = await this.postJournal(c, user, { date: dto.reverseAccrualDate, narration: `Reversal of accrual ${posted.journalNumber} — ${dto.narration || ''}`.trim(), source: 'accrual-reversal', journalType: 'system', lines: flipped, allowClosedPeriod: true, post: !hold });
        await c.query(`UPDATE property.gl_journal SET reverses_journal_id=$1, prepared_by=$3 WHERE id=$2`, [posted.id, rev.id, user]);
      }
      let approval: any = null;
      if (hold) {
        const raised = await this.holdForApproval(c, council, user, [posted.id, ...(rev ? [rev.id] : [])],
          `Journal ${posted.journalNumber}: ${dto.narration || 'Manual journal'}`, totalDebit);
        mail = raised.mail; approval = raised.result;
      }
      const base = hold
        ? { ...posted, status: 'draft', approvalStatus: 'pending', approvalId: approval.id, approvalReference: approval.reference }
        : posted;
      return rev ? { ...base, reversalJournalNumber: rev.journalNumber, reverseAccrualDate: dto.reverseAccrualDate } : base;
    });
    if (mail.length) await this.approvals.sendRaised(council, mail);
    return out;
  }

  /** Public entry for other subledgers (AR, AP) to post a balanced journal to the
   *  GL within their own transaction. `lines` use resolved accountId or a code. */
  async postSubledgerJournal(c: any, user: string | null, opts: { date?: string; narration: string; source: string; lines: any[]; allowClosedPeriod?: boolean; fund?: string }) {
    const resolved = await this.resolveLines(c, opts.lines);
    return this.postJournal(c, user, { date: opts.date, narration: opts.narration, source: opts.source, journalType: 'system', lines: resolved, allowClosedPeriod: opts.allowClosedPeriod, fund: opts.fund });
  }

  /** Resolve journal lines (account by id or code) into insertable rows.
   *  Each line may also carry a cost centre (function) by id or code, and a JOB
   *  by id or number.
   *
   *  ==================== WHY THE JOB IS RESOLVED HERE =======================
   *
   *  Because this is the only place in the product that writes a `gl_entry`, and
   *  a job dimension that any caller could set a different way would be a second
   *  place to keep in step. A job on a ledger line is the same kind of thing a
   *  cost centre is: a second coding on an expense that is in the ledger anyway.
   *  That is what makes "what did this job cost" the general ledger's own answer
   *  rather than a side ledger's, and it is written up at length in migration
   *  0301.
   *
   *  An UNKNOWN job is refused rather than dropped, on the same terms an unknown
   *  account is: a cost posted with the job silently removed is a cost that
   *  vanishes from a works manager's report while the money still moves. */
  private async resolveLines(c: any, lines: any[]) {
    const out: any[] = [];
    for (let l of lines) {
      /* Build 50: a line may carry the whole four-part account number
         (1100-5400-0001-0002); its parts stand in for the separate codes. */
      if (l.accountString) {
        let r: any;
        try { r = await resolveAccountString(c, l.accountString); } catch (e: any) { throw new BadRequestException(e.message); }
        l = { ...l, accountId: r.accountId, costCentreId: r.costCentreId, projectId: r.projectId, subProjectId: r.subProjectId };
      }
      const acc = (await c.query(`SELECT id FROM property.gl_account WHERE ${l.accountId ? 'id=$1' : 'code=$1'}`, [l.accountId || l.accountCode])).rows[0];
      if (!acc) throw new BadRequestException(`Unknown account: ${l.accountId || l.accountCode}`);
      const coded = await this.projectCoding(c, l);
      let costCentreId: string | null = l.costCentreId || null;
      if (!costCentreId && l.costCentreCode) {
        /* Build 50: a cost centre's code before codes became numbers is still understood. */
        costCentreId = (await c.query(`SELECT id FROM property.gl_cost_centre WHERE code=$1 OR legacy_code=$1 ORDER BY (code=$1) DESC LIMIT 1`, [String(l.costCentreCode).trim()])).rows[0]?.id || null;
      }
      let jobId: string | null = l.jobId || null;
      if (!jobId && l.jobNumber) {
        jobId = (await c.query(`SELECT id FROM property.job WHERE job_number=$1`, [l.jobNumber])).rows[0]?.id || null;
        if (!jobId) throw new BadRequestException(`Unknown job: ${l.jobNumber}`);
      }
      if (jobId) {
        /* WP03.01 (migration 0348): with job costing kept for capital works,
           an operating job cannot carry a cost. Checked here, where every
           ledger line is made, so no module can go round it. */
        const [cap] = (await c.query(
          `SELECT s.capital_only, COALESCE(t.is_capital, false) AS is_capital, j.job_number
             FROM property.job j LEFT JOIN property.job_type t ON t.id=j.job_type_id
             CROSS JOIN (SELECT capital_only FROM property.job_settings WHERE id=1) s WHERE j.id=$1`, [jobId])).rows;
        if (cap?.capital_only && !cap.is_capital) {
          throw new BadRequestException(`Job ${cap.job_number} is not a capital job, and this council keeps job costing for capital works only. Code the cost to the general ledger and its cost centre instead.`);
        }
      }
      /* ML-07: a line may name its own fund (a payables line coded to the sewer
         fund, say). Only the four funds are accepted; anything else is left to
         the account's fund or the journal's, as before. */
      const lineFund = ['general', 'water', 'sewer', 'dwm'].includes(l.fund) ? l.fund : undefined;
      out.push({ accountId: acc.id, debit: round2(l.debit), credit: round2(l.credit), narration: l.narration || null, costCentreId, jobId, projectId: coded.projectId, subProjectId: coded.subProjectId, ...(lineFund ? { fund: lineFund } : {}),
        ...(l.tracking ? { tracking: l.tracking } : {}), ...(l._tracking ? { _tracking: l._tracking } : {}) });
    }
    return out;
  }

  /**
   * WP03.05, WP03.06: whether this journal's module is open in its period.
   *
   * A module with a row in gl_period_module follows that row; one without
   * follows the period, which is every period before migration 0346 and every
   * period closed the old way. A closed module refuses the posting, unless the
   * module lets Finance post after close and the person posting holds
   * finance.postclosed.
   */
  private async assertModuleOpen(c: any, user: string | null, period: any, source: string) {
    const r = (await c.query(
      `SELECT m.module, m.label, m.finance_after_close, pm.status AS module_status
         FROM property.gl_module_period_rule m
         LEFT JOIN property.gl_period_module pm ON pm.period_id=$1 AND pm.module=m.module
        WHERE m.module = property.gl_module_of_source($2)`, [period.id, source])).rows[0];
    const closed = r?.module_status ? r.module_status === 'closed' : period.status === 'closed';
    if (!closed) return;
    /* The Finance exception belongs to the module-by-module close. A period
       closed outright (Fiscal Periods' old switch, no module rows) is closed to
       everybody, as it always was. */
    if (r?.module_status && r.finance_after_close && user && /^[0-9a-f-]{36}$/i.test(user)) {
      const may = (await c.query(`SELECT platform.user_has_permission($1::uuid, 'finance.postclosed') AS ok`, [user])).rows[0]?.ok;
      if (may) return;
    }
    const what = r?.module_status ? `${r.label} is closed for ${period.name || period.year_code}` : `Period ${period.name || period.year_code} is closed`;
    throw new BadRequestException(`${what} — reopen it to post into it${r?.module_status && r?.finance_after_close ? ', or ask somebody who may post into a closed period' : ''}.`);
  }

  /** The lines of a journal, with each line's fund, and the interfund lines that
   *  balance every fund on its own when the journal crosses funds. */
  private async withInterfund(c: any, lines: any[], journalFund: string): Promise<any[]> {
    const ids = [...new Set(lines.map((l) => l.accountId).filter(Boolean))];
    const named = lines.some((l) => l.fund);
    if (!ids.length && !named) return lines;
    const funded = (await c.query(`SELECT id::text AS id, fund FROM property.gl_account WHERE id = ANY($1::uuid[]) AND fund IS NOT NULL`, [ids]).catch(() => ({ rows: [] }))).rows as Array<{ id: string; fund: string }>;
    if (!funded.length && !named) return lines;
    const fundOf = new Map(funded.map((r) => [r.id, r.fund]));
    // A fund the line names itself wins over its account's (ML-07, payables by fund).
    const out = lines.map((l) => ({ ...l, fund: l.fund || fundOf.get(String(l.accountId)) || journalFund }));
    const net = new Map<string, number>();
    for (const l of out) net.set(l.fund, round2((net.get(l.fund) || 0) + Number(l.debit || 0) - Number(l.credit || 0)));
    const crossing = [...net.entries()].filter(([, n]) => Math.abs(n) >= 0.005);
    if (crossing.length < 2) return out;
    const cfg = (await c.query(`SELECT fund, fund_account_id::text AS f, general_account_id::text AS g FROM property.gl_interfund`)).rows as Array<{ fund: string; f: string; g: string }>;
    for (const [f, n] of crossing) {
      if (f === 'general') continue;
      const k = cfg.find((x) => x.fund === f);
      if (!k) throw new BadRequestException(`This journal has lines in the ${f} fund and another fund, so it needs the ${f} fund's interfund accounts. Set them under Financials, Funds, Interfund accounts.`);
      const nar = `Interfund: ${f} fund and General Fund`;
      // The fund's own side brings it to nil; the General Fund takes the other side.
      out.push({ accountId: k.f, debit: n < 0 ? -n : 0, credit: n > 0 ? n : 0, narration: nar, fund: f });
      out.push({ accountId: k.g, debit: n > 0 ? n : 0, credit: n < 0 ? -n : 0, narration: nar, fund: 'general' });
    }
    return out;
  }

  // ---- Interfund accounts (migration 0468) ------------------------------------
  async interfund(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT i.fund, i.fund_account_id AS "fundAccountId", fa.code AS "fundAccountCode", fa.name AS "fundAccountName",
              i.general_account_id AS "generalAccountId", ga.code AS "generalAccountCode", ga.name AS "generalAccountName"
         FROM property.gl_interfund i
         JOIN property.gl_account fa ON fa.id = i.fund_account_id
         JOIN property.gl_account ga ON ga.id = i.general_account_id ORDER BY i.fund`);
    const accountsInFunds = await this.tenant.query<any>(council, `SELECT fund, count(*)::int AS n FROM property.gl_account WHERE fund IS NOT NULL GROUP BY fund`);
    return { interfund: rows, accountsInFunds, funds: FinanceService.FUNDS };
  }
  async saveInterfund(council: string, user: string | null, b: any) {
    const fund = String(b?.fund || '');
    if (!['water', 'sewer', 'dwm'].includes(fund)) throw new BadRequestException('Choose the water, sewer or domestic waste fund. The General Fund is the other side of each.');
    return this.tenant.withUser(council, user, async (c) => {
      if (b?.clear === true) { await c.query(`DELETE FROM property.gl_interfund WHERE fund = $1`, [fund]); return { ok: true }; }
      const accs = (await c.query(`SELECT id::text AS id, code FROM property.gl_account WHERE id = ANY($1::uuid[])`, [[b?.fundAccountId, b?.generalAccountId].filter(Boolean)])).rows;
      if (!b?.fundAccountId || !b?.generalAccountId || accs.length !== (b.fundAccountId === b.generalAccountId ? 1 : 2)) throw new BadRequestException('Choose both interfund accounts from the chart of accounts.');
      if (b.fundAccountId === b.generalAccountId) throw new BadRequestException('The two interfund accounts must be different accounts, one in each fund.');
      await c.query(`UPDATE property.gl_account SET fund = $2 WHERE id = $1`, [b.fundAccountId, fund]);
      await c.query(`UPDATE property.gl_account SET fund = 'general' WHERE id = $1`, [b.generalAccountId]);
      await c.query(
        `INSERT INTO property.gl_interfund (fund, fund_account_id, general_account_id, updated_by) VALUES ($1,$2,$3,$4)
         ON CONFLICT (fund) DO UPDATE SET fund_account_id = EXCLUDED.fund_account_id, general_account_id = EXCLUDED.general_account_id, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [fund, b.fundAccountId, b.generalAccountId, user]);
      return { ok: true };
    });
  }

  /** Post (or draft) a balanced journal from already-resolved lines. Shared by
   *  manual entry, standing journals, batch import and year-end close. */
  private static readonly FUNDS = ['general', 'water', 'sewer', 'dwm'];
  /** The sources on which a required tracking tag is enforced: what a person keyed or a bill, invoice or pay run. */
  private static readonly TRACKING_ENFORCED = new Set(['manual', 'control-journal', 'batch', 'standing', 'ap', 'ar', 'payroll']);
  private async postJournal(c: any, user: string | null, opts: { date?: string; narration: string; source: string; journalType: string; lines: any[]; post?: boolean; allowClosedPeriod?: boolean; enforceControl?: boolean; autoReverseDate?: string; sequence?: string; fund?: string }) {
    const fund = FinanceService.FUNDS.includes(opts.fund as string) ? opts.fund : 'general';
    const date = opts.date || new Date().toISOString().slice(0, 10);
    // Control accounts (rates/AR/AP/GST control) are only updated by their
    // subsidiary ledgers — block a manual/batch/standing journal from posting to one.
    if (opts.enforceControl) {
      const ids = opts.lines.map((l) => l.accountId);
      const ctrl = (await c.query(`SELECT code, name FROM property.gl_account WHERE id = ANY($1::uuid[]) AND is_control`, [ids])).rows;
      if (ctrl.length) throw new BadRequestException(`${ctrl[0].code} ${ctrl[0].name} is a control account — it can only be updated by its subsidiary ledger (rates / debtors / creditors), not a manual journal.`);
    }
    /* INTERFUND (the Lockhart demonstration, 12 November; migration 0468).
       An account can belong to a fund. A journal whose lines fall in more than
       one fund (sewer income on a rates receipt banked in the General Fund, a
       bill coded to sewer and paid from the General bank account) has each
       fund balanced through that fund's interfund accounts, so every fund
       still balances on its own. Nothing happens unless the council has put
       accounts into funds, so every journal posted before this is unchanged. */
    /* Build 52: tracking categories. Each line's tags are resolved, the account's
       defaults added and the rules applied (a required tag is refused when
       missing on a journal a person keyed, a bill, an invoice or a pay run), and
       a FUND tag that is one of the ledger's funds sets the line's fund. */
    await prepareLines(c, opts.lines, date, FinanceService.TRACKING_ENFORCED.has(opts.source));
    opts.lines = await this.withInterfund(c, opts.lines, fund as string);
    await checkValueBalance(c, opts.lines, !['manual', 'control-journal', 'batch', 'standing'].includes(opts.source));
    const totalDebit = round2(opts.lines.reduce((s, l) => s + Number(l.debit), 0));
    const totalCredit = round2(opts.lines.reduce((s, l) => s + Number(l.credit), 0));
    // Double-entry safety net: no journal may post unless it balances to the cent.
    // Manual/standing/batch journals already check before they reach here; this
    // guard also protects the sub-ledger path (assets, AR, AP, planning, payments,
    // contributions), so a caller bug can never write an unbalanced journal.
    if (totalDebit !== totalCredit) throw new BadRequestException(`This journal does not balance — debits ${totalDebit.toFixed(2)} ≠ credits ${totalCredit.toFixed(2)}.`);
    const period = (await c.query(
      `SELECT p.id, p.period_no, p.name, p.financial_year_id, f.code AS year_code, p.status
         FROM property.gl_period p JOIN property.financial_year f ON f.id=p.financial_year_id
        WHERE $1::date BETWEEN p.start_date AND p.end_date ORDER BY p.start_date LIMIT 1`, [date])).rows[0];
    const posting = opts.post !== false;
    if (period && posting && !opts.allowClosedPeriod) await this.assertModuleOpen(c, user, period, opts.source);
    const status = posting ? 'posted' : 'draft';
    const num = (await c.query(`SELECT meta.next_sequence_value($1) AS n`, [opts.sequence || 'GL_MANUAL_JOURNAL'])).rows[0].n;
    const jid = (await c.query(
      `INSERT INTO property.gl_journal (journal_number, journal_date, financial_year_id, period_code, period_no, source, journal_type, status, narration, total_debit, total_credit, posted_by, auto_reverse_date, fund)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [num, date, period?.financial_year_id || null, period?.year_code || null, period?.period_no || null, opts.source, opts.journalType, status, opts.narration, totalDebit, totalCredit, user || 'System', opts.autoReverseDate || null, fund])).rows[0].id;
    for (const r of opts.lines) {
      const eid = (await c.query(`INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration, cost_centre_id, job_id, fund, project_id, sub_project_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [jid, r.accountId, r.debit, r.credit, r.narration, r.costCentreId || null, r.jobId || null, r.fund || null, r.projectId || null, r.subProjectId || null])).rows[0].id;
      if (r._tracking && r._tracking.size) await saveTracking(c, 'GL', eid, r._tracking);
    }
    return { id: jid, journalNumber: num, status, totalDebit, totalCredit };
  }

  // ---- Standing (recurring) journals ---------------------------------------
  listStandingJournals(council: string) {
    return this.tenant.query(council,
      `SELECT id, name, narration, frequency, lines, is_active AS "isActive", next_run_date AS "nextRunDate", last_run_date AS "lastRunDate"
         FROM property.gl_standing_journal ORDER BY name`);
  }
  async saveStandingJournal(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const lines = (dto.lines || []).filter((l: any) => Number(l.debit) || Number(l.credit));
      const dr = round2(lines.reduce((s: number, l: any) => s + Number(l.debit || 0), 0));
      const crr = round2(lines.reduce((s: number, l: any) => s + Number(l.credit || 0), 0));
      if (lines.length < 2 || dr <= 0 || dr !== crr) throw new BadRequestException(`The standing journal must balance — debits ${dr.toFixed(2)} ≠ credits ${crr.toFixed(2)}`);
      await this.assertAccountRanges(c, user, (await this.resolveLines(c, lines)).map((l: any) => l.accountId));
      if (dto.id) {
        await c.query(`UPDATE property.gl_standing_journal SET name=$2, narration=$3, frequency=$4, lines=$5, is_active=$6, next_run_date=$7 WHERE id=$1`,
          [dto.id, dto.name, dto.narration || null, dto.frequency || 'monthly', JSON.stringify(lines), dto.isActive !== false, dto.nextRunDate || null]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.gl_standing_journal (name, narration, frequency, lines, is_active, next_run_date) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [dto.name, dto.narration || null, dto.frequency || 'monthly', JSON.stringify(lines), dto.isActive !== false, dto.nextRunDate || null]);
      return { id: r.rows[0].id };
    });
  }
  async deleteStandingJournal(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => { await c.query(`DELETE FROM property.gl_standing_journal WHERE id=$1`, [id]); return { ok: true }; });
  }
  /** Post one standing journal now (creates a real journal from the template). */
  async postStandingJournal(council: string, user: string | null, id: string, date?: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const sj = (await c.query(`SELECT * FROM property.gl_standing_journal WHERE id=$1`, [id])).rows[0];
      if (!sj) throw new NotFoundException('Standing journal not found');
      const resolved = await this.resolveLines(c, sj.lines || []);
      const res = await this.postJournal(c, user, { date, narration: `${sj.name} (standing)`, source: 'standing', journalType: 'standing', lines: resolved, enforceControl: true });
      await c.query(`UPDATE property.gl_standing_journal SET last_run_date=current_date, next_run_date = CASE frequency
           WHEN 'monthly' THEN COALESCE(next_run_date, current_date) + interval '1 month'
           WHEN 'quarterly' THEN COALESCE(next_run_date, current_date) + interval '3 months'
           ELSE COALESCE(next_run_date, current_date) + interval '1 year' END WHERE id=$1`, [id]);
      return res;
    });
  }
  /**
   * Post every active standing journal whose next-run date has arrived,
   * INCLUDING the ones that arrived more than once since anybody last ran it.
   *
   * Same fault as the AR standing invoices and the same reason it matters: it
   * posted exactly one journal per standing item however far behind the ledger
   * was, and left `next_run_date` in the past. A monthly depreciation or
   * overhead-recovery journal that nobody ran for a quarter got posted once and
   * the ledger was two months light, with the screen reporting success.
   */
  private static readonly CATCH_UP_LIMIT = 36;

  async runDueStandingJournals(council: string, user: string | null, asAt?: string) {
    const due = await this.tenant.query<any>(council,
      `SELECT id, name FROM property.gl_standing_journal
        WHERE is_active AND next_run_date IS NOT NULL AND next_run_date <= COALESCE($1::date, current_date)`, [asAt || null]);
    const journals: any[] = [];
    const items: any[] = [];
    const stillBehind: string[] = [];
    for (const d of due) {
      let n = 0;
      for (; n < FinanceService.CATCH_UP_LIMIT; n++) {
        const stillDue = (await this.tenant.query<any>(council,
          `SELECT 1 FROM property.gl_standing_journal
            WHERE id=$1 AND is_active AND next_run_date IS NOT NULL AND next_run_date <= COALESCE($2::date, current_date)`,
          [d.id, asAt || null]))[0];
        if (!stillDue) break;
        journals.push(await this.postStandingJournal(council, user, d.id, asAt));
      }
      items.push({ id: d.id, name: d.name, journals: n });
      if (n >= FinanceService.CATCH_UP_LIMIT) stillBehind.push(d.name || d.id);
    }
    return { posted: journals.length, journals, items, stillBehind };
  }

  // ---- Batch journal import ------------------------------------------------
  /** Import many journals at once. Rows are grouped by `reference` into journals;
   *  each group must balance. preview=true validates and returns an edit list. */
  async importBatch(council: string, user: string | null, rows: any[], preview = true) {
    if (!rows?.length) throw new BadRequestException('No rows to import');
    const groups = new Map<string, any[]>();
    for (const r of rows) { const k = String(r.reference || r.ref || '1'); const g = groups.get(k) || []; g.push(r); groups.set(k, g); }
    const editList: any[] = [];
    for (const [ref, gr] of groups.entries()) {
      const dr = round2(gr.reduce((s, l) => s + Number(l.debit || 0), 0));
      const cr = round2(gr.reduce((s, l) => s + Number(l.credit || 0), 0));
      editList.push({ reference: ref, lines: gr.length, totalDebit: dr, totalCredit: cr, balanced: dr > 0 && dr === cr, date: gr[0].date || null, narration: gr[0].narration || `Batch ${ref}` });
    }
    const allBalanced = editList.every((e) => e.balanced);
    if (preview) return { preview: true, groups: editList.length, allBalanced, editList };
    if (!allBalanced) throw new BadRequestException('Every journal in the batch must balance before it can be posted — check the edit list.');
    let mail: any[] = [];
    const out = await this.tenant.withUser(council, user, async (c) => {
      const batchTotal = round2(editList.reduce((s, e) => s + Number(e.totalDebit || 0), 0));
      const hold = await this.journalNeedsApproval(c, batchTotal);
      const posted: any[] = [];
      for (const [ref, gr] of groups.entries()) {
        const resolved = await this.resolveLines(c, gr.map((l) => ({ accountCode: l.accountCode || l.account, debit: l.debit, credit: l.credit, narration: l.narration })));
        await this.assertAccountRanges(c, user, resolved.map((l: any) => l.accountId));
        const j = await this.postJournal(c, user, { date: gr[0].date, narration: gr[0].narration || `Batch ${ref}`, source: 'batch', journalType: 'manual', lines: resolved, enforceControl: true, post: !hold });
        await c.query(`UPDATE property.gl_journal SET prepared_by=$2 WHERE id=$1`, [j.id, user]);
        posted.push(j);
      }
      /* A batch is approved as one: one request for the whole file, at its
         total, so an approver sees what they are agreeing to in one place. */
      if (hold) {
        const raised = await this.holdForApproval(c, council, user, posted.map((j) => j.id),
          `Journal batch of ${posted.length} (${posted[0]?.journalNumber}${posted.length > 1 ? ` to ${posted[posted.length - 1].journalNumber}` : ''})`, batchTotal);
        mail = raised.mail;
        return { posted: 0, held: posted.length, approvalId: raised.result.id, approvalReference: raised.result.reference, journals: posted.map((j) => ({ ...j, approvalStatus: 'pending' })) };
      }
      return { posted: posted.length, journals: posted };
    });
    if (mail.length) await this.approvals.sendRaised(council, mail);
    return out;
  }

  // ---- Year-end close + P&L appropriation ----------------------------------
  async closeYear(council: string, user: string | null, financialYearId: string, appropriations?: Array<{ accountCode: string; amount: number }>) {
    return this.tenant.withUser(council, user, async (c) => {
      const yr = (await c.query(`SELECT id, code, end_date::text AS end_date, status FROM property.financial_year WHERE id=$1`, [financialYearId])).rows[0];
      if (!yr) throw new NotFoundException('Financial year not found');
      if (yr.status === 'closed') throw new BadRequestException(`${yr.code} is already closed`);
      // net income/expense balances for the year (excluding any prior close journal)
      const nets = (await c.query(
        `SELECT a.id, a.code, a.account_type, a.normal_side, COALESCE(sum(e.debit),0) AS debit, COALESCE(sum(e.credit),0) AS credit
           FROM property.gl_account a JOIN property.gl_entry e ON e.account_id=a.id
           JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' AND j.financial_year_id=$1 AND j.source<>'close'
          WHERE a.account_type IN ('income','expense') GROUP BY a.id`, [financialYearId])).rows;
      const surplus = (await c.query(`SELECT id FROM property.gl_account WHERE code='3100'`)).rows[0];
      if (!surplus) throw new BadRequestException('Accumulated Surplus account (3100) is missing');
      const lines: any[] = []; let net = 0;
      for (const a of nets) {
        const bal = round2(Number(a.credit) - Number(a.debit));   // income: +, expense: - (expense credit-debit is negative)
        if (a.account_type === 'income') { if (bal !== 0) { lines.push({ accountId: a.id, debit: bal, credit: 0, narration: `Close ${a.code}` }); net += bal; } }
        else { const eb = round2(Number(a.debit) - Number(a.credit)); if (eb !== 0) { lines.push({ accountId: a.id, debit: 0, credit: eb, narration: `Close ${a.code}` }); net -= eb; } }
      }
      net = round2(net);
      if (lines.length === 0) throw new BadRequestException('There is nothing to close for this year (no income or expenses posted).');
      // balancing entry to accumulated surplus
      if (net >= 0) lines.push({ accountId: surplus.id, debit: 0, credit: net, narration: `Operating result ${yr.code}` });
      else lines.push({ accountId: surplus.id, debit: -net, credit: 0, narration: `Operating result ${yr.code}` });
      const res = await this.postJournal(c, user, { date: String(yr.end_date).slice(0, 10), narration: `Year-end close ${yr.code}`, source: 'close', journalType: 'system', lines, allowClosedPeriod: true });
      // optional appropriations: move part of the surplus into reserves (Dr surplus, Cr reserve)
      const appr: any[] = [];
      for (const a of (appropriations || [])) {
        if (!Number(a.amount)) continue;
        const acc = (await c.query(`SELECT id FROM property.gl_account WHERE code=$1`, [a.accountCode])).rows[0];
        if (!acc) continue;
        appr.push({ accountId: surplus.id, debit: round2(a.amount), credit: 0, narration: `Appropriation to ${a.accountCode}` });
        appr.push({ accountId: acc.id, debit: 0, credit: round2(a.amount), narration: `Appropriation ${yr.code}` });
      }
      let apprRes: any = null;
      if (appr.length) apprRes = await this.postJournal(c, user, { date: String(yr.end_date).slice(0, 10), narration: `P&L appropriation ${yr.code}`, source: 'close', journalType: 'system', lines: appr, allowClosedPeriod: true });
      // mark year + its periods closed
      await c.query(`UPDATE property.financial_year SET status='closed' WHERE id=$1`, [financialYearId]);
      await c.query(`UPDATE property.gl_period SET status='closed' WHERE financial_year_id=$1`, [financialYearId]);
      return { yearCode: yr.code, netResult: net, closeJournal: res.journalNumber, appropriationJournal: apprRes?.journalNumber || null };
    });
  }

  // ---- Commitments (budget encumbrances) -----------------------------------
  listCommitments(council: string, status?: string) {
    return this.tenant.query(council,
      `SELECT cm.id, cm.reference, a.code AS "accountCode", a.name AS "accountName", f.code AS "yearCode",
              cm.description, cm.amount, cm.committed_date AS "committedDate", cm.status
         FROM property.gl_commitment cm JOIN property.gl_account a ON a.id=cm.account_id
         LEFT JOIN property.financial_year f ON f.id=cm.financial_year_id
        ${status ? 'WHERE cm.status=$1' : ''} ORDER BY cm.committed_date DESC`, status ? [status] : []);
  }
  async saveCommitment(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const acc = (await c.query(`SELECT id FROM property.gl_account WHERE ${dto.accountId ? 'id=$1' : 'code=$1'}`, [dto.accountId || dto.accountCode])).rows[0];
      if (!acc) throw new BadRequestException('Unknown account');
      const yr = dto.financialYearId || (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0]?.id;
      if (dto.id) { await c.query(`UPDATE property.gl_commitment SET description=$2, amount=$3 WHERE id=$1`, [dto.id, dto.description || null, round2(dto.amount)]); return { id: dto.id }; }
      const ref = dto.reference || (await c.query(`SELECT meta.next_sequence_value('GL_COMMITMENT_NUMBER') AS n`)).rows[0].n;
      const r = await c.query(`INSERT INTO property.gl_commitment (reference, account_id, financial_year_id, description, amount, committed_date) VALUES ($1,$2,$3,$4,$5, COALESCE($6::date, current_date)) RETURNING id`,
        [ref, acc.id, yr, dto.description || null, round2(dto.amount), dto.committedDate || null]);
      return { id: r.rows[0].id, reference: ref };
    });
  }
  /**
   * Open, liquidate or cancel a commitment.
   *
   * A commitment is an encumbrance against a budget: while it is open the money
   * is spoken for and the budget screens show it as committed. Setting a status
   * used to answer `{ id, status }` with a 200 whether or not there was a
   * commitment there at all, so "I released that purchase order" could be a
   * sentence about nothing while the budget still showed the money committed.
   */
  async setCommitmentStatus(council: string, user: string | null, id: string, status: string) {
    if (!['open', 'liquidated', 'cancelled'].includes(status)) {
      throw new BadRequestException(`"${status}" is not a commitment status. A commitment is open, liquidated or cancelled.`);
    }
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.gl_commitment SET status=$2 WHERE id=$1 RETURNING id, reference, amount, status`, [id, status]);
      if (!r.rowCount) throw new NotFoundException('That commitment is no longer in the register — it may already have been removed.');
      return { id, status, reference: r.rows[0].reference, amount: r.rows[0].amount };
    });
  }

  /** Reverse a posted journal with an equal-and-opposite journal. */
  /**
   * Reverse a journal ON THE CALLER'S OWN CONNECTION, inside their transaction.
   *
   * The sub-ledgers post through `postSubledgerJournal(c, ...)` for exactly this
   * reason - a journal and the record it belongs to commit together or not at all
   * - and there was no equivalent for the other direction. So cancelling an AR
   * invoice or an AP bill called `reverseJournal` below, which opens a SECOND
   * connection and commits independently, and wrapped it in `.catch(() => {})`
   * on top.
   *
   * Both halves of that were wrong, and the combination was silent. A closed
   * period, an already-reversed journal or a pool timeout threw, the catch
   * discarded it, and the outer transaction then committed the cancellation
   * anyway: the invoice went to `cancelled` with a zero balance, the debtor's
   * balance came down, and the original Dr Debtors / Cr Revenue / Cr GST journal
   * stayed posted in the general ledger. Debtors control overstated by the
   * invoice total, permanently, with revenue and GST recognised on an invoice
   * that no longer exists - a BAS overstatement - and the reconciliation report
   * showing a variance with nothing in the system to explain it. Nobody was told.
   * The mirror case was as bad: the reversal committed, then the outer transaction
   * rolled back, leaving a live invoice whose journal had been reversed.
   */
  async reverseJournalOn(c: any, user: string | null, id: string) {
    return this.reverseJournalBody(c, user, id);
  }

  async reverseJournal(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => this.reverseJournalBody(c, user, id));
  }

  private async reverseJournalBody(c: any, user: string | null, id: string) {
    {
      const j = (await c.query(`SELECT * FROM property.gl_journal WHERE id=$1`, [id])).rows[0];
      if (!j) throw new NotFoundException('Journal not found');
      if (j.status !== 'posted') throw new BadRequestException('Only a posted journal can be reversed');
      if (j.reversed) throw new BadRequestException('This journal has already been reversed');
      /* The JOB travels onto the reversal with the cost centre. A reversal that
         dropped it would leave the original cost on a works manager's job report
         for ever while the ledger had taken it back, which is exactly the drift
         the job dimension exists to prevent. */
      const entries = (await c.query(`SELECT id, account_id, debit, credit, narration, cost_centre_id, job_id, project_id, sub_project_id, fund FROM property.gl_entry WHERE journal_id=$1`, [id])).rows;
      const num = (await c.query(`SELECT meta.next_sequence_value('GL_MANUAL_JOURNAL') AS n`)).rows[0].n;
      // A reversal is a NEW event, dated today: post it into today's period so the
      // date and period agree — never the original's (possibly closed) prior period,
      // which would restate a reported year. Fall back to the original period only
      // when today isn't inside any defined period. Block a closed current period.
      const cur = (await c.query(
        `SELECT p.period_no, p.name, p.status, p.financial_year_id, f.code AS year_code
           FROM property.gl_period p JOIN property.financial_year f ON f.id=p.financial_year_id
          WHERE current_date BETWEEN p.start_date AND p.end_date ORDER BY p.start_date LIMIT 1`)).rows[0];
      if (cur && cur.status === 'closed') throw new BadRequestException(`The current period (${cur.name || cur.year_code}) is closed — reopen it to post a reversal.`);
      const rFy = cur ? cur.financial_year_id : j.financial_year_id;
      const rPeriodCode = cur ? cur.year_code : j.period_code;
      const rPeriodNo = cur ? cur.period_no : j.period_no;
      const rid = (await c.query(
        `INSERT INTO property.gl_journal (journal_number, journal_date, financial_year_id, period_code, period_no, source, journal_type, status, narration, total_debit, total_credit, posted_by, reverses_journal_id, fund)
         VALUES ($1, current_date, $2, $3, $4, 'reversal', 'manual', 'posted', $5, $6, $7, $8, $9, $10) RETURNING id`,
        [num, rFy, rPeriodCode, rPeriodNo, `Reversal of ${j.journal_number}`, j.total_credit, j.total_debit, user || 'System', id, j.fund || 'general'])).rows[0].id;
      for (const e of entries) {
        const nid = (await c.query(`INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration, cost_centre_id, job_id, project_id, sub_project_id, fund) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [rid, e.account_id, e.credit, e.debit, `Reversal: ${e.narration || ''}`, e.cost_centre_id, e.job_id, e.project_id || null, e.sub_project_id || null, e.fund || null])).rows[0].id;
        await copyTracking(c, 'GL', e.id, 'GL', nid);   // build 52: the tags come back with the reversal
      }
      await c.query(`UPDATE property.gl_journal SET reversed=true, status='reversed' WHERE id=$1`, [id]);
      return { id: rid, journalNumber: num, reverses: j.journal_number };
    }
  }

  // ---- GL enquiry -----------------------------------------------------------
  /** Transactions for one account, oldest→newest, with a running balance. */
  async accountTransactions(council: string, accountId: string, opts: { from?: string; to?: string } = {}) {
    const acc = (await this.tenant.query<any>(council,
      `SELECT id, code, name, normal_side AS "normalSide", account_type AS "accountType" FROM property.gl_account WHERE id=$1`, [accountId]))[0];
    if (!acc) throw new NotFoundException('Account not found');
    const params: any[] = [accountId]; const where: string[] = [`e.account_id=$1`, `j.status<>'draft'`];
    if (opts.from) { params.push(opts.from); where.push(`j.journal_date>=$${params.length}`); }
    if (opts.to) { params.push(opts.to); where.push(`j.journal_date<=$${params.length}`); }
    const rows = await this.tenant.query<any>(council,
      `SELECT j.journal_date AS "date", j.journal_number AS "journalNumber", j.source, e.debit, e.credit, e.narration
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id
        WHERE ${where.join(' AND ')} ORDER BY j.journal_date, j.posted_at`, params);
    const debitNormal = acc.normalSide === 'debit';
    let bal = 0;
    const tx = rows.map((r) => { bal = round2(bal + (debitNormal ? Number(r.debit) - Number(r.credit) : Number(r.credit) - Number(r.debit))); return { ...r, debit: Number(r.debit), credit: Number(r.credit), balance: bal }; });
    return { account: acc, closingBalance: bal, transactions: tx };
  }

  // ---- Statements -----------------------------------------------------------
  private async accountNets(council: string, opts: { yearId?: string; to?: string; excludeClose?: boolean; fund?: string } = {}) {
    const params: any[] = []; const where: string[] = [`j.status<>'draft'`];
    if (opts.yearId) { params.push(opts.yearId); where.push(`j.financial_year_id=$${params.length}`); }
    if (opts.to) { params.push(opts.to); where.push(`j.journal_date<=$${params.length}`); }
    if (opts.excludeClose) where.push(`j.source<>'close'`);
    // A line's own fund where it has one (an account in a fund, migration 0468), else its journal's.
    if (opts.fund) { params.push(opts.fund); where.push(`COALESCE(e.fund, j.fund)=$${params.length}`); }
    // NOTE: the journal filter lives on the LEFT JOIN, so a filtered-out journal
    // leaves j.id NULL — we must only sum entries whose journal actually matched,
    // otherwise a wrong-year (or close) entry would still contribute its amount.
    return this.tenant.query<any>(council,
      `SELECT a.id, a.code, a.name, a.account_type AS "accountType", a.normal_side AS "normalSide", a.parent_code AS "parentCode", a.is_control AS "isControl",
              COALESCE(sum(e.debit) FILTER (WHERE j.id IS NOT NULL),0) AS debit,
              COALESCE(sum(e.credit) FILTER (WHERE j.id IS NOT NULL),0) AS credit
         FROM property.gl_account a
         LEFT JOIN property.gl_entry e ON e.account_id=a.id
         LEFT JOIN property.gl_journal j ON j.id=e.journal_id AND ${where.join(' AND ')}
        GROUP BY a.id ORDER BY a.sort_order, a.code`, params);
  }

  async trialBalance(council: string, fund?: string) {
    const useFund = FinanceService.FUNDS.includes(fund as string) ? fund : undefined;
    const rows = await this.accountNets(council, useFund ? { fund: useFund } : {});
    let totalDebit = 0, totalCredit = 0;
    const accounts = rows.filter((r) => Number(r.debit) || Number(r.credit)).map((r) => {
      const net = round2(Number(r.debit) - Number(r.credit));
      const debit = net > 0 ? net : 0, credit = net < 0 ? -net : 0;
      totalDebit = round2(totalDebit + debit); totalCredit = round2(totalCredit + credit);
      return { code: r.code, name: r.name, accountType: r.accountType, debit, credit };
    });
    return { fund: useFund || 'all', accounts, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
  }

  /** Per-fund position (General / Water / Sewer / DWM). Each fund balances
   *  independently because every journal is single-fund and balanced — so this
   *  is the proof there is no cross-subsidy between funds. */
  async fundsSummary(council: string) {
    const present = (await this.tenant.query<any>(council,
      `SELECT DISTINCT fund FROM property.gl_journal WHERE status<>'draft'
        UNION SELECT DISTINCT e.fund FROM property.gl_entry e JOIN property.gl_journal j ON j.id = e.journal_id WHERE j.status<>'draft' AND e.fund IS NOT NULL`)).map((r) => r.fund);
    const funds = FinanceService.FUNDS.filter((f) => present.includes(f));
    const out = [] as any[];
    for (const f of (funds.length ? funds : ['general'])) {
      const tb = await this.trialBalance(council, f);
      out.push({ fund: f, totalDebit: tb.totalDebit, totalCredit: tb.totalCredit, balanced: tb.balanced, accounts: tb.accounts.length });
    }
    return { funds: out, allBalanced: out.every((f) => f.balanced) };
  }

  async incomeStatement(council: string, yearId?: string) {
    if (!yearId) { const cur = (await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0]; yearId = cur?.id; }
    // exclude the year-end close journal so the statement shows the year's real activity
    const rows = await this.accountNets(council, { yearId, excludeClose: true });
    const income = rows.filter((r) => r.accountType === 'income').map((r) => ({ code: r.code, name: r.name, amount: round2(Number(r.credit) - Number(r.debit)) })).filter((x) => x.amount !== 0);
    const expenses = rows.filter((r) => r.accountType === 'expense').map((r) => ({ code: r.code, name: r.name, amount: round2(Number(r.debit) - Number(r.credit)) })).filter((x) => x.amount !== 0);
    const totalIncome = round2(income.reduce((s, x) => s + x.amount, 0));
    const totalExpenses = round2(expenses.reduce((s, x) => s + x.amount, 0));
    return { income, expenses, totalIncome, totalExpenses, netResult: round2(totalIncome - totalExpenses) };
  }

  async balanceSheet(council: string, asAt?: string) {
    const rows = await this.accountNets(council, { to: asAt });
    const group = (type: string, creditNormal: boolean) => rows.filter((r) => r.accountType === type)
      .map((r) => ({ code: r.code, name: r.name, amount: round2(creditNormal ? Number(r.credit) - Number(r.debit) : Number(r.debit) - Number(r.credit)) })).filter((x) => x.amount !== 0);
    const assets = group('asset', false);
    const liabilities = group('liability', true);
    const equity = group('equity', true);
    const totalAssets = round2(assets.reduce((s, x) => s + x.amount, 0));
    const totalLiabilities = round2(liabilities.reduce((s, x) => s + x.amount, 0));
    const equityBase = round2(equity.reduce((s, x) => s + x.amount, 0));
    // current earnings not yet closed to equity = all income − all expense to date
    const totalIncome = round2(rows.filter((r) => r.accountType === 'income').reduce((s, r) => s + (Number(r.credit) - Number(r.debit)), 0));
    const totalExpense = round2(rows.filter((r) => r.accountType === 'expense').reduce((s, r) => s + (Number(r.debit) - Number(r.credit)), 0));
    const netResult = round2(totalIncome - totalExpense);
    const totalEquity = round2(equityBase + netResult);
    return {
      assets, liabilities, equity, netResult,
      totalAssets, totalLiabilities, totalEquity,
      balanced: totalAssets === round2(totalLiabilities + totalEquity),
    };
  }

  async budgetVsActual(council: string, yearId: string) {
    if (!yearId) { const cur = (await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0]; yearId = cur?.id; }
    const rows = await this.tenant.query<any>(council,
      `SELECT a.code, a.name, a.account_type AS "accountType", a.normal_side AS "normalSide",
              COALESCE(b.amount,0) AS budget,
              COALESCE((SELECT sum(CASE WHEN a.normal_side='credit' THEN e.credit - e.debit ELSE e.debit - e.credit END)
                          FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id
                         WHERE e.account_id=a.id AND j.financial_year_id=$1 AND j.status<>'draft'),0) AS actual
         FROM property.gl_account a
         LEFT JOIN property.gl_budget b ON b.account_id=a.id AND b.financial_year_id=$1 AND b.period_no IS NULL
        WHERE a.account_type IN ('income','expense') AND (b.amount IS NOT NULL OR EXISTS (
              SELECT 1 FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id WHERE e.account_id=a.id AND j.financial_year_id=$1))
        ORDER BY a.account_type DESC, a.sort_order, a.code`, [yearId]);
    // open commitments per account for this year (budget encumbrances)
    const commit = new Map<string, number>();
    for (const cm of await this.tenant.query<any>(council,
      `SELECT a.code, COALESCE(sum(cm.amount),0) AS c FROM property.gl_commitment cm JOIN property.gl_account a ON a.id=cm.account_id
        WHERE cm.financial_year_id=$1 AND cm.status='open' GROUP BY a.code`, [yearId])) commit.set(cm.code, Number(cm.c));
    return rows.map((r) => {
      const budget = round2(r.budget), actual = round2(r.actual), committed = round2(commit.get(r.code) || 0);
      const variance = round2(actual - budget);
      const pct = budget ? round2((variance / budget) * 100) : null;
      const available = round2(budget - actual - committed);   // meaningful for expenses
      return { code: r.code, name: r.name, accountType: r.accountType, budget, actual, committed, available, variance, variancePct: pct };
    });
  }

  /** Budget-vs-actual exceptions: only accounts whose variance exceeds a
   *  threshold ($ and/or %), for a quarterly-review style review. */
  async budgetVariance(council: string, yearId: string, thresholdAmount = 0, thresholdPct = 0) {
    const all = await this.budgetVsActual(council, yearId);
    return all.filter((r) => Math.abs(r.variance) >= Number(thresholdAmount || 0) &&
      (Number(thresholdPct || 0) === 0 || (r.variancePct != null && Math.abs(r.variancePct) >= Number(thresholdPct))));
  }

  // ---- Budget entry (maintain the annual budget per account) ----------------
  async listBudgets(council: string, yearId: string) {
    if (!yearId) { const cur = (await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0]; yearId = cur?.id; }
    return this.tenant.query(council,
      `SELECT a.id AS "accountId", a.code, a.name, a.account_type AS "accountType", COALESCE(b.amount,0) AS amount
         FROM property.gl_account a
         LEFT JOIN property.gl_budget b ON b.account_id=a.id AND b.financial_year_id=$1 AND b.period_no IS NULL
        WHERE a.account_type IN ('income','expense') AND a.is_active
        ORDER BY a.account_type DESC, a.sort_order, a.code`, [yearId]);
  }
  /** Save many annual budget figures at once (the budget-entry screen + import). */
  async saveBudgets(council: string, user: string | null, dto: { financialYearId: string; items: Array<{ accountId?: string; accountCode?: string; amount: number }> }) {
    if (!dto.financialYearId) throw new BadRequestException('Choose a financial year');
    return this.tenant.withUser(council, user, async (c) => {
      let saved = 0;
      for (const it of dto.items || []) {
        const acc = (await c.query(`SELECT id FROM property.gl_account WHERE ${it.accountId ? 'id=$1' : 'code=$1'}`, [it.accountId || it.accountCode])).rows[0];
        if (!acc) continue;
        // Budget entry sets the ADOPTED (original) budget. The revised budget is
        // always original + the sum of approved adjustments, so it stays consistent
        // with the QBRS. The annual budget has period_no = NULL, and since 0242
        // uq_gl_budget is NULLS NOT DISTINCT, so one upsert says it: the old
        // update-then-insert was check-then-act with no constraint able to back
        // it, and two officers saving the same year at once both inserted.
        const orig = round2(Number(it.amount) || 0);
        const adj = Number((await c.query(`SELECT COALESCE(sum(amount),0) AS s FROM property.budget_adjustment WHERE account_id=$1 AND financial_year_id=$2`, [acc.id, dto.financialYearId])).rows[0].s);
        const revised = round2(orig + adj);
        await c.query(
          `INSERT INTO property.gl_budget (account_id, financial_year_id, period_no, amount, original_amount) VALUES ($1,$2,NULL,$3,$4)
           ON CONFLICT (account_id, financial_year_id, period_no) DO UPDATE SET amount=EXCLUDED.amount, original_amount=EXCLUDED.original_amount`,
          [acc.id, dto.financialYearId, revised, orig]);
        saved++;
      }
      return { saved };
    });
  }

  // ---- Budget adjustments & Quarterly Budget Review Statement (QBRS) ---------
  /** Revised budget = adopted (original) + every approved adjustment. One upsert:
   *  the annual row is period_no = NULL and uq_gl_budget is NULLS NOT DISTINCT
   *  since 0242, so the conflict arbiter matches it. `original_amount` is kept,
   *  not overwritten — an adjustment revises the budget, it never re-adopts it. */
  private async recomputeRevised(c: PoolClient, accountId: string, financialYearId: string) {
    const orig = Number((await c.query(`SELECT COALESCE(original_amount, amount, 0) AS o FROM property.gl_budget WHERE account_id=$1 AND financial_year_id=$2 AND period_no IS NULL`, [accountId, financialYearId])).rows[0]?.o || 0);
    const adj = Number((await c.query(`SELECT COALESCE(sum(amount),0) AS s FROM property.budget_adjustment WHERE account_id=$1 AND financial_year_id=$2`, [accountId, financialYearId])).rows[0].s);
    const revised = round2(orig + adj);
    await c.query(
      `INSERT INTO property.gl_budget (account_id, financial_year_id, period_no, amount, original_amount) VALUES ($1,$2,NULL,$3,$4)
       ON CONFLICT (account_id, financial_year_id, period_no)
       DO UPDATE SET amount=EXCLUDED.amount, original_amount=COALESCE(property.gl_budget.original_amount, EXCLUDED.original_amount)`,
      [accountId, financialYearId, revised, round2(orig)]);
    return revised;
  }

  /** Approve one or more budget adjustments (revotes) in a quarter — each is a
   *  signed change to the revised budget with a reason, recorded for the QBRS. */
  async adjustBudget(council: string, user: string | null, dto: { financialYearId: string; quarter: number; adjustments: Array<{ accountId?: string; accountCode?: string; amount: number; reason?: string }> }) {
    if (!dto.financialYearId) throw new BadRequestException('Choose a financial year');
    const quarter = Number(dto.quarter);
    if (!(quarter >= 1 && quarter <= 4)) throw new BadRequestException('Quarter must be 1–4');
    return this.tenant.withUser(council, user, async (c) => {
      let applied = 0;
      for (const a of dto.adjustments || []) {
        const acc = (await c.query(`SELECT id FROM property.gl_account WHERE ${a.accountId ? 'id=$1' : 'code=$1'}`, [a.accountId || a.accountCode])).rows[0];
        if (!acc || !Number(a.amount)) continue;
        await c.query(`INSERT INTO property.budget_adjustment (financial_year_id, account_id, quarter, amount, reason, adjusted_by) VALUES ($1,$2,$3,$4,$5,$6)`,
          [dto.financialYearId, acc.id, quarter, round2(Number(a.amount)), a.reason || null, user]);
        await this.recomputeRevised(c, acc.id, dto.financialYearId);
        applied++;
      }
      return { applied };
    });
  }

  /** Record the responsible accounting officer's quarterly review statement. */
  async saveBudgetReview(council: string, user: string | null, dto: { financialYearId: string; quarter: number; position?: string; commentary?: string; responsibleOfficer?: string }) {
    const quarter = Number(dto.quarter);
    if (!dto.financialYearId || !(quarter >= 1 && quarter <= 4)) throw new BadRequestException('Choose a financial year and quarter (1–4)');
    const position = dto.position === 'unsatisfactory' ? 'unsatisfactory' : 'satisfactory';
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.budget_review (financial_year_id, quarter, position, commentary, responsible_officer, reviewed_by)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (financial_year_id, quarter) DO UPDATE SET position=EXCLUDED.position, commentary=EXCLUDED.commentary, responsible_officer=EXCLUDED.responsible_officer, reviewed_by=EXCLUDED.reviewed_by, reviewed_at=now()`,
        [dto.financialYearId, quarter, position, dto.commentary || null, dto.responsibleOfficer || null, user]);
      return { ok: true, quarter, position };
    });
  }

  /**
   * Quarterly Budget Review Statement (LG Reg cl.203): per income/expense
   * account — original budget, approved changes this quarter and prior quarters,
   * revised budget as at the quarter, and actual year-to-date — with the operating
   * result and the responsible accounting officer's statement.
   */
  async qbrs(council: string, yearId: string, quarter: number) {
    const y = (await this.tenant.query<any>(council,
      /* Aliased, because this row is RETURNED to the client as `year` on the
         quarterly budget review, and a DTO is camelCase. db/apishapetest.js
         counts the endpoints that hand out a raw column name; this was one. */
      yearId ? `SELECT id, code, start_date AS "startDate", end_date AS "endDate" FROM property.financial_year WHERE id=$1`
             : `SELECT id, code, start_date AS "startDate", end_date AS "endDate" FROM property.financial_year WHERE is_current LIMIT 1`, yearId ? [yearId] : []))[0];
    if (!y) throw new NotFoundException('Financial year not found');
    const q = Math.min(4, Math.max(1, Number(quarter) || 1));
    // The quarter-end date (start + q*3 months − 1 day), clamped to the year end.
    const qEnd = (await this.tenant.query<any>(council,
      `SELECT LEAST(($1::date + ($2 || ' months')::interval - interval '1 day')::date, $3::date) AS d`, [y.startDate, q * 3, y.endDate]))[0].d;

    const rows = await this.tenant.query<any>(council,
      `SELECT a.id, a.code, a.name, a.account_type AS "accountType",
              COALESCE(b.original_amount, b.amount, 0) AS original,
              COALESCE((SELECT sum(amount) FROM property.budget_adjustment adj WHERE adj.account_id=a.id AND adj.financial_year_id=$1 AND adj.quarter = $2),0) AS adj_this,
              COALESCE((SELECT sum(amount) FROM property.budget_adjustment adj WHERE adj.account_id=a.id AND adj.financial_year_id=$1 AND adj.quarter < $2),0) AS adj_prior,
              COALESCE((SELECT sum(CASE WHEN a.account_type='income' THEN e.credit-e.debit ELSE e.debit-e.credit END)
                          FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id
                         WHERE e.account_id=a.id AND j.status<>'draft' AND j.journal_date >= $3 AND j.journal_date <= $4),0) AS actual_ytd
         FROM property.gl_account a
         LEFT JOIN property.gl_budget b ON b.account_id=a.id AND b.financial_year_id=$1 AND b.period_no IS NULL
        WHERE a.account_type IN ('income','expense') AND a.is_active
        ORDER BY a.account_type DESC, a.sort_order, a.code`, [y.id, q, y.startDate, qEnd]);

    const lines = rows.map((r) => {
      const original = round2(Number(r.original));
      const adjThisQuarter = round2(Number(r.adj_this));
      const adjPrior = round2(Number(r.adj_prior));
      const revised = round2(original + adjPrior + adjThisQuarter);
      const actualYtd = round2(Number(r.actual_ytd));
      return { code: r.code, name: r.name, accountType: r.accountType, original, adjPrior, adjThisQuarter, revised, actualYtd, projectedYearEnd: revised, variance: round2(revised - original) };
    });
    const sum = (t: string, f: (l: any) => number) => round2(lines.filter((l) => l.accountType === t).reduce((s, l) => s + f(l), 0));
    const totals = {
      originalIncome: sum('income', (l) => l.original), revisedIncome: sum('income', (l) => l.revised), actualIncome: sum('income', (l) => l.actualYtd),
      originalExpense: sum('expense', (l) => l.original), revisedExpense: sum('expense', (l) => l.revised), actualExpense: sum('expense', (l) => l.actualYtd),
    } as any;
    totals.originalResult = round2(totals.originalIncome - totals.originalExpense);
    totals.revisedResult = round2(totals.revisedIncome - totals.revisedExpense);
    totals.actualResult = round2(totals.actualIncome - totals.actualExpense);
    const review = (await this.tenant.query<any>(council,
      `SELECT quarter, position, commentary, responsible_officer AS "responsibleOfficer", reviewed_at AS "reviewedAt"
         FROM property.budget_review WHERE financial_year_id=$1 AND quarter=$2`, [y.id, q]))[0] || null;
    return { year: y, quarter: q, asAtDate: qEnd, income: lines.filter((l) => l.accountType === 'income'), expenses: lines.filter((l) => l.accountType === 'expense'), totals, review };
  }

  // ---- Ledger integrity / health checks -------------------------------------
  /** Authority-style ledger checks: the whole ledger balances, every journal
   *  balances, nothing posted into a closed period, no orphaned entries, and no
   *  manual postings sitting on a control account. */
  async ledgerIntegrity(council: string) {
    const tb = await this.trialBalance(council);
    const unbalancedJournals = await this.tenant.query(council,
      `SELECT j.journal_number AS "journalNumber", j.journal_date AS "journalDate", j.source,
              round(sum(e.debit)::numeric,2) AS debit, round(sum(e.credit)::numeric,2) AS credit
         FROM property.gl_journal j JOIN property.gl_entry e ON e.journal_id=j.id
        WHERE j.status<>'draft' GROUP BY j.id HAVING round(sum(e.debit)::numeric,2) <> round(sum(e.credit)::numeric,2)
        ORDER BY j.journal_date LIMIT 100`);
    const closedPeriodPostings = await this.tenant.query(council,
      `SELECT j.journal_number AS "journalNumber", j.journal_date AS "journalDate", j.source, p.name AS "period"
         FROM property.gl_journal j JOIN property.gl_period p ON p.financial_year_id=j.financial_year_id AND p.period_no=j.period_no
        WHERE p.status='closed' AND j.status='posted' AND j.source IN ('manual','batch','standing')
        ORDER BY j.journal_date LIMIT 100`);
    const controlViolations = await this.tenant.query(council,
      `SELECT DISTINCT a.code, a.name, j.journal_number AS "journalNumber"
         FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id
         JOIN property.gl_journal j ON j.id=e.journal_id
        WHERE a.is_control AND j.source IN ('manual','standing','batch') AND j.status='posted'
        ORDER BY a.code LIMIT 100`);
    const orphanEntries = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.gl_entry e LEFT JOIN property.gl_journal j ON j.id=e.journal_id WHERE j.id IS NULL`))[0].n);
    const checks = [
      { key: 'ledger_balanced', label: 'Ledger is in balance (total debits = total credits)', ok: tb.balanced, detail: `Dr ${this.money(tb.totalDebit)} / Cr ${this.money(tb.totalCredit)}` },
      { key: 'journals_balanced', label: 'Every posted journal balances', ok: unbalancedJournals.length === 0, detail: unbalancedJournals.length ? `${unbalancedJournals.length} unbalanced` : 'All balanced', rows: unbalancedJournals },
      { key: 'closed_periods', label: 'No manual postings into a closed period', ok: closedPeriodPostings.length === 0, detail: closedPeriodPostings.length ? `${closedPeriodPostings.length} found` : 'None', rows: closedPeriodPostings },
      { key: 'control_accounts', label: 'No manual journals posted to a control account', ok: controlViolations.length === 0, detail: controlViolations.length ? `${controlViolations.length} found` : 'None', rows: controlViolations },
      { key: 'orphan_entries', label: 'No orphaned ledger entries', ok: orphanEntries === 0, detail: orphanEntries ? `${orphanEntries} orphaned` : 'None' },
    ];
    return { healthy: checks.every((c) => c.ok), checks };
  }

  // ---- Printable standard reports (HTML) -----------------------------------
  /* Async and council-scoped because the shell now carries the COUNCIL's colour
   * rather than the product's abandoned legacy purple. Every standard report —
   * chart of accounts, trial balance, general ledger, BAS, TPAR, by-function —
   * comes through here, which is why one change moves all seven. */
  private async reportShell(council: string, title: string, body: string) {
    const T = printTheme(await this.brand.tokens(council));
    return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>
      body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#222;margin:32px;font-size:13px}
      h1{color:${T.brand};font-size:20px;margin:0 0 2px} .sub{color:#888;margin-bottom:18px;font-size:12px}
      table{width:100%;border-collapse:collapse} th{text-align:left;color:#888;font-size:11px;text-transform:uppercase;letter-spacing:.4px;border-bottom:2px solid ${T.edge};padding:7px 10px}
      td{padding:7px 10px;border-bottom:1px solid ${T.edge}} .r{text-align:right;font-variant-numeric:tabular-nums} .b{font-weight:700}
      .grp{background:${T.wash};font-weight:700;color:${T.brand}} tfoot td{font-weight:800;border-top:2px solid ${T.brand}}
      @media print{body{margin:0}}</style></head><body>${body}</body></html>`;
  }
  private money(n: number) { return '$' + Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  async chartOfAccountsHtml(council: string) {
    const rows = await this.listAccounts(council) as any[];
    const body = rows.map((a) => `<tr class="${a.parentCode == null ? 'grp' : ''}"><td>${escPrint(a.code)}</td><td>${escPrint(a.name)}</td><td style="text-transform:capitalize">${escPrint(a.accountType)}</td><td style="text-transform:capitalize">${escPrint(a.normalSide)}</td><td>${a.isControl ? '●' : ''}</td></tr>`).join('');
    return this.reportShell(council, 'Chart of Accounts', `<h1>Chart of Accounts</h1><div class="sub">${rows.length} accounts</div>
      <table><thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Normal side</th><th>Control</th></tr></thead><tbody>${body}</tbody></table>`);
  }

  /**
   * WP03.07: the printable confirmation of one journal. The accounts and every
   * line, the reason, the category, the period, who prepared it and when, and
   * who approved it and how, or that it needed no approval. A draft says so in
   * its heading, so a printout of an unposted journal is never mistaken for a
   * posted one.
   */
  async journalConfirmationHtml(council: string, id: string) {
    const j = await this.getJournal(council, id);
    const esc = (v: any) => escPrint(v == null ? '' : String(v));
    const state = j.status === 'posted' ? (j.reversed ? 'Posted, since reversed' : 'Posted') : j.approvalStatus === 'pending' ? 'Waiting for approval, not posted' : 'Draft, not posted';
    const approval = j.approvedBy
      ? `${esc(j.approvedBy)}, ${esc(String(j.approvedAt || '').slice(0, 16).replace('T', ' '))}${j.approvedVia ? ` (${esc(j.approvedVia)})` : ''}${j.approvalReference ? `, request ${esc(j.approvalReference)}` : ''}`
      : j.approvalStatus === 'pending' ? `Waiting${j.approvalReference ? `, request ${esc(j.approvalReference)}` : ''}` : 'Not required for this journal';
    const lines = (j.lines || []).map((l: any) => `<tr><td>${esc(l.accountCode)}</td><td>${esc(l.accountName)}</td><td>${esc(l.costCentreCode || '')}</td><td>${esc(l.jobNumber || '')}</td><td>${esc(l.narration || '')}</td><td class="r">${Number(l.debit) ? this.money(l.debit) : ''}</td><td class="r">${Number(l.credit) ? this.money(l.credit) : ''}</td></tr>`).join('');
    return this.reportShell(council, `Journal ${j.journalNumber}`, `<h1>Journal confirmation ${esc(j.journalNumber)}</h1>
      <div class="sub">${esc(state)}</div>
      <table><tbody>
        <tr><th>Date</th><td>${esc(String(j.journalDate).slice(0, 10))}</td><th>Period</th><td>${esc(j.periodCode || '')}${j.periodNo ? ` period ${esc(j.periodNo)}` : ''}</td></tr>
        <tr><th>Category</th><td>${esc(j.categoryName || j.category || j.journalType)}</td><th>Source</th><td>${esc(j.source)}</td></tr>
        <tr><th>Reason</th><td colspan="3">${esc(j.narration)}</td></tr>
        <tr><th>Prepared by</th><td>${esc(j.preparedBy || j.postedBy || '')}</td><th>Posted</th><td>${j.status === 'posted' ? esc(String(j.postedAt || '').slice(0, 16).replace('T', ' ')) : 'Not posted'}</td></tr>
        <tr><th>Approved by</th><td colspan="3">${approval}</td></tr>
      </tbody></table>
      <table><thead><tr><th>Account</th><th>Name</th><th>Cost centre</th><th>Job</th><th>Detail</th><th class="r">Debit</th><th class="r">Credit</th></tr></thead>
      <tbody>${lines}</tbody>
      <tfoot><tr><td colspan="5">Total</td><td class="r">${this.money(j.totalDebit)}</td><td class="r">${this.money(j.totalCredit)}</td></tr></tfoot></table>`);
  }

  async trialBalanceHtml(council: string) {
    const tb = await this.trialBalance(council);
    const body = tb.accounts.map((a: any) => `<tr><td>${a.code}</td><td>${a.name}</td><td class="r">${a.debit ? this.money(a.debit) : ''}</td><td class="r">${a.credit ? this.money(a.credit) : ''}</td></tr>`).join('');
    return this.reportShell(council, 'Trial Balance', `<h1>Trial Balance</h1><div class="sub">${tb.balanced ? 'Balanced' : 'OUT OF BALANCE'}</div>
      <table><thead><tr><th>Code</th><th>Account</th><th class="r">Debit</th><th class="r">Credit</th></tr></thead><tbody>${body}</tbody>
      <tfoot><tr><td colspan="2">Total</td><td class="r">${this.money(tb.totalDebit)}</td><td class="r">${this.money(tb.totalCredit)}</td></tr></tfoot></table>`);
  }

  async generalLedgerHtml(council: string, yearId?: string) {
    const params: any[] = []; const where: string[] = [`j.status<>'draft'`];
    if (yearId) { params.push(yearId); where.push(`j.financial_year_id=$${params.length}`); }
    const rows = await this.tenant.query<any>(council,
      `SELECT a.code, a.name, a.normal_side, j.journal_date AS date, j.journal_number AS jn, j.source, e.debit, e.credit, e.narration
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE ${where.join(' AND ')} ORDER BY a.sort_order, a.code, j.journal_date, j.posted_at`, params);
    let html = ''; let cur = ''; let bal = 0; let debitNormal = true;
    for (const r of rows) {
      if (r.code !== cur) {
        if (cur) html += `<tr class="b"><td colspan="5" class="r">Closing balance</td><td class="r b">${this.money(bal)}</td></tr>`;
        cur = r.code; bal = 0; debitNormal = r.normal_side === 'debit';
        html += `<tr class="grp"><td colspan="6">${escPrint(r.code)} · ${escPrint(r.name)}</td></tr>`;
      }
      bal = Math.round((bal + (debitNormal ? Number(r.debit) - Number(r.credit) : Number(r.credit) - Number(r.debit))) * 100) / 100;
      html += `<tr><td>${String(r.date).slice(0, 10)}</td><td>${r.jn}</td><td style="text-transform:capitalize">${r.source}</td><td>${r.narration || ''}</td><td class="r">${Number(r.debit) ? this.money(r.debit) : Number(r.credit) ? this.money(r.credit) : ''}</td><td class="r">${this.money(bal)}</td></tr>`;
    }
    if (cur) html += `<tr class="b"><td colspan="5" class="r">Closing balance</td><td class="r b">${this.money(bal)}</td></tr>`;
    return this.reportShell(council, 'General Ledger', `<h1>General Ledger — transaction detail</h1><div class="sub">All posted transactions by account</div>
      <table><thead><tr><th>Date</th><th>Journal</th><th>Source</th><th>Detail</th><th class="r">Amount</th><th class="r">Balance</th></tr></thead><tbody>${html}</tbody></table>`);
  }

  // ---- CSV export (opens natively in Excel) --------------------------------
  private csvCell(v: any) { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
  private toCsv(headers: string[], rows: any[][]) {
    return '﻿' + [headers, ...rows].map((r) => r.map((x) => this.csvCell(x)).join(',')).join('\r\n');
  }
  async chartOfAccountsCsv(council: string) {
    const rows = await this.listAccounts(council) as any[];
    return this.toCsv(['Code', 'Name', 'Type', 'Normal side', 'Control'],
      rows.map((a) => [a.code, a.name, a.accountType, a.normalSide, a.isControl ? 'Yes' : '']));
  }
  async trialBalanceCsv(council: string, fund?: string) {
    const tb = await this.trialBalance(council, fund);
    const body = tb.accounts.map((a: any) => [a.code, a.name, a.debit ? Number(a.debit).toFixed(2) : '', a.credit ? Number(a.credit).toFixed(2) : '']);
    body.push(['', 'Total', Number(tb.totalDebit).toFixed(2), Number(tb.totalCredit).toFixed(2)]);
    return this.toCsv(['Code', 'Account', 'Debit', 'Credit'], body);
  }
  /* Bounded. This read every general ledger line for a financial year with no
     limit - hundreds of thousands on a real council - into a JavaScript array
     and built the whole CSV as one string in heap, inside the request. */
  private static readonly GL_CSV_MAX = Number(process.env.GL_CSV_MAX_ROWS ?? 250_000);

  async generalLedgerCsv(council: string, yearId?: string) {
    const params: any[] = []; const where: string[] = [`j.status<>'draft'`];
    if (yearId) { params.push(yearId); where.push(`j.financial_year_id=$${params.length}`); }
    const rows = await this.tenant.query<any>(council,
      `SELECT a.code, a.name, a.normal_side, j.journal_date AS date, j.journal_number AS jn, j.source, e.debit, e.credit, e.narration
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE ${where.join(' AND ')} ORDER BY a.sort_order, a.code, j.journal_date, j.posted_at
        LIMIT ${FinanceService.GL_CSV_MAX}`, params);
    const out: any[][] = []; let cur = ''; let bal = 0; let debitNormal = true;
    for (const r of rows) {
      if (r.code !== cur) { cur = r.code; bal = 0; debitNormal = r.normal_side === 'debit'; }
      bal = round2(bal + (debitNormal ? Number(r.debit) - Number(r.credit) : Number(r.credit) - Number(r.debit)));
      out.push([r.code, r.name, String(r.date).slice(0, 10), r.jn, r.source, r.narration || '', Number(r.debit).toFixed(2), Number(r.credit).toFixed(2), bal.toFixed(2)]);
    }
    return this.toCsv(['Account code', 'Account', 'Date', 'Journal', 'Source', 'Detail', 'Debit', 'Credit', 'Running balance'], out);
  }
  async byFunctionCsv(council: string, yearId?: string) {
    const d = await this.byFunction(council, yearId);
    const body = d.functions.map((f: any) => [f.name, Number(f.income).toFixed(2), Number(f.expenses).toFixed(2), Number(f.net).toFixed(2)]);
    body.push(['Total', Number(d.totals.income).toFixed(2), Number(d.totals.expenses).toFixed(2), Number(d.totals.net).toFixed(2)]);
    return this.toCsv(['Function', 'Income', 'Expenses', 'Net result'], body);
  }

  // ---- BAS / GST worksheet --------------------------------------------------
  /** Business Activity Statement worksheet for a period. GST Collected (2200) is
   *  the GST on sales the council owes the ATO; GST Paid (1300) is the input
   *  credit it reclaims. Net = 1A − 1B (positive = payable to the ATO). */
  async gstReport(council: string, from?: string, to?: string) {
    const fromDate = from || new Date(new Date().getFullYear(), 0, 1).toISOString().slice(0, 10);
    const toDate = to || new Date().toISOString().slice(0, 10);
    const q = async (code: string, side: 'debit' | 'credit') => {
      const r = (await this.tenant.query<any>(council,
        `SELECT COALESCE(sum(e.debit),0) AS debit, COALESCE(sum(e.credit),0) AS credit
           FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id
           JOIN property.gl_account a ON a.id=e.account_id
          WHERE a.code=$1 AND j.status<>'draft' AND j.journal_date BETWEEN $2 AND $3`, [code, fromDate, toDate]))[0];
      return side === 'credit' ? round2(Number(r.credit) - Number(r.debit)) : round2(Number(r.debit) - Number(r.credit));
    };
    // income (sales) and expense (purchases) totals for context labels
    const io = (await this.tenant.query<any>(council,
      `SELECT a.account_type AS t, COALESCE(sum(CASE WHEN a.account_type='income' THEN e.credit-e.debit ELSE e.debit-e.credit END),0) AS amt
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE a.account_type IN ('income','expense') AND j.status<>'draft' AND j.source<>'close' AND j.journal_date BETWEEN $1 AND $2
        GROUP BY a.account_type`, [fromDate, toDate]));
    const totalIncome = round2(Number(io.find((x: any) => x.t === 'income')?.amt || 0));
    const totalExpense = round2(Number(io.find((x: any) => x.t === 'expense')?.amt || 0));
    const gstOnSales = await q('2200', 'credit');    // 1A
    const gstOnPurchases = await q('1300', 'debit');  // 1B
    /* G1 AND G3 FROM THE TAX ON EACH TRANSACTION (M20 WP16.02). Journal by
       journal: the income in it that carried GST is ten times the GST it
       credited to 2200 (never more than the income itself), and the rest of
       its income is GST-free, which is G3. Rates, most grants and interest
       land in G3 by themselves because nothing in their journals credits GST.
       Sales are the income accounts that are not capital grants, contributed
       assets or disposal gains, which are not supplies. */
    const split = (await this.tenant.query<any>(council,
      `WITH per AS (
         SELECT j.id,
                COALESCE(sum(e.credit-e.debit) FILTER (WHERE a.account_type='income' AND COALESCE(a.wa_nature,'') NOT IN ('grants_capital','profit_disposal')),0) AS income,
                COALESCE(sum(e.credit-e.debit) FILTER (WHERE a.code='2200'),0) AS gst
           FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
          WHERE j.status<>'draft' AND j.source<>'close' AND j.journal_date BETWEEN $1 AND $2 GROUP BY j.id)
       SELECT COALESCE(sum(LEAST(GREATEST(gst,0)*10, GREATEST(income,0))),0) AS taxable, COALESCE(sum(GREATEST(income,0) - LEAST(GREATEST(gst,0)*10, GREATEST(income,0))),0) AS gstfree,
              COALESCE(sum(LEAST(income,0)),0) AS adjustments
         FROM per`, [fromDate, toDate]))[0];
    const g3 = round2(Number(split.gstfree));
    const g1 = round2(Number(split.taxable) + Number(split.gstfree) + Number(split.adjustments) + gstOnSales);   // total sales incl GST
    const netGst = round2(gstOnSales - gstOnPurchases);
    return {
      from: fromDate, to: toDate,
      g1TotalSales: g1,                     // G1  total sales (incl GST)
      g3GstFreeSales: g3,                   // G3  GST-free sales (in G1)
      totalIncome, totalExpense,
      gstOnSales,                           // 1A  GST on sales
      gstOnPurchases,                       // 1B  GST on purchases (input credits)
      netGst,                               // 1A − 1B  (positive = payable to ATO)
      payableToAto: netGst >= 0 ? netGst : 0,
      refundFromAto: netGst < 0 ? -netGst : 0,
    };
  }

  async gstReportHtml(council: string, from?: string, to?: string) {
    const b = await this.gstReport(council, from, to);
    const row = (label: string, val: number, strong = false) => `<tr${strong ? ' class="b"' : ''}><td>${label}</td><td class="r">${this.money(val)}</td></tr>`;
    return this.reportShell(council, 'BAS — GST Worksheet', `<h1>BAS — GST Worksheet</h1><div class="sub">${b.from} to ${b.to}</div>
      <table><thead><tr><th>Label</th><th class="r">Amount</th></tr></thead><tbody>
        ${row('G1 · Total sales (incl. GST)', b.g1TotalSales)}
        ${row('1A · GST on sales', b.gstOnSales)}
        ${row('1B · GST on purchases (input credits)', b.gstOnPurchases)}
      </tbody><tfoot>
        ${row(b.netGst >= 0 ? 'Net GST payable to the ATO' : 'Net GST refund from the ATO', Math.abs(b.netGst), true)}
      </tfoot></table>
      <div class="sub" style="margin-top:14px">Total income ${this.money(b.totalIncome)} · Total expenses ${this.money(b.totalExpense)} for the period. GST is reported on an accruals basis from the GST Collected (2200) and GST Paid (1300) accounts.</div>`);
  }

  // ---- Full BAS (GST + PAYG) + TPAR / no-ABN withholding --------------------
  private readonly NO_ABN_RATE = 0.47;   // ATO no-ABN withholding rate
  private periodDefaults(from?: string, to?: string) {
    const fromDate = from || new Date(new Date().getFullYear(), 0, 1).toISOString().slice(0, 10);
    const toDate = to || new Date().toISOString().slice(0, 10);
    return { fromDate, toDate };
  }
  /** G10 (capital) / G11 (non-capital) purchases, GST-inclusive, from AP bills. */
  private async purchaseSplit(council: string, fromDate: string, toDate: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT a.account_type AS t,
              COALESCE(sum(l.amount + l.gst_amount),0) AS incl
         FROM property.ap_invoice i
         JOIN property.ap_invoice_line l ON l.invoice_id=i.id
         LEFT JOIN property.gl_account a ON a.id=l.expense_account_id
        WHERE i.status<>'cancelled' AND i.invoice_date BETWEEN $1 AND $2
        GROUP BY a.account_type`, [fromDate, toDate]);
    let capital = 0, nonCapital = 0;
    for (const r of rows) { if (r.t === 'asset') capital = round2(capital + Number(r.incl)); else nonCapital = round2(nonCapital + Number(r.incl)); }
    return { g10CapitalPurchases: capital, g11NonCapitalPurchases: nonCapital };
  }
  /** No-ABN withholding (W4): the amount actually withheld and posted to the PAYG
   *  Withholding Payable liability on payments in the period to no-ABN suppliers. */
  async noAbnWithholding(council: string, from?: string, to?: string) {
    const { fromDate, toDate } = this.periodDefaults(from, to);
    const rows = await this.tenant.query<any>(council,
      `SELECT cr.id, cr.creditor_number AS "creditorNumber", cr.name, cr.abn,
              COALESCE(sum(pm.amount),0) AS "grossPaid",
              COALESCE(sum(pm.withheld),0) AS "withheld"
         FROM property.ap_creditor cr
         JOIN property.ap_payment pm ON pm.creditor_id=cr.id AND pm.payment_date BETWEEN $1 AND $2
        WHERE (cr.abn IS NULL OR btrim(cr.abn)='') AND cr.withholding_exempt=false
        GROUP BY cr.id, cr.creditor_number, cr.name, cr.abn
       HAVING COALESCE(sum(pm.amount),0) > 0
        ORDER BY "withheld" DESC, "grossPaid" DESC`, [fromDate, toDate]);
    const suppliers = rows.map((r: any) => ({
      id: r.id, creditorNumber: r.creditorNumber, name: r.name,
      grossPaid: round2(Number(r.grossPaid)), withheld: round2(Number(r.withheld)),
    }));
    const totalGross = round2(suppliers.reduce((s: number, x: any) => s + x.grossPaid, 0));
    const totalWithheld = round2(suppliers.reduce((s: number, x: any) => s + x.withheld, 0));
    return { from: fromDate, to: toDate, rate: this.NO_ABN_RATE, suppliers, totalGross, totalWithheld };
  }
  async getBasPeriod(council: string, from: string, to: string) {
    return (await this.tenant.query<any>(council,
      `SELECT id, period_from AS "periodFrom", period_to AS "periodTo", w1_wages AS "w1Wages", w2_withheld AS "w2Withheld", notes, finalised
         FROM property.bas_period WHERE period_from=$1 AND period_to=$2`, [from, to]))[0] || null;
  }
  async saveBasPeriod(council: string, user: string | null, dto: any) {
    const { fromDate, toDate } = this.periodDefaults(dto.from, dto.to);
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.bas_period (period_from, period_to, w1_wages, w2_withheld, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (period_from, period_to) DO UPDATE SET w1_wages=EXCLUDED.w1_wages, w2_withheld=EXCLUDED.w2_withheld, notes=EXCLUDED.notes, updated_at=now()`,
        [fromDate, toDate, round2(Number(dto.w1Wages || 0)), round2(Number(dto.w2Withheld || 0)), dto.notes || null, user]);
      return this.getBasPeriod(council, fromDate, toDate);
    });
  }
  /** The full BAS worksheet: GST (G1/G10/G11/1A/1B) + PAYG (W1/W2 recorded,
   *  W4 no-ABN withholding computed), and the net amount payable to the ATO. */
  async basWorksheet(council: string, from?: string, to?: string) {
    const gst = await this.gstReport(council, from, to);
    const { fromDate, toDate } = this.periodDefaults(from, to);
    const purchases = await this.purchaseSplit(council, fromDate, toDate);
    const withholding = await this.noAbnWithholding(council, fromDate, toDate);
    const period = await this.getBasPeriod(council, fromDate, toDate);
    const w1 = round2(Number(period?.w1Wages || 0));
    const w2 = round2(Number(period?.w2Withheld || 0));
    const w4 = round2(withholding.totalWithheld);
    // Summary: 1A (GST on sales) + W2 + W4 − 1B (GST credits) = net to ATO.
    const netToAto = round2(gst.gstOnSales + w2 + w4 - gst.gstOnPurchases);
    return {
      from: fromDate, to: toDate,
      g1TotalSales: gst.g1TotalSales,
      g3GstFreeSales: gst.g3GstFreeSales,
      g10CapitalPurchases: purchases.g10CapitalPurchases,
      g11NonCapitalPurchases: purchases.g11NonCapitalPurchases,
      gstOnSales: gst.gstOnSales,             // 1A
      gstOnPurchases: gst.gstOnPurchases,     // 1B
      w1Wages: w1, w2Withheld: w2, w4NoAbnWithheld: w4,
      netGst: gst.netGst,
      netToAto,
      payableToAto: netToAto >= 0 ? netToAto : 0,
      refundFromAto: netToAto < 0 ? -netToAto : 0,
      periodRecorded: !!period,
      totalIncome: gst.totalIncome, totalExpense: gst.totalExpense,
    };
  }
  async basWorksheetHtml(council: string, from?: string, to?: string) {
    const b = await this.basWorksheet(council, from, to);
    const row = (label: string, val: number, strong = false) => `<tr${strong ? ' class="b"' : ''}><td>${label}</td><td class="r">${this.money(val)}</td></tr>`;
    return this.reportShell(council, 'BAS — Business Activity Statement', `<h1>Business Activity Statement</h1><div class="sub">${b.from} to ${b.to}</div>
      <table><thead><tr><th>Label</th><th class="r">Amount</th></tr></thead><tbody>
        <tr class="grp"><td colspan="2">GST</td></tr>
        ${row('G1 · Total sales (incl. GST)', b.g1TotalSales)}
        ${row('G3 · GST-free sales (in G1)', b.g3GstFreeSales)}
        ${row('G10 · Capital purchases (incl. GST)', b.g10CapitalPurchases)}
        ${row('G11 · Non-capital purchases (incl. GST)', b.g11NonCapitalPurchases)}
        ${row('1A · GST on sales', b.gstOnSales)}
        ${row('1B · GST on purchases (input credits)', b.gstOnPurchases)}
        <tr class="grp"><td colspan="2">PAYG withholding</td></tr>
        ${row('W1 · Total salary, wages & other payments', b.w1Wages)}
        ${row('W2 · Amounts withheld from W1', b.w2Withheld)}
        ${row('W4 · Amounts withheld — no ABN quoted', b.w4NoAbnWithheld)}
      </tbody><tfoot>
        ${row(b.netToAto >= 0 ? 'Amount payable to the ATO (1A + W2 + W4 − 1B)' : 'Amount refundable from the ATO', Math.abs(b.netToAto), true)}
      </tfoot></table>
      <div class="sub" style="margin-top:14px">GST is reported on an accruals basis from GST Collected (2200) and GST Paid (1300). W1/W2 are recorded for the period; W4 is computed as ${(b.w4NoAbnWithheld ? '47% of' : '')} payments to suppliers that quoted no ABN.</div>`);
  }

  /** Taxable Payments Annual Report — payments to contractors during a financial
   *  year (payments basis), with the GST included and any no-ABN amount withheld. */
  async tparReport(council: string, financialYear?: string) {
    // FY bounds from a '2025/26' label, else the current FY.
    let sy: number;
    const m = /^(\d{4})\/(\d{2,4})$/.exec(String(financialYear || ''));
    if (m) sy = Number(m[1]); else { const d = new Date(); sy = d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; }
    const from = `${sy}-07-01`, to = `${sy + 1}-06-30`;
    const label = `${sy}/${String((sy + 1) % 100).padStart(2, '0')}`;
    const rows = await this.tenant.query<any>(council,
      `SELECT cr.id, cr.creditor_number AS "creditorNumber", cr.name, cr.abn, cr.withholding_exempt AS "withholdingExempt",
              COALESCE(sum(pm.amount),0) AS "grossPaid",
              COALESCE(sum(pm.withheld),0) AS "withheld",
              COALESCE((SELECT sum(i.gst) FROM property.ap_invoice i WHERE i.creditor_id=cr.id AND i.status<>'cancelled' AND i.invoice_date BETWEEN $1 AND $2),0) AS "gstBilled",
              COALESCE((SELECT sum(i.total) FROM property.ap_invoice i WHERE i.creditor_id=cr.id AND i.status<>'cancelled' AND i.invoice_date BETWEEN $1 AND $2),0) AS "totalBilled"
         FROM property.ap_creditor cr
         JOIN property.ap_payment pm ON pm.creditor_id=cr.id AND pm.payment_date BETWEEN $1 AND $2
        WHERE cr.tpar_reportable=true
        GROUP BY cr.id, cr.creditor_number, cr.name, cr.abn, cr.withholding_exempt
       HAVING COALESCE(sum(pm.amount),0) > 0
        ORDER BY cr.name`, [from, to]);
    const suppliers = rows.map((r: any) => {
      const gross = round2(Number(r.grossPaid));
      const ratio = Number(r.totalBilled) > 0 ? Number(r.gstBilled) / Number(r.totalBilled) : 0;
      const gstIncluded = round2(gross * ratio);
      const noAbn = (!r.abn || String(r.abn).trim() === '');
      const taxWithheld = round2(Number(r.withheld));   // actual amount posted to the withholding liability
      return { id: r.id, creditorNumber: r.creditorNumber, name: r.name, abn: r.abn || null, grossPaid: gross, gstIncluded, taxWithheld, noAbn };
    });
    const totals = {
      grossPaid: round2(suppliers.reduce((s: number, x: any) => s + x.grossPaid, 0)),
      gstIncluded: round2(suppliers.reduce((s: number, x: any) => s + x.gstIncluded, 0)),
      taxWithheld: round2(suppliers.reduce((s: number, x: any) => s + x.taxWithheld, 0)),
    };
    return { financialYear: label, from, to, suppliers, totals, count: suppliers.length };
  }
  async tparCsv(council: string, financialYear?: string) {
    const t = await this.tparReport(council, financialYear);
    const body = t.suppliers.map((s: any) => [s.name, s.abn || 'NO ABN', s.grossPaid.toFixed(2), s.gstIncluded.toFixed(2), s.taxWithheld.toFixed(2)]);
    body.push(['Total', '', t.totals.grossPaid.toFixed(2), t.totals.gstIncluded.toFixed(2), t.totals.taxWithheld.toFixed(2)]);
    return this.toCsv(['Payee', 'ABN', 'Gross paid (incl GST)', 'GST included', 'Tax withheld'], body);
  }
  async tparHtml(council: string, financialYear?: string) {
    const t = await this.tparReport(council, financialYear);
    const body = t.suppliers.map((s: any) => `<tr><td>${s.name}</td><td>${s.abn || '<b style="color:#a03">NO ABN</b>'}</td><td class="r">${this.money(s.grossPaid)}</td><td class="r">${this.money(s.gstIncluded)}</td><td class="r">${this.money(s.taxWithheld)}</td></tr>`).join('');
    return this.reportShell(council, 'Taxable Payments Annual Report', `<h1>Taxable Payments Annual Report (TPAR)</h1><div class="sub">Financial year ${t.financialYear} · ${t.from} to ${t.to} · payments basis</div>
      <table><thead><tr><th>Payee</th><th>ABN</th><th class="r">Gross paid (incl GST)</th><th class="r">GST included</th><th class="r">Tax withheld</th></tr></thead>
      <tbody>${body || '<tr><td colspan="5">No reportable payments in this year.</td></tr>'}</tbody>
      <tfoot><tr class="b"><td colspan="2">Total (${t.count} payees)</td><td class="r">${this.money(t.totals.grossPaid)}</td><td class="r">${this.money(t.totals.gstIncluded)}</td><td class="r">${this.money(t.totals.taxWithheld)}</td></tr></tfoot></table>
      <div class="sub" style="margin-top:14px">Total payments made to contractors during the year (payments basis). Payees that quoted no ABN have 47% tax withheld unless exempt.</div>`);
  }

  /** The outstanding PAYG Withholding Payable (2210) balance owed to the ATO. */
  async withholdingBalance(council: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.credit - e.debit),0) AS bal
         FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id
         JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft'
        WHERE a.code='2210'`))[0];
    return { balance: round2(Number(r.bal)) };
  }
  /** Remit withheld PAYG to the ATO — clears the liability (Dr 2210, Cr Cash). */
  async remitWithholding(council: string, user: string | null, dto: { amount?: number; date?: string; reference?: string } = {}) {
    const held = (await this.withholdingBalance(council)).balance;
    const amount = dto.amount != null ? round2(Number(dto.amount)) : held;
    if (amount <= 0) throw new BadRequestException('There is no withholding to remit.');
    if (amount > held + 0.005) throw new BadRequestException(`Only ${held.toFixed(2)} is held as PAYG withholding.`);
    return this.tenant.withUser(council, user, async (c) => {
      const jr = await this.postSubledgerJournal(c, user, {
        date: dto.date, narration: `PAYG withholding remitted to the ATO${dto.reference ? ` (${dto.reference})` : ''}`, source: 'bas',
        lines: [
          { accountCode: '2210', debit: amount, credit: 0, narration: 'PAYG withholding remitted' },
          { accountCode: '1100', debit: 0, credit: amount, narration: 'PAYG withholding remitted' },
        ],
      });
      return { remitted: amount, journalId: jr.id, balance: round2(held - amount) };
    });
  }

  async byFunctionHtml(council: string, yearId?: string) {
    const bf = await this.byFunction(council, yearId);
    const body = bf.functions.map((f: any) => `<tr><td>${f.code === '—' ? '' : f.code}</td><td>${f.name}</td><td class="r">${this.money(f.income)}</td><td class="r">${this.money(f.expenses)}</td><td class="r b">${this.money(f.net)}</td></tr>`).join('');
    return this.reportShell(council, 'Income & Expenses by Function', `<h1>Income &amp; Expenses by Function</h1><div class="sub">NSW principal-activities view</div>
      <table><thead><tr><th>Code</th><th>Function</th><th class="r">Income</th><th class="r">Expenses</th><th class="r">Net</th></tr></thead><tbody>${body}</tbody>
      <tfoot><tr><td colspan="2">Total</td><td class="r">${this.money(bf.totals.income)}</td><td class="r">${this.money(bf.totals.expenses)}</td><td class="r">${this.money(bf.totals.net)}</td></tr></tfoot></table>`);
  }

  /**
   * Set one account's budget for a year (annual when no period is given).
   *
   * The upsert below only works because uq_gl_budget is NULLS NOT DISTINCT (see
   * 0242). Under plain UNIQUE semantics the arbiter could never match an annual
   * row — period_no IS NULL on every one of them, and two NULLs were distinct —
   * so DO UPDATE never fired and every save of the same account's annual budget
   * inserted another row. Two sequential saves were enough. Once there were two,
   * `assertWithinBudget` read the budget as a scalar subquery and raised 21000,
   * which meant no purchase order touching that account could be approved at all.
   */
  async setBudget(council: string, user: string | null, dto: { accountId?: string; accountCode?: string; financialYearId: string; periodNo?: number | null; amount: number }) {
    return this.tenant.withUser(council, user, async (c) => {
      const acc = (await c.query(`SELECT id FROM property.gl_account WHERE ${dto.accountId ? 'id=$1' : 'code=$1'}`, [dto.accountId || dto.accountCode])).rows[0];
      if (!acc) throw new BadRequestException('Unknown account');
      await c.query(
        `INSERT INTO property.gl_budget (account_id, financial_year_id, period_no, amount) VALUES ($1,$2,$3,$4)
         ON CONFLICT (account_id, financial_year_id, period_no) DO UPDATE SET amount=EXCLUDED.amount`,
        [acc.id, dto.financialYearId, dto.periodNo ?? null, round2(dto.amount)]);
      return { ok: true };
    });
  }

  // ---- Bank reconciliation --------------------------------------------------
  /** Bank/cash GL accounts that can be reconciled. */
  listBankAccounts(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name FROM property.gl_account
        WHERE is_active AND account_type='asset' AND (code LIKE '11%' OR name ILIKE '%bank%' OR name ILIKE '%cash%')
        ORDER BY code`);
  }

  listReconciliations(council: string, accountId?: string) {
    return this.tenant.query(council,
      `SELECT br.id, a.code AS "accountCode", a.name AS "accountName", br.statement_date AS "statementDate",
              br.statement_balance AS "statementBalance", br.status, br.reconciled_gl AS "reconciledGl", br.outstanding, br.completed_at AS "completedAt"
         FROM property.bank_reconciliation br JOIN property.gl_account a ON a.id=br.account_id
        ${accountId ? 'WHERE br.account_id=$1' : ''} ORDER BY br.statement_date DESC, br.created_at DESC`, accountId ? [accountId] : []);
  }

  async createReconciliation(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const acc = (await c.query(`SELECT id FROM property.gl_account WHERE ${dto.accountId ? 'id=$1' : 'code=$1'}`, [dto.accountId || dto.accountCode || '1100'])).rows[0];
      if (!acc) throw new BadRequestException('Choose a bank account to reconcile');
      const r = await c.query(
        `INSERT INTO property.bank_reconciliation (account_id, statement_date, statement_balance, note) VALUES ($1,$2,$3,$4) RETURNING id`,
        [acc.id, dto.statementDate || new Date().toISOString().slice(0, 10), round2(dto.statementBalance), dto.note || null]);
      return { id: r.rows[0].id };
    });
  }

  /** The signed GL movements on a bank account (debit − credit; +money in). */
  private async bankEntries(council: string, accountId: string, onlyUnreconciled = false) {
    return this.tenant.query<any>(council,
      `SELECT e.id, e.debit, e.credit, round((e.debit - e.credit)::numeric, 2) AS signed, e.bank_reconciled AS "bankReconciled",
              j.journal_date AS "date", j.journal_number AS "journalNumber", e.narration
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id
        WHERE e.account_id=$1 AND j.status<>'draft' ${onlyUnreconciled ? 'AND e.bank_reconciled=false' : ''}
        ORDER BY j.journal_date, j.posted_at`, [accountId]);
  }

  async getReconciliation(council: string, id: string) {
    const head = (await this.tenant.query<any>(council,
      `SELECT br.id, br.account_id AS "accountId", a.code AS "accountCode", a.name AS "accountName", br.statement_date AS "statementDate",
              br.statement_balance AS "statementBalance", br.status, br.note
         FROM property.bank_reconciliation br JOIN property.gl_account a ON a.id=br.account_id WHERE br.id=$1`, [id]))[0];
    if (!head) throw new NotFoundException('Reconciliation not found');
    head.lines = await this.tenant.query(council,
      `SELECT sl.id, sl.txn_date AS "txnDate", sl.description, sl.reference, sl.amount, sl.is_matched AS "isMatched",
              sl.matched_entry_id AS "matchedEntryId", j.journal_number AS "matchedJournal"
         FROM property.bank_statement_line sl
         LEFT JOIN property.gl_entry e ON e.id=sl.matched_entry_id
         LEFT JOIN property.gl_journal j ON j.id=e.journal_id
        WHERE sl.reconciliation_id=$1 ORDER BY sl.txn_date, sl.created_at`, [id]);
    // opening cleared balance = last completed reconciliation on this account before this one
    const opening = round2((await this.tenant.query<any>(council,
      `SELECT COALESCE(reconciled_gl,0) AS b FROM property.bank_reconciliation
        WHERE account_id=$1 AND status='completed' AND statement_date < $2 ORDER BY statement_date DESC LIMIT 1`, [head.accountId, head.statementDate]))[0]?.b || 0);
    const all = await this.bankEntries(council, head.accountId);
    const bookBalance = round2(all.reduce((s: number, e: any) => s + Number(e.signed), 0));
    // movements cleared by THIS reconciliation (its matched statement lines)
    const matched = round2(head.lines.filter((l: any) => l.isMatched && l.matchedEntryId)
      .reduce((s: number, l: any) => { const e = all.find((x: any) => x.id === l.matchedEntryId); return s + (e ? Number(e.signed) : 0); }, 0));
    const clearedBalance = round2(opening + matched);
    const outstanding = round2(bookBalance - clearedBalance);
    const difference = round2(Number(head.statementBalance) - clearedBalance);
    head.unmatched = all.filter((e: any) => !e.bankReconciled);
    return { ...head, opening, bookBalance, matched, clearedBalance, outstanding, difference, balanced: Math.abs(difference) < 0.01 };
  }

  async importStatementLines(council: string, user: string | null, reconciliationId: string, rows: any[]) {
    if (!rows?.length) throw new BadRequestException('No statement lines to import');
    return this.tenant.withUser(council, user, async (c) => {
      const rec = (await c.query(`SELECT id, status FROM property.bank_reconciliation WHERE id=$1`, [reconciliationId])).rows[0];
      if (!rec) throw new NotFoundException('Reconciliation not found');
      if (rec.status === 'completed') throw new BadRequestException('This reconciliation is already completed');
      let n = 0;
      for (const r of rows) {
        const amount = round2(r.amount);
        if (!amount && !r.description) continue;
        await c.query(`INSERT INTO property.bank_statement_line (reconciliation_id, txn_date, description, reference, amount) VALUES ($1,$2,$3,$4,$5)`,
          [reconciliationId, r.txnDate || r.date || new Date().toISOString().slice(0, 10), r.description || null, r.reference || null, amount]);
        n++;
      }
      return { imported: n };
    });
  }

  /** Auto-match statement lines to GL bank entries by equal signed amount, nearest date. */
  async autoMatch(council: string, user: string | null, reconciliationId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const rec = (await c.query(`SELECT account_id, status FROM property.bank_reconciliation WHERE id=$1`, [reconciliationId])).rows[0];
      if (!rec) throw new NotFoundException('Reconciliation not found');
      if (rec.status === 'completed') throw new BadRequestException('This reconciliation is already completed');
      const lines = (await c.query(`SELECT id, txn_date, amount FROM property.bank_statement_line WHERE reconciliation_id=$1 AND is_matched=false ORDER BY txn_date`, [reconciliationId])).rows;
      let matched = 0;
      for (const l of lines) {
        const cand = (await c.query(
          `SELECT e.id FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id
            WHERE e.account_id=$1 AND j.status<>'draft' AND e.bank_reconciled=false
              AND round((e.debit - e.credit)::numeric,2) = $2
            ORDER BY abs(j.journal_date - $3::date) ASC, j.journal_date ASC LIMIT 1`,
          [rec.account_id, round2(l.amount), l.txn_date])).rows[0];
        if (!cand) continue;
        await c.query(`UPDATE property.bank_statement_line SET matched_entry_id=$2, is_matched=true WHERE id=$1`, [l.id, cand.id]);
        await c.query(`UPDATE property.gl_entry SET bank_reconciled=true WHERE id=$1`, [cand.id]);
        matched++;
      }
      return { matched };
    });
  }

  /* ===========================================================================
   * MATCHING A STATEMENT LINE BY HAND, WHICH HAD NO RULES AT ALL.
   *
   * autoMatch above only ever considers a candidate on the right account, on a
   * posted journal, not already reconciled. The hand match applied none of those
   * and checked nothing else either, so all of the following were accepted with
   * a 201 and `{ok:true}`:
   *
   *   • the same GL entry matched to TWO statement lines. getReconciliation
   *     totals the movement behind each matched line, so one $2,500,000 entry
   *     counted as $5,000,000 of cleared balance. That is the fault a bank
   *     reconciliation exists to catch, performed BY the reconciliation.
   *   • a line on a COMPLETED reconciliation, re-matched or un-matched. A
   *     completed reconciliation has been signed off and reported; it is a
   *     control, and a control that can be edited afterwards is not one.
   *   • an entry on a DIFFERENT GL account, which clears nothing and leaves a
   *     line reading "matched".
   *   • an entry on a DRAFT journal, which is not in the ledger yet.
   *   • an entry id that does not exist at all, which arrived as a 500.
   *
   * Each is now refused by name, because an officer who has mis-clicked needs to
   * know which of those five things they did.
   * ======================================================================== */
  private async requireOpenRec(c: PoolClient, lineId: string) {
    const line = (await c.query(
      `SELECT sl.id, sl.matched_entry_id, sl.amount, br.id AS rec_id, br.status AS rec_status, br.account_id
         FROM property.bank_statement_line sl
         JOIN property.bank_reconciliation br ON br.id = sl.reconciliation_id
        WHERE sl.id=$1`, [lineId])).rows[0];
    if (!line) throw new NotFoundException('Statement line not found');
    if (line.rec_status === 'completed') {
      throw new BadRequestException(
        'This reconciliation has been completed, so its matching can no longer be changed. '
        + 'A completed reconciliation is the record of what was signed off. Start a new reconciliation for the next period, '
        + 'or post an adjusting journal if something in this one was wrong.');
    }
    return line;
  }

  async matchLine(council: string, user: string | null, lineId: string, entryId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const line = await this.requireOpenRec(c, lineId);
      if (!entryId) throw new BadRequestException('Choose the ledger entry this statement line is for.');
      const entry = (await c.query(
        `SELECT e.id, e.account_id, e.debit, e.credit, e.bank_reconciled, j.status AS journal_status, j.journal_number
           FROM property.gl_entry e JOIN property.gl_journal j ON j.id = e.journal_id
          WHERE e.id=$1`, [entryId])).rows[0];
      if (!entry) throw new NotFoundException('That ledger entry is no longer there — the reconciliation may have been reloaded since this screen was opened.');
      if (entry.account_id !== line.account_id) {
        throw new BadRequestException(
          `${entry.journal_number} is not on this bank account, so matching the line to it would clear nothing. `
          + 'Only entries against the account being reconciled can be matched.');
      }
      if (entry.journal_status === 'draft') {
        throw new BadRequestException(
          `${entry.journal_number} is still a draft, so it is not in the ledger yet and there is nothing to reconcile. Post it first.`);
      }
      // Already spoken for by ANOTHER line of any reconciliation on this account.
      const taken = (await c.query(
        `SELECT sl.id, sl.description, sl.txn_date, br.statement_date
           FROM property.bank_statement_line sl JOIN property.bank_reconciliation br ON br.id=sl.reconciliation_id
          WHERE sl.matched_entry_id=$1 AND sl.id <> $2 LIMIT 1`, [entryId, lineId])).rows[0];
      if (taken) {
        throw new BadRequestException(
          `${entry.journal_number} is already matched to the statement line "${taken.description || taken.txn_date}" `
          + `on the reconciliation dated ${String(taken.statement_date).slice(0, 10)}. One ledger entry is one bank movement: `
          + 'matching it twice would clear it twice and the reconciliation would balance on a figure that is not there.');
      }
      if (line.matched_entry_id) await c.query(`UPDATE property.gl_entry SET bank_reconciled=false WHERE id=$1`, [line.matched_entry_id]);
      await c.query(`UPDATE property.bank_statement_line SET matched_entry_id=$2, is_matched=true WHERE id=$1`, [lineId, entryId]);
      await c.query(`UPDATE property.gl_entry SET bank_reconciled=true WHERE id=$1`, [entryId]);
      /* The amounts not agreeing is NOT refused — a part payment, a bank fee
         netted off, a rounding on a foreign receipt are all real, and the
         difference shows up in the reconciliation's own balance where it
         belongs. It is reported so the screen can say so. */
      const entrySigned = round2(Number(entry.debit) - Number(entry.credit));
      return {
        ok: true, journalNumber: entry.journal_number,
        amountsAgree: Math.abs(entrySigned - round2(Number(line.amount))) < 0.01,
        lineAmount: round2(Number(line.amount)), entryAmount: entrySigned,
      };
    });
  }

  async unmatchLine(council: string, user: string | null, lineId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const line = await this.requireOpenRec(c, lineId);
      if (!line.matched_entry_id) throw new BadRequestException('That statement line is not matched to anything.');
      await c.query(`UPDATE property.gl_entry SET bank_reconciled=false WHERE id=$1`, [line.matched_entry_id]);
      await c.query(`UPDATE property.bank_statement_line SET matched_entry_id=NULL, is_matched=false WHERE id=$1`, [lineId]);
      return { ok: true };
    });
  }

  async completeReconciliation(council: string, user: string | null, id: string) {
    const state = await this.getReconciliation(council, id);
    if (!state.balanced) throw new BadRequestException(`The reconciliation is out by ${this.money(state.difference)} — match or adjust before completing.`);
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.bank_reconciliation SET status='completed', reconciled_gl=$2, outstanding=$3, completed_at=now() WHERE id=$1`,
        [id, state.clearedBalance, state.outstanding]);
      return { ok: true, reconciledBalance: state.clearedBalance, outstanding: state.outstanding };
    });
  }

  // ---- Dashboard ------------------------------------------------------------
  async summary(council: string) {
    const tb = await this.trialBalance(council);
    const cur = (await this.tenant.query<any>(council, `SELECT id, code FROM property.financial_year WHERE is_current LIMIT 1`))[0];
    const is = await this.incomeStatement(council, cur?.id);
    const bs = await this.balanceSheet(council);
    const jc = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.gl_journal WHERE status<>'draft'`))[0];
    const ac = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.gl_account WHERE is_active`))[0];
    return {
      yearCode: cur?.code, accounts: ac?.n || 0, journals: jc?.n || 0,
      trialBalanced: tb.balanced, balanceSheetBalanced: bs.balanced,
      totalIncome: is.totalIncome, totalExpenses: is.totalExpenses, netResult: is.netResult,
      totalAssets: bs.totalAssets, totalLiabilities: bs.totalLiabilities, totalEquity: bs.totalEquity,
    };
  }
}

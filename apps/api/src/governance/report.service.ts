import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { hasPermission } from '../auth/auth.decorators';
import { ComplianceService } from './compliance.service';
import { StaffAuthorityService, Actor } from './staff-authority.service';
import { diffSnapshots, ReportDiff } from './diff';
import { governanceReadReach } from './report-read-permissions';
import { RegisterCount } from '../common/register-cap';

/* =============================================================================
 * The report lifecycle. This is the heart of the module.
 *
 * A council report today is a Word file in an email thread. Everything below
 * exists to replace one specific property of that arrangement: that nobody can
 * tell, at any moment, who has it, what changed, who agreed, or whether it is
 * allowed on the agenda. Five rules do the work.
 *
 *  1. SECTION ACCESS IS THE UNIT OF ACCESS. A contributor invited to write the
 *     financial implications of a report gets the financial implications, and
 *     that is all they get — not a read-only view of the rest, not the
 *     confidential annexure. See accessFor().
 *
 *  2. NO SAVE EVER OVERWRITES AN UNSEEN CHANGE. Every save states the
 *     row_version it was editing. A stale one is refused, with the current
 *     content in the refusal so the client can show the collision rather than
 *     merely reporting it. The section LOCK is the polite layer on top; the
 *     version check is the guarantee underneath.
 *
 *  3. AUTHORISATION LOCKS THE CONTENT. §6.3: once authorised, "any change after
 *     this point requires the report to be formally withdrawn and re-submitted,
 *     which is itself logged, so there is never an untracked edit to an
 *     authorised report". assertEditable() is the one place that decides this and
 *     every write goes through it.
 *
 *  4. WHO MAY SIGN IS READ FROM THE ORG CHART. See staff-authority.service.ts.
 *
 *  5. THE CUT-OFF IS STRUCTURAL. markReadyForAgenda() compares now() to the
 *     meeting's stamped business-paper deadline and refuses without a logged,
 *     signed late-item exception. There is no flag a governance officer can set
 *     to make the refusal go away; there is only the exception, and the
 *     exception cannot exist without somebody's delegation on it.
 * ===========================================================================*/

/** What a given officer may do with a given report. */
export type ReportAccess = {
  /** May see every section, including a confidential annexure. */
  readAll: boolean;
  /** Section ids readable when readAll is false. */
  readSections: Set<string>;
  /** Section ids writable. Empty once the report is locked. */
  writeSections: Set<string>;
  writeAll: boolean;
  isAuthor: boolean;
  isContributor: boolean;
  isApprover: boolean;
  isGovernance: boolean;
  role: string;
};

/* The wide governance permissions used to be a list here. They now live in
   report-read-permissions.ts, because the generic /api/attachments route has to
   reduce a permission set to the same two booleans this file does and could not
   import a service to do it. See that file, and migration 0275. */

/* The row ceiling the report register applies, named once so the list read and
   the count endpoint beside it cannot drift apart. */
const REPORTS_CAP = 500;

@Injectable()
export class ReportService {
  constructor(
    private readonly tenant: TenantService,
    private readonly compliance: ComplianceService,
    private readonly authority: StaffAuthorityService,
  ) {}

  // =========================================================================
  //  Templates (§6.1)
  // =========================================================================
  listTemplates(council: string) {
    return this.tenant.query(council,
      `SELECT t.id::text, t.code, t.name, t.description, t.is_default AS "isDefault", t.is_active AS "isActive",
              (SELECT count(*)::int FROM property.report_template_section s WHERE s.template_id = t.id) AS "sectionCount"
         FROM property.report_template t WHERE t.is_active ORDER BY t.is_default DESC, t.name`);
  }

  async template(council: string, id: string) {
    this.compliance.assertId(id, 'template');
    const t = (await this.tenant.query<any>(council,
      `SELECT id::text, code, name, description, is_default AS "isDefault" FROM property.report_template WHERE id=$1`, [id]))[0];
    if (!t) throw new NotFoundException('That report template could not be found.');
    t.sections = await this.tenant.query(council,
      `SELECT id::text, code, heading, guidance, sort_order AS "sortOrder", is_mandatory AS "isMandatory",
              is_recommendation AS "isRecommendation", is_confidential_only AS "isConfidentialOnly"
         FROM property.report_template_section WHERE template_id=$1 ORDER BY sort_order, code`, [id]);
    return t;
  }

  /** Create or update a template section — how a council marks a section
   *  mandatory for itself without a code change (§6.1). */
  async saveTemplateSection(council: string, user: string | null, templateId: string, dto: any) {
    this.compliance.assertId(templateId, 'template');
    const code = String(dto?.code || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (!code) throw new BadRequestException('The section needs a code.');
    if (!String(dto?.heading || '').trim()) throw new BadRequestException('The section needs a heading.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.report_template_section
           (template_id, code, heading, guidance, sort_order, is_mandatory, is_recommendation, is_confidential_only)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (template_id, code) DO UPDATE SET
           heading = EXCLUDED.heading, guidance = EXCLUDED.guidance, sort_order = EXCLUDED.sort_order,
           is_mandatory = EXCLUDED.is_mandatory, is_recommendation = EXCLUDED.is_recommendation,
           is_confidential_only = EXCLUDED.is_confidential_only
         RETURNING id::text`,
        [templateId, code, String(dto.heading).trim(), dto.guidance || null, Number(dto.sortOrder || 0),
         !!dto.isMandatory, !!dto.isRecommendation, !!dto.isConfidentialOnly]);
      return { id: r.rows[0].id };
    });
  }

  // =========================================================================
  //  Creating a report
  // =========================================================================
  async create(council: string, actor: Actor, dto: any) {
    const employeeId = this.authority.requireEmployee(actor);
    const title = String(dto?.title || '').trim();
    if (!title) throw new BadRequestException('A report needs a title.');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const settings = await this.compliance.settings(council, c);
      const templateId = dto.templateId ? this.compliance.assertId(dto.templateId, 'template') : settings?.defaultTemplateId;
      const chainId = dto.chainId ? this.compliance.assertId(dto.chainId, 'approval chain') : settings?.defaultChainId;
      if (!templateId) throw new BadRequestException('No report template is configured. Choose one, or load the reference data.');

      const ref = (await c.query(`SELECT meta.next_ref('seq_gov_report','RPT-',5) AS v`)).rows[0].v;
      const author = dto.authorEmployeeId ? this.compliance.assertId(dto.authorEmployeeId, 'author') : employeeId;
      // The directorate the report belongs to, for the agenda's department
      // ordering. Read from the author's position on the org chart rather than
      // asked for — the org chart already knows.
      const orgUnit = dto.directorateOrgUnitId
        ? this.compliance.assertId(dto.directorateOrgUnitId, 'directorate')
        : (await c.query(
            `SELECT coalesce(u.id, p.org_unit_id)::text AS id
               FROM property.employee e
               LEFT JOIN property.position p ON p.id = e.position_id
               LEFT JOIN property.org_unit u ON u.id = p.org_unit_id
              WHERE e.id = $1`, [author])).rows[0]?.id || null;

      const ground = dto.closureGroundId ? this.compliance.assertId(dto.closureGroundId, 'closure ground') : null;
      if (dto.isConfidential && !ground) {
        throw new BadRequestException('A confidential report has to say on which ground it is confidential. Choose one from the closure grounds for this jurisdiction.');
      }
      const rep = (await c.query(
        `INSERT INTO property.gov_report
           (reference, title, template_id, chain_id, meeting_id, author_employee_id, responsible_position_id,
            directorate_org_unit_id, financial_impact, is_confidential, closure_ground_id, confidential_reason, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id::text`,
        [ref, title, templateId, chainId || null,
         dto.meetingId ? this.compliance.assertId(dto.meetingId, 'meeting') : null,
         author,
         (await c.query(`SELECT position_id::text AS id FROM property.employee WHERE id=$1`, [author])).rows[0]?.id || null,
         orgUnit,
         dto.financialImpact != null ? Number(dto.financialImpact) : null,
         !!dto.isConfidential, ground, dto.confidentialReason || null, actor.userId])).rows[0];

      // Sections are COPIED from the template, not referenced through it, so that
      // editing a template next year cannot rewrite the structure of a report that
      // has already been authorised.
      await c.query(
        `INSERT INTO property.gov_report_section
           (report_id, template_section_id, code, heading, guidance, sort_order, is_mandatory, is_recommendation, is_confidential_only)
         SELECT $1, s.id, s.code, s.heading, s.guidance, s.sort_order, s.is_mandatory, s.is_recommendation, s.is_confidential_only
           FROM property.report_template_section s WHERE s.template_id = $2`,
        [rep.id, templateId]);

      await this.snapshot(c, rep.id, employeeId, actor.userId, 'created from template');
      return { id: rep.id, reference: ref };
    });
  }

  // =========================================================================
  //  Access — the rule that makes a contributor a contributor
  // =========================================================================
  /**
   * What this officer may read and write on this report.
   *
   * The order of the branches is the policy, and it is worth reading in order:
   *
   *   1. A wide governance permission (running the meeting, publishing,
   *      reviewing, or the confidential grant) reads the whole report. These are
   *      the people whose job is the document as a whole.
   *   2. The author reads and writes all of it.
   *   3. A CONTRIBUTOR gets exactly the sections they were invited to, and this
   *      branch is REACHED ONLY IF NEITHER OF THE ABOVE APPLIED — so being
   *      invited to one section genuinely narrows what a subject-matter officer
   *      can see, which is what §6.2 asks for and what the test asserts.
   *   4. Anybody else — an officer with governance.view and no relationship to
   *      this report — sees the report in a list and cannot open it. A report in
   *      draft is somebody's unfinished work, not general council reading.
   *
   * Confidentiality is applied ON TOP of all four: a confidential report is
   * readable only by governance.confidential holders and by the people actually
   * working on it.
   *
   * ---- THE GATE IS NOT HERE ANY MORE, AND THAT IS THE POINT -----------------
   *
   * Branch 4 and the confidentiality rule on top of it used to be written in this
   * method and nowhere else, and the consequence was a real disclosure: the
   * generic /api/attachments route authorised a gov_report attachment against
   * governance.view alone, so an officer who was refused RPT-00010 by THIS method
   * could list and download the schedule of tendered rates behind it. Migration
   * 0275 has the measured evidence.
   *
   * So "may this officer read this report at all" is now
   * property.gov_report_may_read, and this method ASKS it rather than keeping a
   * parallel copy. What remains here is the part that was never the gate: which
   * SECTIONS a contributor may read, which they may write, and what to call the
   * relationship — the shape of what comes back once the gate has opened. The
   * ORDER above is unchanged; the fourth branch and the confidentiality rule are
   * simply asked of the database, in the same words as every other caller.
   *
   * It runs FIRST, before the contributor and approval queries, so a refused read
   * now costs one statement instead of two.
   */
  async accessFor(c: PoolClient, actor: Actor, report: any): Promise<ReportAccess> {
    const empty = (): ReportAccess => ({
      readAll: false, readSections: new Set(), writeSections: new Set(), writeAll: false,
      isAuthor: false, isContributor: false, isApprover: false, isGovernance: false, role: 'none',
    });
    const perms = actor.permissions || [];
    const reach = governanceReadReach(perms);
    const wide = reach.wide;

    /* THE GATE. One statement, and it is the same one /api/attachments asks.
       Passing the USER id rather than the employee id is deliberate: the function
       resolves the staff profile itself (property.gov_actor_employee_id), so no
       caller has to, and the generic attachment route — which holds a session and
       not a staff profile — asks it with exactly these four arguments. */
    const mayRead = (await c.query(
      `SELECT property.gov_report_may_read($1,$2,$3,$4) AS ok`,
      [report.id, actor.userId, reach.wide, reach.confidential])).rows[0]?.ok === true;
    if (!mayRead) return empty();

    const isAuthor = !!actor.employeeId && actor.employeeId === report.authorEmployeeId;

    const contributorRows = actor.employeeId
      ? (await c.query(
          `SELECT section_id::text AS "sectionId", access FROM property.gov_report_contributor
            WHERE report_id = $1 AND employee_id = $2`, [report.id, actor.employeeId])).rows
      : [];
    const isApprover = !!actor.employeeId && (await c.query(
      `SELECT 1 FROM property.gov_report_approval a
         LEFT JOIN property.employee e ON e.position_id = a.approver_position_id
        WHERE a.report_id = $1 AND (a.decided_by_employee_id = $2 OR e.id = $2) LIMIT 1`,
      [report.id, actor.employeeId])).rows.length > 0;

    const a = empty();
    a.isAuthor = isAuthor;
    a.isContributor = contributorRows.length > 0;
    a.isApprover = isApprover;
    a.isGovernance = wide;

    const editable = this.isEditableStatus(report.status);
    if (wide) { a.readAll = true; a.role = 'governance'; }
    else if (isAuthor) { a.readAll = true; a.writeAll = editable; a.role = 'author'; }
    else if (contributorRows.length) {
      a.role = 'contributor';
      const whole = contributorRows.find((r: any) => r.sectionId === null);
      if (whole) {
        a.readAll = true;
        a.writeAll = editable && whole.access === 'write';
      } else {
        for (const r of contributorRows) {
          a.readSections.add(r.sectionId);
          if (editable && r.access === 'write') a.writeSections.add(r.sectionId);
        }
      }
    } else if (isApprover) { a.readAll = true; a.role = 'approver'; }

    if (isAuthor && !a.writeAll && editable) a.writeAll = true;

    /* Confidentiality used to be re-tested here. It is now the third branch of
       property.gov_report_may_read above, which returned false and sent this
       method home with empty() before any of the section work ran. Nothing is
       lost by the move and one copy of the rule is: a wide permission that is not
       governance.confidential (governance.meeting, say) still does not open a
       confidential report, and the author, an invited contributor and an approver
       still read their own confidential report without it. */
    return a;
  }

  private isEditableStatus(status: string): boolean {
    return status === 'draft' || status === 'changes_requested' || status === 'in_review' || status === 'awaiting_authorisation' || status === 'withdrawn';
  }

  /**
   * §6.3's lock, in one place. Content editing stops at authorisation and does
   * not restart until the report has been formally withdrawn — which is its own
   * audited act, not a flag somebody clears.
   */
  private assertEditable(report: any): void {
    if (this.isEditableStatus(report.status)) return;
    const when = report.authorisedAt ? new Date(report.authorisedAt).toLocaleString('en-AU') : 'earlier';
    throw new ConflictException(
      `This report was authorised on ${when} and is locked. To change it, withdraw it (which is logged, with your reason) and submit it again.`);
  }

  // =========================================================================
  //  Reading
  // =========================================================================
  /**
   * One predicate for the report register and the count beside it.
   *
   * Shared rather than copied so the heading can never describe a different set
   * from the rows. It takes the ACTOR, because `mine` is expressed in terms of the
   * signed-in officer's own employee id: a count that resolved "mine" differently
   * from the list would be a number about somebody else's reports.
   *
   * Confidentiality does not appear here, and that is deliberate rather than an
   * oversight: the list returns a confidential report's ROW to everybody and
   * withholds its CONTENT behind `mayOpenConfidential`, so the row set is already
   * identical for every actor and a count over this predicate cannot admit the
   * existence of anything the list was hiding.
   */
  private listWhere(actor: Actor, q: any) {
    const where: string[] = []; const vals: any[] = [];
    if (q.meetingId) { vals.push(this.compliance.assertId(q.meetingId, 'meeting')); where.push(`r.meeting_id = $${vals.length}`); }
    if (q.status) { vals.push(String(q.status)); where.push(`r.status = $${vals.length}`); }
    if (q.mine && actor.employeeId) { vals.push(actor.employeeId); where.push(`(r.author_employee_id = $${vals.length} OR EXISTS (SELECT 1 FROM property.gov_report_contributor cc WHERE cc.report_id=r.id AND cc.employee_id=$${vals.length}))`); }
    if (q.q) { vals.push(`%${String(q.q).slice(0, 120)}%`); where.push(`(r.title ILIKE $${vals.length} OR r.reference ILIKE $${vals.length})`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', vals };
  }

  /**
   * How many council reports the filters really match, against the 500 the
   * register shows.
   *
   * A council writes several hundred business-paper reports a year, one per item
   * of business across every committee, so three or four years of meetings puts
   * this register past 500 permanently. The order is `updated_at DESC`, which is
   * the worst possible order to cap this particular register on: a report nobody
   * has touched since it went to a meeting two years ago sinks to the bottom and
   * disappears, and that is exactly the report somebody is looking for when they
   * ask what the council resolved and why.
   *
   * No money and no aggregate here, so the count is a bare count over the same
   * predicate. The JOINs in the list exist only to name people and meetings and
   * none of them can change the number of rows, so the count leaves them out and
   * reads one table.
   */
  async listCount(council: string, actor: Actor, q: any = {}): Promise<RegisterCount> {
    const { wsql, vals } = this.listWhere(actor, q);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.gov_report r ${wsql}`, vals);
    return { total: Number(r?.n || 0), cap: REPORTS_CAP };
  }

  async list(council: string, actor: Actor, q: any = {}) {
    const { wsql, vals } = this.listWhere(actor, q);
    const perms = actor.permissions || [];
    const mayReadConfidential = perms.includes('*') || hasPermission(perms, 'governance.confidential');
    return this.tenant.query(council,
      `SELECT r.id::text, r.reference, r.title, r.status, r.is_confidential AS "isConfidential",
              r.financial_impact AS "financialImpact",
              r.meeting_id::text AS "meetingId", m.title AS "meetingTitle", m.meeting_date AS "meetingDate",
              m.business_paper_cutoff_at AS "cutoffAt",
              r.author_employee_id::text AS "authorEmployeeId",
              trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "authorName",
              -- The AUTHOR's own position, as the platform knows it (§5) — the
              -- same field the detail response carries, so a list row and the
              -- report it opens never name two different jobs for one person.
              ep.title AS "authorPosition", p.title AS "responsiblePosition", ou.name AS "directorate",
              r.authorised_at AS "authorisedAt", r.ready_for_agenda_at AS "readyForAgendaAt",
              r.late_exception_id IS NOT NULL AS "hasLateException",
              r.current_version AS "currentVersion", r.updated_at AS "updatedAt",
              -- The visible workflow state §3.4 asks for: where is it, and with whom.
              (SELECT json_build_object('stepNo', a.step_no, 'name', a.name, 'stage', a.stage,
                                        'positionTitle', ap.title)
                 FROM property.gov_report_approval a
                 LEFT JOIN property.position ap ON ap.id = a.approver_position_id
                WHERE a.report_id = r.id AND a.status = 'pending'
                ORDER BY a.round DESC, a.step_no LIMIT 1) AS "waitingOn",
              ${mayReadConfidential ? 'true' : 'false'} AS "mayOpenConfidential"
         FROM property.gov_report r
         LEFT JOIN property.employee e ON e.id = r.author_employee_id
         LEFT JOIN property.position ep ON ep.id = e.position_id
         LEFT JOIN property.position p ON p.id = r.responsible_position_id
         LEFT JOIN property.org_unit ou ON ou.id = r.directorate_org_unit_id
         LEFT JOIN property.gov_meeting m ON m.id = r.meeting_id
        ${wsql}
        ORDER BY r.updated_at DESC LIMIT ${REPORTS_CAP}`, vals);
  }

  /**
   * The report row, WITH the people on it named.
   *
   * §5 is explicit that the point of using shared staff profiles is that "a
   * report's author, contributors, reviewers and authoriser are shown with the
   * same name, photo, position title and business unit staff already see
   * elsewhere in the platform, so there is never ambiguity about who 'J. Smith'
   * is". The detail response used to carry only author_employee_id, which left
   * every screen to go and look the name up somewhere else — and the obvious
   * place to look, /api/org/people, needs people.view, which a report author is
   * not required to hold. So the names are joined here, off the same read the
   * report itself comes from.
   *
   * (There is no photo on property.employee in this build, so "name, position
   * title and business unit" is the whole of what the platform knows. Returning
   * a photo field that is always null would be worse than not having one.)
   */
  private async loadReport(c: PoolClient, id: string) {
    const r = (await c.query(
      `SELECT r.id::text, r.reference, r.title, r.status, r.template_id::text AS "templateId",
              r.chain_id::text AS "chainId", r.meeting_id::text AS "meetingId",
              r.author_employee_id::text AS "authorEmployeeId",
              r.responsible_position_id::text AS "responsiblePositionId",
              r.directorate_org_unit_id::text AS "directorateOrgUnitId",
              r.financial_impact AS "financialImpact", r.is_confidential AS "isConfidential",
              r.closure_ground_id::text AS "closureGroundId", r.confidential_reason AS "confidentialReason",
              r.submitted_at AS "submittedAt", r.authorised_at AS "authorisedAt",
              r.authorised_by_employee_id::text AS "authorisedByEmployeeId",
              r.ready_for_agenda_at AS "readyForAgendaAt", r.late_exception_id::text AS "lateExceptionId",
              r.withdrawn_at AS "withdrawnAt", r.withdrawal_reason AS "withdrawalReason",
              r.resubmission_count AS "resubmissionCount", r.current_version AS "currentVersion",
              r.created_at AS "createdAt", r.updated_at AS "updatedAt",
              trim(coalesce(ae.preferred_name, ae.first_name) || ' ' || ae.last_name) AS "authorName",
              ap.title AS "authorPosition", aou.name AS "authorBusinessUnit", ae.email AS "authorEmail",
              rp.title AS "responsiblePosition",
              ou.name AS "directorate",
              trim(coalesce(ze.preferred_name, ze.first_name) || ' ' || ze.last_name) AS "authorisedByName",
              zp.title AS "authorisedByPosition"
         FROM property.gov_report r
         LEFT JOIN property.employee ae ON ae.id = r.author_employee_id
         LEFT JOIN property.position ap ON ap.id = ae.position_id
         LEFT JOIN property.org_unit aou ON aou.id = ap.org_unit_id
         LEFT JOIN property.position rp ON rp.id = r.responsible_position_id
         LEFT JOIN property.org_unit ou ON ou.id = r.directorate_org_unit_id
         LEFT JOIN property.employee ze ON ze.id = r.authorised_by_employee_id
         LEFT JOIN property.position zp ON zp.id = ze.position_id
        WHERE r.id = $1`, [id])).rows[0];
    if (!r) throw new NotFoundException('That report could not be found.');
    return r;
  }

  async get(council: string, actor: Actor, id: string) {
    this.compliance.assertId(id, 'report');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const r = await this.loadReport(c, id);
      const access = await this.accessFor(c, actor, r);
      if (access.role === 'none') {
        throw new ForbiddenException(
          r.isConfidential
            ? 'This report is confidential. You can see that it exists, but not its content — reading a confidential report needs the governance.confidential permission or an invitation to contribute to it.'
            : 'You have not been given access to this report. Ask its author to add you as a contributor.');
      }
      const sections = (await c.query(
        `SELECT s.id::text, s.code, s.heading, s.guidance, s.sort_order AS "sortOrder",
                s.is_mandatory AS "isMandatory", s.is_recommendation AS "isRecommendation",
                s.is_confidential_only AS "isConfidentialOnly", s.body, s.row_version AS "rowVersion",
                s.locked_by_employee_id::text AS "lockedByEmployeeId",
                trim(coalesce(le.preferred_name, le.first_name) || ' ' || le.last_name) AS "lockedByName",
                s.lock_expires_at AS "lockExpiresAt",
                trim(coalesce(ue.preferred_name, ue.first_name) || ' ' || ue.last_name) AS "updatedByName",
                s.updated_at AS "updatedAt",
                (SELECT count(*)::int FROM property.gov_report_comment cm
                  WHERE cm.section_id = s.id AND cm.status='open') AS "openComments"
           FROM property.gov_report_section s
           LEFT JOIN property.employee le ON le.id = s.locked_by_employee_id
           LEFT JOIN property.employee ue ON ue.id = s.updated_by_employee_id
          WHERE s.report_id = $1 ORDER BY s.sort_order, s.code`, [id])).rows;

      // Redact rather than omit, so a contributor can see that the rest of the
      // report exists and who is writing it — they just cannot read it. A list
      // with silent holes in it is how people conclude the system lost their work.
      r.sections = sections.map((s: any) => {
        const mayRead = access.readAll || access.readSections.has(s.id);
        const mayWrite = access.writeAll || access.writeSections.has(s.id);
        return mayRead ? { ...s, mayRead: true, mayWrite }
          : { id: s.id, code: s.code, heading: s.heading, sortOrder: s.sortOrder,
              isMandatory: s.isMandatory, isRecommendation: s.isRecommendation,
              isConfidentialOnly: s.isConfidentialOnly, mayRead: false, mayWrite: false,
              updatedByName: s.updatedByName, updatedAt: s.updatedAt,
              body: null, restricted: 'You have not been given access to this section.' };
      });
      // `isAuthor` is on the response because the rule it drives is not
      // discoverable without it. A governance officer is handed role='governance'
      // whether or not they wrote the report, and the author may never review or
      // authorise their own report — somebody has to have read it who did not
      // write it (see decide()). Without this flag a screen either has to guess,
      // or offer the author an Approve button that the server then refuses for a
      // reason the screen could have given first.
      r.access = {
        role: access.role, readAll: access.readAll, writeAll: access.writeAll,
        isAuthor: access.isAuthor, isContributor: access.isContributor,
        isApprover: access.isApprover, isGovernance: access.isGovernance,
        mayWithdraw: access.isAuthor || access.isGovernance,
        mayDecide: !access.isAuthor,
        editable: this.isEditableStatus(r.status),
      };
      r.approvals = await this.approvalsFor(c, id);
      r.contributors = (await c.query(
        `SELECT ct.id::text, ct.employee_id::text AS "employeeId",
                trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "name",
                p.title AS "positionTitle", ct.section_id::text AS "sectionId",
                s.heading AS "sectionHeading", ct.access, ct.invited_at AS "invitedAt"
           FROM property.gov_report_contributor ct
           JOIN property.employee e ON e.id = ct.employee_id
           LEFT JOIN property.position p ON p.id = e.position_id
           LEFT JOIN property.gov_report_section s ON s.id = ct.section_id
          WHERE ct.report_id = $1 ORDER BY e.last_name`, [id])).rows;
      r.links = (await c.query(
        `SELECT id::text, entity_code AS "entityCode", record_id::text AS "recordId", note
           FROM property.gov_link WHERE source_kind='report' AND source_id=$1`, [id])).rows;
      if (r.lateExceptionId) {
        r.lateException = (await c.query(
          `SELECT le.id::text, le.reason, le.cutoff_at AS "cutoffAt", le.approved_at AS "approvedAt",
                  le.approver_title AS "approverTitle", le.approved_via AS "approvedVia",
                  trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "approvedByName"
             FROM property.gov_late_exception le
             LEFT JOIN property.employee e ON e.id = le.approved_by_employee_id
            WHERE le.id = $1`, [r.lateExceptionId])).rows[0] || null;
      }
      return r;
    });
  }

  private approvalsFor(c: PoolClient, reportId: string) {
    return c.query(
      `SELECT a.id::text, a.round, a.step_no AS "stepNo", a.name, a.stage, a.status,
              a.min_purchase_limit AS "minPurchaseLimit", a.requires_manager AS "requiresManager",
              a.requires_report_authoriser AS "requiresReportAuthoriser",
              p.title AS "positionTitle", a.decided_at AS "decidedAt", a.decided_via AS "decidedVia",
              a.note, dp.title AS "decidedPositionTitle",
              trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "decidedByName"
         FROM property.gov_report_approval a
         LEFT JOIN property.position p  ON p.id = a.approver_position_id
         LEFT JOIN property.position dp ON dp.id = a.decided_position_id
         LEFT JOIN property.employee e  ON e.id = a.decided_by_employee_id
        WHERE a.report_id = $1 ORDER BY a.round, a.step_no`, [reportId]).then((r) => r.rows);
  }

  // =========================================================================
  //  Section editing, locking and versions (§6.2)
  // =========================================================================
  /** Claim a section. Cooperative, expiring, and refusing to take one somebody
   *  else is holding — the lock a person sees, not the guarantee. */
  async lockSection(council: string, actor: Actor, sectionId: string, minutes = 15) {
    this.compliance.assertId(sectionId, 'section');
    const employeeId = this.authority.requireEmployee(actor);
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const s = await this.sectionWithReport(c, sectionId);
      const access = await this.accessFor(c, actor, s.report);
      this.assertEditable(s.report);
      if (!(access.writeAll || access.writeSections.has(sectionId))) {
        throw new ForbiddenException(`You have not been given permission to write “${s.heading}”.`);
      }
      const held = (await c.query(
        `SELECT locked_by_employee_id::text AS holder, lock_expires_at AS "expiresAt",
                trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS name
           FROM property.gov_report_section s LEFT JOIN property.employee e ON e.id = s.locked_by_employee_id
          WHERE s.id = $1 AND s.lock_expires_at > now()`, [sectionId])).rows[0];
      if (held && held.holder !== employeeId) {
        throw new ConflictException(
          `${held.name || 'Another officer'} is editing “${s.heading}” at the moment. Their claim lapses at ${new Date(held.expiresAt).toLocaleTimeString('en-AU')}.`);
      }
      const mins = Math.min(Math.max(Number(minutes) || 15, 1), 120);
      const r = await c.query(
        `UPDATE property.gov_report_section
            SET locked_by_employee_id = $2, locked_at = now(), lock_expires_at = now() + ($3 || ' minutes')::interval
          WHERE id = $1 RETURNING row_version AS "rowVersion", lock_expires_at AS "lockExpiresAt"`,
        [sectionId, employeeId, String(mins)]);
      return { ok: true, ...r.rows[0] };
    });
  }

  async unlockSection(council: string, actor: Actor, sectionId: string) {
    this.compliance.assertId(sectionId, 'section');
    const employeeId = this.authority.requireEmployee(actor);
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const wide = (actor.permissions || []).includes('*') || hasPermission(actor.permissions || [], 'governance.meeting');
      const r = await c.query(
        `UPDATE property.gov_report_section
            SET locked_by_employee_id = NULL, locked_at = NULL, lock_expires_at = NULL
          WHERE id = $1 AND (locked_by_employee_id = $2 OR $3 OR lock_expires_at < now())`,
        [sectionId, employeeId, wide]);
      if (!r.rowCount) throw new ConflictException('That section is claimed by somebody else; only they, or a governance officer, can release it.');
      return { ok: true };
    });
  }

  private async sectionWithReport(c: PoolClient, sectionId: string) {
    const s = (await c.query(
      `SELECT s.id::text, s.report_id::text AS "reportId", s.code, s.heading, s.body,
              s.row_version AS "rowVersion", s.locked_by_employee_id::text AS "lockedByEmployeeId",
              s.lock_expires_at AS "lockExpiresAt", s.is_mandatory AS "isMandatory"
         FROM property.gov_report_section s WHERE s.id = $1`, [sectionId])).rows[0];
    if (!s) throw new NotFoundException('That report section could not be found.');
    return { ...s, report: await this.loadReport(c, s.reportId) };
  }

  /**
   * Save a section.
   *
   * `expectedVersion` is not optional in spirit: a caller that omits it is told
   * to send one. Making it optional would mean the very first client written in a
   * hurry silently reintroduces the overwrite this table exists to prevent.
   */
  async saveSection(council: string, actor: Actor, sectionId: string, dto: any) {
    this.compliance.assertId(sectionId, 'section');
    const employeeId = this.authority.requireEmployee(actor);
    if (dto?.expectedVersion === undefined || dto?.expectedVersion === null) {
      throw new BadRequestException('Send the version of the section you were editing (expectedVersion) so the server can tell whether somebody changed it while you were writing.');
    }
    return this.tenant.withUser(council, actor.userId, async (c) => {
      // Serialise concurrent saves of the same section, so two requests that
      // arrive in the same millisecond are ordered rather than racing.
      const s = (await c.query(
        `SELECT s.id::text, s.report_id::text AS "reportId", s.code, s.heading, s.body,
                s.row_version AS "rowVersion", s.locked_by_employee_id::text AS "lockedByEmployeeId",
                s.lock_expires_at AS "lockExpiresAt"
           FROM property.gov_report_section s WHERE s.id = $1 FOR UPDATE`, [sectionId])).rows[0];
      if (!s) throw new NotFoundException('That report section could not be found.');
      const report = await this.loadReport(c, s.reportId);
      const access = await this.accessFor(c, actor, report);
      this.assertEditable(report);
      if (!(access.writeAll || access.writeSections.has(sectionId))) {
        throw new ForbiddenException(`You have not been given permission to write “${s.heading}”.`);
      }
      const lockLive = s.lockExpiresAt && new Date(s.lockExpiresAt).getTime() > Date.now();
      if (lockLive && s.lockedByEmployeeId && s.lockedByEmployeeId !== employeeId) {
        const who = (await c.query(
          `SELECT trim(coalesce(preferred_name, first_name) || ' ' || last_name) AS n FROM property.employee WHERE id=$1`,
          [s.lockedByEmployeeId])).rows[0]?.n;
        throw new ConflictException(`${who || 'Another officer'} is editing “${s.heading}”. Your text has not been saved — copy it somewhere safe and try again when they release it.`);
      }
      if (Number(dto.expectedVersion) !== Number(s.rowVersion)) {
        throw new ConflictException({
          message: `“${s.heading}” was changed by somebody else while you were writing. Your text has not been saved.`,
          code: 'STALE_SECTION',
          currentVersion: s.rowVersion,
          currentBody: s.body,
        });
      }
      const body = String(dto.body ?? '');
      if (body === s.body) return { ok: true, rowVersion: s.rowVersion, unchanged: true };
      // A save RENEWS a claim the saver already holds — somebody actively typing
      // should not have their claim lapse mid-paragraph — but it never TAKES
      // one. A save that silently locked the section for a quarter of an hour
      // would turn "I fixed a typo" into "nobody else can touch this until I
      // remember to release it", which is the Word workflow with extra steps.
      const holdsLock = lockLive && s.lockedByEmployeeId === employeeId;
      const r = await c.query(
        `UPDATE property.gov_report_section
            SET body = $2, row_version = row_version + 1, updated_by_employee_id = $3, updated_by = $4,
                lock_expires_at = CASE WHEN $5 THEN now() + interval '15 minutes' ELSE lock_expires_at END
          WHERE id = $1 RETURNING row_version AS "rowVersion"`,
        [sectionId, body, employeeId, actor.userId, holdsLock]);
      const version = await this.snapshot(c, report.id, employeeId, actor.userId, `edited ${s.heading}`);
      return { ok: true, rowVersion: r.rows[0].rowVersion, version };
    });
  }

  /** Write the whole report to gov_report_version. Called on every save and at
   *  every workflow transition, so a version number always means "this is what
   *  the report looked like when that happened". */
  private async snapshot(c: PoolClient, reportId: string, employeeId: string | null, userId: string | null, reason: string): Promise<number> {
    const r = (await c.query(
      `SELECT title, is_confidential, closure_ground_id::text, confidential_reason, status, financial_impact
         FROM property.gov_report WHERE id=$1`, [reportId])).rows[0];
    const sections = (await c.query(
      `SELECT code, heading, body, sort_order FROM property.gov_report_section WHERE report_id=$1 ORDER BY sort_order, code`,
      [reportId])).rows;
    const next = Number((await c.query(
      `UPDATE property.gov_report SET current_version = current_version + 1 WHERE id=$1 RETURNING current_version`,
      [reportId])).rows[0].current_version);
    await c.query(
      `INSERT INTO property.gov_report_version (report_id, version_no, reason, snapshot, created_by_employee_id, created_by)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6)`,
      [reportId, next, reason, JSON.stringify({
        title: r.title, isConfidential: r.is_confidential, status: r.status,
        financialImpact: r.financial_impact,
        sections: sections.map((s: any) => ({ code: s.code, heading: s.heading, body: s.body, sortOrder: s.sort_order })),
      }), employeeId, userId]);
    return next;
  }

  async versions(council: string, actor: Actor, reportId: string) {
    this.compliance.assertId(reportId, 'report');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const report = await this.loadReport(c, reportId);
      const access = await this.accessFor(c, actor, report);
      if (access.role === 'none') throw new ForbiddenException('You have not been given access to this report.');
      return (await c.query(
        `SELECT v.version_no AS "versionNo", v.reason, v.created_at AS "createdAt",
                trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "byName"
           FROM property.gov_report_version v
           LEFT JOIN property.employee e ON e.id = v.created_by_employee_id
          WHERE v.report_id = $1 ORDER BY v.version_no`, [reportId])).rows;
    });
  }

  /** The diff between ANY two versions — §6.2. */
  async diff(council: string, actor: Actor, reportId: string, fromNo: number, toNo: number): Promise<ReportDiff> {
    this.compliance.assertId(reportId, 'report');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const report = await this.loadReport(c, reportId);
      const access = await this.accessFor(c, actor, report);
      if (!access.readAll) {
        throw new ForbiddenException('A diff shows the whole report, so it needs access to the whole report. You have been given access to particular sections only.');
      }
      const rows = (await c.query(
        `SELECT version_no, snapshot FROM property.gov_report_version WHERE report_id=$1 AND version_no = ANY($2::int[])`,
        [reportId, [fromNo, toNo]])).rows;
      const a = rows.find((r: any) => Number(r.version_no) === Number(fromNo));
      const b = rows.find((r: any) => Number(r.version_no) === Number(toNo));
      if (!a || !b) throw new NotFoundException(`This report does not have both version ${fromNo} and version ${toNo}.`);
      return diffSnapshots(Number(fromNo), a.snapshot, Number(toNo), b.snapshot);
    });
  }

  // =========================================================================
  //  Contributors (§6.2)
  // =========================================================================
  async addContributor(council: string, actor: Actor, reportId: string, dto: any) {
    this.compliance.assertId(reportId, 'report');
    const employeeId = this.authority.requireEmployee(actor);
    const invitee = this.compliance.assertId(dto?.employeeId, 'staff profile');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const report = await this.loadReport(c, reportId);
      const access = await this.accessFor(c, actor, report);
      if (!(access.isAuthor || access.isGovernance)) {
        throw new ForbiddenException('Only the report’s author, or a governance officer, can invite contributors.');
      }
      this.assertEditable(report);
      const sectionId = dto.sectionId ? this.compliance.assertId(dto.sectionId, 'section') : null;
      if (sectionId) {
        const owns = (await c.query(`SELECT 1 FROM property.gov_report_section WHERE id=$1 AND report_id=$2`, [sectionId, reportId])).rowCount;
        if (!owns) throw new BadRequestException('That section does not belong to this report.');
      }
      const access_ = dto.access === 'read' ? 'read' : 'write';
      const r = await c.query(
        `INSERT INTO property.gov_report_contributor (report_id, employee_id, section_id, access, invited_by_employee_id)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT DO NOTHING RETURNING id::text`,
        [reportId, invitee, sectionId, access_, employeeId]);
      return { id: r.rows[0]?.id || null, ok: true };
    });
  }

  async removeContributor(council: string, actor: Actor, reportId: string, contributorId: string) {
    this.compliance.assertId(reportId, 'report');
    this.compliance.assertId(contributorId, 'contributor');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const report = await this.loadReport(c, reportId);
      const access = await this.accessFor(c, actor, report);
      if (!(access.isAuthor || access.isGovernance)) throw new ForbiddenException('Only the report’s author, or a governance officer, can remove a contributor.');
      const r = await c.query(`DELETE FROM property.gov_report_contributor WHERE id=$1 AND report_id=$2`, [contributorId, reportId]);
      // A delete that matched nothing is not a delete. An author looking at a
      // stale list and pressing Remove was told it worked.
      if (!r.rowCount) throw new NotFoundException('That contributor is no longer on this report — they may already have been removed.');
      return { ok: true };
    });
  }

  // =========================================================================
  //  Comments — against a section, never against the report (§6.2)
  // =========================================================================
  async comments(council: string, actor: Actor, reportId: string) {
    this.compliance.assertId(reportId, 'report');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const report = await this.loadReport(c, reportId);
      const access = await this.accessFor(c, actor, report);
      if (access.role === 'none') throw new ForbiddenException('You have not been given access to this report.');
      const rows = (await c.query(
        `SELECT cm.id::text, cm.section_id::text AS "sectionId", s.heading AS "sectionHeading",
                cm.parent_id::text AS "parentId", cm.kind, cm.body, cm.status, cm.created_at AS "createdAt",
                trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "authorName",
                cm.resolved_at AS "resolvedAt"
           FROM property.gov_report_comment cm
           JOIN property.gov_report_section s ON s.id = cm.section_id
           LEFT JOIN property.employee e ON e.id = cm.author_employee_id
          WHERE cm.report_id = $1 ORDER BY s.sort_order, cm.created_at`, [reportId])).rows;
      return rows.filter((r: any) => access.readAll || access.readSections.has(r.sectionId));
    });
  }

  async addComment(council: string, actor: Actor, reportId: string, dto: any) {
    this.compliance.assertId(reportId, 'report');
    const employeeId = this.authority.requireEmployee(actor);
    const sectionId = this.compliance.assertId(dto?.sectionId, 'section');
    const body = String(dto?.body || '').trim();
    if (!body) throw new BadRequestException('A comment needs something in it.');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const report = await this.loadReport(c, reportId);
      const access = await this.accessFor(c, actor, report);
      if (access.role === 'none') throw new ForbiddenException('You have not been given access to this report.');
      if (!(access.readAll || access.readSections.has(sectionId))) {
        throw new ForbiddenException('You cannot comment on a section you cannot read.');
      }
      const owns = (await c.query(`SELECT 1 FROM property.gov_report_section WHERE id=$1 AND report_id=$2`, [sectionId, reportId])).rowCount;
      if (!owns) throw new BadRequestException('That section does not belong to this report.');
      const r = await c.query(
        `INSERT INTO property.gov_report_comment (report_id, section_id, parent_id, kind, body, author_employee_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id::text`,
        [reportId, sectionId, dto.parentId ? this.compliance.assertId(dto.parentId, 'comment') : null,
         dto.kind === 'change_request' ? 'change_request' : 'comment', body, employeeId, actor.userId]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * Mark a review comment as resolved.
   *
   * ---- IT ASKS THE SAME QUESTION addComment ASKS ---------------------------
   *
   * It used to ask nothing. The route carries `governance.view`, and this method
   * required only that the caller was an employee — so ANY officer with the
   * governance module open could resolve a comment on ANY report, including one
   * they have no access to and cannot read a word of. A review comment is a
   * reviewer's objection on the record; silencing one on somebody else's report
   * is not a thing the product should let a mis-typed id do, and on a
   * confidential report it is worse.
   *
   * addComment loads the report and tests `accessFor` before it writes. This now
   * does the same, through the comment's own section, so the two sides of a
   * conversation are governed by one rule.
   */
  async resolveComment(council: string, actor: Actor, commentId: string) {
    this.compliance.assertId(commentId, 'comment');
    const employeeId = this.authority.requireEmployee(actor);
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const cm = (await c.query(
        `SELECT cm.id, cm.status, cm.section_id::text AS "sectionId", s.report_id::text AS "reportId"
           FROM property.gov_report_comment cm
           JOIN property.gov_report_section s ON s.id = cm.section_id
          WHERE cm.id=$1`, [commentId])).rows[0];
      if (!cm) throw new NotFoundException('That comment is no longer on this report — it may already have been removed.');
      const report = await this.loadReport(c, cm.reportId);
      const access = await this.accessFor(c, actor, report);
      if (access.role === 'none') throw new ForbiddenException('You have not been given access to this report.');
      if (!(access.readAll || access.readSections.has(cm.sectionId))) {
        throw new ForbiddenException('You cannot resolve a comment on a section you cannot read.');
      }
      if (cm.status === 'resolved') throw new BadRequestException('That comment has already been resolved.');
      await c.query(
        `UPDATE property.gov_report_comment SET status='resolved', resolved_by_employee_id=$2, resolved_at=now() WHERE id=$1`,
        [commentId, employeeId]);
      return { ok: true, reportId: cm.reportId };
    });
  }

  // =========================================================================
  //  Header edits
  // =========================================================================
  async update(council: string, actor: Actor, id: string, dto: any) {
    this.compliance.assertId(id, 'report');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const report = await this.loadReport(c, id);
      const access = await this.accessFor(c, actor, report);
      if (!(access.isAuthor || access.isGovernance)) throw new ForbiddenException('Only the report’s author, or a governance officer, can change its details.');
      this.assertEditable(report);
      const sets: string[] = []; const vals: any[] = [id]; let i = 2;
      const put = (col: string, v: any) => { sets.push(`${col}=$${i++}`); vals.push(v); };
      if (dto.title !== undefined) { if (!String(dto.title).trim()) throw new BadRequestException('A report needs a title.'); put('title', String(dto.title).trim()); }
      if (dto.meetingId !== undefined) put('meeting_id', dto.meetingId ? this.compliance.assertId(dto.meetingId, 'meeting') : null);
      if (dto.financialImpact !== undefined) put('financial_impact', dto.financialImpact == null ? null : Number(dto.financialImpact));
      if (dto.directorateOrgUnitId !== undefined) put('directorate_org_unit_id', dto.directorateOrgUnitId ? this.compliance.assertId(dto.directorateOrgUnitId, 'directorate') : null);
      if (dto.isConfidential !== undefined) {
        const ground = dto.closureGroundId ? this.compliance.assertId(dto.closureGroundId, 'closure ground') : report.closureGroundId;
        if (dto.isConfidential && !ground) throw new BadRequestException('A confidential report has to cite the ground it is confidential under.');
        put('is_confidential', !!dto.isConfidential);
        put('closure_ground_id', dto.isConfidential ? ground : null);
        put('confidential_reason', dto.isConfidential ? (dto.confidentialReason || report.confidentialReason) : null);
      } else if (dto.closureGroundId !== undefined) {
        put('closure_ground_id', dto.closureGroundId ? this.compliance.assertId(dto.closureGroundId, 'closure ground') : null);
      }
      if (!sets.length) return { ok: true };
      await c.query(`UPDATE property.gov_report SET ${sets.join(', ')} WHERE id=$1`, vals);
      await this.snapshot(c, id, actor.employeeId, actor.userId, 'report details changed');
      return { ok: true };
    });
  }

  /** Link a report to a customer, property, service request or councillor
   *  request (§10). The edge, not a copy — see property.gov_link. */
  async addLink(council: string, actor: Actor, reportId: string, dto: any) {
    this.compliance.assertId(reportId, 'report');
    const entity = String(dto?.entityCode || '');
    const record = this.compliance.assertId(dto?.recordId, 'record');
    if (!['customer', 'property', 'service_request', 'councillor_request', 'permit', 'da_application'].includes(entity)) {
      throw new BadRequestException('That is not a kind of record a report can be linked to.');
    }
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const report = await this.loadReport(c, reportId);
      const access = await this.accessFor(c, actor, report);
      if (!(access.isAuthor || access.isGovernance)) throw new ForbiddenException('Only the report’s author, or a governance officer, can add a cross-reference.');
      await c.query(
        `INSERT INTO property.gov_link (source_kind, source_id, entity_code, record_id, note, created_by)
         VALUES ('report',$1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [reportId, entity, record, dto.note || null, actor.userId]);
      return { ok: true };
    });
  }

  // =========================================================================
  //  Submit → review → authorise (§6.3)
  // =========================================================================
  async submit(council: string, actor: Actor, id: string) {
    this.compliance.assertId(id, 'report');
    const employeeId = this.authority.requireEmployee(actor);
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const report = await this.loadReport(c, id);
      const access = await this.accessFor(c, actor, report);
      if (!(access.isAuthor || access.isGovernance)) throw new ForbiddenException('Only the report’s author, or a governance officer, can submit it.');
      if (report.status === 'authorised' || report.status === 'ready_for_agenda' || report.status === 'on_agenda') {
        throw new ConflictException('This report has already been authorised. Withdraw it first if it needs to change.');
      }
      // Mandatory sections, per the council's own template (§6.1).
      const missing = (await c.query(
        `SELECT heading FROM property.gov_report_section
          WHERE report_id=$1 AND is_mandatory AND btrim(coalesce(body,'')) = '' ORDER BY sort_order`, [id])).rows;
      if (missing.length) {
        throw new BadRequestException(
          `This report cannot go for review yet — ${missing.length === 1 ? 'one section your council marks mandatory is' : `${missing.length} sections your council marks mandatory are`} still empty: ${missing.map((m: any) => m.heading).join(', ')}.`);
      }
      const chainId = report.chainId || (await this.compliance.settings(council, c))?.defaultChainId;
      if (!chainId) throw new BadRequestException('No approval chain is configured, so there is nobody to send this to.');

      const round = Number(report.resubmissionCount) + 1;
      await c.query(`UPDATE property.gov_report_approval SET status='superseded' WHERE report_id=$1 AND round < $2 AND status='pending'`, [id, round]);
      const steps = (await c.query(
        `SELECT step_no, name, stage, approver_position_id::text AS pos, min_purchase_limit AS lim,
                requires_manager AS mgr, requires_report_authoriser AS auth, skip_when_no_financial_impact AS skip
           FROM property.gov_approval_chain_step WHERE chain_id=$1 ORDER BY step_no`, [chainId])).rows;
      if (!steps.length) throw new BadRequestException('That approval chain has no steps in it.');

      for (const s of steps) {
        const skip = s.skip && !report.financialImpact;
        // THE AUTHORISATION LIMIT. A step that does not fix its own minimum takes
        // the report's financial impact as the minimum for the authorising
        // stage — so a $250,000 report needs a signature whose delegation on the
        // org chart actually covers $250,000. The number is copied onto the
        // approval row so that changing the chain later cannot rewrite what a
        // past approval required.
        const min = s.lim != null ? Number(s.lim)
          : (s.stage === 'authorise' && report.financialImpact ? Number(report.financialImpact) : null);
        await c.query(
          `INSERT INTO property.gov_report_approval
             (report_id, chain_id, step_no, name, stage, approver_position_id, min_purchase_limit,
              requires_manager, requires_report_authoriser, status, round)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (report_id, round, step_no) DO UPDATE SET status = EXCLUDED.status`,
          [id, chainId, s.step_no, s.name, s.stage, s.pos, min, s.mgr, s.auth, skip ? 'skipped' : 'pending', round]);
      }
      const firstPending = (await c.query(
        `SELECT stage FROM property.gov_report_approval WHERE report_id=$1 AND round=$2 AND status='pending' ORDER BY step_no LIMIT 1`,
        [id, round])).rows[0];
      const status = firstPending ? (firstPending.stage === 'authorise' ? 'awaiting_authorisation' : 'in_review') : 'authorised';
      await c.query(
        `UPDATE property.gov_report SET status=$2, submitted_at=coalesce(submitted_at, now()),
                withdrawn_at=NULL, withdrawal_reason=NULL WHERE id=$1`, [id, status]);
      await this.snapshot(c, id, employeeId, actor.userId,
        round > 1 ? `re-submitted for review (round ${round})` : 'submitted for review');
      return { ok: true, status, round };
    });
  }

  /**
   * A reviewer or authoriser decides. The qualification check is the point:
   * whether this officer may sign this step is answered from the org chart, and
   * how they qualified is recorded on the row.
   */
  async decide(council: string, actor: Actor, approvalId: string, dto: any) {
    this.compliance.assertId(approvalId, 'approval');
    const employeeId = this.authority.requireEmployee(actor);
    const decision = String(dto?.decision || '');
    if (!['approve', 'request_changes', 'escalate'].includes(decision)) {
      throw new BadRequestException('The decision has to be approve, request_changes or escalate.');
    }
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const a = (await c.query(
        `SELECT a.id::text, a.report_id::text AS "reportId", a.round, a.step_no AS "stepNo", a.stage, a.status, a.name,
                a.approver_position_id::text AS "approverPositionId", a.min_purchase_limit AS "minPurchaseLimit",
                a.requires_manager AS "requiresManager", a.requires_report_authoriser AS "requiresReportAuthoriser"
           FROM property.gov_report_approval a WHERE a.id=$1 FOR UPDATE`, [approvalId])).rows[0];
      if (!a) throw new NotFoundException('That approval step could not be found.');
      if (a.status !== 'pending') throw new ConflictException(`That step has already been ${a.status.replace('_', ' ')}.`);
      const report = await this.loadReport(c, a.reportId);
      const earlier = (await c.query(
        `SELECT count(*)::int n FROM property.gov_report_approval
          WHERE report_id=$1 AND round=$2 AND step_no < $3 AND status='pending'`, [a.reportId, a.round, a.stepNo])).rows[0].n;
      if (Number(earlier) > 0) throw new ConflictException('An earlier step in the chain has not been decided yet.');

      // The author may not sign their own report off, whatever their position.
      // Somebody has to have read it who did not write it.
      if (report.authorEmployeeId === employeeId) {
        throw new ForbiddenException('You wrote this report, so you cannot also review or authorise it. Somebody else has to.');
      }
      const perms = actor.permissions || [];
      const needed = a.stage === 'authorise' ? 'governance.authorise' : 'governance.review';
      if (!perms.includes('*') && !hasPermission(perms, needed)) {
        throw new ForbiddenException(`Deciding a ${a.stage === 'authorise' ? 'authorisation' : 'review'} step needs the ${needed} permission.`);
      }
      const pos = await this.authority.requireQualified(c, employeeId, {
        approverPositionId: a.approverPositionId, minPurchaseLimit: a.minPurchaseLimit,
        requiresManager: a.requiresManager, requiresReportAuthoriser: a.requiresReportAuthoriser,
      }, `${decision === 'approve' ? 'approve' : 'decide'} “${a.name}” on this report`);

      const status = decision === 'approve' ? 'approved' : decision === 'escalate' ? 'escalated' : 'changes_requested';
      await c.query(
        `UPDATE property.gov_report_approval
            SET status=$2, decided_by_employee_id=$3, decided_position_id=$4, decided_via=$5,
                decided_at=now(), note=$6
          WHERE id=$1`,
        [approvalId, status, employeeId, pos.positionId, pos.via, dto.note || null]);

      if (decision === 'request_changes') {
        await c.query(`UPDATE property.gov_report SET status='changes_requested' WHERE id=$1`, [a.reportId]);
        await this.snapshot(c, a.reportId, employeeId, actor.userId, `changes requested at “${a.name}”`);
        return { ok: true, status: 'changes_requested' };
      }
      const next = (await c.query(
        `SELECT step_no, stage FROM property.gov_report_approval
          WHERE report_id=$1 AND round=$2 AND status='pending' ORDER BY step_no LIMIT 1`, [a.reportId, a.round])).rows[0];
      if (next) {
        const st = next.stage === 'authorise' ? 'awaiting_authorisation' : 'in_review';
        await c.query(`UPDATE property.gov_report SET status=$2 WHERE id=$1`, [a.reportId, st]);
        await this.snapshot(c, a.reportId, employeeId, actor.userId, `${a.name} approved by ${pos.title}`);
        return { ok: true, status: st };
      }
      // Last step. THE LOCK CLOSES HERE.
      await c.query(
        `UPDATE property.gov_report SET status='authorised', authorised_at=now(), authorised_by_employee_id=$2 WHERE id=$1`,
        [a.reportId, employeeId]);
      await this.snapshot(c, a.reportId, employeeId, actor.userId, `authorised by ${pos.title}`);
      return { ok: true, status: 'authorised', authorisedBy: pos.title, via: pos.via };
    });
  }

  /**
   * Formal withdrawal — the ONLY door out of the lock, and it is a loud one.
   * The reason is required, a version is written, and the audit trigger on
   * gov_report records the status change with the acting user.
   */
  async withdraw(council: string, actor: Actor, id: string, dto: any) {
    this.compliance.assertId(id, 'report');
    const employeeId = this.authority.requireEmployee(actor);
    const reason = String(dto?.reason || '').trim();
    if (reason.length < 5) throw new BadRequestException('Withdrawing an authorised report needs a reason. It goes on the record.');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const report = await this.loadReport(c, id);
      const access = await this.accessFor(c, actor, report);
      if (!(access.isAuthor || access.isGovernance)) throw new ForbiddenException('Only the report’s author, or a governance officer, can withdraw it.');
      if (report.status === 'withdrawn') throw new ConflictException('That report has already been withdrawn.');
      if (report.status === 'resolved') throw new ConflictException('The council has already resolved on this report; it cannot be withdrawn.');
      // Off the agenda as well as out of the lock — leaving the item behind is
      // how a withdrawn report ends up printed in a business paper.
      const removed = await c.query(
        `UPDATE property.agenda_item SET status='withdrawn' WHERE report_id=$1 AND status IN ('not_reached','current')`, [id]);
      await c.query(
        `UPDATE property.gov_report
            SET status='withdrawn', withdrawn_at=now(), withdrawn_by_employee_id=$2, withdrawal_reason=$3,
                authorised_at=NULL, authorised_by_employee_id=NULL, ready_for_agenda_at=NULL,
                resubmission_count = resubmission_count + 1
          WHERE id=$1`, [id, employeeId, reason]);
      await c.query(`UPDATE property.gov_report_approval SET status='superseded' WHERE report_id=$1 AND status='pending'`, [id]);
      await this.snapshot(c, id, employeeId, actor.userId, `withdrawn: ${reason}`);
      return { ok: true, status: 'withdrawn', removedFromAgenda: removed.rowCount || 0 };
    });
  }

  // =========================================================================
  //  THE CUT-OFF (§3.7, §6.3)
  // =========================================================================
  /**
   * Move an authorised report to "ready for agenda".
   *
   * This is the structural enforcement the specification calls a differentiator,
   * and its shape matters: the refusal is the DEFAULT and the exception is a
   * record, rather than the warning being the default and the refusal being a
   * setting somebody can switch off. There is no parameter to this method that
   * skips the check.
   */
  async markReadyForAgenda(council: string, actor: Actor, id: string) {
    this.compliance.assertId(id, 'report');
    const employeeId = this.authority.requireEmployee(actor);
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const report = await this.loadReport(c, id);
      const access = await this.accessFor(c, actor, report);
      if (!(access.isAuthor || access.isGovernance)) throw new ForbiddenException('Only the report’s author, or a governance officer, can place it on an agenda.');
      if (report.status !== 'authorised') {
        throw new ConflictException(`A report has to be authorised before it can go on an agenda; this one is ${report.status.replace(/_/g, ' ')}.`);
      }
      if (!report.meetingId) throw new BadRequestException('This report is not tagged for a meeting yet.');
      const m = (await c.query(
        `SELECT id::text, title, meeting_date AS "meetingDate", business_paper_cutoff_at AS "cutoffAt", status
           FROM property.gov_meeting WHERE id=$1`, [report.meetingId])).rows[0];
      if (!m) throw new NotFoundException('The meeting this report is tagged for could not be found.');

      const cutoff = m.cutoffAt ? new Date(m.cutoffAt) : null;
      const late = !!cutoff && Date.now() > cutoff.getTime();
      if (late && !report.lateExceptionId) {
        const lateBy = cutoff ? await this.compliance.businessDaysBetween(
          council, cutoff.toISOString().slice(0, 10), new Date().toISOString().slice(0, 10), c) : 0;
        throw new ConflictException({
          code: 'LATE_ITEM_EXCEPTION_REQUIRED',
          message: `The business paper for ${m.title} closed at ${cutoff!.toLocaleString('en-AU')}${lateBy > 0 ? `, ${lateBy} business day${lateBy === 1 ? '' : 's'} ago` : ''}. This report can only go on the agenda with a late-item exception signed by the General Manager or their delegate.`,
          cutoffAt: m.cutoffAt,
          meetingId: m.id,
          businessDaysLate: lateBy,
        });
      }
      await c.query(
        `UPDATE property.gov_report SET status='ready_for_agenda', ready_for_agenda_at=now() WHERE id=$1`, [id]);
      await this.snapshot(c, id, employeeId, actor.userId,
        late ? 'ready for agenda under a late-item exception' : 'ready for agenda');
      return { ok: true, status: 'ready_for_agenda', late };
    });
  }

  /**
   * Sign a late-item exception.
   *
   * TWO gates, and they are different questions. `governance.lateitem` is a
   * PERMISSION — which buttons this account may press. approves_late_items on the
   * position is a DELEGATION — whose signature the Act will accept. An
   * administrator with '*' still has to hold the delegation, because holding
   * every permission in a software product does not make somebody the General
   * Manager.
   */
  async signLateException(council: string, actor: Actor, dto: any) {
    const employeeId = this.authority.requireEmployee(actor);
    const reason = String(dto?.reason || '').trim();
    if (reason.length < 10) {
      throw new BadRequestException('A late-item exception needs a reason. It is the record of why the council’s own deadline was set aside, and it is read at audit.');
    }
    const reportId = dto?.reportId ? this.compliance.assertId(dto.reportId, 'report') : null;
    const meetingId = dto?.meetingId ? this.compliance.assertId(dto.meetingId, 'meeting') : null;
    return this.tenant.withUser(council, actor.userId, async (c) => {
      let mtgId = meetingId;
      let report: any = null;
      if (reportId) {
        report = await this.loadReport(c, reportId);
        mtgId = mtgId || report.meetingId;
      }
      if (!mtgId) throw new BadRequestException('Say which meeting the exception is for.');
      const m = (await c.query(
        `SELECT id::text, title, business_paper_cutoff_at AS "cutoffAt" FROM property.gov_meeting WHERE id=$1`, [mtgId])).rows[0];
      if (!m) throw new NotFoundException('That meeting could not be found.');
      if (!m.cutoffAt) throw new BadRequestException('That meeting has no business-paper cut-off recorded, so there is nothing to make an exception to.');

      const pos = await this.authority.requireQualified(c, employeeId,
        { requiresLateItemDelegation: true },
        'sign a late-item exception');

      const kind = ['late_report', 'late_item', 'notice_of_motion', 'mayoral_minute', 'question_with_notice']
        .includes(String(dto?.kind)) ? String(dto.kind) : (reportId ? 'late_report' : 'late_item');
      const r = await c.query(
        `INSERT INTO property.gov_late_exception
           (meeting_id, report_id, kind, reason, cutoff_at, requested_by_employee_id,
            approved_by_employee_id, approver_position_id, approver_title, approved_via, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id::text`,
        [mtgId, reportId, kind, reason, m.cutoffAt,
         dto.requestedByEmployeeId ? this.compliance.assertId(dto.requestedByEmployeeId, 'staff profile') : (report?.authorEmployeeId || employeeId),
         employeeId, pos.positionId, pos.title, pos.via, actor.userId]);
      if (reportId) await c.query(`UPDATE property.gov_report SET late_exception_id=$2 WHERE id=$1`, [reportId, r.rows[0].id]);
      return { id: r.rows[0].id, approvedBy: pos.title, via: pos.via, cutoffAt: m.cutoffAt };
    });
  }

  lateExceptions(council: string, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    return this.tenant.query(council,
      `SELECT le.id::text, le.kind, le.reason, le.cutoff_at AS "cutoffAt", le.approved_at AS "approvedAt",
              le.approver_title AS "approverTitle", le.approved_via AS "approvedVia",
              le.report_id::text AS "reportId", r.reference AS "reportReference", r.title AS "reportTitle",
              trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "approvedByName",
              trim(coalesce(q.preferred_name, q.first_name) || ' ' || q.last_name) AS "requestedByName"
         FROM property.gov_late_exception le
         LEFT JOIN property.gov_report r ON r.id = le.report_id
         LEFT JOIN property.employee e ON e.id = le.approved_by_employee_id
         LEFT JOIN property.employee q ON q.id = le.requested_by_employee_id
        WHERE le.meeting_id = $1 ORDER BY le.approved_at`, [meetingId]);
  }
}

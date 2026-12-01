import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * The compliance layer: the rules, and the clock.
 *
 * Everything in the governance module that says "no, not yet" or "no, too late"
 * asks this service, and this service asks the database — property.governance_
 * ruleset for the numbers, property.add_business_days for the arithmetic. There
 * is deliberately not a single statutory constant in this file.
 *
 * WHY THE ARITHMETIC IS IN SQL AND NOT HERE. A notice period is business days,
 * and the only correct list of non-business days is property.public_holiday,
 * which the public-holidays module computes from the statutes for all eight
 * states and territories and which the payroll engine already reads. Doing the
 * counting in TypeScript would mean either querying every holiday into memory
 * (and getting the jurisdiction normalisation subtly different from the SQL that
 * payroll uses) or keeping a second list. Both have been the source of bugs in
 * this codebase before. So the counting is one SQL function, and this service is
 * the thin, typed way to call it.
 * ===========================================================================*/

export type Ruleset = {
  id: string;
  jurisdiction: string;
  name: string;
  legislation: string | null;
  noticeDaysOrdinary: number;
  noticeDaysExtraordinary: number;
  noticeBasis: 'business' | 'calendar';
  businessPaperCutoffDays: number;
  agendaPublishDaysBefore: number;
  minutesPublishDaysAfter: number;
  quorumBasis: 'majority' | 'fixed' | 'two_thirds';
  quorumFixed: number | null;
  quorumEnforced: boolean;
  interestDeclarationRequired: boolean;
  pecuniaryInterestExcludes: boolean;
  minutesConfirmationRequired: boolean;
  extra: Record<string, any>;
};

@Injectable()
export class ComplianceService {
  constructor(private readonly tenant: TenantService) {}

  private static readonly UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  /** Every identifier this module accepts from a caller passes through here. */
  assertId(id: string | null | undefined, label = 'identifier'): string {
    const v = String(id ?? '');
    if (!ComplianceService.UUID.test(v)) throw new BadRequestException(`That ${label} is not valid.`);
    return v;
  }

  /**
   * A date from a query string, checked before it reaches `$n::date`.
   *
   * `meetingId` on these same methods was protected by `assertId` and the dates
   * were simply missed, so a hand-edited or bookmarked URL with a date PostgreSQL
   * cannot parse produced a bare 500 and a log line reading "invalid input syntax
   * for type date". Two of the routes that do this are the unauthenticated public
   * meetings register and the public decisions register, so that is what a
   * resident and any integration got.
   */
  assertDate(v: any, label: string): string | null {
    if (v === undefined || v === null || v === '') return null;
    const s = String(v).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(`${s}T00:00:00Z`))) {
      throw new BadRequestException(`The ${label} date is not a date iConciergeCRM can read. Give it as YYYY-MM-DD, for example 2026-09-26.`);
    }
    return s;
  }

  /** The council's own state, normalised the same way payroll normalises it. */
  async jurisdiction(council: string, c?: PoolClient): Promise<string> {
    const q = c ? (await c.query(`SELECT property.council_state_code() AS s`)).rows
                : await this.tenant.query<any>(council, `SELECT property.council_state_code() AS s`);
    return q[0]?.s || 'NSW';
  }

  /**
   * The ruleset in force. Preference order: the one the council named in
   * gov_settings, then the active row for the council's own jurisdiction, then
   * any active row. A council with no ruleset at all is a configuration failure
   * that must be loud — every deadline in the module would otherwise silently
   * become "no deadline".
   */
  async ruleset(council: string, c?: PoolClient): Promise<Ruleset> {
    const sql = `
      SELECT r.id::text, r.jurisdiction, r.name, r.legislation,
             r.notice_days_ordinary        AS "noticeDaysOrdinary",
             r.notice_days_extraordinary   AS "noticeDaysExtraordinary",
             r.notice_basis                AS "noticeBasis",
             r.business_paper_cutoff_days  AS "businessPaperCutoffDays",
             r.agenda_publish_days_before  AS "agendaPublishDaysBefore",
             r.minutes_publish_days_after  AS "minutesPublishDaysAfter",
             r.quorum_basis                AS "quorumBasis",
             r.quorum_fixed                AS "quorumFixed",
             r.quorum_enforced             AS "quorumEnforced",
             r.interest_declaration_required AS "interestDeclarationRequired",
             r.pecuniary_interest_excludes   AS "pecuniaryInterestExcludes",
             r.minutes_confirmation_required AS "minutesConfirmationRequired",
             r.extra
        FROM property.governance_ruleset r
        LEFT JOIN property.gov_settings s ON s.id = 1
       WHERE r.is_active
       ORDER BY (r.id = s.ruleset_id) DESC,
                (r.jurisdiction = property.council_state_code()) DESC,
                r.created_at
       LIMIT 1`;
    const rows = c ? (await c.query(sql)).rows : await this.tenant.query<any>(council, sql);
    if (!rows[0]) {
      throw new NotFoundException(
        'No meeting compliance ruleset is configured. Load the reference data (db/seed/0091) or create a ruleset for this jurisdiction before running a meeting.');
    }
    return rows[0] as Ruleset;
  }

  /** Business-day arithmetic, done by the database so nothing can disagree. */
  async addBusinessDays(council: string, from: string, days: number, c?: PoolClient): Promise<string> {
    const sql = `SELECT property.add_business_days($1::date, $2::int, property.council_state_code())::text AS d`;
    const rows = c ? (await c.query(sql, [from, days])).rows : await this.tenant.query<any>(council, sql, [from, days]);
    return rows[0].d as string;
  }

  async businessDaysBetween(council: string, a: string, b: string, c?: PoolClient): Promise<number> {
    const sql = `SELECT property.business_days_between($1::date, $2::date, property.council_state_code()) AS n`;
    const rows = c ? (await c.query(sql, [a, b])).rows : await this.tenant.query<any>(council, sql, [a, b]);
    return Number(rows[0].n);
  }

  /**
   * The three deadlines a meeting carries, computed once and stamped on the row.
   *
   * Stamping rather than recomputing on read is deliberate: a council that adds a
   * public holiday in December must not silently move a cut-off that officers
   * have already planned around. Moving the meeting recomputes them, and that is
   * an audited change to gov_meeting.
   */
  async deadlinesFor(
    c: PoolClient,
    meetingDate: string,
    noticeRule: 'ordinary' | 'extraordinary',
    rs: Ruleset,
    cutoffTime: string,
  ): Promise<{ noticeDueBy: string; cutoffAt: string; agendaDueBy: string; minutesDueBy: string }> {
    const noticeDays = noticeRule === 'extraordinary' ? rs.noticeDaysExtraordinary : rs.noticeDaysOrdinary;
    const r = await c.query(
      `SELECT property.add_business_days($1::date, $2::int, property.council_state_code())::text AS notice_due_by,
              property.add_business_days($1::date, $3::int, property.council_state_code())::text AS cutoff_date,
              property.add_business_days($1::date, $4::int, property.council_state_code())::text AS agenda_due_by,
              property.add_business_days($1::date, $5::int, property.council_state_code())::text AS minutes_due_by`,
      [meetingDate, -Math.abs(noticeDays), -Math.abs(rs.businessPaperCutoffDays),
       -Math.abs(rs.agendaPublishDaysBefore), Math.abs(rs.minutesPublishDaysAfter)]);
    const row = r.rows[0];
    return {
      noticeDueBy: row.notice_due_by,
      cutoffAt: `${row.cutoff_date} ${cutoffTime}`,
      agendaDueBy: row.agenda_due_by,
      minutesDueBy: row.minutes_due_by,
    };
  }

  /** The council's own governance settings row (always exists — migration 0203). */
  async settings(council: string, c?: PoolClient): Promise<any> {
    const sql = `SELECT s.id,
                        s.ruleset_id::text          AS "rulesetId",
                        s.default_template_id::text AS "defaultTemplateId",
                        s.default_chain_id::text    AS "defaultChainId",
                        to_char(s.cutoff_time,'HH24:MI') AS "cutoffTime",
                        s.minute_style               AS "minuteStyle",
                        s.transcription_provider     AS "transcriptionProvider",
                        s.transcription_endpoint     AS "transcriptionEndpoint",
                        (s.transcription_api_key IS NOT NULL AND s.transcription_api_key <> '') AS "hasTranscriptionKey",
                        s.ai_minutes_enabled         AS "aiMinutesEnabled"
                   FROM property.gov_settings s WHERE s.id = 1`;
    const rows = c ? (await c.query(sql)).rows : await this.tenant.query<any>(council, sql);
    return rows[0];
  }

  /**
   * Quorum for a meeting. NSW s 368 is "a majority of the councillors holding
   * office"; a committee may fix its own; another jurisdiction may want two
   * thirds. All three come out of the ruleset, and the meeting may override.
   */
  async quorumFor(c: PoolClient, meetingId: string, rs: Ruleset): Promise<number> {
    const m = (await c.query(
      `SELECT m.quorum_required, mt.quorum_override
         FROM property.gov_meeting m JOIN property.meeting_type mt ON mt.id = m.meeting_type_id
        WHERE m.id = $1`, [meetingId])).rows[0];
    if (!m) throw new NotFoundException('That meeting could not be found.');
    if (m.quorum_required != null) return Number(m.quorum_required);
    if (m.quorum_override != null) return Number(m.quorum_override);
    const holding = Number((await c.query(
      `SELECT count(*)::int AS n FROM property.councillor WHERE is_active`)).rows[0].n);
    if (!holding) return 0;
    if (rs.quorumBasis === 'fixed' && rs.quorumFixed) return Number(rs.quorumFixed);
    if (rs.quorumBasis === 'two_thirds') return Math.ceil((holding * 2) / 3);
    return Math.floor(holding / 2) + 1;
  }

  /** The grounds a council may close a meeting on, for the report screen. */
  async closureGrounds(council: string) {
    const rs = await this.ruleset(council);
    return this.tenant.query(council,
      `SELECT id::text, code, short_name AS "shortName", description,
              resolution_wording AS "resolutionWording",
              requires_public_interest_statement AS "requiresPublicInterestStatement", sort_order AS "sortOrder"
         FROM property.governance_closure_ground
        WHERE ruleset_id = $1 AND is_active ORDER BY sort_order, code`, [rs.id]);
  }

  /**
   * The words the resolution to close the meeting must use, with the item and
   * the council's own public-interest reason filled in. Produced by the system,
   * because §11 requires the ground AND the reason to be stated and a governance
   * officer typing it from memory at 9pm is how a closure gets challenged.
   */
  fillClosureWording(wording: string, itemTitle: string, reason: string | null): string {
    return String(wording || '')
      .replace(/\{itemTitle\}/g, itemTitle || 'the item')
      .replace(/\{reason\}/g, reason || 'the item concerns information of the kind described in the ground cited');
  }
}

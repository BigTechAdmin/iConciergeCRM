import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { hasPermission } from '../auth/auth.decorators';
import { ComplianceService } from './compliance.service';
import { StaffAuthorityService, Actor } from './staff-authority.service';
import { PublishingService } from './publishing.service';
import { RegisterCount } from '../common/register-cap';
import { seatPortalSentence } from './seat-portal-state';

/* =============================================================================
 * Meetings, the agenda, and the running sheet.
 *
 * Three things in here are worth reading before changing anything:
 *
 *  1. THE DEADLINES ARE STAMPED, NOT DERIVED ON READ. createMeeting and
 *     rescheduleMeeting compute notice_due_by, business_paper_cutoff_at,
 *     agenda_due_by and minutes_due_by once, from the ruleset and the business-day
 *     functions, and write them onto the row. Everything downstream compares
 *     against the stamp. See compliance.service.ts for why.
 *
 *  2. COMPILATION IS IDEMPOTENT AND RE-NUMBERS EVERY TIME. §7's "one-click"
 *     agenda is only useful if the second click is safe. compile() upserts an
 *     item per authorised report, keeps the manually added items, applies the
 *     configured running order, and renumbers. A governance officer can run it as
 *     often as they like.
 *
 *  3. AN ITEM ADDED AFTER THE CUT-OFF NEEDS THE SAME EXCEPTION A LATE REPORT
 *     NEEDS. A notice of motion is not a way round the deadline, and if it were,
 *     the deadline would be advisory. addItem() therefore asks the same question
 *     markReadyForAgenda asks, and refuses in the same way.
 * ===========================================================================*/

/* The row ceiling the meeting register applies, named once so the list read and
   the count endpoint beside it cannot drift apart. */
const MEETINGS_CAP = 300;

@Injectable()
export class MeetingService {
  constructor(
    private readonly tenant: TenantService,
    private readonly compliance: ComplianceService,
    private readonly authority: StaffAuthorityService,
    /* For the committee-move notification only. The arrow points one way:
       PublishingService knows nothing about this service, so the graph stays
       acyclic and Nest resolves both without a forwardRef. */
    private readonly publishing: PublishingService,
  ) {}

  // =========================================================================
  //  Meeting types and the running order
  // =========================================================================
  meetingTypes(council: string) {
    return this.tenant.query(council,
      `SELECT id::text, code, name, category, notice_rule AS "noticeRule", is_public AS "isPublic",
              quorum_override AS "quorumOverride", sort_order AS "sortOrder"
         FROM property.meeting_type WHERE is_active ORDER BY sort_order, name`);
  }

  /** The configured order of business, per meeting type where a council has set
   *  one, otherwise the default (§7). */
  async runningOrder(council: string, meetingTypeId?: string | null, c?: PoolClient) {
    const sql = `SELECT DISTINCT ON (code) code, label, sort_order AS "sortOrder", orders_by AS "ordersBy"
                   FROM property.agenda_section
                  WHERE is_active AND (meeting_type_id = $1::uuid OR meeting_type_id IS NULL)
                  ORDER BY code, (meeting_type_id IS NOT NULL) DESC`;
    const rows = c ? (await c.query(sql, [meetingTypeId || null])).rows
                   : await this.tenant.query<any>(council, sql, [meetingTypeId || null]);
    return rows.sort((a: any, b: any) => a.sortOrder - b.sortOrder);
  }

  // =========================================================================
  //  Meetings
  // =========================================================================
  /**
   * A meeting's committee has to agree with its meeting TYPE, and the message
   * has to say why rather than surfacing a constraint violation.
   *
   * The rule is enforced in the database as well, by the trigger in migration
   * 0269, because this is not the only way a row can be written (a seed, a data
   * fix, a migration). This method exists so that a governance officer who picks
   * the wrong type in the form is told what to do about it, instead of getting a
   * 500 and a line in a log. Read the trigger's comment for why extraordinary
   * meetings are deliberately left free in both directions.
   */
  private async assertCommitteeFits(c: PoolClient, category: string, committeeId: string | null): Promise<void> {
    if (category === 'committee' && !committeeId) {
      throw new BadRequestException(
        'A committee meeting has to say which committee it is a meeting of. Without one, every serving councillor would be entitled to read its closed session papers.');
    }
    if ((category === 'ordinary' || category === 'workshop') && committeeId) {
      throw new BadRequestException(
        `A meeting of category ${category} is a meeting of the whole council and cannot belong to a committee. Choose a meeting type whose category is committee.`);
    }
    if (committeeId) {
      const k = (await c.query(`SELECT id::text FROM property.committee WHERE id=$1 AND is_active`, [committeeId])).rows[0];
      if (!k) throw new NotFoundException('That committee could not be found, or it is no longer active.');
    }
  }

  /* =========================================================================
   *  WHICH COMMITTEE A MEETING BELONGS TO IS AN ENTITLEMENT, NOT A PROPERTY OF
   *  THE MEETING.
   *
   *  WHAT WAS REACHABLE, AND BY WHOM. update() wrote committee_id from an
   *  ordinary PATCH, and a PATCH under @PermModule('governance') derives
   *  `governance.edit`. Signed in as an officer holding governance.edit and NOT
   *  governance.confidential, both of these answered 200:
   *
   *    · the already-published committee meeting MTG-00003 was re-pointed from
   *      the Works and Infrastructure Committee at the Audit, Risk and
   *      Improvement Committee. An ARIC member who had never sat on Works read
   *      the Works closed session pack in full, immediately, because
   *      property.gov_may_read_pack resolves membership against the meeting's
   *      committee_id on every request and caches nothing;
   *    · on an `extraordinary` meeting — the one category migration 0269's
   *      consistency trigger deliberately leaves free in both directions, because
   *      an extraordinary meeting of a committee is a real thing councils hold —
   *      committee_id was set to NULL. NULL is what the entitlement rule reads as
   *      "the whole council", so EVERY serving councillor gained that committee's
   *      closed session. That is precisely the over-grant migration 0269 exists to
   *      close, reintroduced through a route needing no confidential permission.
   *
   *  WHY THAT IS THE SAME DEFECT CommitteeService ALREADY REFUSES.
   *  CommitteeService requires governance.confidential on top of governance.edit
   *  for any membership write and for mayor_ex_officio, on the reasoning that you
   *  should not be able to hand out access to papers you are not allowed to read
   *  yourself. committee_id decides exactly the same question from the other end:
   *  membership says which meetings a councillor may read, committee_id says which
   *  councillors may read a meeting. One of those was gated and the other was not.
   *
   *  It WAS audited the whole time — audit.audit_log carries committee_id in
   *  changed_keys with the acting user — so it was answerable after the event. It
   *  was simply not prevented, and an audit trail is not an access control.
   *
   *  ---- THE THREE RULES ADDED HERE, AND WHY EACH ONE -----------------------
   *
   *  1. A CHANGE needs governance.confidential. Copied from CommitteeService,
   *     including reusing governance.confidential rather than inventing a
   *     permission no existing role holds. @RequirePermission OVERRIDES the
   *     derived permission rather than adding to it, so this cannot be a
   *     decorator on the route without losing governance.edit; it is an in-service
   *     check, which is also where CommitteeService puts its equivalent. It is
   *     checked FIRST, before the category rule and before everything below, so an
   *     officer without it gets one answer (403) whatever else is wrong with the
   *     request.
   *
   *     A PATCH that names the SAME committee is not a change and is not gated.
   *     That matters: the governance screen submits the whole form, so requiring
   *     the permission to re-save an unchanged committee would take ordinary
   *     meeting editing away from every officer who does not hold it. Same
   *     principle as the bulk publish acknowledgement in sr.service.ts — a call
   *     that changes nothing needs no ceremony.
   *
   *  2. CLEARING IT needs the consequence said out loud. Setting committee_id to
   *     NULL is not "removing a label", it is widening the entitlement from a
   *     committee's members to the entire chamber, and nothing on the screen said
   *     so. The officer cannot tell from the form which of the two things they are
   *     doing, and both are sometimes right, so the refusal names the numbers on
   *     both sides and asks for `acknowledgeWholeCouncil`. The pattern (a refusal
   *     that changes nothing, a code, and a sentence naming exactly what would
   *     happen) is the one sr.service.ts uses for publishing a request type.
   *
   *  3. AFTER PUBLICATION it needs a reason on the record. Refusing outright was
   *     considered and rejected: a meeting created against the wrong committee is
   *     a real mistake, it is usually noticed after the agenda goes out, and a
   *     product that cannot correct it produces a council that corrects it in the
   *     database instead. But publication is the moment committee_id starts
   *     deciding live entitlement — gov_may_read_pack returns false for every
   *     caller while agenda_published_at IS NULL — so before publication this is
   *     configuration, and after it, it moves papers between real people. So it is
   *     allowed and it is recorded: a reason of at least ten characters, written
   *     to the meeting's publication history as an amendment, naming both
   *     committees and both sets. audit.audit_log answers who and when; the
   *     publication row is what answers WHY, and it is visible to the governance
   *     team at /api/governance/meetings/:id/publications rather than only to
   *     whoever can read the audit schema. Same mechanism reorderItems uses for
   *     re-issuing a published running order, for the same reason.
   *
   *  WHAT THIS STILL DOES NOT DO. It does not TELL the councillors whose papers
   *  moved. The publication notification lives in publishing.service.ts and is
   *  raised when an agenda is published, not when its committee changes; wiring
   *  this into it is worth doing and is deliberately not done here. The return
   *  value reports both sets so the screen can at least tell the officer who to
   *  ring.
   * ======================================================================= */
  private async committeeMoveGate(
    c: PoolClient, actor: Actor,
    m: { id: string; title: string; agendaPublishedAt: any },
    before: string | null, next: string | null, dto: any,
  ) {
    const perms = actor.permissions || [];
    if (!(perms.includes('*') || hasPermission(perms, 'governance.confidential'))) {
      throw new ForbiddenException(
        'Which committee a meeting belongs to decides who may read its confidential business papers, exactly as committee '
        + 'membership does, so changing it needs the governance.confidential permission as well as governance.edit. If this '
        + 'meeting was created against the wrong committee, ask somebody who holds that permission to re-point it.');
    }
    const nameOf = async (id: string | null) => (id
      ? (await c.query(`SELECT name FROM property.committee WHERE id=$1`, [id])).rows[0]?.name || 'that committee'
      : null);
    const fromName = await nameOf(before);
    const toName = await nameOf(next);
    /* Two counts, for the sentences below and for the response. They are NOT an
       access decision — property.gov_may_read_pack remains the only rule — so the
       serving figure is taken THROUGH gov_serving_councillor_id rather than by
       writing a second copy of the four conditions it tests. Both run once per
       committee change, never per row. */
    const serving = Number((await c.query(
      `SELECT count(*)::int AS n FROM property.councillor cr
        WHERE cr.customer_id IS NOT NULL AND property.gov_serving_councillor_id(cr.customer_id) IS NOT NULL`)).rows[0].n);
    const membersOf = async (id: string | null) => (id ? Number((await c.query(
      `SELECT count(*)::int AS n
         FROM property.committee_member cm JOIN property.councillor cr ON cr.id = cm.councillor_id
        WHERE cm.committee_id=$1 AND cm.is_current AND cr.is_active
          AND cm.start_date <= CURRENT_DATE
          AND (cm.end_date IS NULL OR cm.end_date >= CURRENT_DATE)`, [id])).rows[0].n) : serving);
    const losing = await membersOf(before);
    const gaining = await membersOf(next);

    if (next === null && dto?.acknowledgeWholeCouncil !== true) {
      throw new BadRequestException({
        code: 'COMMITTEE_CLEARED_UNACKNOWLEDGED',
        message: 'Nothing was changed. Clearing the committee does not just remove a label: a meeting with no committee is a '
          + 'meeting of the whole council, and that is what the entitlement rule reads as "every serving councillor". All '
          + `${serving} serving councillors would be able to read this meeting's closed session papers, in place of the `
          + `${losing} current member${losing === 1 ? '' : 's'} of the ${fromName || 'committee it belongs to'}. If this really `
          + 'is a meeting of the whole council, confirm it; if it is a meeting of a committee, choose the committee instead.',
        meetingId: m.id, servingCouncillors: serving, currentMembers: losing,
      });
    }
    const reason = String(dto?.reason || '').trim();
    if (m.agendaPublishedAt && reason.length < 10) {
      throw new ConflictException({
        code: 'COMMITTEE_MOVE_REASON_REQUIRED',
        message: `The agenda for ${m.title} has been published, so its committee is already deciding who may read its closed `
          + `session papers. Moving it ${fromName ? 'off the ' + fromName : 'onto a committee'} takes those papers away from `
          + `${losing} councillor${losing === 1 ? '' : 's'} and hands them to ${gaining}, and neither set is told. That needs a `
          + 'reason on the record, which is written to this meeting’s publication history where the governance team can see it.',
        meetingId: m.id, losing, gaining,
      });
    }
    return { fromName, toName, losing, gaining, reason, published: !!m.agendaPublishedAt };
  }

  /* One predicate for the meeting register and the count beside it. */
  private listWhere(q: any) {
    const where: string[] = []; const vals: any[] = [];
    if (q.status) { vals.push(String(q.status)); where.push(`m.status = $${vals.length}`); }
    if (q.from) { vals.push(this.compliance.assertDate(q.from, 'from')!); where.push(`m.meeting_date >= $${vals.length}::date`); }
    if (q.to) { vals.push(this.compliance.assertDate(q.to, 'to')!); where.push(`m.meeting_date <= $${vals.length}::date`); }
    if (q.committeeId) { vals.push(this.compliance.assertId(q.committeeId, 'committee')); where.push(`m.committee_id = $${vals.length}`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', vals };
  }

  /**
   * How many meetings the filters really match, against the 300 the register shows.
   *
   * This is the slowest cap in the module to bite and the longest-lived once it
   * does. A council holds an ordinary meeting a month plus its committees, so
   * thirty or forty meetings a year: 300 is seven or eight years, which is two
   * council terms. It cannot be reached in a pilot and cannot be avoided in a
   * long-lived deployment, and by the time it is reached this register IS the
   * council's meeting history and nothing else.
   *
   * The order is `meeting_date DESC`, so the oldest go first, and what this register
   * is asked about an old meeting is when the council met and what it resolved.
   * Answering that from a register stopping at the 300th most recent meeting is the
   * same failure as the interest register, about the same meetings.
   *
   * A bare count over the meeting table and its type join. The three correlated
   * sub-selects in the list (item, confidential-item and report counts) are per-row
   * figures and are deliberately left out: including them would make the count as
   * expensive as the list, for a number that does not use them.
   */
  async listCount(council: string, q: any = {}): Promise<RegisterCount> {
    const { wsql, vals } = this.listWhere(q);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM property.gov_meeting m
         JOIN property.meeting_type mt ON mt.id = m.meeting_type_id
        ${wsql}`, vals);
    return { total: Number(r?.n || 0), cap: MEETINGS_CAP };
  }

  list(council: string, q: any = {}) {
    const { wsql, vals } = this.listWhere(q);
    return this.tenant.query(council,
      `SELECT m.id::text, m.reference, m.title, m.meeting_date AS "meetingDate",
              to_char(m.start_time,'HH24:MI') AS "startTime", m.location, m.status,
              mt.name AS "meetingTypeName", mt.category, m.meeting_type_id::text AS "meetingTypeId",
              m.committee_id::text AS "committeeId",
              (SELECT k.name FROM property.committee k WHERE k.id = m.committee_id) AS "committeeName",
              m.notice_due_by AS "noticeDueBy", m.notice_given_at AS "noticeGivenAt",
              m.business_paper_cutoff_at AS "businessPaperCutoffAt",
              m.agenda_due_by AS "agendaDueBy", m.minutes_due_by AS "minutesDueBy",
              m.agenda_published_at AS "agendaPublishedAt", m.minutes_published_at AS "minutesPublishedAt",
              m.minutes_confirmed_at AS "minutesConfirmedAt", m.quorum_required AS "quorumRequired",
              (SELECT count(*)::int FROM property.agenda_item ai WHERE ai.meeting_id=m.id) AS "itemCount",
              (SELECT count(*)::int FROM property.agenda_item ai WHERE ai.meeting_id=m.id AND ai.is_confidential) AS "confidentialItemCount",
              (SELECT count(*)::int FROM property.gov_report r WHERE r.meeting_id=m.id AND r.status NOT IN ('withdrawn','lapsed')) AS "reportCount"
         FROM property.gov_meeting m
         JOIN property.meeting_type mt ON mt.id = m.meeting_type_id
        ${wsql}
        ORDER BY m.meeting_date DESC LIMIT ${MEETINGS_CAP}`, vals);
  }

  async create(council: string, actor: Actor, dto: any) {
    const title = String(dto?.title || '').trim();
    const date = String(dto?.meetingDate || '').trim();
    if (!title) throw new BadRequestException('A meeting needs a title.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('A meeting needs a date, as YYYY-MM-DD.');
    const typeId = this.compliance.assertId(dto?.meetingTypeId, 'meeting type');
    const committeeId = dto?.committeeId ? this.compliance.assertId(dto.committeeId, 'committee') : null;
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const mt = (await c.query(`SELECT id::text, notice_rule, category FROM property.meeting_type WHERE id=$1 AND is_active`, [typeId])).rows[0];
      if (!mt) throw new NotFoundException('That meeting type could not be found.');
      await this.assertCommitteeFits(c, mt.category, committeeId);
      const rs = await this.compliance.ruleset(council, c);
      const settings = await this.compliance.settings(council, c);
      const d = await this.compliance.deadlinesFor(c, date, mt.notice_rule, rs, settings?.cutoffTime || '17:00');
      const ref = (await c.query(`SELECT meta.next_ref('seq_gov_meeting','MTG-',5) AS v`)).rows[0].v;
      const quorum = dto.quorumRequired != null ? Number(dto.quorumRequired) : null;
      const r = await c.query(
        `INSERT INTO property.gov_meeting
           (reference, meeting_type_id, committee_id, ruleset_id, title, meeting_date, start_time, location, status,
            notice_due_by, business_paper_cutoff_at, agenda_due_by, minutes_due_by,
            chair_councillor_id, quorum_required, recording_url, created_by)
         VALUES ($1,$2,$3,$4,$5,$6::date,$7::time,$8,'planned',$9::date,$10::timestamptz,$11::date,$12::date,$13,$14,$15,$16)
         RETURNING id::text`,
        [ref, typeId, committeeId, rs.id, title, date, dto.startTime || '18:00', dto.location || null,
         d.noticeDueBy, d.cutoffAt, d.agendaDueBy, d.minutesDueBy,
         dto.chairCouncillorId ? this.compliance.assertId(dto.chairCouncillorId, 'councillor') : null,
         quorum, dto.recordingUrl || null, actor.userId]);
      const id = r.rows[0].id;
      if (quorum == null) {
        await c.query(`UPDATE property.gov_meeting SET quorum_required=$2 WHERE id=$1`,
          [id, await this.compliance.quorumFor(c, id, rs)]);
      }
      return { id, reference: ref, ...d };
    });
  }

  /** Moving a meeting recomputes every deadline that hangs off its date. */
  async update(council: string, actor: Actor, id: string, dto: any) {
    this.compliance.assertId(id, 'meeting');
    const result: any = await this.tenant.withUser(council, actor.userId, async (c) => {
      const m = (await c.query(
        `SELECT m.id::text, m.title, m.meeting_date AS "meetingDate", m.status, m.agenda_published_at AS "agendaPublishedAt",
                m.committee_id::text AS "committeeId", mt.category, mt.notice_rule AS "noticeRule"
           FROM property.gov_meeting m JOIN property.meeting_type mt ON mt.id=m.meeting_type_id WHERE m.id=$1`, [id])).rows[0];
      if (!m) throw new NotFoundException('That meeting could not be found.');
      const sets: string[] = []; const vals: any[] = [id]; let i = 2;
      const put = (col: string, v: any) => { sets.push(`${col}=$${i++}`); vals.push(v); };
      /* Moving a meeting between committees moves the entitlement to its closed
         session with it, which is why it is validated against the meeting type
         here and again by the trigger in migration 0269 — and why an actual
         CHANGE goes through committeeMoveGate first. Read the long comment on
         that method: this one line was the whole of the hole. */
      let move: Awaited<ReturnType<MeetingService['committeeMoveGate']>> | null = null;
      /* WHO COULD READ THE PACK BEFORE THE WRITE, taken from the entitlement
         itself and not from a membership count. See the note on
         entitledCustomers: this is one half of the diff that decides who is told,
         and it has to be captured HERE, before the UPDATE below, because
         property.gov_may_read_pack reads the meeting's committee_id and there is
         no way to ask it a question about the past. */
      let entitledBefore: string[] = [];
      if (dto.committeeId !== undefined) {
        const next = dto.committeeId ? this.compliance.assertId(dto.committeeId, 'committee') : null;
        const before = m.committeeId || null;
        if (next !== before) {
          move = await this.committeeMoveGate(c, actor, m, before, next, dto);
          if (move.published) entitledBefore = await this.entitledCustomers(c, id);
        }
        await this.assertCommitteeFits(c, m.category, next);
        put('committee_id', next);
      }
      if (dto.title !== undefined) put('title', String(dto.title).trim());
      if (dto.location !== undefined) put('location', dto.location || null);
      if (dto.startTime !== undefined) put('start_time', dto.startTime);
      if (dto.recordingUrl !== undefined) put('recording_url', dto.recordingUrl || null);
      if (dto.chairCouncillorId !== undefined) put('chair_councillor_id', dto.chairCouncillorId ? this.compliance.assertId(dto.chairCouncillorId, 'councillor') : null);
      if (dto.quorumRequired !== undefined) put('quorum_required', dto.quorumRequired == null ? null : Number(dto.quorumRequired));
      if (dto.status !== undefined) put('status', String(dto.status));
      if (dto.meetingDate !== undefined && dto.meetingDate !== m.meetingDate) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dto.meetingDate))) throw new BadRequestException('The date has to be YYYY-MM-DD.');
        const rs = await this.compliance.ruleset(council, c);
        const settings = await this.compliance.settings(council, c);
        const d = await this.compliance.deadlinesFor(c, String(dto.meetingDate), m.noticeRule, rs, settings?.cutoffTime || '17:00');
        put('meeting_date', dto.meetingDate);
        put('notice_due_by', d.noticeDueBy);
        put('business_paper_cutoff_at', d.cutoffAt);
        put('agenda_due_by', d.agendaDueBy);
        put('minutes_due_by', d.minutesDueBy);
      }
      if (!sets.length) return { ok: true };
      await c.query(`UPDATE property.gov_meeting SET ${sets.join(', ')} WHERE id=$1`, vals);
      /* The record of WHY, where the governance team can read it. audit.audit_log
         already answers who and when; this answers the question an audit trail
         cannot, and it goes in the same place a re-issued running order goes. */
      if (move?.published) {
        await c.query(
          `INSERT INTO property.gov_publication
             (meeting_id, artefact, visibility, published_by, published_by_employee_id, is_amendment, note)
           VALUES ($1,'agenda','public',$2,$3,true,$4)`,
          [id, actor.userId, actor.employeeId,
           `Committee changed after publication, from ${move.fromName || 'the whole council'} to `
           + `${move.toName || 'the whole council (no committee)'}: ${move.reason}. The closed session papers left `
           + `${move.losing} councillor${move.losing === 1 ? '' : 's'} and reached ${move.gaining}.`]);
      }
      /* The other half of the diff, asked of the same function AFTER the write and
         inside the same transaction, so it answers about the committee the meeting
         now belongs to. Not turned into notifications here: notifyCustomer opens
         its own connection through TenantService.withUser, and nesting one withUser
         inside another is the one thing this codebase never does. The sets travel
         out of the transaction and the fan-out happens after it has committed,
         which is also the honest order — a councillor must not be told the papers
         have moved by a transaction that then rolls back. */
      const entitledAfter = move?.published ? await this.entitledCustomers(c, id) : [];
      return move
        ? {
          ok: true,
          committeeMoved: { from: move.fromName, to: move.toName, lostAccess: move.losing, gainedAccess: move.gaining, recorded: move.published },
          /* Carried out of the transaction for the caller below, and deleted from
             the response there: the officer is told how many people were told, not
             which customer records they are. */
          _tell: move.published
            ? {
              title: m.title, meetingDate: m.meetingDate, toName: move.toName,
              lost: entitledBefore.filter((x) => !entitledAfter.includes(x)),
              gained: entitledAfter.filter((x) => !entitledBefore.includes(x)),
            }
            : null,
        }
        : { ok: true };
    });
    /* THE FAN-OUT, AFTER THE COMMIT. PublishingService.notifyCommitteeMove decides
       what each direction may truthfully say and sends it through notifyCustomer,
       the one consent-checked path; the long note on that method records why a
       councillor losing access is NOT on the ALWAYS_DELIVERED list. The counts go
       back on `committeeMoved` beside lostAccess and gainedAccess, so the officer
       who has just been made to write a reason can see how many of the people that
       reason is about were actually reached — and ring the rest. */
    const tell = (result as any)._tell;
    delete (result as any)._tell;
    if ((result as any).committeeMoved) {
      /* The three counts are ALWAYS on the response when a committee moved, even
         when nothing was sent, so a screen reads numbers rather than branching on
         whether the fields are there. Nought with `recorded: false` beside it is
         the meeting whose agenda is not published yet, which is the honest answer:
         nobody had its papers, so nobody had anything to be told. */
      Object.assign((result as any).committeeMoved, { gainedNotified: 0, lostNotified: 0, unreachable: 0 });
      if (tell && (tell.lost.length || tell.gained.length)) {
        Object.assign((result as any).committeeMoved, await this.publishing.notifyCommitteeMove(council, id, tell));
      }
    }
    return result;
  }

  /**
   * The customers who may read this meeting's confidential pack, right now.
   *
   * ONE FUNCTION DECIDES IT, and this asks that function rather than re-deriving
   * anything: property.gov_may_read_pack, per active councillor with a customer
   * record, which is the same shape PublishingService.notifyCouncillors uses when
   * an agenda is published. Asked twice around a committee change, the difference
   * between the two answers IS who gained and who lost — including the Mayor
   * arriving or leaving ex officio, which a count over property.committee_member
   * cannot see and which is exactly what ruling 1 of migration 0269 is about.
   *
   * A councillor with no customer_id is left out because they are not reachable by
   * any notification at all; the counts committeeMoveGate produces for the
   * officer's refusal message still include them, which is the honest asymmetry —
   * one number is who is affected, the other is who could be told.
   */
  private async entitledCustomers(c: PoolClient, meetingId: string): Promise<string[]> {
    const rows = (await c.query(
      `SELECT cr.customer_id::text AS id
         FROM property.councillor cr
        WHERE cr.is_active AND cr.customer_id IS NOT NULL
          AND property.gov_may_read_pack($1, cr.customer_id)`, [meetingId])).rows;
    return rows.map((r: any) => r.id as string);
  }

  /**
   * A meeting, with everything the governance screen and the compliance panel
   * need — including whether notice was actually given in time, computed in
   * BUSINESS days against the council's own holiday register.
   */
  async get(council: string, actor: Actor, id: string) {
    this.compliance.assertId(id, 'meeting');
    const perms = actor.permissions || [];
    const mayReadConfidential = perms.includes('*') || hasPermission(perms, 'governance.confidential');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const m = (await c.query(
        `SELECT m.id::text, m.reference, m.title, m.meeting_date AS "meetingDate",
                to_char(m.start_time,'HH24:MI') AS "startTime", m.location, m.status,
                m.meeting_type_id::text AS "meetingTypeId", mt.name AS "meetingTypeName",
                mt.category, mt.notice_rule AS "noticeRule",
                m.committee_id::text AS "committeeId",
                (SELECT k.name FROM property.committee k WHERE k.id = m.committee_id) AS "committeeName",
                (SELECT k.mayor_ex_officio FROM property.committee k WHERE k.id = m.committee_id) AS "committeeMayorExOfficio",
                m.notice_due_by AS "noticeDueBy", m.notice_given_at AS "noticeGivenAt",
                m.business_paper_cutoff_at AS "businessPaperCutoffAt",
                m.agenda_due_by AS "agendaDueBy", m.minutes_due_by AS "minutesDueBy",
                m.agenda_published_at AS "agendaPublishedAt", m.minutes_published_at AS "minutesPublishedAt",
                m.minutes_confirmed_at AS "minutesConfirmedAt",
                m.opened_at AS "openedAt", m.closed_at AS "closedAt",
                m.quorum_required AS "quorumRequired", m.recording_url AS "recordingUrl",
                m.chair_councillor_id::text AS "chairCouncillorId", ch.full_name AS "chairName"
           FROM property.gov_meeting m
           JOIN property.meeting_type mt ON mt.id = m.meeting_type_id
           LEFT JOIN property.councillor ch ON ch.id = m.chair_councillor_id
          WHERE m.id=$1`, [id])).rows[0];
      if (!m) throw new NotFoundException('That meeting could not be found.');

      const rs = await this.compliance.ruleset(council, c);
      const noticeDays = m.noticeRule === 'extraordinary' ? rs.noticeDaysExtraordinary : rs.noticeDaysOrdinary;
      const noticeGivenDate = m.noticeGivenAt ? new Date(m.noticeGivenAt).toISOString().slice(0, 10) : null;
      const businessDaysNotice = noticeGivenDate
        ? await this.compliance.businessDaysBetween(council, noticeGivenDate, m.meetingDate, c) : null;
      m.compliance = {
        jurisdiction: rs.jurisdiction,
        legislation: rs.legislation,
        noticeDaysRequired: noticeDays,
        noticeBasis: rs.noticeBasis,
        noticeDueBy: m.noticeDueBy,
        noticeGivenAt: m.noticeGivenAt,
        businessDaysNoticeGiven: businessDaysNotice,
        noticeSatisfied: businessDaysNotice == null ? null : businessDaysNotice >= noticeDays,
        businessPaperCutoffAt: m.businessPaperCutoffAt,
        cutoffPassed: m.businessPaperCutoffAt ? Date.now() > new Date(m.businessPaperCutoffAt).getTime() : false,
        quorumRequired: m.quorumRequired,
        quorumBasis: rs.quorumBasis,
        agendaDueBy: m.agendaDueBy,
        minutesDueBy: m.minutesDueBy,
      };
      m.items = await this.itemsFor(c, id, mayReadConfidential);
      m.attendance = (await c.query(
        `SELECT a.id::text, a.councillor_id::text AS "councillorId", cr.full_name AS "name", cr.ward,
                a.status, a.arrived_at AS "arrivedAt", a.left_at AS "leftAt", a.note
           FROM property.gov_meeting_attendance a
           JOIN property.councillor cr ON cr.id = a.councillor_id
          WHERE a.meeting_id=$1 ORDER BY cr.sort_order, cr.full_name`, [id])).rows;
      m.readyReports = (await c.query(
        `SELECT r.id::text, r.reference, r.title, r.status, r.is_confidential AS "isConfidential",
                ou.name AS "directorate", ou.sort_order AS "directorateOrder"
           FROM property.gov_report r LEFT JOIN property.org_unit ou ON ou.id = r.directorate_org_unit_id
          WHERE r.meeting_id=$1 AND r.status IN ('authorised','ready_for_agenda','on_agenda')
          ORDER BY coalesce(ou.sort_order, 999), r.reference`, [id])).rows;
      return m;
    });
  }

  /** The agenda's items. A caller without the confidential grant gets the
   *  confidential ones as titles only — they need to know the meeting will go
   *  into closed session, and nothing more. */
  private async itemsFor(c: PoolClient, meetingId: string, mayReadConfidential: boolean) {
    const rows = (await c.query(
      `SELECT ai.id::text, ai.section_code AS "sectionCode", ai.item_no AS "itemNo", ai.sort_order AS "sortOrder",
              ai.title, ai.summary, ai.report_id::text AS "reportId", r.reference AS "reportReference",
              ai.is_confidential AS "isConfidential", ai.closure_ground_id::text AS "closureGroundId",
              g.code AS "closureGroundCode", g.short_name AS "closureGroundName",
              ai.confidential_reason AS "confidentialReason",
              ai.status, ai.reached_at AS "reachedAt", ai.finished_at AS "finishedAt",
              ai.quorum_present AS "quorumPresent", ai.quorum_met AS "quorumMet",
              ai.recording_offset_seconds AS "recordingOffsetSeconds",
              ai.is_late_item AS "isLateItem", ai.late_exception_id::text AS "lateExceptionId",
              ai.added_at AS "addedAt", ou.name AS "department",
              trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "addedByName",
              ep.title AS "addedByPosition",
              -- Who last moved this item in the running order, and when (§7).
              ai.manual_order AS "manualOrder", ai.order_changed_at AS "orderChangedAt",
              ai.order_change_reason AS "orderChangeReason",
              trim(coalesce(oe.preferred_name, oe.first_name) || ' ' || oe.last_name) AS "orderChangedByName",
              op.title AS "orderChangedByPosition",
              mv.full_name AS "movedByName",
              (SELECT count(*)::int FROM property.gov_resolution rr WHERE rr.agenda_item_id = ai.id) AS "resolutionCount"
         FROM property.agenda_item ai
         LEFT JOIN property.gov_report r ON r.id = ai.report_id
         LEFT JOIN property.governance_closure_ground g ON g.id = ai.closure_ground_id
         LEFT JOIN property.org_unit ou ON ou.id = ai.department_org_unit_id
         LEFT JOIN property.employee e ON e.id = ai.added_by_employee_id
         LEFT JOIN property.position ep ON ep.id = e.position_id
         LEFT JOIN property.employee oe ON oe.id = ai.order_changed_by_employee_id
         LEFT JOIN property.position op ON op.id = oe.position_id
         LEFT JOIN property.councillor mv ON mv.id = ai.moved_by_councillor_id
        WHERE ai.meeting_id = $1 ORDER BY ai.sort_order, ai.item_no`, [meetingId])).rows;
    if (mayReadConfidential) return rows;
    return rows.map((r: any) => r.isConfidential
      ? { ...r, title: r.title, summary: null, restricted: 'Confidential — closed session. Reading this item needs the governance.confidential permission.' }
      : r);
  }

  // =========================================================================
  //  Compilation (§7)
  // =========================================================================
  /**
   * Pull every report that is ready for this meeting onto the agenda, apply the
   * configured running order, and number the result.
   *
   * Numbering is `section.position` (e.g. 8.3 for the third report), where the
   * section's number is its place in the running order. That is what a council's
   * business paper looks like, and it means the number of an item does not move
   * when a mayoral minute is added above it — only its position within its own
   * section does.
   */
  async compile(council: string, actor: Actor, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    const employeeId = this.authority.requireEmployee(actor);
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const m = (await c.query(
        `SELECT id::text, meeting_type_id::text AS "meetingTypeId", status, agenda_published_at AS "agendaPublishedAt"
           FROM property.gov_meeting WHERE id=$1 FOR UPDATE`, [meetingId])).rows[0];
      if (!m) throw new NotFoundException('That meeting could not be found.');

      // Every report tagged for this meeting that has cleared the cut-off gate.
      const reports = (await c.query(
        `SELECT r.id::text, r.title, r.is_confidential AS "isConfidential", r.closure_ground_id::text AS "groundId",
                r.confidential_reason AS "reason", r.directorate_org_unit_id::text AS "orgUnitId",
                coalesce(ou.sort_order, 999) AS "deptOrder", r.reference,
                r.late_exception_id::text AS "lateExceptionId"
           FROM property.gov_report r
           LEFT JOIN property.org_unit ou ON ou.id = r.directorate_org_unit_id
          WHERE r.meeting_id = $1 AND r.status IN ('ready_for_agenda','on_agenda')
          ORDER BY coalesce(ou.sort_order, 999), r.reference`, [meetingId])).rows;

      for (const r of reports) {
        await c.query(
          `INSERT INTO property.agenda_item
             (meeting_id, section_code, title, report_id, department_org_unit_id, is_confidential,
              closure_ground_id, confidential_reason, is_late_item, late_exception_id, added_by_employee_id, added_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           -- The unique index is PARTIAL (report_id IS NOT NULL), because an
           -- agenda carries many items with no report behind them. PostgreSQL
           -- infers a partial index only when the predicate is repeated here, so
           -- without this WHERE the upsert cannot find its own index and every
           -- re-compile fails.
           ON CONFLICT (meeting_id, report_id) WHERE report_id IS NOT NULL DO UPDATE SET
             title = EXCLUDED.title,
             department_org_unit_id = EXCLUDED.department_org_unit_id,
             is_confidential = EXCLUDED.is_confidential,
             closure_ground_id = EXCLUDED.closure_ground_id,
             confidential_reason = EXCLUDED.confidential_reason,
             is_late_item = EXCLUDED.is_late_item,
             late_exception_id = EXCLUDED.late_exception_id,
             updated_at = now()`,
          [meetingId, r.isConfidential ? 'confidential' : 'report', r.title, r.id, r.orgUnitId,
           r.isConfidential, r.groundId, r.reason, !!r.lateExceptionId, r.lateExceptionId, employeeId, actor.userId]);
        await c.query(`UPDATE property.gov_report SET status='on_agenda' WHERE id=$1 AND status='ready_for_agenda'`, [r.id]);
      }

      const numbered = await this.renumber(c, meetingId, m.meetingTypeId);
      if (m.status === 'planned') await c.query(`UPDATE property.gov_meeting SET status='agenda_draft' WHERE id=$1`, [meetingId]);
      return { ok: true, items: numbered, reportsPulled: reports.length };
    });
  }

  /**
   * Apply the running order and renumber. Safe to run at any time, and the ONLY
   * place in the module that writes agenda_item.item_no.
   *
   * Two rules were added here in migration 0206, and both come out of what an
   * item number means to the people holding the paper:
   *
   *  1. A HAND-ARRANGED SECTION STAYS ARRANGED. `manual_order` is set by
   *     reorderItems(). Where any item in a section carries one, that section is
   *     ordered by it and the configured `orders_by` rule steps aside — because
   *     an officer who has just dragged a mayoral minute above a notice of
   *     motion has said something more specific than the default ever could.
   *     Without this, §7's "configurable running order" was configurable only in
   *     the seed data: every re-compile threw the arrangement away.
   *
   *  2. ONCE THE AGENDA IS PUBLISHED, NUMBERS ARE FIXED AND ONLY THE ORDER
   *     MOVES. Councillors and the public are holding a business paper that says
   *     "Item 8.3". If the chair takes 8.3 before 8.1 — which is an ordinary
   *     thing to do — it is still item 8.3, taken out of order, and the minutes
   *     have to say so. Renumbering it to 8.1 mid-meeting would make the minutes
   *     disagree with the document the council gave notice of. So after
   *     publication this rewrites sort_order (which is what the running sheet,
   *     the minutes and the printed order follow) and leaves item_no alone,
   *     assigning a number only to an item that has never had one — a late item
   *     added after publication, which gets the next free number in its section
   *     rather than displacing anybody.
   */
  private async renumber(c: PoolClient, meetingId: string, meetingTypeId: string | null): Promise<number> {
    const published = !!(await c.query(
      `SELECT agenda_published_at FROM property.gov_meeting WHERE id=$1`, [meetingId])).rows[0]?.agenda_published_at;
    const order = await this.runningOrder('', meetingTypeId, c);
    const index = new Map(order.map((s: any, i: number) => [s.code, { pos: i + 1, ordersBy: s.ordersBy }]));
    const items = (await c.query(
      `SELECT ai.id::text, ai.section_code AS "sectionCode", ai.sort_order AS "sortOrder", ai.added_at AS "addedAt",
              ai.item_no AS "itemNo", ai.manual_order AS "manualOrder",
              ai.report_id::text AS "reportId", coalesce(ou.sort_order, 999) AS "deptOrder", r.reference
         FROM property.agenda_item ai
         LEFT JOIN property.org_unit ou ON ou.id = ai.department_org_unit_id
         LEFT JOIN property.gov_report r ON r.id = ai.report_id
        WHERE ai.meeting_id=$1 AND ai.status <> 'withdrawn'`, [meetingId])).rows;

    const bySection = new Map<string, any[]>();
    for (const it of items) {
      const arr = bySection.get(it.sectionCode) || [];
      arr.push(it); bySection.set(it.sectionCode, arr);
    }
    let n = 0;
    for (const [code, arr] of bySection) {
      const meta = index.get(code) || { pos: 900, ordersBy: 'manual' };
      const hand = arr.some((i) => i.manualOrder != null);
      arr.sort((a, b) => {
        if (hand) {
          const am = a.manualOrder == null ? Number.MAX_SAFE_INTEGER : a.manualOrder;
          const bm = b.manualOrder == null ? Number.MAX_SAFE_INTEGER : b.manualOrder;
          if (am !== bm) return am - bm;
        } else {
          if (meta.ordersBy === 'department' && a.deptOrder !== b.deptOrder) return a.deptOrder - b.deptOrder;
          if (meta.ordersBy === 'report_number') return String(a.reference || '').localeCompare(String(b.reference || ''));
        }
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return new Date(a.addedAt).getTime() - new Date(b.addedAt).getTime();
      });
      // The next free number in this section, for anything that has never had one.
      let nextFree = arr.reduce((max, it) => {
        const m = /^\d+\.(\d+)$/.exec(String(it.itemNo || ''));
        return m ? Math.max(max, Number(m[1])) : max;
      }, 0);
      for (let i = 0; i < arr.length; i++) {
        const keep = published && arr[i].itemNo;
        const itemNo = keep ? arr[i].itemNo : (published ? `${meta.pos}.${++nextFree}` : `${meta.pos}.${i + 1}`);
        await c.query(`UPDATE property.agenda_item SET item_no=$2, sort_order=$3 WHERE id=$1`,
          [arr[i].id, itemNo, meta.pos * 1000 + (i + 1)]);
        n++;
      }
    }
    return n;
  }

  /**
   * Arrange the running order (§7), and take an item out of order (§8).
   *
   * The caller sends the items it is arranging, top to bottom; an item may also
   * name a `sectionCode` to move it between sections (a notice of motion the
   * chair rules should be dealt with as a mayoral minute, say). Anything in an
   * affected section that the caller did NOT name keeps its relative place after
   * the named items, so a partial list is safe and never silently shuffles work
   * somebody else is looking at.
   *
   * ---- WHAT IT MEANS TO REORDER A PUBLISHED AGENDA --------------------------
   * Arranging a draft agenda is housekeeping. Changing a PUBLISHED one is not:
   * the council has given public notice of a document, and §7 requires late
   * additions to that document to be logged with who and when. Moving an item is
   * the same class of act as adding one, so it is treated the same way and, like
   * a minute amendment, it is never silent:
   *
   *   · it needs a stated reason, on every item it moves;
   *   · the officer and the time are written onto each item that moved;
   *   · a gov_publication row is written marking the agenda re-issued, so the
   *     publication history says the running order changed and why;
   *   · item NUMBERS do not move (see renumber() above).
   *
   * It is deliberately NOT refused outright. A chair taking an item out of order
   * on the night is ordinary practice, the governance officer at the desk has to
   * be able to record it as it happens, and a system that refuses produces the
   * failure it was trying to prevent: the order in the minutes stops matching
   * the order of the meeting. Because prepopulate() writes the minutes in
   * sort_order, an item moved during the meeting lands in the minutes where it
   * was actually taken.
   */
  async reorderItems(council: string, actor: Actor, meetingId: string, dto: any) {
    this.compliance.assertId(meetingId, 'meeting');
    const employeeId = this.authority.requireEmployee(actor);
    const entries: any[] = Array.isArray(dto?.order) ? dto.order : [];
    if (!entries.length) throw new BadRequestException('Send the running order as a list of agenda items, in the order they are to be taken.');
    if (entries.length > 500) throw new BadRequestException('That is more agenda items than any meeting has.');

    return this.tenant.withUser(council, actor.userId, async (c) => {
      const m = (await c.query(
        `SELECT id::text, title, meeting_type_id::text AS "meetingTypeId", status,
                agenda_published_at AS "agendaPublishedAt"
           FROM property.gov_meeting WHERE id=$1 FOR UPDATE`, [meetingId])).rows[0];
      if (!m) throw new NotFoundException('That meeting could not be found.');
      if (['closed', 'minutes_published', 'confirmed'].includes(String(m.status))) {
        throw new ConflictException('That meeting is over. The order of business it was actually taken in is part of its minutes now, and re-ordering the agenda afterwards would put the two out of step.');
      }
      const published = !!m.agendaPublishedAt;
      const live = m.status === 'in_progress';
      const reason = String(dto?.reason || '').trim();
      if (published && reason.length < 10) {
        throw new ConflictException({
          code: 'REORDER_REASON_REQUIRED',
          message: `The agenda for ${m.title} has been published, so the order of business is a document the council has already given notice of. Changing it needs a reason on the record — ${live ? 'the chair’s ruling to take an item out of order, for instance' : 'why the running order is being re-issued'} — and it is logged against every item that moves.`,
          meetingId,
        });
      }

      const rows = (await c.query(
        `SELECT id::text, section_code AS "sectionCode", sort_order AS "sortOrder"
           FROM property.agenda_item WHERE meeting_id=$1 AND status <> 'withdrawn'`, [meetingId])).rows;
      const known = new Map(rows.map((r: any) => [r.id, r]));
      const sections = new Set((await this.runningOrder('', m.meetingTypeId, c)).map((s: any) => s.code));

      const seen = new Set<string>();
      const affected = new Set<string>();
      const named: Array<{ id: string; section: string }> = [];
      for (const e of entries) {
        const id = this.compliance.assertId(typeof e === 'string' ? e : e?.itemId ?? e?.id, 'agenda item');
        const cur = known.get(id);
        if (!cur) throw new BadRequestException('One of those items is not on this agenda. Re-open the meeting and try again — somebody may have withdrawn it.');
        if (seen.has(id)) throw new BadRequestException('The same agenda item was listed twice in the running order.');
        seen.add(id);
        const section = e?.sectionCode ? String(e.sectionCode) : cur.sectionCode;
        if (!sections.has(section)) {
          throw new BadRequestException(`“${section}” is not one of this meeting type’s sections. The order of business is configured under the running order, not typed in here.`);
        }
        affected.add(section); affected.add(cur.sectionCode);
        named.push({ id, section });
      }

      let moved = 0;
      for (let i = 0; i < named.length; i++) {
        const r = await c.query(
          `UPDATE property.agenda_item
              SET section_code=$2, manual_order=$3,
                  order_changed_at = now(), order_changed_by_employee_id = $4,
                  order_change_reason = coalesce(nullif($5,''), order_change_reason)
            WHERE id=$1 AND (section_code IS DISTINCT FROM $2 OR manual_order IS DISTINCT FROM $3)
            RETURNING id`,
          [named[i].id, named[i].section, i + 1, employeeId, reason]);
        moved += r.rowCount || 0;
      }
      // Anything in a touched section the caller did not name follows the named
      // items, keeping the order it already had between themselves.
      for (const r of rows) {
        if (seen.has(r.id) || !affected.has(r.sectionCode)) continue;
        await c.query(`UPDATE property.agenda_item SET manual_order=$2 WHERE id=$1 AND manual_order IS DISTINCT FROM $2`,
          [r.id, 1000 + Number(r.sortOrder || 0)]);
      }

      const numbered = await this.renumber(c, meetingId, m.meetingTypeId);

      if (published) {
        const publicItems = Number((await c.query(
          `SELECT count(*)::int n FROM property.v_public_agenda_item WHERE meeting_id=$1`, [meetingId])).rows[0].n);
        await c.query(
          `INSERT INTO property.gov_publication
             (meeting_id, artefact, visibility, published_by, published_by_employee_id, item_count, is_amendment, note)
           VALUES ($1,'agenda','public',$2,$3,$4,true,$5)`,
          [meetingId, actor.userId, employeeId, publicItems,
           live
             ? `Order of business changed during the meeting: ${reason}. Item numbers are unchanged; the items were taken in the order recorded here and the minutes follow it.`
             : `Running order re-issued after publication: ${reason}. Item numbers are unchanged.`]);
      }

      return {
        ok: true, items: numbered, moved, republished: published, duringMeeting: live,
        order: (await c.query(
          `SELECT id::text, item_no AS "itemNo", section_code AS "sectionCode", title, sort_order AS "sortOrder"
             FROM property.agenda_item WHERE meeting_id=$1 AND status <> 'withdrawn' ORDER BY sort_order`,
          [meetingId])).rows,
      };
    });
  }

  /**
   * Add an item by hand: a mayoral minute, a notice of motion, a question with
   * notice, or a late item. Always logged with who and when (§7) — and after the
   * business-paper cut-off, refused without the same signed exception a late
   * report needs.
   */
  async addItem(council: string, actor: Actor, meetingId: string, dto: any) {
    this.compliance.assertId(meetingId, 'meeting');
    const employeeId = this.authority.requireEmployee(actor);
    const title = String(dto?.title || '').trim();
    if (!title) throw new BadRequestException('An agenda item needs a title.');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const m = (await c.query(
        `SELECT id::text, title, meeting_type_id::text AS "meetingTypeId", status,
                agenda_published_at AS "agendaPublishedAt", business_paper_cutoff_at AS "cutoffAt"
           FROM property.gov_meeting WHERE id=$1`, [meetingId])).rows[0];
      if (!m) throw new NotFoundException('That meeting could not be found.');
      if (m.status === 'closed' || m.status === 'confirmed') throw new ConflictException('That meeting is over; nothing more can be added to its agenda.');

      const section = String(dto.sectionCode || 'notice_of_motion');
      const exceptionId = dto.lateExceptionId ? this.compliance.assertId(dto.lateExceptionId, 'late-item exception') : null;
      const cutoff = m.cutoffAt ? new Date(m.cutoffAt) : null;
      const late = !!cutoff && Date.now() > cutoff.getTime();
      if (late && !exceptionId) {
        throw new ConflictException({
          code: 'LATE_ITEM_EXCEPTION_REQUIRED',
          message: `The business paper for ${m.title} closed at ${cutoff!.toLocaleString('en-AU')}. Adding an item now needs a late-item exception signed by the General Manager or their delegate — a notice of motion is not a way round the deadline.`,
          cutoffAt: m.cutoffAt,
          meetingId,
        });
      }
      if (exceptionId) {
        const belongs = (await c.query(`SELECT 1 FROM property.gov_late_exception WHERE id=$1 AND meeting_id=$2`, [exceptionId, meetingId])).rowCount;
        if (!belongs) throw new BadRequestException('That late-item exception was signed for a different meeting.');
      }
      const ground = dto.closureGroundId ? this.compliance.assertId(dto.closureGroundId, 'closure ground') : null;
      if (dto.isConfidential && !ground) throw new BadRequestException('A confidential item has to cite the ground the meeting would be closed under.');

      const r = await c.query(
        `INSERT INTO property.agenda_item
           (meeting_id, section_code, title, summary, is_confidential, closure_ground_id, confidential_reason,
            is_late_item, late_exception_id, moved_by_councillor_id, added_by_employee_id, added_by, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id::text`,
        [meetingId, section, title, dto.summary || null, !!dto.isConfidential, ground,
         dto.confidentialReason || null, late, exceptionId,
         dto.movedByCouncillorId ? this.compliance.assertId(dto.movedByCouncillorId, 'councillor') : null,
         employeeId, actor.userId,
         // An item added by hand goes to the END of its section unless the
         // caller says otherwise. Left at zero it sorted ahead of everything
         // renumber() had already placed, so adding a notice of motion silently
         // put it at the top of the notices — which is not what "added" means.
         dto.sortOrder != null ? Number(dto.sortOrder) : 999_000]);
      if (exceptionId) await c.query(`UPDATE property.gov_late_exception SET agenda_item_id=$2 WHERE id=$1`, [exceptionId, r.rows[0].id]);
      await this.renumber(c, meetingId, m.meetingTypeId);
      return { id: r.rows[0].id, late };
    });
  }

  /**
   * Withdraw an item from the agenda.
   *
   * THE REASON GOES IN ITS OWN COLUMN. It used to be written over the item's
   * `summary` — two different facts in one field, and the one that was lost was
   * the description printed on the business paper that had already gone out.
   * The published agenda's history then read "Withdrawn at the General
   * Manager's request" where it used to say what the item was about, which is
   * exactly what somebody asks about months later. See migration 0287.
   *
   * AND NOT AFTER THE MEETING HAS BEEN MINUTED. Once the minutes are published,
   * the agenda is part of a record the council has issued. Pulling an item out
   * of it afterwards is rewriting history rather than managing a meeting, and
   * the officer is told to go through the minutes instead.
   */
  async removeItem(council: string, actor: Actor, itemId: string, reason?: string) {
    this.compliance.assertId(itemId, 'agenda item');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const it = (await c.query(
        `SELECT ai.meeting_id::text AS "meetingId", ai.report_id::text AS "reportId", ai.status,
                m.minutes_published_at AS "minutesPublishedAt", m.reference AS "meetingReference"
           FROM property.agenda_item ai
           JOIN property.gov_meeting m ON m.id = ai.meeting_id
          WHERE ai.id=$1`, [itemId])).rows[0];
      if (!it) throw new NotFoundException('That agenda item could not be found.');
      if (it.status === 'withdrawn') throw new BadRequestException('That item has already been withdrawn.');
      if (it.minutesPublishedAt) {
        throw new BadRequestException(
          `The minutes of ${it.meetingReference} have been published, so this agenda is part of a record the council has issued `
          + 'and an item cannot be taken out of it. Correct the minutes instead, which leaves a trail of the correction.');
      }
      await c.query(
        `UPDATE property.agenda_item
            SET status='withdrawn', withdrawn_reason=$2, withdrawn_at=now()
          WHERE id=$1`, [itemId, reason || null]);
      if (it.reportId) await c.query(`UPDATE property.gov_report SET status='ready_for_agenda' WHERE id=$1 AND status='on_agenda'`, [it.reportId]);
      return { ok: true, withdrawnReason: reason || null };
    });
  }

  // =========================================================================
  //  The running sheet (§8)
  // =========================================================================
  async setItemStatus(council: string, actor: Actor, itemId: string, dto: any) {
    this.compliance.assertId(itemId, 'agenda item');
    const status = String(dto?.status || '');
    if (!['not_reached', 'current', 'resolved', 'noted', 'deferred', 'withdrawn'].includes(status)) {
      throw new BadRequestException('That is not a running-sheet status.');
    }
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const it = (await c.query(`SELECT meeting_id::text AS "meetingId" FROM property.agenda_item WHERE id=$1`, [itemId])).rows[0];
      if (!it) throw new NotFoundException('That agenda item could not be found.');
      // Only one item is "current" at a time — a running sheet with two current
      // items is a running sheet nobody in the chamber can follow.
      if (status === 'current') {
        await c.query(`UPDATE property.agenda_item SET status='not_reached' WHERE meeting_id=$1 AND status='current' AND id<>$2`, [it.meetingId, itemId]);
      }
      const rs = await this.compliance.ruleset(council, c);
      const quorum = dto.quorumPresent != null ? Number(dto.quorumPresent) : null;
      const required = await this.compliance.quorumFor(c, it.meetingId, rs);
      await c.query(
        `UPDATE property.agenda_item
            SET status=$2,
                reached_at  = CASE WHEN $2='current'  THEN coalesce(reached_at, now())  ELSE reached_at END,
                finished_at = CASE WHEN $2 IN ('resolved','noted','deferred','withdrawn') THEN now() ELSE finished_at END,
                quorum_present = coalesce($3, quorum_present),
                quorum_met = CASE WHEN $3 IS NULL THEN quorum_met ELSE ($3 >= $4) END,
                recording_offset_seconds = coalesce($5, recording_offset_seconds),
                recording_marked_at = CASE WHEN $5 IS NULL THEN recording_marked_at ELSE now() END
          WHERE id=$1`,
        [itemId, status, quorum, required, dto.recordingOffsetSeconds != null ? Number(dto.recordingOffsetSeconds) : null]);
      return { ok: true, quorumRequired: required };
    });
  }

  /** Livestream timestamping (§8). Storing the offset is the whole of what this
   *  install can do; the provider integration is the seam, not this. */
  async markRecording(council: string, actor: Actor, itemId: string, offsetSeconds: number) {
    this.compliance.assertId(itemId, 'agenda item');
    if (!Number.isFinite(offsetSeconds) || offsetSeconds < 0) throw new BadRequestException('The offset has to be a number of seconds from the start of the recording.');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const r = await c.query(
        `UPDATE property.agenda_item SET recording_offset_seconds=$2, recording_marked_at=now() WHERE id=$1 RETURNING id`,
        [itemId, Math.floor(offsetSeconds)]);
      if (!r.rowCount) throw new NotFoundException('That agenda item could not be found.');
      return { ok: true };
    });
  }

  // =========================================================================
  //  Attendance, notice, opening and closing
  // =========================================================================
  /**
   * Mark attendance — one councillor, or the whole chamber in one call.
   *
   * The bulk form is not a convenience for the API's sake: this is the screen a
   * governance officer is on at 6:29pm with nine councillors walking in, and
   * nine round trips is nine chances for one of them to be missed. Send either
   * `{ councillorId, status }` or `{ status, councillorIds: [...] }` or
   * `{ attendance: [{ councillorId, status, note }, …] }`; the per-councillor
   * status in the list wins over the shared one.
   */
  async setAttendance(council: string, actor: Actor, meetingId: string, dto: any) {
    this.compliance.assertId(meetingId, 'meeting');
    const allowed = ['present', 'apology', 'absent', 'leave_of_absence'];
    const clean = (s: any, fallback = 'present') => (allowed.includes(String(s)) ? String(s) : fallback);
    const shared = clean(dto?.status);

    const list: any[] = Array.isArray(dto?.attendance) ? dto.attendance
      : Array.isArray(dto?.councillorIds) ? dto.councillorIds.map((id: any) => ({ councillorId: id }))
      : [dto];
    if (!list.length) throw new BadRequestException('Name at least one councillor to mark.');
    if (list.length > 200) throw new BadRequestException('That is more councillors than any chamber has.');

    const rows = list.map((e: any) => ({
      councillorId: this.compliance.assertId(e?.councillorId ?? e, 'councillor'),
      status: clean(e?.status, shared),
      arrivedAt: e?.arrivedAt ?? dto?.arrivedAt ?? null,
      leftAt: e?.leftAt ?? dto?.leftAt ?? null,
      note: e?.note ?? dto?.note ?? null,
    }));

    return this.tenant.withUser(council, actor.userId, async (c) => {
      for (const r of rows) {
        await c.query(
          `INSERT INTO property.gov_meeting_attendance (meeting_id, councillor_id, status, arrived_at, left_at, note, recorded_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (meeting_id, councillor_id) DO UPDATE SET
             status=EXCLUDED.status, arrived_at=EXCLUDED.arrived_at, left_at=EXCLUDED.left_at,
             note=EXCLUDED.note, recorded_by=EXCLUDED.recorded_by, updated_at=now()`,
          [meetingId, r.councillorId, r.status, r.arrivedAt, r.leftAt, r.note, actor.userId]);
      }
      const present = Number((await c.query(
        `SELECT count(*)::int n FROM property.gov_meeting_attendance WHERE meeting_id=$1 AND status='present'`, [meetingId])).rows[0].n);
      return { ok: true, recorded: rows.length, present };
    });
  }

  /** Record that notice of the meeting went out. The compliance panel then says
   *  whether it went out in time, in business days. */
  async giveNotice(council: string, actor: Actor, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const m = (await c.query(
        `UPDATE property.gov_meeting SET notice_given_at = coalesce(notice_given_at, now())
          WHERE id=$1 RETURNING meeting_date AS "meetingDate", notice_given_at AS "noticeGivenAt", notice_due_by AS "noticeDueBy"`,
        [meetingId])).rows[0];
      if (!m) throw new NotFoundException('That meeting could not be found.');
      const rs = await this.compliance.ruleset(council, c);
      const given = new Date(m.noticeGivenAt).toISOString().slice(0, 10);
      const days = await this.compliance.businessDaysBetween(council, given, m.meetingDate, c);
      return { ok: true, noticeGivenAt: m.noticeGivenAt, businessDaysNotice: days,
               required: rs.noticeDaysOrdinary, inTime: days >= rs.noticeDaysOrdinary, noticeDueBy: m.noticeDueBy };
    });
  }

  async open(council: string, actor: Actor, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const rs = await this.compliance.ruleset(council, c);
      const required = await this.compliance.quorumFor(c, meetingId, rs);
      const present = Number((await c.query(
        `SELECT count(*)::int n FROM property.gov_meeting_attendance WHERE meeting_id=$1 AND status='present'`, [meetingId])).rows[0].n);
      await c.query(
        `UPDATE property.gov_meeting SET status='in_progress', opened_at=coalesce(opened_at, now()), quorum_required=coalesce(quorum_required,$2) WHERE id=$1`,
        [meetingId, required]);
      return { ok: true, quorumRequired: required, present, quorumMet: present >= required };
    });
  }

  /* CLOSING A MEETING CHECKS THERE IS A MEETING, AND THAT IT SAT.
   *
   * This ran two UPDATEs and returned { ok: true } with no existence check, no
   * rowCount and no state guard, unlike `openMeeting` immediately above, which
   * reads the quorum first. Two consequences. A stale or wrong id answered
   * "closed" and nothing happened. And a meeting still at `scheduled` - never
   * opened, no attendance taken, no quorum recorded - could be closed, which
   * swept its agenda items' reports to `resolved` and produced a register entry
   * saying business was resolved at a meeting that never sat. The minutes are
   * the statutory record of what a council decided; it must not be possible to
   * write one by accident. */
  async close(council: string, actor: Actor, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const cur = (await c.query(`SELECT status FROM property.gov_meeting WHERE id=$1 FOR UPDATE`, [meetingId])).rows[0];
      if (!cur) throw new NotFoundException('Meeting not found');
      if (cur.status === 'closed') throw new BadRequestException('This meeting has already been closed.');
      if (cur.status !== 'in_progress') {
        throw new BadRequestException('A meeting can only be closed once it has been opened. Open it and record attendance first.');
      }
      await c.query(`UPDATE property.gov_meeting SET status='closed', closed_at=now() WHERE id=$1`, [meetingId]);
      await c.query(`UPDATE property.gov_report r SET status='resolved'
                      FROM property.agenda_item ai
                     WHERE ai.report_id = r.id AND ai.meeting_id=$1 AND ai.status IN ('resolved','noted')`, [meetingId]);
      return { ok: true };
    });
  }

  // =========================================================================
  //  Councillors
  // =========================================================================
  /**
   * The elected members register.
   *
   * CARRIES WHETHER EACH SEAT CAN ACTUALLY REACH ITS OWN PAPERS, which it could
   * not before migration 0288 and which is the only question an officer has
   * after adding a councillor. Four conditions decide it, and a seat that fails
   * any of them is INERT in the resident app while looking perfectly normal
   * here — the commonest being a seat saved without a customer link, since
   * linking is one field at the bottom of the drawer and the warning about it
   * was a flash message that is gone a moment later.
   *
   * It cannot be left to the resident app to reveal, because the resident app is
   * deliberately silent: an account not flagged as a councillor is never told
   * the governance section exists. So the officer's own screen is the only place
   * this can be said, and `portalState` is read per row from the one function
   * that defines it rather than re-derived from the columns beside it.
   */
  async councillors(council: string, includeFormer = false) {
    const rows = await this.tenant.query<any>(council,
      `SELECT cr.id::text, cr.full_name AS "fullName", cr.ward, cr.party, cr.is_mayor AS "isMayor",
              cr.is_deputy_mayor AS "isDeputyMayor", cr.email, cr.phone, cr.is_active AS "isActive",
              cr.term_start AS "termStart", cr.term_end AS "termEnd",
              cr.customer_id::text AS "customerId", cr.sort_order AS "sortOrder",
              property.gov_seat_portal_state(cr.id) AS "portalState"
         FROM property.councillor cr
        ${includeFormer ? '' : 'WHERE cr.is_active'}
        ORDER BY cr.is_mayor DESC, cr.sort_order, cr.full_name`);
    for (const r of rows) r.portalNote = seatPortalSentence(r.portalState);
    return rows;
  }

  /**
   * Create or amend an elected member's register row.
   *
   * ---- is_mayor IS AN ENTITLEMENT TOO, AND IT IS THE WIDEST ONE -------------
   * Migration 0269's ruling 1 makes the Mayor an ex officio member of every
   * committee whose mayor_ex_officio is set, and that flag DEFAULTS ON. So
   * `is_mayor` on one register row grants the confidential pack of every
   * committee in the council at once, without naming that councillor in a single
   * membership record — which is exactly why CommitteeService refuses to set
   * mayor_ex_officio without governance.confidential. Setting the other end of
   * the same rule was reachable with governance.edit alone, from an ordinary
   * PATCH of the councillor register.
   *
   * So a CHANGE to is_mayor needs governance.confidential, on the same reasoning
   * and with the same shape as the committee gate above: the check is in the
   * service because @RequirePermission would replace the derived governance.edit
   * rather than add to it, and a PATCH that re-sends the flag unchanged is not a
   * change and is not gated, so a governance officer can still maintain wards,
   * contact details and terms on the Mayor's own row.
   *
   * ======= THE SEAT ITSELF IS AN ENTITLEMENT, AND IT IS NOW GATED TOO =======
   *
   * is_active, term_start, term_end and the customer LINK are the four conditions
   * in property.gov_serving_councillor_id. Between them they decide whether
   * somebody is a serving councillor at all, which is a wider grant than any
   * committee membership: a serving councillor reads every published
   * WHOLE-COUNCIL meeting's confidential pack, and, if they are the Mayor, every
   * committee's as well. Only is_mayor was gated, and the argument written here
   * for leaving the other four was that loading the elected members register
   * after an election is exactly that sequence of writes, done by a governance
   * officer in the ordinary course, so gating it would make the register
   * unmaintainable by the team that maintains it.
   *
   * THAT ARGUMENT WAS CHECKED AGAINST THE SHIPPED ROLES AND IT IS NOT TRUE.
   * These routes derive governance.edit (@PermModule('governance')), and of the
   * four seeded roles that hold governance.edit — administrator,
   * governance_officer, records_officer and report_author (db/seed/0091 and
   * migration 0127) — the two that maintain this register, administrator and
   * governance_officer, ALSO hold governance.confidential. So the governance team
   * can still load a chamber, and the mayoral-election asymmetry buys nothing.
   * What the gate actually removes is the ability of records_officer and
   * report_author to put somebody in a serving seat, and report_author's own
   * seeded description is "can author, contribute and submit — and nothing else".
   * A report author who can activate a register row linked to their own customer
   * record can read every closed session in the council, which is the escalation
   * and not a workflow. (general_manager and report_authoriser hold
   * governance.confidential WITHOUT governance.edit, so they cannot write this
   * register today and the gate changes nothing for them either way.)
   *
   * ---- REVOCATION IS NEVER HARDER THAN GRANTING ----------------------------
   *
   * This is the part that is easy to get wrong, and getting it wrong would make
   * the product worse rather than safer. A gate that applied to the field would
   * mean that ENDING a term, or deactivating a seat, needed the rarer permission
   * too — so the officer who notices at 4pm that somebody who resigned last month
   * is still reading the packs could not act at 4pm. Migration 0271 settled the
   * principle in so many words for property.customer.is_councillor ("a product in
   * which revocation needs a rarer permission than granting is worse than one
   * that gates neither") and this is the same principle on the register's own
   * columns.
   *
   * So the gate is on the DIRECTION of the change, not on the field, and the
   * direction is judged against what is in the row now:
   *
   *   is_active     false → true is a grant. true → false is a revocation.
   *   term_start    NULL means "began before any date", which is the WIDEST value.
   *                 Clearing a date, or moving it earlier, widens the window and
   *                 is a grant; setting one where there was none, or moving it
   *                 later, narrows it and is not.
   *   term_end      NULL means "no end", again the widest. Clearing a date or
   *                 moving it later is a grant; setting or shortening is not.
   *   customer_id   Linking the row to a customer is a grant — it is the join
   *                 gov_serving_councillor_id runs through, and this path also
   *                 sets property.customer.is_councillor, which migration 0271
   *                 put behind governance.confidential when the CUSTOMERS module
   *                 writes it. Leaving it open here would have made that gate
   *                 reachable around. The link and the flag are gated as ONE act,
   *                 because re-sending a link that is already there is what sets
   *                 the flag, so "the link did not change" is not the same
   *                 question as "nothing was granted". Unlinking is a revocation
   *                 and is not gated.
   *
   * Setting a field to the value it already holds is not a change and is not
   * gated, the same rule is_mayor has always used, so a PATCH that re-sends the
   * whole row while editing a ward or a phone number still works for an officer
   * holding only governance.edit.
   *
   * What 0271 fixed is NOT re-broken by this. That migration's concern was which
   * MODULE the repair lives in: a customers officer must not hand out a pack, so
   * the flag is set from the governance register instead, and the repair had to be
   * available without customers.edit. It still is — governance.edit plus
   * governance.confidential, which governance_officer holds.
   */
  async saveCouncillor(council: string, actor: Actor, dto: any, id?: string) {
    const name = String(dto?.fullName || '').trim();
    if (!id && !name) throw new BadRequestException('A councillor needs a name.');
    const perms = actor.permissions || [];
    const mayGrantConfidential = perms.includes('*') || hasPermission(perms, 'governance.confidential');
    const requireMayorGrant = () => {
      if (!mayGrantConfidential) {
        throw new ForbiddenException(
          'The Mayor is an ex officio member of every committee that is constituted with her, so who is Mayor decides who may '
          + 'read those committees’ confidential papers. Setting it needs the governance.confidential permission as well as '
          + 'governance.edit, for the same reason appointing a committee member does.');
      }
    };
    /* A widening change to one of the four conditions in
       property.gov_serving_councillor_id. `what` names the thing being widened, so
       the officer is told which field stopped them rather than being told that
       "the councillor" needs a permission. Same sentence shape as the mayoral
       refusal above and the committee-move refusal further up this file. */
    const requireSeatGrant = (what: string) => {
      if (!mayGrantConfidential) {
        throw new ForbiddenException(
          `A serving councillor reads the confidential papers of every published meeting of the whole council, so ${what} `
          + 'is a grant of access to closed session business and needs the governance.confidential permission as well as '
          + 'governance.edit. ENDING a term, deactivating a seat or unlinking a customer record needs neither: taking access '
          + 'away is never harder than giving it. Ask somebody who holds that permission to make the change.');
      }
    };
    /* A date as the register stores it, or null, or a refusal. The direction test
       below compares two dates as strings, which is only sound if both are the
       same ten characters, and a value that cannot be classified must not be
       waved through as "not a widening". */
    const asDate = (v: any, field: string): string | null => {
      if (v === null || v === undefined || v === '') return null;
      const t = String(v).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new BadRequestException(`The ${field} has to be a date, as YYYY-MM-DD.`);
      return t;
    };
    /* NULL is the widest value at both ends of a term: no start means the term
       began before any date anybody can ask about, no end means it has not
       finished. So clearing a bound widens, setting one narrows, and between two
       dates the direction is the ordinary comparison — earlier start, or later
       end, widens. */
    const startWidens = (cur: string | null, next: string | null) =>
      (next === null ? cur !== null : cur !== null && next < cur);
    const endWidens = (cur: string | null, next: string | null) =>
      (next === null ? cur !== null : cur !== null && next > cur);
    if (!id && dto?.isMayor) requireMayorGrant();
    /* Creating a register row LINKED to a customer is the same grant as linking an
       existing one, and it is the shortest route to it: the row is created active,
       with no term bounds unless somebody supplies them, and this method then sets
       property.customer.is_councillor, so the new seat is serving immediately. An
       UNLINKED row grants nothing at all — gov_serving_councillor_id starts from
       property.councillor and JOINs property.customer — which is why loading a
       chamber as names first and links afterwards is still an ordinary
       governance.edit job. */
    if (!id && dto?.customerId) requireSeatGrant('linking a new register row to a customer record');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      if (id) {
        this.compliance.assertId(id, 'councillor');
        const sets: string[] = []; const vals: any[] = [id]; let i = 2;
        const put = (col: string, v: any) => { sets.push(`${col}=$${i++}`); vals.push(v); };
        if (dto.fullName !== undefined) put('full_name', name);
        for (const [k, col] of [['ward', 'ward'], ['party', 'party'], ['email', 'email'], ['phone', 'phone']] as const) {
          if (dto[k] !== undefined) put(col, dto[k] || null);
        }
        /* ONE read of the row for every direction test, and the dates come back
           as TEXT. property.councillor.term_start is a `date`, which node-postgres
           hands back as a JavaScript Date at the process's local midnight; a
           comparison built on that is a comparison that depends on the server's
           time zone, which is not a thing an entitlement may depend on. */
        const cur = (dto.isMayor !== undefined || dto.isActive !== undefined || dto.termStart !== undefined
                     || dto.termEnd !== undefined || dto.customerId !== undefined)
          ? (await c.query(
              `SELECT is_mayor, is_active, customer_id::text AS customer_id,
                      to_char(term_start,'YYYY-MM-DD') AS term_start,
                      to_char(term_end,'YYYY-MM-DD')   AS term_end
                 FROM property.councillor WHERE id=$1`, [id])).rows[0]
          : null;
        if (cur === undefined) throw new NotFoundException('That councillor could not be found.');
        if (dto.isMayor !== undefined) {
          if (!cur) throw new NotFoundException('That councillor could not be found.');
          if (!!dto.isMayor !== !!cur.is_mayor) requireMayorGrant();
          put('is_mayor', !!dto.isMayor);
        }
        /* is_deputy_mayor is NOT gated, because migration 0269's ruling 1 gives
           the Deputy Mayor nothing: there is no is_deputy_mayor branch in
           gov_may_read_pack and there must never be one. The flag is a title. */
        if (dto.isDeputyMayor !== undefined) put('is_deputy_mayor', !!dto.isDeputyMayor);
        if (dto.isActive !== undefined) {
          const next = !!dto.isActive;
          if (next && !cur.is_active) requireSeatGrant('re-activating a seat in the elected members register');
          put('is_active', next);
        }
        if (dto.termStart !== undefined) {
          const next = asDate(dto.termStart, 'term start');
          if (startWidens(cur.term_start ?? null, next)) requireSeatGrant('moving the start of a term earlier, or clearing it');
          put('term_start', next);
        }
        if (dto.termEnd !== undefined) {
          const next = asDate(dto.termEnd, 'term end');
          if (endWidens(cur.term_end ?? null, next)) requireSeatGrant('extending a term, or clearing the date it ends on');
          put('term_end', next);
        }
        /* THE LINK AND THE FLAG ARE ONE ACT, so they are gated as one.
           Re-sending a customerId that is already on the row is not a no-op: the
           write below sets property.customer.is_councillor where it was false,
           which is the repair migration 0271 deliberately left here, and it
           grants the pack just as surely as changing the link does. So the test
           is "would this write newly grant", which is true when the link moves
           AND when the flag is still off. When both are already in place nothing
           is granted and an idempotent PATCH goes through untouched. */
        if (dto.customerId !== undefined) {
          const next = dto.customerId ? this.compliance.assertId(dto.customerId, 'customer') : null;
          if (next) {
            const flagged = next === (cur.customer_id ?? null) && (await c.query(
              `SELECT is_councillor FROM property.customer WHERE id=$1`, [next])).rows[0]?.is_councillor === true;
            if (!flagged) requireSeatGrant('linking this register row to a customer record');
          }
          put('customer_id', next);
        }
        if (dto.sortOrder !== undefined) put('sort_order', Number(dto.sortOrder || 0));
        if (sets.length) await c.query(`UPDATE property.councillor SET ${sets.join(', ')} WHERE id=$1`, vals);
        /* ================= THE FLAG ON THE CUSTOMER, KEPT IN STEP =============
         *
         * The create path below sets property.customer.is_councillor when it
         * links a register row to a customer. This path did not, and the gap had
         * a consequence nobody intended.
         *
         * That flag is one of the four conditions in gov_serving_councillor_id,
         * so it is half an entitlement to closed-session papers, and migration
         * 0271 therefore made setting it from the CUSTOMERS module require
         * governance.confidential: a customers officer must not be able to hand
         * somebody a confidential pack. Correct, but it left the ordinary repair
         * homeless. Linking a register row to a customer here is the governance
         * team's own act on their own register, at governance.edit, and if this
         * path does not set the flag then the person sits in the register,
         * linked, with neither the pack nor the Councillor Requests catalogue,
         * and the only route to fixing it is a permission the governance team may
         * not hold. So the repair lives where the register does.
         *
         * NOTE WHAT THIS DELIBERATELY DOES NOT DO. It only ever SETS the flag, on
         * a link. It does not clear it when a councillor is deactivated or their
         * term ends, and that asymmetry is long-standing and intentional: an
         * ex-councillor keeps the request catalogue, which is a convenience, and
         * loses the pack, because is_active and term_end are the other three
         * conditions and gov_may_read_pack tests all four. Clearing it here would
         * take the catalogue away as a side effect of an unrelated edit, which is
         * the customers module's decision to make and not this one's.
         * ==================================================================== */
        if (dto.customerId) {
          await c.query(
            `UPDATE property.customer SET is_councillor=true WHERE id=$1 AND is_councillor=false`,
            [this.compliance.assertId(dto.customerId, 'customer')]);
        }
        return { id, ok: true };
      }
      const r = await c.query(
        `INSERT INTO property.councillor (customer_id, full_name, ward, party, is_mayor, is_deputy_mayor, email, phone, term_start, term_end, sort_order, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id::text`,
        [dto.customerId ? this.compliance.assertId(dto.customerId, 'customer') : null, name,
         dto.ward || null, dto.party || null, !!dto.isMayor, !!dto.isDeputyMayor,
         dto.email || null, dto.phone || null, dto.termStart || null, dto.termEnd || null,
         Number(dto.sortOrder || 0), actor.userId]);
      // Keep the customer register's own flag in step, so the Councillor
      // Requests module and this one never disagree about who is an elected
      // member. One fact, two readers.
      if (dto.customerId) await c.query(`UPDATE property.customer SET is_councillor=true WHERE id=$1`, [dto.customerId]);
      return { id: r.rows[0].id };
    });
  }
}

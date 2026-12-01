import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { ComplianceService } from './compliance.service';
import { StaffAuthorityService, Actor } from './staff-authority.service';
import { RegisterCount } from '../common/register-cap';

/* =============================================================================
 * The chamber: resolutions, votes, declared interests, quorum, and the actions
 * that arise.
 *
 * This is the part governance staff use LIVE, with a room full of people waiting,
 * so the rules it enforces have to be the ones that are worth interrupting a
 * meeting for and no others. There are three.
 *
 *  1. QUORUM IS ENFORCED, NOT NOTED. §11 requires quorum to be recorded at each
 *     item. Recording it and then allowing the resolution anyway would make the
 *     record complete and the decision void — the worst of both. So a resolution
 *     taken without quorum is REFUSED, with the numbers in the refusal, and the
 *     only way past it is for the ruleset to say this jurisdiction does not
 *     enforce quorum. There is no "confirm anyway" parameter.
 *
 *  2. A DECLARED INTEREST REMOVES A COUNCILLOR FROM THE ARITHMETIC. In NSW a
 *     pecuniary interest means leaving the chamber, so that councillor is not
 *     present for the vote and is not part of it. The module writes an
 *     'excluded' vote row for them, leaves them out of for/against/abstain, and
 *     leaves them out of the quorum count. Doing this by hand is how a division
 *     comes to be recorded with more votes than there were councillors in the
 *     room.
 *
 *  3. EVERY RESOLUTION PRODUCES AN ACTION AGAINST A REAL STAFF PROFILE. §9 and
 *     §5. Not a free-text name: property.gov_action.assigned_employee_id is a
 *     NOT NULL foreign key into property.employee, so the action turns up in that
 *     officer's workload beside their cases and service requests. If the caller
 *     supplies no action, one is created against the report's author, because a
 *     resolution nobody is responsible for delivering is the exact failure §9
 *     names.
 * ===========================================================================*/

/* The row ceilings the interest register and the action register apply, named once
   so each list read and the count endpoint beside it cannot drift apart. */
const INTERESTS_CAP = 1000;
const ACTIONS_CAP = 500;

@Injectable()
export class ConductService {
  constructor(
    private readonly tenant: TenantService,
    private readonly compliance: ComplianceService,
    private readonly authority: StaffAuthorityService,
  ) {}

  // =========================================================================
  //  Interest declarations (§8, §11)
  // =========================================================================
  async declareInterest(council: string, actor: Actor, dto: any) {
    const councillorId = this.compliance.assertId(dto?.councillorId, 'councillor');
    const meetingId = this.compliance.assertId(dto?.meetingId, 'meeting');
    const itemId = dto?.agendaItemId ? this.compliance.assertId(dto.agendaItemId, 'agenda item') : null;
    const kind = String(dto?.interestKind || 'pecuniary');
    if (!['pecuniary', 'non_pecuniary_significant', 'non_pecuniary_less_significant'].includes(kind)) {
      throw new BadRequestException('That is not a kind of interest the Act recognises.');
    }
    const nature = String(dto?.nature || '').trim();
    if (!nature) throw new BadRequestException('The nature of the interest has to be recorded — the register is worthless without it.');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      if (itemId) {
        const belongs = (await c.query(`SELECT 1 FROM property.agenda_item WHERE id=$1 AND meeting_id=$2`, [itemId, meetingId])).rowCount;
        if (!belongs) throw new BadRequestException('That agenda item is not on that meeting.');
      }
      const rs = await this.compliance.ruleset(council, c);
      // The default action follows the jurisdiction's own rule rather than being
      // typed in every time: where a pecuniary interest excludes, the default is
      // that the councillor left the chamber.
      const action = ['left_chamber', 'did_not_vote', 'remained'].includes(String(dto?.actionTaken))
        ? String(dto.actionTaken)
        : (kind === 'pecuniary' && rs.pecuniaryInterestExcludes ? 'left_chamber' : 'remained');
      const r = await c.query(
        `INSERT INTO property.gov_interest_declaration
           (meeting_id, agenda_item_id, councillor_id, interest_kind, nature, action_taken, recorded_by_employee_id, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id::text`,
        [meetingId, itemId, councillorId, kind, nature, action, actor.employeeId, actor.userId]);
      return { id: r.rows[0].id, actionTaken: action };
    });
  }

  /* One predicate for the interest register and the count beside it. The `from`
     filter is expressed against the MEETING's date rather than the declaration's,
     so the count has to keep the meeting join: it is part of the predicate and not
     decoration. */
  private interestWhere(q: any) {
    const where: string[] = []; const vals: any[] = [];
    if (q.councillorId) { vals.push(this.compliance.assertId(q.councillorId, 'councillor')); where.push(`d.councillor_id = $${vals.length}`); }
    if (q.meetingId) { vals.push(this.compliance.assertId(q.meetingId, 'meeting')); where.push(`d.meeting_id = $${vals.length}`); }
    if (q.from) { vals.push(this.compliance.assertDate(q.from, 'from')!); where.push(`m.meeting_date >= $${vals.length}::date`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', vals };
  }

  /**
   * How many declarations the filters really match, against the 1,000 the register
   * shows.
   *
   * The interest register is a statutory record under the Model Code of Conduct,
   * and it is the one register in this module meant to be read across YEARS rather
   * than across a term. Ten councillors declaring on two or three items a meeting,
   * across ordinary and committee meetings, is several hundred declarations a year,
   * so a single council term reaches 1,000 and everything before it goes dark.
   *
   * The order is `meeting_date DESC`, so what fell off was the OLDEST, which for
   * this register is the worst possible loss: the question asked of an interest
   * register is almost always historical, whether a councillor declared an interest
   * in a matter that has come back years later. Answering "there is no declaration"
   * out of a register that stops at the thousandth most recent is how a council
   * tells an investigator something untrue in good faith.
   *
   * A bare count over the declaration table and its meeting join. No aggregate: a
   * declaration carries no amount, and the only number on the screen is the count
   * itself, which is exactly why it had to be the true one.
   */
  async interestRegisterCount(council: string, q: any = {}): Promise<RegisterCount> {
    const { wsql, vals } = this.interestWhere(q);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM property.gov_interest_declaration d
         JOIN property.gov_meeting m ON m.id = d.meeting_id
        ${wsql}`, vals);
    return { total: Number(r?.n || 0), cap: INTERESTS_CAP };
  }

  /** The interest register (§11) — every declaration, by councillor, over time. */
  interestRegister(council: string, q: any = {}) {
    const { wsql, vals } = this.interestWhere(q);
    return this.tenant.query(council,
      `SELECT d.id::text, d.declared_at AS "declaredAt", d.interest_kind AS "interestKind", d.nature,
              d.action_taken AS "actionTaken",
              cr.id::text AS "councillorId", cr.full_name AS "councillorName", cr.ward, cr.party,
              -- The office they hold. A councillor's equivalent of the position
              -- title §5 wants beside every name in this module, so a register
              -- entry reads "Mayor Margaret Hale" and not a bare id.
              CASE WHEN cr.is_mayor THEN 'Mayor' WHEN cr.is_deputy_mayor THEN 'Deputy Mayor' ELSE 'Councillor' END
                AS "councillorOffice",
              trim(coalesce(re.preferred_name, re.first_name) || ' ' || re.last_name) AS "recordedByName",
              rp.title AS "recordedByPosition",
              m.id::text AS "meetingId", m.reference AS "meetingReference", m.title AS "meetingTitle",
              m.meeting_date AS "meetingDate",
              ai.id::text AS "agendaItemId", ai.item_no AS "itemNo", ai.title AS "itemTitle",
              ai.is_confidential AS "itemConfidential"
         FROM property.gov_interest_declaration d
         JOIN property.councillor cr ON cr.id = d.councillor_id
         JOIN property.gov_meeting m ON m.id = d.meeting_id
         LEFT JOIN property.agenda_item ai ON ai.id = d.agenda_item_id
         LEFT JOIN property.employee re ON re.id = d.recorded_by_employee_id
         LEFT JOIN property.position rp ON rp.id = re.position_id
        ${wsql}
        ORDER BY m.meeting_date DESC, ai.sort_order NULLS FIRST, cr.full_name LIMIT ${INTERESTS_CAP}`, vals);
  }

  /** Who is excluded from this item, and why — used by the vote arithmetic and
   *  shown on the running sheet so the chair can see it before the vote. */
  private async excludedFor(c: PoolClient, itemId: string, pecuniaryExcludes: boolean): Promise<Map<string, string>> {
    const rows = (await c.query(
      `SELECT councillor_id::text AS id, interest_kind AS kind, action_taken AS action, nature
         FROM property.gov_interest_declaration WHERE agenda_item_id = $1`, [itemId])).rows;
    const out = new Map<string, string>();
    for (const r of rows) {
      const excluded = r.action === 'left_chamber' || r.action === 'did_not_vote'
        || (pecuniaryExcludes && r.kind === 'pecuniary');
      if (excluded) out.set(r.id, `declared a ${String(r.kind).replace(/_/g, ' ')} interest and ${r.action === 'remained' ? 'took no part in the vote' : r.action.replace(/_/g, ' ')}`);
    }
    return out;
  }

  // =========================================================================
  //  Resolutions and voting (§8)
  // =========================================================================
  /**
   * Record a resolution against an agenda item, with the vote, and raise the
   * action(s) arising.
   *
   * The arithmetic, in order, because the order is the correctness:
   *   a. work out who is excluded by a declared interest on THIS item;
   *   b. take the quorum as the number present LESS the excluded, and refuse if
   *      it is short;
   *   c. if a division was called, count the individual votes, dropping the
   *      excluded; otherwise take the tallies as given, less the excluded;
   *   d. decide carried / lost from the counts unless the caller states the
   *      outcome (a tie decided by the chair's casting vote is a real thing and
   *      the arithmetic cannot see it).
   */
  async recordResolution(council: string, actor: Actor, itemId: string, dto: any) {
    this.compliance.assertId(itemId, 'agenda item');
    const employeeId = this.authority.requireEmployee(actor);
    const body = String(dto?.body || '').trim();
    if (!body) throw new BadRequestException('A resolution needs its words. They are the record.');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      // FOR UPDATE OF ai, not a bare FOR UPDATE: the report is joined in on the
      // nullable side (an agenda item need not have one) and PostgreSQL refuses
      // to lock the nullable side of an outer join. The row that has to be
      // locked is the ITEM, so that two officers recording a resolution on the
      // same item are serialised.
      const item = (await c.query(
        `SELECT ai.id::text, ai.meeting_id::text AS "meetingId", ai.title, ai.item_no AS "itemNo",
                ai.is_confidential AS "isConfidential", ai.report_id::text AS "reportId",
                r.author_employee_id::text AS "authorEmployeeId"
           FROM property.agenda_item ai
           LEFT JOIN property.gov_report r ON r.id = ai.report_id
          WHERE ai.id=$1 FOR UPDATE OF ai`, [itemId])).rows[0];
      if (!item) throw new NotFoundException('That agenda item could not be found.');
      const meeting = (await c.query(
        `SELECT id::text, status, minutes_published_at AS "minutesPublishedAt" FROM property.gov_meeting WHERE id=$1`, [item.meetingId])).rows[0];
      if (meeting.minutesPublishedAt) throw new ConflictException('The minutes for that meeting have been published. A resolution cannot be added to a published record.');

      const rs = await this.compliance.ruleset(council, c);
      const excluded = await this.excludedFor(c, itemId, rs.pecuniaryInterestExcludes);

      // (b) Quorum.
      const required = await this.compliance.quorumFor(c, item.meetingId, rs);
      let present: number;
      if (dto?.quorumPresent != null) present = Number(dto.quorumPresent);
      else {
        const attending = Number((await c.query(
          `SELECT count(*)::int n FROM property.gov_meeting_attendance WHERE meeting_id=$1 AND status='present'`,
          [item.meetingId])).rows[0].n);
        present = attending;
      }
      const inChamber = Math.max(0, present - excluded.size);
      const quorumMet = inChamber >= required;
      if (rs.quorumEnforced && !quorumMet) {
        throw new ConflictException({
          code: 'NO_QUORUM',
          message: `There is no quorum for item ${item.itemNo || ''}. ${inChamber} councillor${inChamber === 1 ? '' : 's'} in the chamber, ${required} required${excluded.size ? ` (${excluded.size} excluded by a declared interest)` : ''}. A resolution taken without a quorum is not a resolution.`,
          present: inChamber, required, excluded: excluded.size,
        });
      }

      // (c) The count.
      const division = !!dto?.divisionCalled;
      const supplied: Array<{ councillorId: string; vote: string }> = Array.isArray(dto?.votes) ? dto.votes : [];
      let forN = 0, againstN = 0, abstainN = 0;
      const voteRows: Array<{ councillorId: string; vote: string; note: string | null }> = [];
      if (division) {
        if (!supplied.length) throw new BadRequestException('A division was called, so the vote of each councillor has to be recorded.');
        const seen = new Set<string>();
        for (const v of supplied) {
          const cid = this.compliance.assertId(v?.councillorId, 'councillor');
          if (seen.has(cid)) throw new BadRequestException('The same councillor was recorded twice in the division.');
          seen.add(cid);
          if (excluded.has(cid)) { voteRows.push({ councillorId: cid, vote: 'excluded', note: excluded.get(cid)! }); continue; }
          const vv = String(v?.vote || '');
          if (!['for', 'against', 'abstain', 'absent'].includes(vv)) throw new BadRequestException(`“${vv}” is not a vote.`);
          voteRows.push({ councillorId: cid, vote: vv, note: null });
          if (vv === 'for') forN++; else if (vv === 'against') againstN++; else if (vv === 'abstain') abstainN++;
        }
        // Anybody excluded who was not named in the division is still recorded as
        // excluded: the record has to show why they did not vote.
        for (const [cid, why] of excluded) if (!seen.has(cid)) voteRows.push({ councillorId: cid, vote: 'excluded', note: why });
      } else {
        forN = Math.max(0, Number(dto?.votesFor ?? 0));
        againstN = Math.max(0, Number(dto?.votesAgainst ?? 0));
        abstainN = Math.max(0, Number(dto?.votesAbstain ?? 0));
        if (forN + againstN + abstainN === 0) forN = inChamber; // "carried unanimously" as a show of hands
        for (const [cid, why] of excluded) voteRows.push({ councillorId: cid, vote: 'excluded', note: why });
      }
      if (forN + againstN + abstainN > inChamber) {
        throw new ConflictException(`More votes (${forN + againstN + abstainN}) were recorded than there were councillors in the chamber (${inChamber}). Check the interest declarations and the attendance.`);
      }

      // (d) The outcome.
      const stated = String(dto?.outcome || '');
      const outcome = ['carried', 'carried_unanimously', 'lost', 'withdrawn', 'deferred', 'lapsed', 'tied_chair_casting'].includes(stated)
        ? stated
        : (forN > againstN ? (againstN === 0 && abstainN === 0 ? 'carried_unanimously' : 'carried') : 'lost');

      const no = dto?.resolutionNo || (await c.query(
        `SELECT to_char(now(),'YYYY') || '/' || lpad(nextval('meta.seq_gov_resolution')::text, 3, '0') AS v`)).rows[0].v;
      const res = (await c.query(
        `INSERT INTO property.gov_resolution
           (agenda_item_id, meeting_id, resolution_no, body, moved_by_councillor_id, seconded_by_councillor_id,
            outcome, votes_for, votes_against, votes_abstain, votes_excluded, division_called,
            quorum_present, quorum_required, quorum_met, is_confidential, recorded_by_employee_id, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id::text`,
        [itemId, item.meetingId, no, body,
         dto.movedByCouncillorId ? this.compliance.assertId(dto.movedByCouncillorId, 'councillor') : null,
         dto.secondedByCouncillorId ? this.compliance.assertId(dto.secondedByCouncillorId, 'councillor') : null,
         outcome, forN, againstN, abstainN, excluded.size, division,
         inChamber, required, quorumMet, item.isConfidential, employeeId, actor.userId])).rows[0];

      for (const v of voteRows) {
        await c.query(
          `INSERT INTO property.gov_vote (resolution_id, councillor_id, vote, note) VALUES ($1,$2,$3,$4)
           ON CONFLICT (resolution_id, councillor_id) DO UPDATE SET vote=EXCLUDED.vote, note=EXCLUDED.note`,
          [res.id, v.councillorId, v.vote, v.note]);
      }

      await c.query(
        `UPDATE property.agenda_item
            SET status='resolved', finished_at=now(), quorum_present=$2, quorum_met=$3 WHERE id=$1`,
        [itemId, inChamber, quorumMet]);

      // (3) The action(s) arising.
      const actions = await this.raiseActions(c, actor, {
        resolutionId: res.id, itemId, meetingId: item.meetingId,
        itemTitle: item.title, itemNo: item.itemNo, resolutionNo: no,
        authorEmployeeId: item.authorEmployeeId,
        outcome,
        supplied: Array.isArray(dto?.actions) ? dto.actions : [],
      });

      // Cross-references carried down from the report, so a resolution about a
      // councillor request is visibly connected to it (§10) without anybody
      // re-typing the link.
      if (item.reportId) {
        await c.query(
          `INSERT INTO property.gov_link (source_kind, source_id, entity_code, record_id, note, created_by)
           SELECT 'resolution', $1, l.entity_code, l.record_id, 'carried through from the report', $3
             FROM property.gov_link l WHERE l.source_kind='report' AND l.source_id=$2
           ON CONFLICT DO NOTHING`, [res.id, item.reportId, actor.userId]);
      }
      for (const l of (Array.isArray(dto?.links) ? dto.links : [])) {
        await c.query(
          `INSERT INTO property.gov_link (source_kind, source_id, entity_code, record_id, note, created_by)
           VALUES ('resolution',$1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
          [res.id, String(l.entityCode), this.compliance.assertId(l.recordId, 'record'), l.note || null, actor.userId]);
      }

      return { id: res.id, resolutionNo: no, outcome, votesFor: forN, votesAgainst: againstN,
               votesAbstain: abstainN, votesExcluded: excluded.size, quorumPresent: inChamber,
               quorumRequired: required, quorumMet, actions };
    });
  }

  /**
   * §9's trackable actions. A lost resolution raises none — there is nothing to
   * deliver — but a carried one always raises at least one, and it is always
   * against a real staff profile.
   */
  private async raiseActions(c: PoolClient, actor: Actor, o: {
    resolutionId: string; itemId: string; meetingId: string; itemTitle: string; itemNo: string | null;
    resolutionNo: string; authorEmployeeId: string | null; outcome: string; supplied: any[];
  }) {
    const carried = o.outcome === 'carried' || o.outcome === 'carried_unanimously' || o.outcome === 'tied_chair_casting';
    if (!carried) return [];
    const wanted = o.supplied.length ? o.supplied : [{
      title: `Implement resolution ${o.resolutionNo} — ${o.itemTitle}`,
      assignedEmployeeId: o.authorEmployeeId,
    }];
    const out: any[] = [];
    for (const a of wanted) {
      const assignee = a.assignedEmployeeId ? this.compliance.assertId(a.assignedEmployeeId, 'staff profile') : o.authorEmployeeId;
      if (!assignee) {
        throw new BadRequestException(
          'This resolution has to be assigned to a member of staff. There is no report author to fall back on, so name the responsible officer — an action against nobody is how a resolution quietly never happens.');
      }
      const exists = (await c.query(`SELECT 1 FROM property.employee WHERE id=$1 AND status <> 'terminated'`, [assignee])).rowCount;
      if (!exists) throw new BadRequestException('That staff profile does not exist, or the officer has left the council.');
      const ref = (await c.query(`SELECT meta.next_ref('seq_gov_action','ACT-',5) AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.gov_action
           (reference, resolution_id, agenda_item_id, meeting_id, title, detail,
            assigned_employee_id, assigned_position_id, due_date, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT position_id FROM property.employee WHERE id=$7),$8,$9)
         RETURNING id::text`,
        [ref, o.resolutionId, o.itemId, o.meetingId,
         String(a.title || `Implement resolution ${o.resolutionNo}`).slice(0, 300),
         a.detail || null, assignee, a.dueDate || null, actor.userId]);
      for (const l of (Array.isArray(a.links) ? a.links : [])) {
        await c.query(
          `INSERT INTO property.gov_link (source_kind, source_id, entity_code, record_id, created_by)
           VALUES ('action',$1,$2,$3,$4) ON CONFLICT DO NOTHING`,
          [r.rows[0].id, String(l.entityCode), this.compliance.assertId(l.recordId, 'record'), actor.userId]);
      }
      out.push({ id: r.rows[0].id, reference: ref, assignedEmployeeId: assignee });
    }
    return out;
  }

  async resolutionsFor(council: string, meetingId: string, mayReadConfidential: boolean) {
    this.compliance.assertId(meetingId, 'meeting');
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id::text, r.resolution_no AS "resolutionNo", r.body, r.outcome,
              r.votes_for AS "votesFor", r.votes_against AS "votesAgainst", r.votes_abstain AS "votesAbstain",
              r.votes_excluded AS "votesExcluded", r.division_called AS "divisionCalled",
              r.quorum_present AS "quorumPresent", r.quorum_required AS "quorumRequired", r.quorum_met AS "quorumMet",
              r.is_confidential AS "isConfidential", r.published_at AS "publishedAt", r.recorded_at AS "recordedAt",
              ai.id::text AS "agendaItemId", ai.item_no AS "itemNo", ai.title AS "itemTitle",
              mv.full_name AS "movedBy", sc.full_name AS "secondedBy",
              (SELECT json_agg(json_build_object('councillorId', v.councillor_id::text, 'name', vc.full_name,
                                                 'vote', v.vote, 'note', v.note) ORDER BY vc.sort_order, vc.full_name)
                 FROM property.gov_vote v JOIN property.councillor vc ON vc.id=v.councillor_id
                WHERE v.resolution_id = r.id) AS votes,
              (SELECT json_agg(json_build_object('id', a.id::text, 'reference', a.reference, 'title', a.title,
                                                 'status', a.status, 'dueDate', a.due_date,
                                                 'assignedEmployeeId', a.assigned_employee_id::text,
                                                 'assignedTo', trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name),
                                                 'assignedPosition', ap.title)
                               ORDER BY a.created_at)
                 FROM property.gov_action a
                 JOIN property.employee e ON e.id = a.assigned_employee_id
                 LEFT JOIN property.position ap ON ap.id = coalesce(a.assigned_position_id, e.position_id)
                WHERE a.resolution_id = r.id) AS actions
         FROM property.gov_resolution r
         JOIN property.agenda_item ai ON ai.id = r.agenda_item_id
         LEFT JOIN property.councillor mv ON mv.id = r.moved_by_councillor_id
         LEFT JOIN property.councillor sc ON sc.id = r.seconded_by_councillor_id
        WHERE r.meeting_id = $1 ORDER BY ai.sort_order, r.recorded_at`, [meetingId]);
    return mayReadConfidential ? rows
      : rows.filter((r: any) => !r.isConfidential);
  }

  // =========================================================================
  //  Actions (§9) — an officer's workload
  // =========================================================================
  /* One predicate for the action register and the count beside it. */
  private actionsWhere(q: any) {
    const where: string[] = []; const vals: any[] = [];
    if (q.employeeId) { vals.push(this.compliance.assertId(q.employeeId, 'staff profile')); where.push(`a.assigned_employee_id = $${vals.length}`); }
    if (q.meetingId) { vals.push(this.compliance.assertId(q.meetingId, 'meeting')); where.push(`a.meeting_id = $${vals.length}`); }
    if (q.status) { vals.push(String(q.status)); where.push(`a.status = $${vals.length}`); }
    if (q.overdue) where.push(`a.due_date < CURRENT_DATE AND a.status IN ('open','in_progress')`);
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', vals };
  }

  /**
   * How many resolution actions the filters really match, against the 500 the
   * register shows, and how many of them are OVERDUE.
   *
   * The order here saved this register from the worst of the cap and created a
   * different problem. It sorts open work first, then by due date, so the 500 that
   * came back were the live ones and the completed history was what fell off - the
   * better half to lose. But it also means the register silently stopped being able
   * to answer "what did we resolve to do and did we do it", which is the question
   * the council asks it once a quarter.
   *
   * `overdue` is counted in the database over the whole set because it is the
   * figure that gets reported to the council, and an overdue count taken from the
   * visible 500 can only ever be equal or LOWER than the truth. A report that says
   * 40 actions are overdue when 60 are is not a rough figure; it is the council
   * being told its follow-up is in better shape than it is.
   */
  async actionsCount(council: string, q: any = {}): Promise<RegisterCount & { overdue: number }> {
    const { wsql, vals } = this.actionsWhere(q);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n,
              count(*) FILTER (WHERE a.due_date < CURRENT_DATE AND a.status IN ('open','in_progress'))::int AS overdue
         FROM property.gov_action a
         JOIN property.employee e ON e.id = a.assigned_employee_id
        ${wsql}`, vals);
    return { total: Number(r?.n || 0), cap: ACTIONS_CAP, overdue: Number(r?.overdue || 0) };
  }

  actions(council: string, q: any = {}) {
    const { wsql, vals } = this.actionsWhere(q);
    return this.tenant.query(council,
      `SELECT a.id::text, a.reference, a.title, a.detail, a.status, a.due_date AS "dueDate",
              a.assigned_employee_id::text AS "assignedEmployeeId",
              trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "assignedTo",
              p.title AS "assignedPosition",
              a.completed_at AS "completedAt", a.created_at AS "createdAt",
              (a.due_date < CURRENT_DATE AND a.status IN ('open','in_progress')) AS "isOverdue",
              res.resolution_no AS "resolutionNo", res.is_confidential AS "isConfidential",
              m.id::text AS "meetingId", m.reference AS "meetingReference", m.title AS "meetingTitle",
              m.meeting_date AS "meetingDate", ai.item_no AS "itemNo",
              (SELECT json_agg(json_build_object('entityCode', l.entity_code, 'recordId', l.record_id::text))
                 FROM property.gov_link l WHERE l.source_kind='action' AND l.source_id = a.id) AS links
         FROM property.gov_action a
         JOIN property.employee e ON e.id = a.assigned_employee_id
         -- The position recorded on the action when it was raised, falling back
         -- to the one the officer holds now, so an action never shows a name
         -- with no job beside it (§5).
         LEFT JOIN property.position p ON p.id = coalesce(a.assigned_position_id, e.position_id)
         LEFT JOIN property.gov_resolution res ON res.id = a.resolution_id
         LEFT JOIN property.agenda_item ai ON ai.id = a.agenda_item_id
         LEFT JOIN property.gov_meeting m ON m.id = a.meeting_id
        ${wsql}
        ORDER BY (a.status IN ('open','in_progress')) DESC, a.due_date NULLS LAST, a.created_at LIMIT ${ACTIONS_CAP}`, vals);
  }

  async updateAction(council: string, actor: Actor, id: string, dto: any) {
    this.compliance.assertId(id, 'action');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const sets: string[] = []; const vals: any[] = [id]; let i = 2;
      const put = (col: string, v: any) => { sets.push(`${col}=$${i++}`); vals.push(v); };
      if (dto.status !== undefined) {
        if (!['open', 'in_progress', 'completed', 'cancelled'].includes(String(dto.status))) throw new BadRequestException('That is not an action status.');
        put('status', String(dto.status));
        if (dto.status === 'completed') { put('completed_at', new Date().toISOString()); put('completed_by_employee_id', actor.employeeId); }
      }
      if (dto.dueDate !== undefined) put('due_date', dto.dueDate || null);
      if (dto.assignedEmployeeId !== undefined) {
        const emp = this.compliance.assertId(dto.assignedEmployeeId, 'staff profile');
        const ok = (await c.query(`SELECT 1 FROM property.employee WHERE id=$1 AND status <> 'terminated'`, [emp])).rowCount;
        if (!ok) throw new BadRequestException('That staff profile does not exist, or the officer has left the council.');
        put('assigned_employee_id', emp);
        put('assigned_position_id', (await c.query(`SELECT position_id FROM property.employee WHERE id=$1`, [emp])).rows[0]?.position_id || null);
      }
      if (dto.completionNote !== undefined) put('completion_note', dto.completionNote || null);
      if (dto.title !== undefined) put('title', String(dto.title).slice(0, 300));
      if (dto.detail !== undefined) put('detail', dto.detail || null);
      if (!sets.length) return { ok: true };
      const r = await c.query(`UPDATE property.gov_action SET ${sets.join(', ')} WHERE id=$1 RETURNING id`, vals);
      if (!r.rowCount) throw new NotFoundException('That action could not be found.');
      return { ok: true };
    });
  }

  /** Link an action to a case, property or councillor request (§10). */
  async linkAction(council: string, actor: Actor, id: string, dto: any) {
    this.compliance.assertId(id, 'action');
    const entity = String(dto?.entityCode || '');
    if (!['customer', 'property', 'service_request', 'councillor_request', 'permit', 'da_application'].includes(entity)) {
      throw new BadRequestException('That is not a kind of record an action can be linked to.');
    }
    const record = this.compliance.assertId(dto?.recordId, 'record');
    /* property.gov_link carries no foreign key on either end, on purpose — it
       points at six different registers — which means nothing in the database
       stops a link to something that is not there. So both ends are checked
       here, because a register of links that point at nothing is worse than no
       register: somebody follows one, finds nothing, and stops trusting the
       others. */
    const TABLES: Record<string, string> = {
      customer: 'property.customer', property: 'property.property',
      service_request: 'property.service_request', councillor_request: 'property.service_request',
      permit: 'property.permit', da_application: 'property.da_application',
    };
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const action = (await c.query(`SELECT reference FROM property.gov_action WHERE id=$1`, [id])).rows[0];
      if (!action) throw new NotFoundException('That action is no longer in the register — it may already have been removed.');
      const exists = (await c.query(`SELECT 1 FROM ${TABLES[entity]} WHERE id=$1`, [record])).rowCount;
      if (!exists) throw new NotFoundException(`There is no ${entity.replace(/_/g, ' ')} with that reference, so the action was not linked to it.`);
      await c.query(
        `INSERT INTO property.gov_link (source_kind, source_id, entity_code, record_id, note, created_by)
         VALUES ('action',$1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [id, entity, record, dto.note || null, actor.userId]);
      return { ok: true, action: action.reference };
    });
  }
}

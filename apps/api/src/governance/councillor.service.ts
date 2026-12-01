import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService, BlobDelivery } from '../storage/attachment-storage.service';
import { ComplianceService } from './compliance.service';
import { mintPackAttachmentPath } from './pack-attachment-ticket';
import { councillorBlockSentence } from './seat-portal-state';

/* =============================================================================
 * The councillor's own surface.
 *
 * WHO A COUNCILLOR IS, HERE. Not a second account type. An elected member signs
 * in to the resident portal like anybody else, and the platform already knows
 * they are a councillor because property.customer.is_councillor says so —
 * exactly as the Councillor Requests module (migration 0157) determines it. This
 * service resolves the portal principal to a property.councillor row through
 * that customer, and everything it returns is scoped to that row.
 *
 * WHY THAT MATTERS FOR CONFIDENTIALITY. §5 says a councillor may see
 * "confidential items where entitled", and that is the sharpest permission in
 * the module. The rule enforced here is deliberately narrow and re-read on every
 * request, never carried on the session token:
 *
 *   * the caller has a portal session; AND
 *   * that session's customer has is_councillor set right now; AND
 *   * that customer is linked to a councillor row that is ACTIVE right now.
 *
 * A councillor whose term has ended, or whose flag has been cleared, loses the
 * confidential pack on their next request rather than at token expiry. The
 * public routes in publishing.service.ts read the public VIEWS and can never see
 * any of this, whoever is calling them.
 *
 * ---- COMMITTEES (migration 0269) -------------------------------------------
 * Being a serving councillor is no longer enough on its own. Until migration
 * 0269 it was, and the consequence was that every councillor read every
 * committee's closed session papers, because there was no committee membership
 * anywhere in the data model to read instead.
 *
 * The rule now lives in ONE place, property.gov_may_read_pack(meetingId,
 * customerId), and it is a database function rather than a helper in this file
 * on purpose: three call sites depend on it (the pack below, the meeting list
 * below, and PublishingService.notifyCouncillors), and a predicate the queries
 * plan through cannot be forgotten by a fourth. Read the header of migration
 * 0269 before touching any of this: it records the product owner's two rulings,
 * including the one that says the Mayor is ex officio everywhere and the Deputy
 * Mayor is not.
 *
 * Nothing in this file re-states that rule. What this file does is decide what
 * to SHOW somebody the rule has refused, which is ruling 2: the meeting is
 * listed, the public agenda is shown, and a sentence says which committee they
 * are not a member of.
 *
 * ---- THE THREE ROUTES THAT DID NOT ASK (and what they gave away) ------------
 *
 * The pack route was written for committees and the meeting list was rewritten
 * for them. The other three councillor routes in this file were not, because they
 * were written before committees existed, when "this row is about me" was the
 * whole of confidentiality in the module: a councillor could only be looking at
 * their own vote, their own declaration or their own request, and every serving
 * councillor was entitled to every meeting. Committees made "this row is about
 * me" a DIFFERENT QUESTION from "may I read this closed session", and all three
 * routes went on asking the first one. Each of them leaked, and this is what:
 *
 *   requestOutcomes() handed the full BODY of a confidential committee
 *     resolution and the TITLE of a confidential committee report to a
 *     councillor who was not a member of that committee, including from an
 *     agenda that had not been published at all. It called require() and
 *     nothing else. Confirmed on the demonstration data: the Deputy Mayor, who
 *     has never been a member of the Works and Infrastructure Committee, got
 *     back the preferred tenderer's name, the contract value and the tender
 *     number, and it reached the screen with a "Confidential" chip beside it.
 *     This is the ordinary life of a councillor request rather than a corner:
 *     a councillor asks about a contract, a personnel matter or a legal
 *     dispute, and the answer goes to a committee's closed session.
 *
 *   votingHistory() selected the resolution body and the item title scoped only
 *     by v.councillor_id = me, and a vote row turned out to be two things it is
 *     not. It is not proof that the appointment still stands: a councillor whose
 *     committee appointment had ENDED was correctly refused the pack and went on
 *     reading the closed session resolution in full through her voting history,
 *     so the promise in migration 0269 that an entitlement lapses at the next
 *     read held on one route and not on the other. And it is not proof of having
 *     been in the room: ConductService writes a row with vote='excluded' for
 *     every councillor whose declared interest took them OUT of the count, which
 *     is precisely the person who left the chamber and must not learn what was
 *     resolved in it.
 *
 *   myInterests() selected the item number and the item title with no
 *     entitlement test at all, and the title of a closed item is the thing a
 *     s 10A(2) closure ground exists to keep off the record: "Tender T26-14,
 *     Bellevue Road drainage upgrade" names the tender.
 *
 * All three now ask property.gov_may_read_pack, the same function, with the same
 * two arguments. None of them writes a confidentiality predicate of its own:
 * whether the content is closed is read from the public views of migration 0205,
 * which are the definition of public in this product, exactly as the withheld
 * shape of the pack reads them.
 *
 * WHAT A REFUSED COUNCILLOR SEES ON THOSE THREE ROUTES. The row, never a gap in
 * the list. These are the councillor's OWN records: their vote, their
 * declaration, the outcome of their own request, and a councillor who cannot see
 * that their vote is recorded cannot check that it is recorded correctly. So the
 * row stays, their own part of it stays (the way they voted, the note they gave,
 * the nature of the interest they declared, the request they lodged), the closed
 * content is withheld, and the same sentence the pack uses says why. A blank
 * field with no sentence is the failure this module was built to avoid.
 * ===========================================================================*/

/* =============================================================================
 * THE DOCUMENTS A REPORT IS ABOUT (the attachment half of the pack).
 *
 * WHAT WAS MISSING. The pack carried every word of every report section and not
 * one of the FILES those sections refer to. A report recommending a footpath
 * renewal says "the concept plan is attached"; the plan was in the staff
 * business paper (PublishingService.businessPaper lists property.attachment for
 * each report) and nowhere a councillor could reach. On a committee pack that is
 * most of the substance: the map, the plan, the valuation, the submission.
 *
 * ================== WHAT AN ATTACHMENT IS ATTACHED TO, HERE =================
 *
 * This decides everything below, so it is stated before any rule is written
 * about it. property.attachment is the product's one generic file table, keyed
 * by (entity_code, record_id). Governance uses exactly one pair:
 * entity_code='gov_report', record_id = property.gov_report.id. An attachment
 * therefore belongs to a REPORT. It does not belong to an agenda item, and — the
 * case that matters most — IT DOES NOT BELONG TO A SECTION. There is no
 * section_id on the row, and `field_code` is unused by this module.
 *
 * THE CONSEQUENCE, AND THE CONSERVATIVE BRANCH TAKEN BECAUSE OF IT.
 * property.gov_report_section.is_confidential_only exists (migration 0204)
 * precisely so the commercial detail behind an otherwise public recommendation
 * can sit in a Confidential Annexure, and the pack already withholds such a
 * section from a councillor who is not a member of the committee. An annexure
 * that says "the tendered schedule of rates is at Attachment B" is exactly the
 * shape this module expects. But nothing in the data says which attachment B IS.
 * So where a report carries a confidential-only section with anything in it, the
 * confidentiality of that report's attachments CANNOT BE DETERMINED FROM THE
 * DATA, and they are treated as closed session: shown to an entitled member,
 * withheld from everybody else. Guessing from the file name would be a fourth
 * confidentiality predicate and a guess, which is the worst combination
 * available.
 *
 * WHAT A NON-MEMBER GETS, THEREFORE, AND WHERE THAT RULE LIVES. Not here.
 * property.gov_report_attachments_are_public (migration 0274) is the whole of it,
 * and it is a database function for the reason migrations 0269 and 0205 both give
 * at length: this rule has THREE callers — the pack below, the download route at
 * the foot of this file, and the PUBLIC BUSINESS PAPER, which listed every file
 * name with no confidentiality test at all and has never leaked one only because
 * nothing in this product has ever created a gov_report attachment. Read that
 * migration's header for the two conditions and the emptiness test that keeps
 * every report's standard empty annexure from withholding anything. Nothing in
 * this file re-states them.
 *
 * WHAT THEY ARE TOLD. One sentence, from withheldReason, which is the same voice
 * the other five withheld shapes use. It is shown for every cause — a
 * confidential report, a closed item, an undeterminable annexure — so it cannot
 * be read backwards to work out WHICH cause applied. It names no file, no count
 * and no length. And it is shown rather than omitted, because a report card whose
 * officer says "see the attached plan" and which shows no plan is the dead end
 * this module refuses to ship: the councillor rings the governance team about a
 * working system.
 * ===========================================================================*/

/** One document attached to a report, as the pack carries it. */
export interface PackAttachment {
  id: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  /** The signed, short-lived PATH the app opens. See pack-attachment-ticket.ts:
   *  it carries identity and never entitlement, and it is under /api so the
   *  service worker's blanket refusal to cache /api applies to it. */
  url: string;
}

/** Serving-councillor fields every method here resolves before doing anything. */
export interface ServingCouncillor {
  id: string;
  customerId: string;
  fullName: string;
  ward: string | null;
  isMayor: boolean;
  isDeputyMayor: boolean;
  termStart: string | null;
  termEnd: string | null;
}

@Injectable()
export class CouncillorService {
  constructor(
    private readonly tenant: TenantService,
    private readonly compliance: ComplianceService,
    private readonly storage: AttachmentStorageService,
  ) {}

  /**
   * Resolve the signed-in resident to a serving councillor, or refuse.
   *
   * The four conditions that make somebody "serving" are NOT written here. They
   * are property.gov_serving_councillor_id, so that this method, the entitlement
   * function and the publication notification cannot drift apart. Before
   * migration 0269 they were written here and term_start was missing from them,
   * so a councillor whose term had not begun already held the confidential pack.
   */
  async require(council: string, portalUser: any): Promise<ServingCouncillor> {
    const customerId = portalUser?.customerId;
    if (!customerId) throw new ForbiddenException('You are not signed in.');
    const row = (await this.tenant.query<any>(council,
      `SELECT cr.id::text, cr.customer_id::text AS "customerId", cr.full_name AS "fullName", cr.ward,
              cr.is_mayor AS "isMayor", cr.is_deputy_mayor AS "isDeputyMayor",
              cr.term_start AS "termStart", cr.term_end AS "termEnd"
         FROM property.councillor cr
        WHERE cr.id = property.gov_serving_councillor_id($1)`, [customerId]))[0];
    if (!row) {
      /* WHY, not just no. This threw ONE sentence at four different situations
         and it was only true for one of them (migration 0288). The other three
         are already on the register, so "ask to be added to the elected members
         register" sent a member whose term had ended, a member whose term had
         not started and a member whose seat had been marked not serving to the
         governance team with the wrong question. The resident app prints the
         server's own sentence where the menu entry would have been
         (apps/mobile/src/auth/councillorAccess.ts), so this is the only thing
         they get to read about it. */
      const state = (await this.tenant.query<any>(council,
        `SELECT property.gov_councillor_block($1) AS state`, [customerId]))[0]?.state as string;
      throw new ForbiddenException(councillorBlockSentence(state));
    }
    return row;
  }

  /**
   * The sentence a councillor is shown in place of confidential business.
   *
   * WORDING ONLY. It never decides anything: the decision has already been made
   * by property.gov_may_read_pack and arrives here as a boolean. Keeping the
   * wording out of the database and the rule out of TypeScript is deliberate, so
   * that neither can be mistaken for the other.
   *
   * ONE VOICE ON FIVE ROUTES. The pack, the meeting list, the voting history, the
   * interest declarations and the request outcomes all withhold for the same
   * three reasons, so they all say it here rather than each inventing its own
   * phrasing. What varies between them is only the SUBJECT: what it is that is
   * not being shown. `subject` names it, in a form that reads after "so",
   * `alsoShown` is the clause that says what the caller did get instead (which
   * only the pack and the meeting list have anything to put in), and `plural`
   * exists because one route withholds two things at once and a sentence that
   * does not agree with itself reads like a machine wrote it.
   *
   * The three branches are the three things ruling 2 says a councillor must
   * always be able to tell apart, and they are in this order because the
   * publication state of the agenda comes first: a member of the committee is
   * refused an unpublished agenda too, and telling them they are not a member
   * would be untrue.
   */
  private withheldReason(
    m: { agendaPublishedAt: any; committeeName: string | null; status?: string },
    subject = 'the confidential business of this meeting',
    alsoShown = 'The public agenda is below.',
    plural = false,
  ): string {
    const areNot = plural ? 'are not shown' : 'is not shown';
    if (!m.agendaPublishedAt) {
      return `The agenda for this meeting has not been published yet, so ${subject} ${areNot}. Papers reach councillors when the agenda is published.`;
    }
    if (m.committeeName) {
      return `You are not a member of the ${m.committeeName}, so ${subject} ${areNot}.`
        + (alsoShown ? ` ${alsoShown}` : '')
        + ' Ask the governance team if you believe you should be a member.';
    }
    return `${subject.charAt(0).toUpperCase()}${subject.slice(1)} ${areNot} to you. Ask the governance team if you believe it should be.`;
  }

  /**
   * WHERE THE MINUTES OF THIS MEETING HAVE GOT TO, said in every answer.
   *
   * Two things were wrong, and both of them were silence rather than error.
   *
   * ONE. A meeting that had HAPPENED but whose minutes were not published yet
   * came back with no `minutes` key at all and nothing to explain it. A
   * councillor opening last Tuesday's Works Committee saw an agenda, no
   * minutes, and no sentence — and the first question after a meeting is "what
   * did we resolve". The app could not say "not yet", because the answer did
   * not contain the fact.
   *
   * TWO, and this is the one that matters. Minutes are PUBLISHED days after the
   * meeting and CONFIRMED at the next one, and until they are confirmed they are
   * a draft record which the body may still amend. The pack showed them under
   * the single heading "Minutes" with nothing to say which they were — while
   * `minutes_confirmed_at` sat on the row, read by the meetings LIST and ignored
   * by the pack. A councillor reading an unconfirmed minute as settled is
   * exactly the misreading this distinction exists to prevent, and it is the one
   * a councillor would act on.
   *
   * Three states, named rather than inferred from which fields happen to be
   * populated, so the screen prints a sentence instead of guessing.
   */
  private minutesPosition(m: { meetingDate?: any; minutesPublishedAt?: any; minutesConfirmedAt?: any; isCancelled?: boolean }): {
    minutesStatus: 'confirmed' | 'published_unconfirmed' | 'not_published';
    minutesNote: string;
  } {
    if (m.minutesConfirmedAt) {
      return {
        minutesStatus: 'confirmed',
        minutesNote: 'These minutes were confirmed by the council and are the record of the meeting.',
      };
    }
    if (m.minutesPublishedAt) {
      return {
        minutesStatus: 'published_unconfirmed',
        minutesNote: 'These minutes have been published but NOT yet confirmed. '
          + 'They are confirmed at the next meeting of this body and may be amended before then.',
      };
    }
    const held = m.meetingDate ? new Date(m.meetingDate) < new Date(new Date().toDateString()) : false;
    if (m.isCancelled) {
      return { minutesStatus: 'not_published', minutesNote: 'This meeting was cancelled, so there are no minutes.' };
    }
    return {
      minutesStatus: 'not_published',
      minutesNote: held
        ? 'The minutes of this meeting have not been published yet. They are drafted after the meeting and confirmed at the next one.'
        : 'This meeting has not been held yet, so there are no minutes.',
    };
  }

  /**
   * The documents attached to a set of the meeting's reports, decided per report.
   *
   * ONE QUERY FOR THE WHOLE MEETING, not one per item. The sections beside them
   * are read per item, and that is a shape worth breaking here rather than
   * copying: the predicate is not free. property.gov_report_attachments_are_public
   * probes property.v_public_agenda_item, which re-derives confidentiality across
   * three or four tables, and it measures at 0.48 to 0.60 ms per report on the
   * demonstration data. The whole meeting — four reports, three attachments — is
   * 1.1 ms planned plus 2.0 ms executed, in ONE round trip. Per item it would have
   * been that again for every item on the agenda, each with its own round trip, for
   * a fact that cannot vary within a report.
   *
   * 2 ms is a real cost and it is worth knowing where it would start to matter: it
   * is paid once per pack read by a councillor, of which a council does tens a week,
   * so it is nowhere near anything. If a council ever attaches hundreds of files to
   * one meeting's reports the answer is not to cache the entitlement — nothing in
   * this module caches an entitlement — it is that the public views want the
   * materialisation SCALING.md already discusses for the public register.
   *
   * `entitled` is the answer property.gov_may_read_pack has ALREADY given for
   * this meeting, passed in rather than re-asked, because the pack asked it once
   * for the meeting and the entitlement is per meeting. Nothing here re-decides
   * it, and nothing here decides it for the first time: this method is a
   * projection of a decision made above, and the DOWNLOAD route asks the
   * function again for itself (see packAttachment) rather than trusting that this
   * one did.
   */
  private async attachmentsForReports(
    council: string, customerId: string, reportIds: string[], entitled: boolean,
  ): Promise<{ byReport: Map<string, PackAttachment[]>; withheld: Set<string> }> {
    const byReport = new Map<string, PackAttachment[]>();
    const withheld = new Set<string>();
    if (!reportIds.length) return { byReport, withheld };
    const rows = await this.tenant.query<any>(council,
      `SELECT a.record_id::text AS "reportId", a.id::text, a.file_name AS "fileName",
              a.mime_type AS "contentType", a.byte_size AS "byteSize",
              /* THE ONE PREDICATE, from migration 0274. Not written out here, and
                 not written out in the download route or the public business paper
                 either: an attachment belongs to a REPORT and not to a section, so
                 "are this report's files public" is one question with one answer
                 and three callers. */
              property.gov_report_attachments_are_public(a.record_id) AS "reportPublic"
         FROM property.attachment a
        WHERE a.entity_code = 'gov_report' AND a.record_id = ANY($1::uuid[])
        ORDER BY a.record_id, a.created_at, a.file_name`, [reportIds]);
    for (const r of rows) {
      const mayShow = entitled || r.reportPublic === true;
      if (!mayShow) { withheld.add(r.reportId); continue; }
      const list = byReport.get(r.reportId) || [];
      list.push({
        id: r.id,
        fileName: r.fileName,
        contentType: r.contentType,
        // bigint arrives as a string from node-postgres, and a byte size that is
        // a string is a byte size no screen can format.
        byteSize: Number(r.byteSize || 0),
        url: mintPackAttachmentPath(council, customerId, r.id),
      });
      byReport.set(r.reportId, list);
    }
    return { byReport, withheld };
  }

  /** Hang the attachments (or the one sentence) on the items of a pack. */
  private async attachToItems(
    council: string, cr: ServingCouncillor, m: any, entitled: boolean,
  ): Promise<void> {
    const items = (m.items || []) as any[];
    const reportIds = [...new Set(items.map((it) => it.reportId).filter(Boolean))] as string[];
    const { byReport, withheld } = await this.attachmentsForReports(council, cr.customerId, reportIds, entitled);
    for (const it of items) {
      if (!it.reportId) continue;
      const list = byReport.get(it.reportId);
      if (list?.length) it.attachments = list;
      it.attachmentsWithheldReason = withheld.has(it.reportId)
        ? this.withheldReason(m, 'the documents attached to this report', '', true)
        : null;
    }
  }

  /**
   * Meetings this councillor has a pack for, published and in preparation, and
   * WHICH OF THEM THEY MAY OPEN.
   *
   * mayReadConfidential comes straight out of property.gov_may_read_pack, the
   * same function the pack route itself calls. The app must not work it out from
   * the membership register: that would be a second copy of the rule, and
   * db/governancetest.js §15 asserts that this column and what the pack route
   * actually returns agree for every row.
   *
   * Cancelled meetings are LISTED rather than filtered out (they used to be
   * filtered), because ruling 2 says a councillor must always be able to tell
   * which of three things is true: they are not a member, the agenda is not
   * published yet, or the meeting was cancelled. A meeting missing from the list
   * answers all three the same way.
   *
   * ---- confidentialItems: ONE FACT, ONE PREDICATE -------------------------
   * This column counted ai.is_confidential, which was a FOURTH confidentiality
   * predicate in a module whose whole design note says there must be one. The
   * pack derives what it withholds from property.v_public_agenda_item, which
   * re-derives confidentiality from the item AND its report, so where the two
   * disagreed the list and the pack reported different numbers for the same
   * meeting: an item that is public carrying a report that is not counted as
   * nought here and as one there. It understated, so nothing leaked and the safe
   * direction held, but two surfaces of one product disagreeing about the same
   * fact is how somebody later trusts the wrong one. It is now the same
   * subtraction the pack does, from the same view: every non-withdrawn item the
   * public view does not carry.
   *
   * Reachable in practice through a data fix, an import or a migration rather
   * than through addReportToAgenda, which copies the report's flag onto the item,
   * which is exactly the route that made this a bug worth a trigger in
   * migration 0205.
   *
   * The public view carries only PUBLISHED agendas, so before publication every
   * item is outside it and a bare subtraction would report a meeting in
   * preparation as entirely closed. It reports nought instead: the count is of
   * the published agenda's closed business, and before publication there is no
   * agenda to count. A councillor is not left guessing by that, because the same
   * row carries agendaPublishedAt and a withheld reason that says so in words.
   */
  async meetings(council: string, portalUser: any) {
    const cr = await this.require(council, portalUser);
    const rows = await this.tenant.query<any>(council,
      `SELECT m.id::text, m.reference, m.title, m.meeting_date AS "meetingDate",
              to_char(m.start_time,'HH24:MI') AS "startTime", m.location, m.status,
              mt.name AS "meetingTypeName", mt.category AS "meetingTypeCategory",
              m.committee_id::text AS "committeeId", k.code AS "committeeCode", k.name AS "committeeName",
              m.agenda_published_at AS "agendaPublishedAt", m.minutes_published_at AS "minutesPublishedAt",
              m.minutes_confirmed_at AS "minutesConfirmedAt",
              (m.status = 'cancelled') AS "isCancelled",
              (SELECT count(*)::int FROM property.agenda_item ai WHERE ai.meeting_id=m.id AND ai.status <> 'withdrawn') AS "items",
              CASE WHEN m.agenda_published_at IS NULL THEN 0 ELSE
                (SELECT count(*)::int
                   FROM property.agenda_item ai
                   LEFT JOIN property.v_public_agenda_item v ON v.id = ai.id
                  WHERE ai.meeting_id=m.id AND ai.status <> 'withdrawn' AND v.id IS NULL) END AS "confidentialItems",
              property.gov_may_read_pack(m.id, $1) AS "mayReadConfidential"
         FROM property.gov_meeting m
         JOIN property.meeting_type mt ON mt.id = m.meeting_type_id
         LEFT JOIN property.committee k ON k.id = m.committee_id
        ORDER BY m.meeting_date DESC LIMIT 100`, [cr.customerId]);
    for (const r of rows) {
      r.packScope = r.mayReadConfidential ? 'full' : 'public';
      r.confidentialWithheldReason = r.mayReadConfidential ? null : this.withheldReason(r);
    }
    return rows;
  }

  /**
   * The meeting pack.
   *
   * TWO SHAPES, ONE ROUTE, AND THE SAME FIELDS IN BOTH. An entitled councillor
   * gets what they always got: every item, including the confidential ones, and
   * every non-empty report section. A serving councillor who is not entitled
   * gets the meeting, the PUBLIC agenda, and a sentence naming the committee
   * they are not a member of (ruling 2). Both carry mayReadConfidential and
   * packScope, so the app labels the screen from the response rather than
   * guessing from what happens to be in it.
   *
   * ================= WHY THE PUBLIC HALF COMES FROM THE VIEWS ================
   *
   * Because property.v_public_agenda_item and property.v_public_minute_item ARE
   * the definition of public in this product, and the note at the top of
   * migration 0205 is explicit about why there must not be a second one: the
   * views re-derive confidentiality from the item AND its report (and, for a
   * minute item, the resolution as well), so a report flagged confidential after
   * its item was not drops out of all of them at once. An
   * "is_confidential = false" written here would be a fourth predicate that is
   * correct on the day it is written and wrong the first time one of those three
   * flags is set without the others.
   *
   * A councillor who is not a member of the committee is, for this meeting's
   * closed session, in exactly the position of a member of the public. So they
   * are served from the thing the public is served from. The one extra filter is
   * on gov_report_section.is_confidential_only, which the views cannot help with
   * because they work at item granularity: a report can be entirely public and
   * still carry the commercial figures in a confidential-only section, which is
   * what migration 0204 created that flag for. Section 15 of
   * db/governancetest.js asserts the absence of such a section's text from the
   * whole serialised body, not just from a field.
   */
  async pack(council: string, portalUser: any, meetingId: string) {
    const cr = await this.require(council, portalUser);
    this.compliance.assertId(meetingId, 'meeting');
    const m = (await this.tenant.query<any>(council,
      `SELECT m.id::text, m.reference, m.title, m.meeting_date AS "meetingDate",
              to_char(m.start_time,'HH24:MI') AS "startTime", m.location, m.status,
              m.recording_url AS "recordingUrl", mt.name AS "meetingTypeName",
              mt.category AS "meetingTypeCategory",
              m.committee_id::text AS "committeeId", k.code AS "committeeCode", k.name AS "committeeName",
              k.kind AS "committeeKind",
              m.agenda_published_at AS "agendaPublishedAt", m.minutes_published_at AS "minutesPublishedAt",
              m.minutes_confirmed_at AS "minutesConfirmedAt",
              m.quorum_required AS "quorumRequired",
              (m.status = 'cancelled') AS "isCancelled",
              property.gov_may_read_pack(m.id, $2) AS "mayReadConfidential"
         FROM property.gov_meeting m
         JOIN property.meeting_type mt ON mt.id=m.meeting_type_id
         LEFT JOIN property.committee k ON k.id = m.committee_id
        WHERE m.id=$1`, [meetingId, cr.customerId]))[0];
    if (!m) throw new NotFoundException('That meeting could not be found.');
    if (!m.agendaPublishedAt) {
      throw new NotFoundException('The agenda for that meeting has not been published yet. Papers reach councillors when the agenda is published.');
    }
    m.packScope = m.mayReadConfidential ? 'full' : 'public';
    m.confidentialWithheld = !m.mayReadConfidential;
    m.confidentialWithheldReason = m.mayReadConfidential ? null : this.withheldReason(m);
    Object.assign(m, this.minutesPosition(m));

    if (m.mayReadConfidential) {
      m.confidentialItemsWithheld = 0;
      m.items = await this.tenant.query(council,
        `SELECT ai.id::text, ai.item_no AS "itemNo", ai.title, ai.summary, ai.section_code AS "sectionCode",
                ai.is_confidential AS "isConfidential", g.code AS "closureGroundCode", g.short_name AS "closureGroundName",
                ai.confidential_reason AS "confidentialReason", ai.status,
                ai.recording_offset_seconds AS "recordingOffsetSeconds",
                ai.is_late_item AS "isLateItem", r.reference AS "reportReference",
                r.id::text AS "reportId", ou.name AS "department"
           FROM property.agenda_item ai
           LEFT JOIN property.gov_report r ON r.id = ai.report_id
           LEFT JOIN property.governance_closure_ground g ON g.id = ai.closure_ground_id
           LEFT JOIN property.org_unit ou ON ou.id = ai.department_org_unit_id
          WHERE ai.meeting_id=$1 AND ai.status <> 'withdrawn' ORDER BY ai.sort_order`, [meetingId]);
      for (const it of m.items as any[]) {
        if (!it.reportId) continue;
        it.sections = await this.tenant.query(council,
          `SELECT heading, body FROM property.gov_report_section
            WHERE report_id=$1 AND btrim(coalesce(body,'')) <> '' ORDER BY sort_order`, [it.reportId]);
      }
      await this.attachToItems(council, cr, m, true);
      if (m.minutesPublishedAt) {
        m.minutes = await this.tenant.query(council,
          `SELECT mi.item_no AS "itemNo", mi.title, mi.body, mi.is_confidential AS "isConfidential"
             FROM property.gov_minute_item mi JOIN property.gov_minutes mn ON mn.id=mi.minutes_id
            WHERE mn.meeting_id=$1 ORDER BY mi.sort_order`, [meetingId]);
      }
      m.attendance = await this.attendance(council, meetingId);
      m.declarations = await this.declarations(council, meetingId, true);
      m.actions = await this.actionsArising(council, meetingId, true);
      return m;
    }

    // Not entitled. The public half, taken from the views, plus a count of what
    // is not here so the screen can say so without listing it. The count itself
    // is derived from the view too (every non-withdrawn item that the public
    // view does not carry), rather than from a confidentiality test of its own.
    const [counts] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS total, count(v.id)::int AS "public"
         FROM property.agenda_item ai
         LEFT JOIN property.v_public_agenda_item v ON v.id = ai.id
        WHERE ai.meeting_id = $1 AND ai.status <> 'withdrawn'`, [meetingId]);
    m.confidentialItemsWithheld = Math.max(0, Number(counts?.total || 0) - Number(counts?.public || 0));
    m.items = await this.tenant.query(council,
      `SELECT v.id::text, v.item_no AS "itemNo", v.title, v.summary, v.section_code AS "sectionCode",
              false AS "isConfidential", NULL::text AS "closureGroundCode", NULL::text AS "closureGroundName",
              NULL::text AS "confidentialReason", v.status,
              v.recording_offset_seconds AS "recordingOffsetSeconds",
              v.is_late_item AS "isLateItem", r.reference AS "reportReference",
              r.id::text AS "reportId", ou.name AS "department"
         FROM property.v_public_agenda_item v
         LEFT JOIN property.gov_report r ON r.id = v.report_id
         LEFT JOIN property.org_unit ou ON ou.id = r.directorate_org_unit_id
        WHERE v.meeting_id = $1 AND v.status <> 'withdrawn'
        ORDER BY v.sort_order`, [meetingId]);
    for (const it of m.items as any[]) {
      if (!it.reportId) continue;
      it.sections = await this.tenant.query(council,
        `SELECT heading, body FROM property.gov_report_section
          WHERE report_id=$1 AND NOT is_confidential_only AND btrim(coalesce(body,'')) <> ''
          ORDER BY sort_order`, [it.reportId]);
    }
    await this.attachToItems(council, cr, m, false);
    if (m.minutesPublishedAt) {
      m.minutes = await this.tenant.query(council,
        `SELECT item_no AS "itemNo", title, body, false AS "isConfidential"
           FROM property.v_public_minute_item WHERE meeting_id=$1 ORDER BY sort_order`, [meetingId]);
    }
    m.attendance = await this.attendance(council, meetingId);
    m.declarations = await this.declarations(council, meetingId, false);
    m.actions = await this.actionsArising(council, meetingId, false);
    return m;
  }

  /* =========================================================================
   * THREE THINGS A COUNCILLOR IS ENTITLED TO AND THE APP DID NOT CARRY.
   *
   * All three were already in the database and already on the staff screens.
   * The pack is the only place a councillor looks, so for them they did not
   * exist: who was in the room, who declared an interest and stepped out, and
   * whether what the council resolved is actually being done.
   * ======================================================================= */

  /**
   * Who attended, who sent apologies, who arrived late or left early.
   *
   * Served to an entitled member and to a non-member alike, on purpose. The
   * first page of every set of NSW council minutes is the attendance, and it is
   * published: who was in the room is not the confidential part of a closed
   * session, what was discussed in it is. A rule that withheld attendance would
   * be stricter than the minutes the council itself publishes.
   */
  private attendance(council: string, meetingId: string) {
    return this.tenant.query(council,
      `SELECT a.councillor_id::text AS "councillorId", cr.full_name AS "name", cr.ward,
              CASE WHEN cr.is_mayor THEN 'Mayor' WHEN cr.is_deputy_mayor THEN 'Deputy Mayor' ELSE 'Councillor' END AS "office",
              a.status, a.arrived_at AS "arrivedAt", a.left_at AS "leftAt", a.note
         FROM property.gov_meeting_attendance a
         JOIN property.councillor cr ON cr.id = a.councillor_id
        WHERE a.meeting_id=$1
        ORDER BY cr.is_mayor DESC, cr.is_deputy_mayor DESC, cr.sort_order, cr.full_name`, [meetingId]);
  }

  /**
   * The interests declared at this meeting, and what the member did about them.
   *
   * A declaration under the Model Code is minuted and the register is published,
   * so this is not confidential in itself. What it can carry is the SUBJECT: a
   * declaration against a closed item names that item. So the same rule the rest
   * of the pack runs on applies — an entitled member sees every declaration, and
   * somebody in the position of the public sees only those against items the
   * public agenda carries, judged by the view rather than by a second
   * confidentiality test of our own.
   */
  private declarations(council: string, meetingId: string, full: boolean) {
    const scope = full ? '' :
      `AND (d.agenda_item_id IS NULL
            OR EXISTS (SELECT 1 FROM property.v_public_agenda_item v WHERE v.id = d.agenda_item_id))`;
    return this.tenant.query(council,
      `SELECT d.id::text, d.declared_at AS "declaredAt", d.interest_kind AS "interestKind",
              d.nature, d.action_taken AS "actionTaken",
              cr.full_name AS "councillorName", cr.ward,
              CASE WHEN cr.is_mayor THEN 'Mayor' WHEN cr.is_deputy_mayor THEN 'Deputy Mayor' ELSE 'Councillor' END AS "office",
              ai.item_no AS "itemNo", ai.title AS "itemTitle"
         FROM property.gov_interest_declaration d
         JOIN property.councillor cr ON cr.id = d.councillor_id
         LEFT JOIN property.agenda_item ai ON ai.id = d.agenda_item_id
        WHERE d.meeting_id=$1 ${scope}
        ORDER BY ai.sort_order NULLS FIRST, cr.full_name`, [meetingId]);
  }

  /**
   * What the council resolved to have DONE, and whether it has been.
   *
   * This is the oversight half of the councillor's role and it had no door in
   * the app at all: `request-outcomes` covers actions arising from a
   * councillor's OWN requests, which is a different and much smaller question.
   * An action is carried out by an officer, so the name here is the officer's —
   * a councillor is not being given a task, they are being told whether the
   * resolution they voted for is being carried out, and whether it is late.
   *
   * Scoped like everything else: an action arising from a confidential
   * resolution is confidential, and the completion note can quote it, so a
   * non-member sees only the actions behind resolutions the public record
   * carries.
   */
  private actionsArising(council: string, meetingId: string, full: boolean) {
    const scope = full ? '' : 'AND NOT coalesce(res.is_confidential, false)';
    return this.tenant.query(council,
      `SELECT a.id::text, a.reference, a.title, a.detail, a.status,
              a.due_date AS "dueDate", a.completed_at AS "completedAt",
              (a.due_date < CURRENT_DATE AND a.status IN ('open','in_progress')) AS "isOverdue",
              res.resolution_no AS "resolutionNo",
              coalesce(res.is_confidential, false) AS "isConfidential",
              ai.item_no AS "itemNo",
              trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "assignedTo",
              p.title AS "assignedPosition"
         FROM property.gov_action a
         LEFT JOIN property.gov_resolution res ON res.id = a.resolution_id
         LEFT JOIN property.agenda_item ai ON ai.id = a.agenda_item_id
         LEFT JOIN property.employee e ON e.id = a.assigned_employee_id
         LEFT JOIN property.position p ON p.id = coalesce(a.assigned_position_id, e.position_id)
        WHERE a.meeting_id=$1 ${scope}
        ORDER BY (a.status IN ('open','in_progress')) DESC, a.due_date NULLS LAST, a.reference`, [meetingId]);
  }

  /**
   * This councillor's own voting history (§5). Their own votes only, and only as
   * much of what they voted ON as they may read today.
   *
   * ============ WHY A VOTE ROW IS NOT AN ENTITLEMENT ========================
   *
   * It was treated as one, by omission: this query was scoped by
   * v.councillor_id = $1 and nothing else, on the reasonable-sounding basis that
   * a councillor who voted on something was in the room for it. Both halves of
   * that turned out to be false, and both were confirmed against the
   * demonstration data.
   *
   * A VOTE ROW IS NOT PROOF THAT THE APPOINTMENT STILL STANDS. Entitlement in
   * this product is evaluated at READ time, against CURRENT_DATE, every time:
   * that is the whole promise of property.committee_member, that an appointment
   * ends by a date moving and the pack goes on the next read with nobody having
   * to remember to clear anything. A councillor whose appointment to the Works
   * and Infrastructure Committee had ended was correctly refused the pack and
   * went on reading the same closed-session resolution, in full, here. The
   * revocation was half a revocation, which is worse than none, because the
   * governance team believed it had taken the papers back.
   *
   * A VOTE ROW IS NOT PROOF OF HAVING BEEN IN THE ROOM EITHER. ConductService
   * writes a gov_vote row with vote='excluded' for every councillor whose
   * declared interest took them out of the count, so that the arithmetic of the
   * division is answerable afterwards. That row names the one person in the
   * chamber who is not allowed to know what was resolved in it. Inserting such a
   * row was enough to return the confidential resolution body.
   *
   * So the question asked here is the SAME question the pack asks, through the
   * same function, on the same meeting. The vote row decides which rows are
   * theirs; property.gov_may_read_pack decides how much of each row they see.
   *
   * ---- WHAT AN EXCLUDED COUNCILLOR IS TOLD, AND WHAT THEY ARE NOT -----------
   *
   * Exclusion does not change the entitlement, and deliberately so. A councillor
   * who was excluded from an item of a meeting they are otherwise entitled to
   * still reads what was resolved, because the minutes of a closed session go to
   * every entitled member of the body and CouncillorService.pack already hands
   * them the closed minute of that very item. Withholding it here and not there
   * would be a second rule about the same paper, told by one screen of one
   * product and contradicted by the next; and s 451 of the Local Government Act
   * 1993 bars a councillor with a pecuniary interest from being present and from
   * taking part, not from later reading the council's own record of what it
   * decided. What exclusion changes is the SENTENCE: the row says in words that
   * they are recorded as excluded and why that is not a missing vote, because
   * "excluded" beside their name with nothing else said is the kind of thing a
   * councillor is entitled to have explained to them on their own record.
   *
   * Where they are NOT entitled, exclusion and entitlement point the same way and
   * the closed content is withheld exactly as it is for any other non-member.
   *
   * ---- THE ITEM NUMBER IS DISCLOSED, AND THIS IS WHY ------------------------
   *
   * ai.item_no survives on a withheld row while ai.title does not, and that is a
   * decision rather than an oversight. An item number is an ordinal position on
   * an agenda and carries no subject matter: "10.1" says that there was a closed
   * item in the tenth block of business and nothing whatever about what it was.
   * The existence and the count of a meeting's closed items is ALREADY disclosed
   * to this same councillor by design, on the pack (confidentialItemsWithheld)
   * and on the meeting list (confidentialItems), because ruling 2 says a
   * councillor must be able to tell "not a member" from "nothing there". The
   * number adds ordinal position to a count they already have, and without it a
   * councillor cannot tell one of their own withheld records from another, which
   * means they cannot check that their own voting record is right or ask the
   * governance team about a particular one. The title is the opposite: "Tender
   * T26-14, Bellevue Road drainage upgrade" is the commercial fact the closure
   * ground exists to protect, which is why it goes.
   *
   * ---- WHAT "CLOSED" MEANS HERE IS NOT A NEW PREDICATE ---------------------
   *
   * property.v_public_resolution and property.v_public_agenda_item decide it, the
   * same two views the public register and the withheld shape of the pack are
   * served from, and they re-derive confidentiality from the resolution, the item
   * AND the report rather than trusting one flag. There is no is_confidential
   * test written in this method, for the reason given at the top of migration
   * 0205: a predicate written twice is a predicate that can be right in one of
   * them, and three of the six defects fixed in this pass were exactly that.
   *
   * COST. One property.gov_may_read_pack call per row, measured at 0.019 ms,
   * bounded by the LIMIT of 500 at about 9.5 ms of entitlement evaluation on the
   * largest possible response; a councillor's real history is tens of rows. It is
   * not hoisted to one call per distinct meeting on purpose: a per-row call is
   * what makes it impossible to add a column to this query that the entitlement
   * has not been asked about.
   */
  async votingHistory(council: string, portalUser: any) {
    const cr = await this.require(council, portalUser);
    const rows = await this.tenant.query<any>(council,
      `SELECT v.vote, v.note, r.resolution_no AS "resolutionNo", r.body, r.outcome,
              r.is_confidential AS "isConfidential", r.recorded_at AS "recordedAt",
              ai.item_no AS "itemNo", ai.title AS "itemTitle",
              m.id::text AS "meetingId", m.title AS "meetingTitle", m.meeting_date AS "meetingDate",
              m.agenda_published_at AS "agendaPublishedAt", m.status AS "meetingStatus",
              k.name AS "committeeName",
              property.gov_may_read_pack(m.id, $2) AS "mayReadConfidential",
              (pr.id IS NOT NULL) AS "resolutionIsPublic",
              (pv.id IS NOT NULL) AS "itemIsPublic"
         FROM property.gov_vote v
         JOIN property.gov_resolution r ON r.id = v.resolution_id
         JOIN property.agenda_item ai ON ai.id = r.agenda_item_id
         JOIN property.gov_meeting m ON m.id = r.meeting_id
         LEFT JOIN property.committee k ON k.id = m.committee_id
         LEFT JOIN property.v_public_resolution pr ON pr.id = r.id
         LEFT JOIN property.v_public_agenda_item pv ON pv.id = ai.id
        WHERE v.councillor_id = $1
        ORDER BY m.meeting_date DESC, ai.sort_order LIMIT 500`, [cr.id, cr.customerId]);
    for (const row of rows) {
      const entitled = row.mayReadConfidential === true;
      /* The resolution and its item are withheld separately, because they can
         differ: a public item can carry a confidential resolution, and a closed
         item's resolution is closed with it. */
      const hideResolution = !entitled && !row.resolutionIsPublic;
      const hideTitle = !entitled && !row.itemIsPublic;
      if (hideResolution) { row.body = null; row.outcome = null; }
      if (hideTitle) row.itemTitle = null;
      row.confidentialWithheld = hideResolution || hideTitle;
      row.confidentialWithheldReason = row.confidentialWithheld
        ? (hideResolution && hideTitle
          ? this.withheldReason(row, 'the resolution and the title of the item it was taken on', '', true)
          : this.withheldReason(row, hideResolution ? 'what was resolved' : 'the title of the item you voted on', ''))
        : null;
      /* Their own act, on their own record, whether or not anything is withheld.
         See the note above on why exclusion is explained and not enforced. */
      row.wasExcluded = row.vote === 'excluded';
      row.exclusionNote = row.wasExcluded
        ? 'You are recorded as excluded from this item: a declared interest took you out of the count, so this is not a vote you failed to cast.'
        : null;
      delete row.resolutionIsPublic;
      delete row.itemIsPublic;
    }
    return rows;
  }

  /**
   * This councillor's own declared interests (§11).
   *
   * The declaration is theirs and stays whole: when they declared it, what kind
   * of interest it was, the nature they gave, and what they did about it. What
   * the item they declared against was CALLED is the council's closed business
   * and is withheld unless they may read that meeting's closed session today.
   *
   * ---- THE CONSERVATIVE BRANCH, TAKEN ON PURPOSE --------------------------
   *
   * There is a real argument the other way, and it should be written down so that
   * the next person weighing it knows it was weighed. A councillor who declared
   * an interest in an item plainly knew what that item was at the time: they were
   * in the chamber when it was reached, they recognised their own interest in it,
   * and they said so on the record. Showing them the title afterwards discloses
   * nothing they did not already have.
   *
   * It is still refused, for three reasons, and none of them is timidity.
   *
   *   1. Entitlement in this product is evaluated at READ time, everywhere,
   *      without exception. That is what makes an ended appointment actually end
   *      (migration 0269) and it is what the three disclosure defects in this file
   *      had in common: each of them answered a question about the past instead of
   *      a question about now. An exception carved for interests would be the
   *      fourth instance of the same mistake, in the same file, in the same week.
   *   2. A councillor may have left the committee since, or left the council. The
   *      register does not record what they knew in the chamber, only what they
   *      declared, and "they must have known" is an inference about a person's
   *      memory being made by a service method.
   *   3. A closed item's title is the thing the closure ground exists to protect,
   *      and this response is a list: it is read on a screen, screenshotted,
   *      pasted into an email, and produced in answer to a GIPA application. What
   *      one councillor privately remembers is not what this route publishes.
   *
   * So DO NOT "restore" the title here as a bug fix. If a council genuinely needs
   * a former member to have their own declarations back in full, that is an
   * appointment or a permission, not a hole in this query.
   *
   * The item NUMBER is disclosed, on the same reasoning as the voting history
   * above: it is an ordinal position with no subject matter in it, and without it
   * a councillor cannot tell one of their own declarations from another.
   */
  async myInterests(council: string, portalUser: any) {
    const cr = await this.require(council, portalUser);
    const rows = await this.tenant.query<any>(council,
      `SELECT d.id::text, d.declared_at AS "declaredAt", d.interest_kind AS "interestKind", d.nature,
              d.action_taken AS "actionTaken", ai.item_no AS "itemNo", ai.title AS "itemTitle",
              m.id::text AS "meetingId", m.title AS "meetingTitle", m.meeting_date AS "meetingDate",
              m.agenda_published_at AS "agendaPublishedAt", k.name AS "committeeName",
              property.gov_may_read_pack(m.id, $2) AS "mayReadConfidential",
              (d.agenda_item_id IS NULL OR pv.id IS NOT NULL) AS "itemIsPublic"
         FROM property.gov_interest_declaration d
         JOIN property.gov_meeting m ON m.id = d.meeting_id
         LEFT JOIN property.agenda_item ai ON ai.id = d.agenda_item_id
         LEFT JOIN property.committee k ON k.id = m.committee_id
         LEFT JOIN property.v_public_agenda_item pv ON pv.id = d.agenda_item_id
        WHERE d.councillor_id = $1 ORDER BY d.declared_at DESC LIMIT 300`, [cr.id, cr.customerId]);
    for (const row of rows) {
      const hide = row.mayReadConfidential !== true && !row.itemIsPublic;
      if (hide) row.itemTitle = null;
      row.confidentialWithheld = hide;
      row.confidentialWithheldReason = hide
        ? this.withheldReason(row, 'the title of the item you declared this interest on', '')
        : null;
      delete row.itemIsPublic;
    }
    return rows;
  }

  /**
   * §10, the half that is easy to forget: "From their own Councillor Requests
   * view, a councillor can also see which of their requests have since become
   * the subject of a formal report or resolution."
   *
   * Their own requests only — a councillor request is a service request whose
   * type is kind='councillor', lodged by this councillor's customer record — and
   * the connection is read from property.gov_link, so nothing is duplicated.
   *
   * ============ THE WIDEST OF THE THREE, AND THE MOST ORDINARY ==============
   *
   * This method called require() and nothing else, which is to say it asked "is
   * this row about me" and never "may I read this closed session". The answer to
   * the first question was yes, correctly: it is the councillor's own request.
   * The answer to the second was never asked, so a councillor who was not a
   * member of the committee the answer went to received the full BODY of its
   * confidential resolution and the TITLE of its confidential report, and
   * received them from an agenda that had not been published to anybody at all.
   * Confirmed: the Deputy Mayor, who has never been a member of the Works and
   * Infrastructure Committee, got back the preferred tenderer's name, the
   * contract value and the tender number, on a screen that put a "Confidential"
   * chip beside them.
   *
   * What makes this the worst of the three is that it is not an edge of the
   * model, it IS the model: a councillor asks about a contract, a personnel
   * matter, a legal dispute or a piece of land, and the answer is a report to a
   * committee's closed session. The route whose whole purpose is to tell a
   * councillor what came of their request was therefore the route most likely to
   * be carrying closed-session business, and it was the one route with no
   * entitlement test in it.
   *
   * ---- WHAT IS WITHHELD, AND FROM WHICH RECORD -----------------------------
   *
   * Each of the three link kinds is asked property.gov_may_read_pack about ITS
   * OWN meeting, not about the request's, because one request can become a report
   * to one committee and a resolution of another, and the entitlement is per
   * meeting. A report with no meeting yet is refused, which falls out of the
   * function rather than being coded here: no meeting means no published agenda
   * means no entitlement, and papers reach councillors when the agenda is
   * published.
   *
   *   report      the TITLE goes; the reference, the status and the fact that it
   *               is confidential stay. A councillor is entitled to know that
   *               their request produced a confidential report to a meeting they
   *               cannot read, which is the difference between an answer they
   *               cannot see and no answer at all.
   *   resolution  the BODY and the OUTCOME go. The outcome goes with the body
   *               because "carried" IS part of what was resolved.
   *   action      the TITLE goes where the action springs from closed business.
   *               An action's title is written from the resolution it implements
   *               and routinely repeats it, so leaving it would have reopened the
   *               same hole one join further along.
   *
   * The resolution's number and the action's reference stay, for the reason given
   * on the item number in votingHistory: a citation with no subject matter in it
   * is what lets a councillor ask the governance team about one particular record
   * rather than about "one of the things you are not showing me".
   *
   * ---- WHICH CONFIDENTIALITY PREDICATE EACH ONE USES -----------------------
   *
   * The resolution and the action are judged by the public views of migration
   * 0205, because both have one: property.v_public_resolution and
   * property.v_public_agenda_item re-derive confidentiality from the resolution,
   * the item AND the report rather than trusting a single flag.
   *
   * The report is judged by property.gov_report.is_confidential, and that is not
   * a fourth predicate. A report linked to a councillor request may not be on an
   * agenda at all yet, so there is no view row to consult, and is_confidential on
   * the report is not a second opinion about the report's status: it is the column
   * the three views themselves derive FROM. Using it here reads the same fact from
   * the same place, one step earlier.
   *
   * COST. One property.gov_may_read_pack call per linked report, resolution and
   * action, measured at 0.019 ms. A councillor request has single figures of each,
   * so a full 300-row response is in the low hundreds of calls, a few milliseconds
   * against a query that is already three correlated aggregates deep.
   */
  async requestOutcomes(council: string, portalUser: any) {
    const cr = await this.require(council, portalUser);
    const rows = await this.tenant.query<any>(council,
      `SELECT sr.id::text AS "requestId", sr.reference_number AS reference, sr.description, sr.created_at AS "lodgedAt",
              st.name AS "requestStatus",
              (SELECT json_agg(json_build_object(
                        'reportId', x.id, 'reference', x.reference,
                        'title', CASE WHEN x.withheld THEN NULL ELSE x.title END,
                        'status', x.status, 'isConfidential', x."isConfidential",
                        'meetingId', x."meetingId",
                        'confidentialWithheld', x.withheld,
                        'agendaPublishedAt', x."agendaPublishedAt", 'committeeName', x."committeeName")
                      ORDER BY x."createdAt")
                 FROM (SELECT r.id::text AS id, r.reference, r.title, r.status, r.created_at AS "createdAt",
                              r.is_confidential AS "isConfidential", r.meeting_id::text AS "meetingId",
                              mm.agenda_published_at AS "agendaPublishedAt", kk.name AS "committeeName",
                              (r.is_confidential
                                 AND NOT property.gov_may_read_pack(r.meeting_id, $2)) AS withheld
                         FROM property.gov_link l
                         JOIN property.gov_report r ON r.id = l.source_id
                         LEFT JOIN property.gov_meeting mm ON mm.id = r.meeting_id
                         LEFT JOIN property.committee kk ON kk.id = mm.committee_id
                        WHERE l.source_kind='report' AND l.entity_code='councillor_request'
                          AND l.record_id = sr.id) x) AS reports,
              (SELECT json_agg(json_build_object(
                        'resolutionId', x.id, 'resolutionNo', x."resolutionNo",
                        'body', CASE WHEN x.withheld THEN NULL ELSE x.body END,
                        'outcome', CASE WHEN x.withheld THEN NULL ELSE x.outcome END,
                        'isConfidential', x."isConfidential",
                        'meetingId', x."meetingId", 'meetingDate', x."meetingDate",
                        'confidentialWithheld', x.withheld,
                        'agendaPublishedAt', x."agendaPublishedAt", 'committeeName', x."committeeName")
                      ORDER BY x."recordedAt")
                 FROM (SELECT res.id::text AS id, res.resolution_no AS "resolutionNo", res.body, res.outcome,
                              res.is_confidential AS "isConfidential", res.recorded_at AS "recordedAt",
                              mm.id::text AS "meetingId", mm.meeting_date AS "meetingDate",
                              mm.agenda_published_at AS "agendaPublishedAt", kk.name AS "committeeName",
                              (pr.id IS NULL
                                 AND NOT property.gov_may_read_pack(res.meeting_id, $2)) AS withheld
                         FROM property.gov_link l
                         JOIN property.gov_resolution res ON res.id = l.source_id
                         JOIN property.gov_meeting mm ON mm.id = res.meeting_id
                         LEFT JOIN property.committee kk ON kk.id = mm.committee_id
                         LEFT JOIN property.v_public_resolution pr ON pr.id = res.id
                        WHERE l.source_kind='resolution' AND l.entity_code='councillor_request'
                          AND l.record_id = sr.id) x) AS resolutions,
              (SELECT json_agg(json_build_object(
                        'actionId', x.id, 'reference', x.reference,
                        'title', CASE WHEN x.withheld THEN NULL ELSE x.title END,
                        'status', x.status, 'dueDate', x."dueDate", 'assignedTo', x."assignedTo",
                        'confidentialWithheld', x.withheld,
                        'agendaPublishedAt', x."agendaPublishedAt", 'committeeName', x."committeeName")
                      ORDER BY x."createdAt")
                 FROM (SELECT a.id::text AS id, a.reference, a.title, a.status, a.due_date AS "dueDate",
                              a.created_at AS "createdAt",
                              trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "assignedTo",
                              mm.agenda_published_at AS "agendaPublishedAt", kk.name AS "committeeName",
                              (NOT property.gov_may_read_pack(a.meeting_id, $2)
                                 AND ((a.agenda_item_id IS NOT NULL AND pv.id IS NULL)
                                   OR (a.resolution_id IS NOT NULL AND pr.id IS NULL))) AS withheld
                         FROM property.gov_link l
                         JOIN property.gov_action a ON a.id = l.source_id
                         JOIN property.employee e ON e.id = a.assigned_employee_id
                         LEFT JOIN property.gov_meeting mm ON mm.id = a.meeting_id
                         LEFT JOIN property.committee kk ON kk.id = mm.committee_id
                         LEFT JOIN property.v_public_agenda_item pv ON pv.id = a.agenda_item_id
                         LEFT JOIN property.v_public_resolution pr ON pr.id = a.resolution_id
                        WHERE l.source_kind='action' AND l.entity_code='councillor_request'
                          AND l.record_id = sr.id) x) AS actions
         FROM property.service_request sr
         JOIN property.sr_request_type t ON t.id = sr.type_id AND t.kind = 'councillor'
         LEFT JOIN property.sr_status st ON st.id = sr.status_id
         JOIN property.councillor me ON me.id = $1 AND me.customer_id = sr.customer_id
        WHERE sr.deleted_at IS NULL
        ORDER BY sr.created_at DESC LIMIT 300`, [cr.id, cr.customerId]);
    /* The withholding itself is done in the database, so the string never leaves
       it. What is left here is the sentence, because the wording of a refusal
       belongs in one place in TypeScript and the rule belongs in one place in SQL,
       which is the split this service has made since migration 0269. */
    const say = (o: any, subject: string) => {
      if (!o) return;
      o.confidentialWithheld = o.confidentialWithheld === true;
      o.confidentialWithheldReason = o.confidentialWithheld ? this.withheldReason(o, subject, '') : null;
      delete o.agendaPublishedAt;
      delete o.committeeName;
    };
    for (const row of rows) {
      for (const rep of (row.reports || [])) say(rep, 'the title of the report');
      for (const res of (row.resolutions || [])) say(res, 'what was resolved');
      for (const act of (row.actions || [])) say(act, 'what the action requires');
    }
    return rows;
  }

  /**
   * ONE DOCUMENT, OPENED FOR DELIVERY.
   *
   * ============ THIS ROUTE ASKS THE ENTITLEMENT ITSELF, AND WHY ==============
   *
   * It would be easy to argue that it does not have to: the only way a councillor
   * learns an attachment id is from a pack they were entitled to, so the id is
   * already evidence of entitlement. That argument is exactly the one the
   * adversarial pass found three times in this file — requestOutcomes,
   * votingHistory and myInterests each answered a question about the PAST
   * ("is this row about me", "did I vote on this") in place of the question about
   * NOW ("may I read this closed session today"). An id in a URL is the same
   * mistake in its purest form: it is a fact about a read that happened, and it is
   * durable, and it will still be in somebody's browser history and somebody's
   * notes long after the appointment that produced it has ended.
   *
   * So property.gov_may_read_pack is asked here, on this request, about the
   * meeting the attachment's own report belongs to. The consequence is the
   * promise migration 0269 makes: a link that worked this morning stops working
   * this afternoon because a date moved in property.committee_member, with nobody
   * revoking anything and nothing to expire. db/governancetest.js proves it by
   * reading an attachment, moving ONLY the end date of the appointment, and
   * reading it again.
   *
   * THE MEETING IS DERIVED FROM THE ATTACHMENT, NEVER TAKEN FROM THE CALLER.
   * The route carries the attachment id and nothing else, so there is no meeting
   * id in the request for a caller to pair a confidential document with a
   * friendlier meeting. The report says which meeting it is for, and that is the
   * meeting the entitlement is asked about. A report attached to no meeting at
   * all is refused by the function rather than by a branch here: no meeting means
   * no published agenda means no entitlement.
   *
   * WHAT A NON-MEMBER GETS, AND WHY IT IS THE SAME TEST THE SECTIONS GET.
   * The same function the list asked, property.gov_report_attachments_are_public
   * (migration 0274), because a download route that judged confidentiality
   * differently from the list it was linked from is a hole with a different URL.
   * See the long note at the top of this file, and that migration's header, for
   * why a report with a confidential annexure has attachments nobody can
   * classify and what is done about it.
   *
   * THE ORDER IS THE PRIVACY BOUNDARY, as it is on every other download path in
   * this product. This method reads METADATA only: the row is selected without
   * its `content` column, so nothing is fetched from a bytea, a share or a bucket
   * until require(), the entitlement and the public test have all been satisfied.
   * `body()` is a thunk and the controller calls it afterwards.
   *
   * NOTHING IS READ TWICE AND NO FOURTH PEEK IS WRITTEN.
   * AttachmentStorageService.openStored is the one decision about where bytes
   * live: it streams a share or a bucket, bounds a database blob from the
   * recorded size BEFORE fetching it, and reads a sealed envelope whole because
   * AES-GCM is not authenticated until the final block. A file shorter than the
   * 45-byte envelope header is its problem and is already solved there.
   */
  async packAttachment(council: string, portalUser: any, attachmentId: string): Promise<{
    fileName: string; contentType: string; byteSize: number; body: () => Promise<BlobDelivery>;
  }> {
    const cr = await this.require(council, portalUser);
    this.compliance.assertId(attachmentId, 'document');
    const a = (await this.tenant.query<any>(council,
      `SELECT a.file_name AS "fileName", a.mime_type AS "contentType", a.byte_size AS "byteSize",
              a.storage, a.storage_path AS "storagePath",
              m.agenda_published_at AS "agendaPublishedAt", m.status AS "meetingStatus",
              k.name AS "committeeName",
              property.gov_may_read_pack(r.meeting_id, $2) AS "mayReadConfidential",
              property.gov_report_attachments_are_public(r.id) AS "reportPublic"
         FROM property.attachment a
         JOIN property.gov_report r ON r.id = a.record_id
         LEFT JOIN property.gov_meeting m ON m.id = r.meeting_id
         LEFT JOIN property.committee k ON k.id = m.committee_id
        WHERE a.id = $1 AND a.entity_code = 'gov_report'`, [attachmentId, cr.customerId]))[0];
    /* Not found rather than refused, for an id that is not a report attachment at
       all. This route serves the governance module's own files and nothing else:
       an id from the customer register, a development application or an HR file
       reaches a WHERE clause that does not match it, and the answer must not
       distinguish "that file is not ours" from "that file does not exist". */
    if (!a) throw new NotFoundException('That document could not be found.');

    const entitled = a.mayReadConfidential === true;
    if (!entitled && a.reportPublic !== true) {
      throw new ForbiddenException(
        this.withheldReason(a, 'the documents attached to this report', '', true));
    }

    const ref = { council, table: 'property.attachment', column: 'content', rowKey: attachmentId };
    const size = Number(a.byteSize || 0);
    return {
      fileName: a.fileName as string,
      contentType: a.contentType as string,
      byteSize: size,
      body: (): Promise<BlobDelivery> => this.storage.openStored(
        ref, a.storage, a.storagePath, size,
        async () => (await this.tenant.query<any>(council,
          `SELECT content FROM property.attachment WHERE id=$1`, [attachmentId]))[0]?.content ?? null),
    };
  }
}

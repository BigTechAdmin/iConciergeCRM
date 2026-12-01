import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { BrandService } from '../brand/brand.service';
import { NotificationsService } from '../notifications/notifications.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { printTheme } from '../common/print-theme';
import { ComplianceService } from './compliance.service';
import { StaffAuthorityService, Actor } from './staff-authority.service';
import { renderBusinessPaper, PrintDoc, PrintItem } from './governance-print';

/* =============================================================================
 * Publishing, the public decision register, and recordkeeping capture.
 *
 * ---- THE CONFIDENTIAL SPLIT, IN CODE ---------------------------------------
 * Every method in this file that produces something the public can see reads
 * from one of the three views created in migration 0205 — v_public_agenda_item,
 * v_public_resolution, v_public_minute_item. There is not one `is_confidential =
 * false` in this file, and there must never be one, because the moment the rule
 * is written in two places it is a rule that can be right in one of them.
 *
 * The confidential business paper is the same renderer over the FULL item list
 * and is reachable only with governance.confidential.
 *
 * ---- OPENTEXT CONTENT MANAGER (§10) ----------------------------------------
 * Read the note in migration 0205 first. In short: the capture queue, the
 * classification / container / access-control mapping and the state machine are
 * built; the wire call to a Content Manager instance is not, because there is no
 * instance to test it against and a council install has no internet. What this
 * code guarantees is that the failure is VISIBLE — a capture row is written for
 * every artefact at publication, whether or not anything is configured, and it
 * sits in a queue somebody can be shown with the reason written on it.
 *
 * ---- NOTIFICATION -----------------------------------------------------------
 * Councillors are notified through NotificationsService.notifyCustomer, the same
 * path a resident's service-request update takes — which means consent is
 * checked, a delivery row is written, and their channel choices mean the same
 * thing here as everywhere else. A councillor with no customer record simply is
 * not reachable, and the response says how many were.
 * ===========================================================================*/

const CAPTURE_QUEUE = 'governance.records.capture';

@Injectable()
export class PublishingService implements OnModuleInit {
  private readonly log = new Logger('GovernancePublishing');

  constructor(
    private readonly tenant: TenantService,
    private readonly compliance: ComplianceService,
    private readonly authority: StaffAuthorityService,
    private readonly brand: BrandService,
    private readonly notifications: NotificationsService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(CAPTURE_QUEUE, async ({ council, payload }) => this.runCapture(council, payload?.captureId));
  }

  // =========================================================================
  //  Publishing the agenda (§7)
  // =========================================================================
  async publishAgenda(council: string, actor: Actor, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    const employeeId = this.authority.requireEmployee(actor);
    const result = await this.tenant.withUser(council, actor.userId, async (c) => {
      const m = (await c.query(
        `SELECT m.id::text, m.title, m.reference, m.meeting_date AS "meetingDate", m.status,
                m.agenda_published_at AS "agendaPublishedAt", m.agenda_due_by AS "agendaDueBy",
                m.notice_given_at AS "noticeGivenAt"
           FROM property.gov_meeting m WHERE m.id=$1 FOR UPDATE`, [meetingId])).rows[0];
      if (!m) throw new NotFoundException('That meeting could not be found.');
      const counts = (await c.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE is_confidential)::int AS confidential
           FROM property.agenda_item WHERE meeting_id=$1 AND status <> 'withdrawn'`, [meetingId])).rows[0];
      if (!Number(counts.total)) throw new BadRequestException('There is nothing on this agenda to publish. Compile it first.');

      await c.query(
        `UPDATE property.gov_meeting
            SET agenda_published_at = coalesce(agenda_published_at, now()), agenda_published_by = $2,
                notice_given_at = coalesce(notice_given_at, now()),
                status = CASE WHEN status IN ('planned','agenda_draft') THEN 'agenda_published' ELSE status END
          WHERE id = $1`, [meetingId, actor.userId]);

      const publicItems = Number((await c.query(
        `SELECT count(*)::int n FROM property.v_public_agenda_item WHERE meeting_id=$1`, [meetingId])).rows[0].n);

      for (const [artefact, visibility, n] of [
        ['agenda', 'public', publicItems],
        ['business_paper', 'public', publicItems],
        ...(Number(counts.confidential) ? [['business_paper', 'confidential', Number(counts.total)] as const] : []),
      ] as Array<[string, string, number]>) {
        await c.query(
          `INSERT INTO property.gov_publication (meeting_id, artefact, visibility, published_by, published_by_employee_id, item_count)
           VALUES ($1,$2,$3,$4,$5,$6)`, [meetingId, artefact, visibility, actor.userId, employeeId, n]);
      }
      const captures = await this.queueCaptures(c, meetingId, 'agenda');
      return { meeting: m, total: Number(counts.total), confidential: Number(counts.confidential), publicItems, captures };
    });

    const notified = await this.notifyCouncillors(council, meetingId,
      `Agenda published — ${result.meeting.title}`,
      `The agenda for ${result.meeting.title} on ${result.meeting.meetingDate} has been published${result.confidential ? `, including ${result.confidential} confidential item${result.confidential === 1 ? '' : 's'} in the closed session` : ''}.`);
    for (const id of result.captures) await this.jobs.enqueue(council, CAPTURE_QUEUE, { captureId: id }, { dedupeKey: `gov-capture:${id}` });
    return {
      ok: true, publishedItems: result.publicItems, confidentialItems: result.confidential,
      councillorsNotified: notified.sent, councillorsUnreachable: notified.unreachable,
      // Not a failure: the councillors who are not members of this committee.
      // Reported so the officer can check the number is the one they expected.
      councillorsNotEntitled: notified.notEntitled,
      recordsCaptureQueued: result.captures.length,
    };
  }

  // =========================================================================
  //  Publishing the minutes (§9), first time and every time after
  // =========================================================================
  /**
   * Publish the minutes — or re-publish them carrying corrections.
   *
   * As shipped this refused a second call outright, which combined with a live
   * public view to produce the module's worst defect: a published minute could
   * be edited, the edit was public immediately, and there was no publication
   * record of it and no way to make one. Migration 0206 splits the wording in
   * two (`body`, the working copy; `published_body`, what the public reads) and
   * this method is now the ONLY thing that ever writes the second one.
   *
   * So the rule is symmetrical and short: an amendment is not public until it is
   * published here, and publishing here always leaves a gov_publication row. The
   * public record and the audit trail cannot disagree, because the same act
   * writes both.
   *
   * A second call with nothing corrected is still refused — a publication record
   * for a publication that changed nothing is noise in exactly the register a
   * council would later be reading carefully.
   */
  async publishMinutes(council: string, actor: Actor, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    const employeeId = this.authority.requireEmployee(actor);
    const result = await this.tenant.withUser(council, actor.userId, async (c) => {
      const mn = (await c.query(
        `SELECT mn.id::text, mn.status, mn.published_at AS "publishedAt", m.title, m.meeting_date AS "meetingDate"
           FROM property.gov_minutes mn JOIN property.gov_meeting m ON m.id = mn.meeting_id
          WHERE mn.meeting_id=$1 FOR UPDATE OF mn`, [meetingId])).rows[0];
      if (!mn) throw new NotFoundException('No minutes have been prepared for that meeting.');

      const republish = !!mn.publishedAt;
      const pending = (await c.query(
        `SELECT mi.id::text, mi.item_no AS "itemNo", mi.title FROM property.gov_minute_item mi
          WHERE mi.minutes_id=$1 AND mi.pending_amendment ORDER BY mi.sort_order`, [mn.id])).rows;
      if (republish) {
        if (mn.status === 'confirmed') {
          throw new ConflictException('Those minutes were confirmed by the council and are final. A correction after confirmation is made by resolution at a later meeting, not by re-publishing this record.');
        }
        if (!pending.length) {
          throw new ConflictException('Those minutes have already been published, and nothing has been corrected since.');
        }
      }

      // §8.1's hard rule, enforced at the last possible moment: an AI draft that
      // no governance officer has confirmed cannot leave the building.
      const unconfirmed = (await c.query(
        `SELECT item_no AS "itemNo", title FROM property.gov_minute_item
          WHERE minutes_id=$1 AND ai_draft IS NOT NULL AND confirmed_at IS NULL ORDER BY sort_order`, [mn.id])).rows;
      if (unconfirmed.length) {
        throw new ConflictException({
          code: 'AI_DRAFT_UNCONFIRMED',
          message: `${unconfirmed.length} item${unconfirmed.length === 1 ? ' still carries an AI-drafted wording that has' : 's still carry AI-drafted wording that has'} not been reviewed and confirmed by a governance officer: ${unconfirmed.map((u: any) => `${u.itemNo || ''} ${u.title}`.trim()).join('; ')}. A draft is never published automatically.`,
          items: unconfirmed,
        });
      }

      // THE ONE WRITE TO THE PUBLIC WORDING. Everything the public reads comes
      // through property.v_public_minute_item, which reads published_body, which
      // is written here and nowhere else in the codebase.
      const releasedItems = (await c.query(
        `UPDATE property.gov_minute_item
            SET published_body = body, published_body_at = now(), pending_amendment = false, updated_at = now()
          WHERE minutes_id = $1 AND (published_body IS DISTINCT FROM body OR published_body IS NULL)
          RETURNING id`, [mn.id])).rowCount || 0;

      await c.query(
        `UPDATE property.gov_minutes SET status='published', published_at=coalesce(published_at, now()), published_by=$2 WHERE id=$1`,
        [mn.id, actor.userId]);
      await c.query(
        `UPDATE property.gov_meeting SET minutes_published_at=coalesce(minutes_published_at, now()),
                status = CASE WHEN status IN ('closed','in_progress','agenda_published') THEN 'minutes_published' ELSE status END
          WHERE id=$1`, [meetingId]);

      // THE DECISION REGISTER (§9, §3.9): every non-confidential resolution
      // becomes public the moment the minutes are. `published_at` is set only
      // where the resolution is not confidential; the view then re-derives
      // confidentiality from the item and the report anyway.
      const published = (await c.query(
        `UPDATE property.gov_resolution SET published_at = now()
          WHERE meeting_id=$1 AND published_at IS NULL AND is_confidential = false
          RETURNING id`, [meetingId])).rowCount || 0;

      const publicCount = Number((await c.query(
        `SELECT count(*)::int n FROM property.v_public_minute_item WHERE minutes_id=$1`, [mn.id])).rows[0].n);
      const confidentialCount = Number((await c.query(
        `SELECT count(*)::int n FROM property.gov_minute_item WHERE minutes_id=$1 AND is_confidential`, [mn.id])).rows[0].n);

      // THE PUBLICATION RECORD. On a re-publication it names the corrections it
      // released, so "what changed, when did the public see it, and on whose
      // authority" is answerable from this one row plus the amendments it stamps.
      const note = republish
        ? `Amended minutes. ${pending.length} item${pending.length === 1 ? '' : 's'} corrected since the previous publication: ${pending.map((p: any) => `${p.itemNo || ''} ${p.title}`.trim()).join('; ')}.`
        : null;
      const pub = (await c.query(
        `INSERT INTO property.gov_publication
           (meeting_id, artefact, visibility, published_by, published_by_employee_id, item_count, is_amendment, note)
         VALUES ($1,'minutes','public',$2,$3,$4,$5,$6) RETURNING id::text`,
        [meetingId, actor.userId, employeeId, publicCount, republish, note])).rows[0];
      if (confidentialCount) {
        await c.query(
          `INSERT INTO property.gov_publication
             (meeting_id, artefact, visibility, published_by, published_by_employee_id, item_count, is_amendment, note)
           VALUES ($1,'minutes','confidential',$2,$3,$4,$5,$6)`,
          [meetingId, actor.userId, employeeId, confidentialCount, republish, note]);
      }
      // Every amendment now has a publication behind it, by id. This is the join
      // that makes the guarantee checkable rather than merely intended.
      const releasedAmendments = (await c.query(
        `UPDATE property.gov_minute_amendment SET published_at = now(), publication_id = $2
          WHERE minutes_id = $1 AND published_at IS NULL RETURNING id`, [mn.id, pub.id])).rowCount || 0;

      // Publication is a version in its own right. §9 asks for "full version
      // history" across the draft → confirmed workflow, and the moment the
      // minutes left the building is exactly the moment somebody will later want
      // to be able to point at.
      const versionNo = Number((await c.query(
        `UPDATE property.gov_minutes SET version_no = version_no + 1 WHERE id=$1 RETURNING version_no`, [mn.id])).rows[0].version_no);
      await c.query(
        `INSERT INTO property.gov_minutes_version (minutes_id, version_no, reason, snapshot, created_by)
         SELECT $1, $2, $4,
                jsonb_build_object('items', coalesce(jsonb_agg(jsonb_build_object(
                  'itemNo', mi.item_no, 'title', mi.title, 'body', mi.body,
                  'isConfidential', mi.is_confidential, 'source', mi.source) ORDER BY mi.sort_order), '[]'::jsonb)), $3
           FROM property.gov_minute_item mi WHERE mi.minutes_id = $1`,
        [mn.id, versionNo, actor.userId,
         republish ? `amended minutes published — ${releasedAmendments} correction${releasedAmendments === 1 ? '' : 's'} released to the public` : 'published as draft minutes']);

      const captures = await this.queueCaptures(c, meetingId, 'minutes');
      return {
        title: mn.title, meetingDate: mn.meetingDate, published, publicCount, confidentialCount, captures,
        republish, releasedItems, releasedAmendments, correctedItems: pending,
      };
    });

    const notified = await this.notifyCouncillors(council, meetingId,
      result.republish ? `Amended minutes published — ${result.title}` : `Draft minutes published — ${result.title}`,
      result.republish
        ? `The minutes of ${result.title} (${result.meetingDate}) have been re-published with ${result.releasedAmendments} correction${result.releasedAmendments === 1 ? '' : 's'}. Each correction is on the record with its reason and the previous wording.`
        : `The draft minutes of ${result.title} (${result.meetingDate}) have been published. They will be put to the next meeting for confirmation.`);
    for (const id of result.captures) await this.jobs.enqueue(council, CAPTURE_QUEUE, { captureId: id }, { dedupeKey: `gov-capture:${id}` });
    return {
      ok: true, publicItems: result.publicCount, confidentialItems: result.confidentialCount,
      decisionsPublished: result.published, councillorsNotified: notified.sent,
      councillorsNotEntitled: notified.notEntitled,
      recordsCaptureQueued: result.captures.length,
      amended: result.republish, amendmentsPublished: result.releasedAmendments,
      itemsReleased: result.releasedItems,
    };
  }

  /**
   * Councillors are people in the customer register (§10, migration 0157), so
   * they are reached through the existing notification system.
   *
   * ONLY THE COUNCILLORS ENTITLED TO THE PACK ARE TOLD IT IS READY, and the test
   * for that is property.gov_may_read_pack, the same function the councillor's
   * pack route and meeting list use (migration 0269). Before that function
   * existed this notified every councillor with is_active, with no term check and
   * no committee test at all, so nine people were told that a committee's
   * confidential papers were ready and four of them could actually read them.
   * Telling somebody a closed session pack is ready that they then cannot open is
   * worse than not telling them: it reads as a fault in the system, and the
   * governance team spends the evening explaining that it is not one.
   *
   * The rule is evaluated per councillor rather than pushed into the WHERE clause
   * so that the response can report how many were NOT entitled. A governance
   * officer publishing a committee agenda ought to be able to see that four of
   * nine were notified and satisfy themselves that four was the right number.
   */
  private async notifyCouncillors(council: string, meetingId: string, title: string, body: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT cr.id::text, cr.full_name AS name, cr.customer_id::text AS "customerId",
              property.gov_may_read_pack($1, cr.customer_id) AS entitled
         FROM property.councillor cr WHERE cr.is_active`, [meetingId]);
    let sent = 0, unreachable = 0, notEntitled = 0;
    for (const r of rows) {
      if (!r.entitled) { notEntitled++; continue; }
      if (!r.customerId) { unreachable++; continue; }
      const res: any = await this.notifications.notifyCustomer(council, {
        customerId: r.customerId, categoryCode: 'general', title, body,
        linkScreen: 'meeting', linkParams: { meetingId },
        moduleCode: 'governance', sourceRecordId: meetingId,
      });
      if (res?.sent) sent++; else unreachable++;
    }
    return { sent, unreachable, notEntitled, councillors: rows.length };
  }

  /* ===========================================================================
   * RE-POINTING A PUBLISHED MEETING AT A DIFFERENT COMMITTEE MOVES ITS PAPERS,
   * AND THE PEOPLE ON BOTH SIDES OF THAT ARE NOW TOLD.
   *
   * WHAT WAS WRONG. MeetingService.update gates a committee change on
   * governance.confidential, demands a reason once the agenda is published, writes
   * that reason to the publication history, and reports lostAccess / gainedAccess
   * so the officer knows how many people to ring. Nobody was told anything
   * automatically. Publishing an agenda notifies the entitled councillors through
   * this same fan-out; moving the papers from one set of councillors to another is
   * the same event happening to two sets at once, and it went out silently.
   *
   * WHO IS IN EACH SET IS NOT COUNTED HERE, and that matters. The two sets are
   * computed by MeetingService from property.gov_may_read_pack itself, once before
   * the UPDATE and once after it inside the same transaction, so the diff is the
   * ENTITLEMENT's own answer rather than a membership count that looks like it.
   * That picks up the Mayor arriving or leaving ex officio, which a count over
   * property.committee_member never would.
   *
   * ================= WHAT EACH MESSAGE MAY TRUTHFULLY SAY ====================
   *
   * NEITHER CARRIES CONFIDENTIAL CONTENT. No item title, no closure ground, no
   * count of closed items, and above all NOT THE OFFICER'S REASON. The reason is
   * free text written by a governance officer about why the papers moved, and the
   * honest ones say things like "the tender belongs to Works" — it is a record for
   * the publication history, where it is read by people who may read the business
   * itself, and it is not a sentence to push to nine phones.
   *
   * THE ONE TO SOMEBODY WHO HAS LOST ACCESS names only what they may still read.
   * That set is not empty: a serving councillor who is not a member of the
   * committee still sees the meeting listed, with its PUBLIC agenda and a sentence
   * naming the committee (migration 0269, ruling 2), and the meeting's title, date
   * and committee are the public notice of it. So the notice says the meeting has
   * moved, which committee it has moved to, that its confidential business is no
   * longer part of their papers, that the meeting and its public agenda are still
   * there, and who to ask. Nothing in that is a thing they may no longer read: it
   * is the same information CouncillorService.withheldReason already gives them
   * the next time they open the meeting, arriving earlier.
   *
   * THE ONE TO SOMEBODY WHO HAS GAINED ACCESS says there are papers for them, and
   * where. It deliberately does not summarise what is in the pack: "there is a
   * confidential tender item" is exactly the sentence a notification must not
   * carry, because a notification is delivered to an email inbox and a lock
   * screen (see lockScreenPayload in push.service.ts).
   *
   * ============ WHY THIS IS CONSENT-CHECKED AND NOT AN EXEMPTION =============
   *
   * ALWAYS_DELIVERED in notification-channels.ts is an enumerated list of three
   * keys, and the case for adding a fourth was weighed rather than waved away.
   *
   * The argument FOR was real: a councillor turning up to a meeting they think
   * they have papers for is a worse outcome than a resident missing a bin-day
   * notice, and the office carries duties a preference switch did not create.
   *
   * It is still consent-checked, for four reasons.
   *
   *   1. WHAT THE EXEMPTION IS FOR. Its three members are a tax invoice, a
   *      statement and a dunning notice: the council asking for money it is owed,
   *      which nobody subscribed to and therefore cannot unsubscribe from. That is
   *      the whole of the stated principle. A councillor's papers are the
   *      opposite — this is the same fan-out, on the same category, that already
   *      tells them an agenda has been published, and that one is switchable. An
   *      exemption would make the CORRECTION louder than the publication it
   *      corrects.
   *   2. IT WOULD BE A COUNCILLOR'S OWN CHOICE BEING OVERRIDDEN. The recipient is
   *      a resident of their own council who has been through their own account's
   *      notification preferences and switched something off. Overriding that
   *      because they also hold office is a decision about a person, not about a
   *      record, and this product does not have a "your preferences do not apply
   *      to you" tier.
   *   3. THE OFFICER IS ALREADY THE BACKSTOP, AND IS TOLD SO BY NUMBER. The gate
   *      demands a reason precisely because "neither set is told"; this fan-out
   *      answers with how many were notified and how many were NOT reached, for
   *      each direction, so "who do I ring" is answerable from the response. A
   *      councillor who has switched notifications off counts as unreachable
   *      here, deliberately and by the same name as one with no customer record,
   *      because the officer's next step is identical either way.
   *   4. THE PACK ITSELF NEVER LIES. Entitlement is re-decided on every read, so
   *      the meeting list and the pack tell a councillor the truth the moment they
   *      look, with the sentence naming the committee. The notification is an
   *      early warning, not the record.
   *
   * Both events ARE in the message catalogue (db/seed/0122), so a council can
   * write its own wording for them and see them on the Notices to Residents
   * screen. That is the thing a council actually asks for here, and it is
   * available without exempting anybody from their own preferences.
   * ========================================================================= */
  /**
   * Tell the two sets of councillors that a published meeting's committee moved.
   *
   * `lost` and `gained` are customer ids, already computed from
   * property.gov_may_read_pack on both sides of the write. Nothing here re-decides
   * entitlement, and nothing here is allowed to: by the time this runs the write
   * has committed, so a second evaluation would answer about the new committee for
   * both sets and the people who lost access would be told they had gained it.
   */
  async notifyCommitteeMove(council: string, meetingId: string, m: {
    title: string; meetingDate: string; toName: string | null; lost: string[]; gained: string[];
  }) {
    const when = m.meetingDate ? new Date(m.meetingDate).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
    const to = m.toName || 'the whole council';
    const merge = { meetingTitle: m.title, meetingDate: when, committeeName: to };
    /* A committee meeting's title usually ALREADY carries its date — the seeded
       ones read "Works and Infrastructure Committee, 23 September 2026" and a
       council's own naming does the same — and "…, 23 September 2026 on 23
       September 2026" is how a notice announces that a machine wrote it. So the
       date is added only when the title does not already say it. The merge value is
       offered unconditionally, because a council writing its own wording places the
       date where it wants it and does not need this guess. */
    const dated = when && !String(m.title || '').includes(when) ? ` on ${when}` : '';
    const fan = async (customerIds: string[], eventKey: string, title: string, body: string) => {
      let sent = 0, unreachable = 0;
      for (const customerId of customerIds) {
        const res: any = await this.notifications.notifyCustomer(council, {
          customerId, categoryCode: 'general', title, body,
          linkScreen: 'meeting', linkParams: { meetingId },
          moduleCode: 'governance', sourceRecordId: meetingId, eventKey, merge,
        });
        if (res?.sent) sent++; else unreachable++;
      }
      return { sent, unreachable };
    };

    const gained = await fan(m.gained, 'governance.committee_papers_gained',
      `Committee papers are now yours — ${m.title}`,
      `${m.title}${dated} is now a meeting of ${to}, and you are a member of it. Its confidential `
      + 'business is part of your papers from now on, and the pack is in your meeting list.');

    const lost = await fan(m.lost, 'governance.committee_papers_lost',
      `This meeting has moved to another committee — ${m.title}`,
      `${m.title}${dated} is now a meeting of ${to}. You are not a member of that committee, so its `
      + 'confidential business is no longer part of your papers. The meeting and its public agenda are still in your '
      + 'meeting list. Ask the governance team if you believe you should be a member.');

    return {
      gainedNotified: gained.sent, lostNotified: lost.sent,
      unreachable: gained.unreachable + lost.unreachable,
    };
  }

  // =========================================================================
  //  The printed artefacts
  // =========================================================================
  /**
   * The business paper. `variant` decides which item list is used, and the two
   * lists come from different places on purpose: the public one from the view,
   * the confidential one from the table. A caller cannot ask for the public
   * paper and be handed a confidential item, because the public paper is not
   * built from a filter over everything — it is built from the view that defines
   * what public means.
   */
  async businessPaper(council: string, meetingId: string, variant: 'public' | 'confidential', kind: 'Business Paper' | 'Agenda' | 'Minutes' = 'Business Paper'): Promise<string> {
    this.compliance.assertId(meetingId, 'meeting');
    const m = (await this.tenant.query<any>(council,
      `SELECT m.id::text, m.reference, m.title, m.meeting_date AS "meetingDate",
              to_char(m.start_time,'HH24:MI') AS "startTime", m.location, m.status,
              m.notice_given_at AS "noticeGivenAt", m.quorum_required AS "quorumRequired",
              m.recording_url AS "recordingUrl", m.agenda_published_at AS "agendaPublishedAt",
              m.minutes_published_at AS "minutesPublishedAt", mt.name AS "meetingTypeName"
         FROM property.gov_meeting m JOIN property.meeting_type mt ON mt.id=m.meeting_type_id
        WHERE m.id=$1`, [meetingId]))[0];
    if (!m) throw new NotFoundException('That meeting could not be found.');
    const b = await this.brand.get(council);
    const T = printTheme(b.tokens);
    const order = await this.tenant.query<any>(council,
      `SELECT DISTINCT ON (code) code, label, sort_order FROM property.agenda_section
        WHERE is_active ORDER BY code, (meeting_type_id IS NOT NULL) DESC`);
    const labels = new Map(order.map((s: any) => [s.code, s.label]));

    let items: PrintItem[] = [];
    if (kind === 'Minutes') {
      // The two variants read two different columns on purpose. The public paper
      // comes from the view, so it carries `published_body` — the wording that
      // actually went out. The confidential/staff paper is the WORKING copy
      // (`mi.body`), because a governance officer has to be able to print the
      // draft minutes before anything is published and to read a correction they
      // have made but not yet released. See migration 0206.
      const rows = variant === 'public'
        ? await this.tenant.query<any>(council,
            `SELECT item_no AS "itemNo", title, body, sort_order AS "sortOrder"
               FROM property.v_public_minute_item WHERE meeting_id=$1 ORDER BY sort_order`, [meetingId])
        : await this.tenant.query<any>(council,
            `SELECT mi.item_no AS "itemNo", mi.title, mi.body, mi.sort_order AS "sortOrder",
                    mi.is_confidential AS "isConfidential", r.resolution_no AS "resolutionNo"
               FROM property.gov_minute_item mi
               JOIN property.gov_minutes mn ON mn.id = mi.minutes_id
               LEFT JOIN property.gov_resolution r ON r.id = mi.resolution_id
              WHERE mn.meeting_id=$1 ORDER BY mi.sort_order`, [meetingId]);
      items = rows.map((r: any) => ({ ...r, sectionLabel: null }));
    } else {
      const rows = variant === 'public'
        ? await this.tenant.query<any>(council,
            `SELECT v.id::text, v.item_no AS "itemNo", v.title, v.summary, v.section_code AS "sectionCode",
                    v.recording_offset_seconds AS "recordingOffsetSeconds", v.report_id::text AS "reportId",
                    false AS "isConfidential", null::text AS "closureGroundCode", null::text AS "closureWording",
                    ou.name AS "department", r.reference AS "reportReference",
                    trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "authorName",
                    p.title AS "authorPosition", false AS "isLateItem",
                    null::text AS "lateExceptionReason", null::text AS "lateExceptionApprover"
               FROM property.v_public_agenda_item v
               LEFT JOIN property.gov_report r ON r.id = v.report_id
               LEFT JOIN property.org_unit ou ON ou.id = r.directorate_org_unit_id
               LEFT JOIN property.employee e ON e.id = r.author_employee_id
               LEFT JOIN property.position p ON p.id = e.position_id
              WHERE v.meeting_id=$1 ORDER BY v.sort_order`, [meetingId])
        : await this.tenant.query<any>(council,
            `SELECT ai.id::text, ai.item_no AS "itemNo", ai.title, ai.summary, ai.section_code AS "sectionCode",
                    ai.recording_offset_seconds AS "recordingOffsetSeconds", ai.report_id::text AS "reportId",
                    ai.is_confidential AS "isConfidential", g.code AS "closureGroundCode",
                    g.resolution_wording AS "closureWording",
                    ou.name AS "department", r.reference AS "reportReference",
                    trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "authorName",
                    p.title AS "authorPosition", ai.is_late_item AS "isLateItem",
                    le.reason AS "lateExceptionReason", le.approver_title AS "lateExceptionApprover"
               FROM property.agenda_item ai
               LEFT JOIN property.gov_report r ON r.id = ai.report_id
               LEFT JOIN property.governance_closure_ground g ON g.id = ai.closure_ground_id
               LEFT JOIN property.org_unit ou ON ou.id = r.directorate_org_unit_id
               LEFT JOIN property.employee e ON e.id = r.author_employee_id
               LEFT JOIN property.position p ON p.id = e.position_id
               LEFT JOIN property.gov_late_exception le ON le.id = ai.late_exception_id
              WHERE ai.meeting_id=$1 AND ai.status <> 'withdrawn' ORDER BY ai.sort_order`, [meetingId]);

      for (const it of rows) {
        it.sectionLabel = labels.get(it.sectionCode) || null;
        if (it.reportId) {
          // The confidential-only sections of a report are printed ONLY in the
          // confidential paper. This is the section-level half of the split, and
          // it is why a report has an annexure section at all.
          it.sections = await this.tenant.query<any>(council,
            `SELECT heading, body FROM property.gov_report_section
              WHERE report_id=$1 AND btrim(coalesce(body,'')) <> ''
                ${variant === 'public' ? 'AND is_confidential_only = false' : ''}
              ORDER BY sort_order`, [it.reportId]);
          /* ====== THE PUBLIC PAPER HAD NO CONFIDENTIALITY TEST ON THESE ======
           *
           * This block lists an "Attachments" heading and every file name under
           * it (governance-print.ts anchors each one so the PDF outline agrees),
           * and it ran identically for both variants. Nothing about a file was
           * ever asked. It has never disclosed anything for one reason only:
           * nothing in this product creates a property.attachment row against a
           * gov_report, so the list has always been empty. The first council to
           * attach the tendered schedule of rates to a report with a Confidential
           * Annexure would have had that file's NAME published in the public
           * business paper, which is served to anonymous callers.
           *
           * The item list for the public variant already comes from
           * property.v_public_agenda_item, so the item and its report are public.
           * What the view cannot answer is the one thing that matters here, and it
           * is the same thing the councillor pack had to answer: an attachment
           * belongs to a REPORT and not to a section, so a report carrying a
           * non-empty confidential-only section has attachments nobody can
           * classify. property.gov_report_attachments_are_public (migration 0274)
           * is that rule, in one place, and this is one of its three callers.
           *
           * The CONFIDENTIAL variant deliberately does not ask it. That paper is
           * the closed-session document — it is the thing the annexure is printed
           * in — and it is reachable only with governance.confidential. */
          it.attachments = await this.tenant.query<any>(council,
            `SELECT file_name AS "fileName", byte_size AS "byteSize" FROM property.attachment
              WHERE entity_code='gov_report' AND record_id=$1
                ${variant === 'public' ? 'AND property.gov_report_attachments_are_public(record_id)' : ''}
              ORDER BY created_at`, [it.reportId]);
        }
      }
      items = rows as PrintItem[];
    }

    const doc: PrintDoc = {
      councilName: b.councilName || 'Council',
      logoUrl: b.logoUrl,
      kind, variant,
      meetingTitle: m.title, meetingTypeName: m.meetingTypeName,
      meetingDate: m.meetingDate, startTime: m.startTime, location: m.location,
      reference: m.reference,
      noticeLine: m.noticeGivenAt ? `Notice of this meeting was given on ${new Date(m.noticeGivenAt).toLocaleDateString('en-AU')}.` : null,
      quorumLine: m.quorumRequired ? `Quorum: ${m.quorumRequired} councillors.` : null,
      recordingUrl: m.recordingUrl,
      items,
    };
    return renderBusinessPaper(doc, T);
  }

  // =========================================================================
  //  The public surface (§3.9, §9) — everything below reads a VIEW
  // =========================================================================
  /** Meetings whose agenda or minutes have been published. Nothing else exists
   *  as far as the public is concerned. */
  publicMeetings(council: string, q: any = {}) {
    const vals: any[] = []; const where: string[] = [
      `(m.agenda_published_at IS NOT NULL OR m.minutes_published_at IS NOT NULL)`,
    ];
    if (q.from) { vals.push(this.compliance.assertDate(q.from, 'from')!); where.push(`m.meeting_date >= $${vals.length}::date`); }
    if (q.to) { vals.push(this.compliance.assertDate(q.to, 'to')!); where.push(`m.meeting_date <= $${vals.length}::date`); }
    /* THE TWO COUNTS ARE COMPUTED ONCE, NOT TWO HUNDRED TIMES.
     *
     * They used to be correlated subqueries — `(SELECT count(*) … WHERE
     * v.meeting_id = m.id)` twice, on every row of a 200-row page. Each one runs
     * the whole public view for one meeting, and each view re-derives
     * confidentiality across three or four tables, so the page cost 400 subplan
     * executions. Measured on ten years of a council's governance history (240
     * meetings, 6,000 agenda items, 5,500 resolutions, 6,000 minute items):
     * 42 ms and 38,298 shared buffer hits for ONE page. Grouped: 894.
     *
     * This is the front page of the PUBLIC register — no session, no login — and
     * the morning after a contentious meeting it is the page everybody opens at
     * once. 42 ms of two shared cores, per anonymous request, is the wrong shape
     * for that: at the per-IP rate limit a single address can hold ~17% of one
     * core on this endpoint alone, and a handful of addresses can hold all of it.
     *
     * Grouping the two counts over the page's meetings — one pass each instead of
     * one per row — is the same fix as the address typeahead's LATERAL collapse,
     * and it is the whole change: 42 ms → 16 ms, identical rows.
     *
     * The remaining 16 ms is the cost of counting 11,500 rows through two views,
     * and it is not free at scale either. The real answer for an unauthenticated
     * register is a short TTL cache or an edge cache — see SCALING.md — because
     * this list changes a few times a MONTH and is read continuously. That is a
     * deliberate decision about staleness, so it is written up rather than
     * smuggled in here.
     *
     * The tiebreaker is new too: `ORDER BY meeting_date DESC` alone, with a LIMIT,
     * has no unique key, and two meetings on the same date can swap places between
     * two reads of the same list. Every other grid in this codebase ends its sort
     * with the primary key; this one now does as well. */
    return this.tenant.query(council,
      `WITH page AS (
          SELECT m.id, m.reference, m.title, m.meeting_date, m.start_time, m.location,
                 mt.name AS meeting_type_name, mt.category,
                 m.agenda_published_at, m.minutes_published_at, m.minutes_confirmed_at, m.recording_url
            FROM property.gov_meeting m JOIN property.meeting_type mt ON mt.id=m.meeting_type_id
           WHERE ${where.join(' AND ')}
           ORDER BY m.meeting_date DESC, m.id DESC
           LIMIT 200),
        agenda_n AS (
          SELECT v.meeting_id, count(*)::int AS n FROM property.v_public_agenda_item v
           WHERE v.meeting_id IN (SELECT id FROM page) GROUP BY v.meeting_id),
        minute_n AS (
          SELECT v.meeting_id, count(*)::int AS n FROM property.v_public_minute_item v
           WHERE v.meeting_id IN (SELECT id FROM page) GROUP BY v.meeting_id)
       SELECT p.id::text, p.reference, p.title, p.meeting_date AS "meetingDate",
              to_char(p.start_time,'HH24:MI') AS "startTime", p.location,
              p.meeting_type_name AS "meetingTypeName", p.category,
              p.agenda_published_at AS "agendaPublishedAt", p.minutes_published_at AS "minutesPublishedAt",
              p.minutes_confirmed_at AS "minutesConfirmedAt", p.recording_url AS "recordingUrl",
              COALESCE(a.n, 0) AS "agendaItems", COALESCE(b.n, 0) AS "minuteItems"
         FROM page p
         LEFT JOIN agenda_n a ON a.meeting_id = p.id
         LEFT JOIN minute_n b ON b.meeting_id = p.id
        ORDER BY p.meeting_date DESC, p.id DESC`, vals);
  }

  async publicMeeting(council: string, id: string) {
    this.compliance.assertId(id, 'meeting');
    const m = (await this.tenant.query<any>(council,
      `SELECT m.id::text, m.reference, m.title, m.meeting_date AS "meetingDate",
              to_char(m.start_time,'HH24:MI') AS "startTime", m.location, m.recording_url AS "recordingUrl",
              mt.name AS "meetingTypeName", m.agenda_published_at AS "agendaPublishedAt",
              m.minutes_published_at AS "minutesPublishedAt", m.minutes_confirmed_at AS "minutesConfirmedAt"
         FROM property.gov_meeting m JOIN property.meeting_type mt ON mt.id=m.meeting_type_id
        WHERE m.id=$1 AND (m.agenda_published_at IS NOT NULL OR m.minutes_published_at IS NOT NULL)`, [id]))[0];
    if (!m) throw new NotFoundException('That meeting has not been published.');
    m.agenda = await this.tenant.query(council,
      `SELECT id::text, item_no AS "itemNo", title, summary, section_code AS "sectionCode", status,
              recording_offset_seconds AS "recordingOffsetSeconds"
         FROM property.v_public_agenda_item WHERE meeting_id=$1 ORDER BY sort_order`, [id]);
    m.minutes = await this.tenant.query(council,
      `SELECT id::text, item_no AS "itemNo", title, body, minutes_status AS "minutesStatus", confirmed_at AS "confirmedAt"
         FROM property.v_public_minute_item WHERE meeting_id=$1 ORDER BY sort_order`, [id]);
    m.decisions = await this.tenant.query(council,
      `SELECT id::text, resolution_no AS "resolutionNo", item_no AS "itemNo", item_title AS "itemTitle",
              body, outcome, votes_for AS "votesFor", votes_against AS "votesAgainst",
              division_called AS "divisionCalled", recording_offset_seconds AS "recordingOffsetSeconds"
         FROM property.v_public_resolution WHERE meeting_id=$1 ORDER BY item_no`, [id]);
    return m;
  }

  /**
   * The searchable public register of decisions (§9, §3.9).
   *
   * Reads v_public_resolution and nothing else, so a confidential resolution
   * cannot appear here even if somebody later adds a clever filter to this
   * method — there is nothing to filter, the row is not in the view.
   */
  decisionRegister(council: string, q: any = {}) {
    const where: string[] = []; const vals: any[] = [];
    if (q.q) {
      vals.push(`%${String(q.q).slice(0, 160)}%`);
      where.push(`(v.body ILIKE $${vals.length} OR v.item_title ILIKE $${vals.length} OR v.resolution_no ILIKE $${vals.length} OR v.meeting_title ILIKE $${vals.length})`);
    }
    if (q.from) { vals.push(this.compliance.assertDate(q.from, 'from')!); where.push(`v.meeting_date >= $${vals.length}::date`); }
    if (q.to) { vals.push(this.compliance.assertDate(q.to, 'to')!); where.push(`v.meeting_date <= $${vals.length}::date`); }
    if (q.outcome) { vals.push(String(q.outcome)); where.push(`v.outcome = $${vals.length}`); }
    if (q.meetingId) { vals.push(this.compliance.assertId(q.meetingId, 'meeting')); where.push(`v.meeting_id = $${vals.length}`); }
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
    return this.tenant.query(council,
      `SELECT v.id::text, v.resolution_no AS "resolutionNo", v.body, v.outcome,
              v.votes_for AS "votesFor", v.votes_against AS "votesAgainst", v.votes_abstain AS "votesAbstain",
              v.division_called AS "divisionCalled", v.published_at AS "publishedAt",
              v.item_no AS "itemNo", v.item_title AS "itemTitle",
              v.meeting_id::text AS "meetingId", v.meeting_reference AS "meetingReference",
              v.meeting_title AS "meetingTitle", v.meeting_date AS "meetingDate", v.meeting_type AS "meetingType",
              v.recording_url AS "recordingUrl", v.recording_offset_seconds AS "recordingOffsetSeconds"
         FROM property.v_public_resolution v
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        -- …, v.id last: item_no is a label ("4.2"), not a key, and two decisions
        -- on the same date can share one. Without a unique tiebreaker a paged or
        -- re-read register can show a decision twice, or not at all.
        ORDER BY v.meeting_date DESC, v.item_no, v.id LIMIT ${limit}`, vals);
  }

  async publicDecision(council: string, id: string) {
    this.compliance.assertId(id, 'resolution');
    const r = (await this.tenant.query<any>(council,
      `SELECT v.id::text, v.resolution_no AS "resolutionNo", v.body, v.outcome,
              v.votes_for AS "votesFor", v.votes_against AS "votesAgainst", v.votes_abstain AS "votesAbstain",
              v.division_called AS "divisionCalled", v.item_no AS "itemNo", v.item_title AS "itemTitle",
              v.meeting_id::text AS "meetingId", v.meeting_title AS "meetingTitle", v.meeting_date AS "meetingDate",
              v.recording_url AS "recordingUrl", v.recording_offset_seconds AS "recordingOffsetSeconds"
         FROM property.v_public_resolution v WHERE v.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('That decision is not in the public register.');
    // A division is a public record of how each councillor voted — that is the
    // point of calling one — so the names come with it.
    if (r.divisionCalled) {
      r.votes = await this.tenant.query(council,
        `SELECT cr.full_name AS name, cr.ward, v.vote FROM property.gov_vote v
           JOIN property.councillor cr ON cr.id = v.councillor_id
          WHERE v.resolution_id=$1 ORDER BY cr.sort_order, cr.full_name`, [id]);
    }
    return r;
  }

  // =========================================================================
  //  §10 — OpenText Content Manager capture
  // =========================================================================
  /**
   * Write a capture row for everything this publication produced.
   *
   * The classification, container and access control are resolved from the
   * council's configured maps — the artefact kind picks the entry, and a
   * confidential artefact picks the confidential access control. That mapping is
   * exactly the piece a records consultant configures per council, which is why
   * it is data and not code.
   */
  private async queueCaptures(c: PoolClient, meetingId: string, kind: 'agenda' | 'minutes'): Promise<string[]> {
    const cfg = (await c.query(
      `SELECT enabled, base_url, classification_map, container_map, access_control_map
         FROM property.gov_records_config WHERE id=1`)).rows[0] || {};
    const m = (await c.query(
      `SELECT title, reference, meeting_date FROM property.gov_meeting WHERE id=$1`, [meetingId])).rows[0];
    const pick = (map: any, key: string, fallback: string | null) =>
      (map && typeof map === 'object' && (map[key] ?? map.default)) || fallback;

    const artefacts: Array<{ kind: string; conf: boolean; title: string }> = kind === 'agenda'
      ? [{ kind: 'agenda', conf: false, title: `Agenda — ${m.title}` },
         { kind: 'business_paper', conf: false, title: `Business paper (public) — ${m.title}` }]
      : [{ kind: 'minutes', conf: false, title: `Minutes (public) — ${m.title}` }];
    const anyConfidential = Number((await c.query(
      `SELECT count(*)::int n FROM property.agenda_item WHERE meeting_id=$1 AND is_confidential`, [meetingId])).rows[0].n);
    if (anyConfidential) {
      artefacts.push(kind === 'agenda'
        ? { kind: 'business_paper', conf: true, title: `Business paper (confidential) — ${m.title}` }
        : { kind: 'minutes', conf: true, title: `Minutes (confidential) — ${m.title}` });
    }

    const ids: string[] = [];
    for (const a of artefacts) {
      const detail = cfg.enabled
        ? 'Queued for capture to Content Manager.'
        : 'Content Manager capture is not configured for this council, so nothing has been filed. This row is kept, not discarded, so the gap is visible — configure the connection under Governance → Recordkeeping.';
      const r = await c.query(
        `INSERT INTO property.gov_records_capture
           (artefact_kind, record_id, meeting_id, title, is_confidential, classification, container,
            access_control, status, status_detail, next_attempt_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9, now())
         ON CONFLICT (artefact_kind, record_id, is_confidential) DO UPDATE SET
           title=EXCLUDED.title, status_detail=EXCLUDED.status_detail, updated_at=now()
         RETURNING id::text`,
        [a.kind, meetingId, meetingId, a.title, a.conf,
         pick(cfg.classification_map, a.kind, null),
         pick(cfg.container_map, a.kind, m.reference || null),
         pick(cfg.access_control_map, a.conf ? 'confidential' : 'public', a.conf ? 'Restricted' : 'Public'),
         detail]);
      ids.push(r.rows[0].id);
    }
    return ids;
  }

  /**
   * The capture worker.
   *
   * It cannot succeed on this install, and it says so rather than pretending.
   * When a Content Manager connection is attached, the marked block below is
   * where the call goes; everything around it — retry, error retention, the
   * visible queue — already works.
   */
  private async runCapture(council: string, captureId: string | null) {
    if (!captureId) return;
    await this.tenant.withUser(council, null, async (c) => {
      const row = (await c.query(
        `SELECT id::text, artefact_kind, title, is_confidential, attempts FROM property.gov_records_capture
          WHERE id=$1 FOR UPDATE`, [captureId])).rows[0];
      if (!row) return;
      const cfg = (await c.query(`SELECT enabled, base_url, dataset FROM property.gov_records_config WHERE id=1`)).rows[0];
      if (!cfg?.enabled || !cfg?.base_url) {
        await c.query(
          `UPDATE property.gov_records_capture
              SET status='pending', attempts=attempts+1, last_error=$2,
                  status_detail='Waiting for a Content Manager connection.', next_attempt_at = now() + interval '1 day'
            WHERE id=$1`,
          [captureId, 'No Content Manager connection is configured. Nothing was sent, and nothing has been filed.']);
        return;
      }
      // ---- The Content Manager call would go here ---------------------------
      // Deliberately not written: there is no instance to test against and this
      // install has no internet, so a plausible-looking HTTP call would be an
      // untested guess at somebody else's API dressed up as an integration.
      // Whoever attaches a real connection replaces this block and nothing else.
      await c.query(
        `UPDATE property.gov_records_capture
            SET status='failed', attempts=attempts+1,
                last_error=$2,
                status_detail='A Content Manager connection is configured, but this build has no adapter for it.',
                next_attempt_at = now() + interval '1 day'
          WHERE id=$1`,
        [captureId, 'This build has no Content Manager adapter. The capture queue, the classification mapping and the retry are built and working; the wire protocol is not, and has never been run against a real instance.']);
    });
  }

  captureQueue(council: string, q: any = {}) {
    const where: string[] = []; const vals: any[] = [];
    if (q.status) { vals.push(String(q.status)); where.push(`k.status = $${vals.length}`); }
    if (q.meetingId) { vals.push(this.compliance.assertId(q.meetingId, 'meeting')); where.push(`k.meeting_id = $${vals.length}`); }
    return this.tenant.query(council,
      `SELECT k.id::text, k.artefact_kind AS "artefactKind", k.title, k.is_confidential AS "isConfidential",
              k.classification, k.container, k.access_control AS "accessControl",
              k.status, k.status_detail AS "statusDetail", k.attempts, k.last_error AS "lastError",
              k.external_id AS "externalId", k.external_uri AS "externalUri",
              k.queued_at AS "queuedAt", k.captured_at AS "capturedAt", k.next_attempt_at AS "nextAttemptAt",
              m.reference AS "meetingReference", m.title AS "meetingTitle"
         FROM property.gov_records_capture k
         LEFT JOIN property.gov_meeting m ON m.id = k.meeting_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY k.queued_at DESC LIMIT 300`, vals);
  }

  async recordsConfig(council: string) {
    const cfg = (await this.tenant.query<any>(council,
      `SELECT enabled, base_url AS "baseUrl", dataset, auth_kind AS "authKind",
              (api_key IS NOT NULL AND api_key <> '') AS "hasKey",
              classification_map AS "classificationMap", container_map AS "containerMap",
              access_control_map AS "accessControlMap"
         FROM property.gov_records_config WHERE id=1`))[0];
    const counts = await this.tenant.query<any>(council,
      `SELECT status, count(*)::int n FROM property.gov_records_capture GROUP BY status`);
    return {
      ...cfg,
      queue: counts.reduce((a: any, r: any) => ({ ...a, [r.status]: r.n }), { pending: 0, captured: 0, failed: 0, skipped: 0 }),
      adapterAvailable: false,
      note: 'The capture queue, the classification/container/access-control mapping and the retry are built. The wire adapter to a Content Manager instance is NOT — it has never been run against one, and this install is offline. Captures will stay visible in the queue with the reason on each row rather than silently disappearing.',
    };
  }

  async saveRecordsConfig(council: string, actor: Actor, dto: any) {
    return this.tenant.withUser(council, actor.userId, async (c) => {
      await c.query(
        `UPDATE property.gov_records_config
            SET enabled=coalesce($1, enabled), base_url=coalesce($2, base_url), dataset=coalesce($3, dataset),
                auth_kind=coalesce($4, auth_kind), api_key=coalesce($5, api_key),
                classification_map=coalesce($6::jsonb, classification_map),
                container_map=coalesce($7::jsonb, container_map),
                access_control_map=coalesce($8::jsonb, access_control_map),
                updated_at=now()
          WHERE id=1`,
        [dto?.enabled ?? null, dto?.baseUrl ?? null, dto?.dataset ?? null,
         ['none', 'api_key', 'basic', 'oauth'].includes(String(dto?.authKind)) ? dto.authKind : null,
         dto?.apiKey || null,
         dto?.classificationMap ? JSON.stringify(dto.classificationMap) : null,
         dto?.containerMap ? JSON.stringify(dto.containerMap) : null,
         dto?.accessControlMap ? JSON.stringify(dto.accessControlMap) : null]);
      return this.recordsConfig(council);
    });
  }

  publications(council: string, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    return this.tenant.query(council,
      `SELECT p.id::text, p.artefact, p.visibility, p.status, p.published_at AS "publishedAt",
              p.item_count AS "itemCount", p.is_amendment AS "isAmendment", p.note,
              trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "publishedByName",
              pos.title AS "publishedByPosition"
         FROM property.gov_publication p
         LEFT JOIN property.employee e ON e.id = p.published_by_employee_id
         LEFT JOIN property.position pos ON pos.id = e.position_id
        WHERE p.meeting_id=$1 ORDER BY p.published_at DESC`, [meetingId]);
  }
}

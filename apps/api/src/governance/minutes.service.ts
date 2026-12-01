import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AgencyExchangeService } from '../exchange/agency-exchange.service';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { SrService } from '../servicerequests/sr.service';
import { ComplianceService } from './compliance.service';
import { StaffAuthorityService, Actor } from './staff-authority.service';

/* =============================================================================
 * Minutes: pre-populated, optionally AI-drafted, always confirmed by a person.
 *
 * ---- §9: the minutes write themselves, almost ------------------------------
 * prepopulate() builds one minute item per agenda item, in agenda order, with
 * the wording already filled in from what the system knows: the item's title and
 * number, the resolution as it was recorded live, the mover and seconder, the
 * vote, and — where a division was called — each councillor by name. That is the
 * duplicate-entry step the specification is trying to remove, and it needs no
 * language model at all.
 *
 * ---- §8.1: what the AI does, and what it is honestly not ------------------
 * The specification asks for the meeting's AUDIO to be transcribed in near-real
 * time and drafted from. Half of that is buildable here and half is not, and
 * pretending otherwise would be the worst outcome:
 *
 *   BUILT. A transcript is SUPPLIED — pasted or uploaded — and aligned to agenda
 *   items (property.gov_transcript_segment.agenda_item_id). Once an item is
 *   resolved, draftItem() sends that item's segments, plus the resolution and
 *   vote already captured, to the council's configured language model — the same
 *   integration the AI intake uses, with the same circuit breaker and
 *   concurrency cap, so a provider outage degrades instead of hanging — and
 *   stores the answer in gov_minute_item.ai_draft.
 *
 *   SPEECH TO TEXT (ML-05, 13b). With the transcription connection switched
 *   on, requestTranscription() sends the recording to the Australian-hosted
 *   service the council names and collect() files the transcript when it is
 *   ready. Without it (an offline install, or a council that has not set one
 *   up), it says so plainly and marks the transcript 'awaiting_provider'. It
 *   does not silently do nothing.
 *
 * ---- The rule that matters most --------------------------------------------
 * §8.1: "This is a draft only: it never publishes automatically. A governance
 * officer reviews, edits and confirms each item." So the draft is kept in its own
 * column and never in `body`; confirming is an explicit act by a named officer;
 * and PublishingService refuses to publish minutes while any item still carries
 * an unconfirmed draft. The system cannot publish an AI draft by accident,
 * because the publisher will not let it.
 *
 * ---- CHANGING A MINUTE THAT HAS ALREADY BEEN PUBLISHED ---------------------
 * Read the header of migration 0206 for the whole argument; the short form is
 * the model this file implements.
 *
 * Minutes have three states and each takes a different answer, because §9 makes
 * them genuinely different acts:
 *
 *   DRAFT (not yet published)  — edit freely. Each save is a version.
 *
 *   PUBLISHED (draft minutes, out for the public and the councillors, not yet
 *   put to the next meeting) — a council legitimately corrects a misheard name
 *   or a typo here, so editing is allowed, BUT:
 *       · it needs a stated reason, and it is recorded in
 *         property.gov_minute_amendment with the previous wording, the new
 *         wording, the officer and the timestamp;
 *       · it changes `body`, the working copy, and NOT `published_body`, which
 *         is the only thing the public view reads. The correction is therefore
 *         invisible outside until somebody publishes the minutes again, which
 *         writes a gov_publication row for it.
 *   The property this buys is the one the module was missing: THE PUBLIC CANNOT
 *   SEE A CHANGE THAT HAS NO PUBLICATION RECORD, and it holds structurally
 *   rather than by everybody remembering to be careful.
 *
 *   CONFIRMED (adopted by the council at the next meeting, §9) — nothing.
 *   Confirmation is the council resolving that the record is true; after it, the
 *   minute is final and this module refuses every edit. An error found later is
 *   corrected the way the Act and the Model Code already provide for: by
 *   RESOLUTION at a subsequent meeting — an amendment or rescission motion,
 *   which is an agenda item, a resolution and a minute of that later meeting,
 *   and which supersedes the confirmed wording on the record instead of quietly
 *   replacing it. A "fix the old one" button here would be the untracked edit
 *   the whole design is built to make impossible.
 * ===========================================================================*/

/** A correction has to say what it is for. Anything shorter than this is not a
 *  reason, and a correction to a statutory record with no reason on it is what
 *  an auditor cannot tell apart from an alteration. */
const MIN_AMENDMENT_REASON = 10;

@Injectable()
export class MinutesService {
  private readonly log = new Logger('MinutesService');

  constructor(
    private readonly tenant: TenantService,
    private readonly compliance: ComplianceService,
    private readonly authority: StaffAuthorityService,
    private readonly sr: SrService,
    private readonly exchange: AgencyExchangeService,
  ) {}

  // =========================================================================
  //  §8.1 SPEECH TO TEXT (ML-05, 13b)
  //
  //  With the transcription connection switched on (Administration,
  //  Integrations, Meeting speech to text), a recording is sent to the
  //  service the council names, which must be one it has confirmed keeps the
  //  recording in Australia (the connection refuses to switch on otherwise).
  //  The service answers with a job; the transcript is collected when it is
  //  ready (every minute, or when an officer presses Check), aligned to agenda
  //  items, and is then exactly what a supplied transcript is: the source the
  //  AI drafts each item from, for an officer to confirm.
  // =========================================================================
  private pollTimer: NodeJS.Timeout | null = null;
  onModuleInit() {
    this.exchange.onOutcome('gov_transcript', async (council, o) => {
      if (o.status === 'accepted') {
        await this.tenant.withUser(council, null, (c) => c.query(
          `UPDATE property.gov_transcript SET provider_job_id = COALESCE($2, provider_job_id), status_detail = $3 WHERE id = $1 AND status = 'transcribing'`,
          [o.subjectId, o.reference, `Accepted by the transcription service${o.reference ? ` (job ${o.reference})` : ''}. The transcript is collected when it is ready.`]));
        const segs = o.response?.segments;
        if (Array.isArray(segs) && segs.length) await this.fileTranscription(council, o.subjectId, segs).catch(() => undefined);
      } else {
        await this.tenant.withUser(council, null, (c) => c.query(
          `UPDATE property.gov_transcript SET status = 'failed', status_detail = $2 WHERE id = $1`,
          [o.subjectId, `The transcription service did not take the recording: ${o.message || 'no reason given'}. Paste or upload a transcript instead, or send it again under Administration, Integrations.`]));
      }
    });
    if (process.env.TRANSCRIPT_POLL === 'false') return;
    this.pollTimer = setInterval(() => { void this.collectAll(); }, Math.max(5000, Number(process.env.TRANSCRIPT_POLL_MS || 60000)));
    this.pollTimer.unref?.();
  }
  onModuleDestroy() { if (this.pollTimer) clearInterval(this.pollTimer); }

  private async collectAll() {
    for (const council of this.tenant.councils()) {
      try {
        const rows = await this.tenant.query<any>(council, `SELECT id::text FROM property.gov_transcript WHERE status = 'transcribing' AND provider_job_id IS NOT NULL LIMIT 20`);
        for (const r of rows) await this.collect(council, r.id).catch(() => undefined);
      } catch { /* a council without the table yet */ }
    }
  }

  /** Ask the service whether a transcript is ready, and file it when it is. */
  async collect(council: string, transcriptId: string) {
    this.compliance.assertId(transcriptId, 'transcript');
    const [t] = await this.tenant.query<any>(council, `SELECT id::text, status, provider_job_id FROM property.gov_transcript WHERE id = $1`, [transcriptId]);
    if (!t) throw new NotFoundException('That transcript could not be found.');
    if (t.status !== 'transcribing') return { id: t.id, status: t.status };
    if (!t.provider_job_id) return { id: t.id, status: t.status, message: 'The recording has not been accepted by the service yet.' };
    const r = await this.exchange.fetchJob(council, 'transcription', `/transcriptions/${encodeURIComponent(t.provider_job_id)}`);
    const j = r.json || {};
    if (r.status >= 400 || j.status === 'failed' || j.status === 'error') {
      const why = String(j.reason || j.message || j.error || `the service answered ${r.status}`).slice(0, 400);
      await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.gov_transcript SET status='failed', status_detail=$2 WHERE id=$1`, [t.id, `Transcription failed: ${why}. Paste or upload a transcript instead.`]));
      return { id: t.id, status: 'failed' };
    }
    if (!Array.isArray(j.segments) || !j.segments.length) return { id: t.id, status: 'transcribing', message: 'The service is still transcribing.' };
    return this.fileTranscription(council, t.id, j.segments);
  }

  /**
   * Turn the service's segments into the transcript format this module
   * already aligns: a marker line `[8.3]` where an item starts. An item starts
   * where the chair is heard naming it ("item 8.3") or, when the officer gave
   * the times each item started, at that time in the recording.
   */
  private async fileTranscription(council: string, transcriptId: string, segments: any[]) {
    const [t] = await this.tenant.query<any>(council, `SELECT meeting_id::text AS "meetingId", status, item_times AS "itemTimes" FROM property.gov_transcript WHERE id=$1`, [transcriptId]);
    if (!t || t.status !== 'transcribing') return { id: transcriptId, status: t?.status || 'missing' };
    const items = await this.tenant.query<any>(council, `SELECT item_no AS "itemNo" FROM property.agenda_item WHERE meeting_id=$1 AND item_no IS NOT NULL`, [t.meetingId]);
    const known = new Set(items.map((i: any) => String(i.itemNo)));
    const times: Array<[number, string]> = Object.entries(t.itemTimes || {}).map(([no, at]) => [MinutesService.seconds(at), String(no)] as [number, string]).filter(([sec, no]) => Number.isFinite(sec) && known.has(no)).sort((a, b) => a[0] - b[0]);
    const lines: string[] = []; let current: string | null = null; let ti = 0;
    for (const seg of segments) {
      const text = String(seg?.text || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const start = Number(seg?.start ?? seg?.startTime ?? NaN);
      while (ti < times.length && Number.isFinite(start) && start >= times[ti][0]) { current = times[ti][1]; lines.push(`[${current}]`); ti++; }
      const spoken = text.match(/\bitem\s+(?:number\s+)?(\d+(?:\.\d+)?)\b/i);
      if (spoken && known.has(spoken[1]) && spoken[1] !== current) { current = spoken[1]; lines.push(`[${current}]`); }
      const who = seg?.speaker ? String(seg.speaker).replace(/[^A-Za-z .'-]/g, '').trim().slice(0, 40) : '';
      const name = who.split(' ').filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
      lines.push(name ? `${name}: ${text}` : text);
    }
    const raw = lines.join('\n');
    return this.tenant.withUser(council, null, async (c) => {
      await c.query(`UPDATE property.gov_transcript SET raw_text=$2, byte_size=$3 WHERE id=$1`, [transcriptId, raw, Buffer.byteLength(raw)]);
      const r = await this.alignInto(c, transcriptId, t.meetingId, raw);
      return { id: transcriptId, status: 'aligned', ...r };
    });
  }
  static seconds(v: any): number {
    if (typeof v === 'number') return v;
    const m = String(v || '').trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
    if (!m) return Number(v);
    return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }

  // =========================================================================
  //  Pre-population (§9)
  // =========================================================================
  async prepopulate(council: string, actor: Actor, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    const employeeId = this.authority.requireEmployee(actor);
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const m = (await c.query(
        `SELECT id::text, title, meeting_date AS "meetingDate", status, minutes_published_at AS "minutesPublishedAt"
           FROM property.gov_meeting WHERE id=$1`, [meetingId])).rows[0];
      if (!m) throw new NotFoundException('That meeting could not be found.');
      if (m.minutesPublishedAt) throw new ConflictException('These minutes have been published. Changing them now needs a new version, not a re-population.');

      const mn = (await c.query(
        `INSERT INTO property.gov_minutes (meeting_id, status, drafted_at, created_by)
         VALUES ($1,'draft', now(), $2)
         ON CONFLICT (meeting_id) DO UPDATE SET drafted_at = coalesce(property.gov_minutes.drafted_at, now())
         RETURNING id::text`, [meetingId, actor.userId])).rows[0];

      const items = (await c.query(
        `SELECT ai.id::text, ai.item_no AS "itemNo", ai.title, ai.sort_order AS "sortOrder",
                ai.is_confidential AS "isConfidential", ai.status,
                ai.closure_ground_id::text AS "groundId", ai.confidential_reason AS "reason",
                g.resolution_wording AS "closureWording"
           FROM property.agenda_item ai
           LEFT JOIN property.governance_closure_ground g ON g.id = ai.closure_ground_id
          WHERE ai.meeting_id=$1 AND ai.status <> 'withdrawn' ORDER BY ai.sort_order`, [meetingId])).rows;

      let written = 0;
      for (const it of items) {
        const res = (await c.query(
          `SELECT r.id::text, r.resolution_no AS "resolutionNo", r.body, r.outcome,
                  r.votes_for AS "votesFor", r.votes_against AS "votesAgainst", r.votes_abstain AS "votesAbstain",
                  r.votes_excluded AS "votesExcluded", r.division_called AS "divisionCalled",
                  r.quorum_present AS "quorumPresent", r.quorum_required AS "quorumRequired",
                  mv.full_name AS "movedBy", sc.full_name AS "secondedBy"
             FROM property.gov_resolution r
             LEFT JOIN property.councillor mv ON mv.id = r.moved_by_councillor_id
             LEFT JOIN property.councillor sc ON sc.id = r.seconded_by_councillor_id
            WHERE r.agenda_item_id=$1 ORDER BY r.recorded_at DESC LIMIT 1`, [it.id])).rows[0];
        const votes = res ? (await c.query(
          `SELECT cr.full_name AS name, v.vote FROM property.gov_vote v
             JOIN property.councillor cr ON cr.id=v.councillor_id
            WHERE v.resolution_id=$1 ORDER BY cr.sort_order, cr.full_name`, [res.id])).rows : [];
        const declarations = (await c.query(
          `SELECT cr.full_name AS name, d.interest_kind AS kind, d.nature, d.action_taken AS action
             FROM property.gov_interest_declaration d JOIN property.councillor cr ON cr.id=d.councillor_id
            WHERE d.agenda_item_id=$1 ORDER BY cr.full_name`, [it.id])).rows;

        const body = this.minuteWording(it, res, votes, declarations);
        await c.query(
          `INSERT INTO property.gov_minute_item
             (minutes_id, agenda_item_id, resolution_id, item_no, title, sort_order, is_confidential, body, source)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (minutes_id, agenda_item_id) DO UPDATE SET
             resolution_id = EXCLUDED.resolution_id, item_no = EXCLUDED.item_no, title = EXCLUDED.title,
             sort_order = EXCLUDED.sort_order, is_confidential = EXCLUDED.is_confidential,
             -- Never overwrite wording a person has already confirmed.
             body   = CASE WHEN property.gov_minute_item.confirmed_at IS NULL THEN EXCLUDED.body ELSE property.gov_minute_item.body END,
             source = CASE WHEN property.gov_minute_item.confirmed_at IS NULL THEN EXCLUDED.source ELSE property.gov_minute_item.source END,
             updated_at = now()`,
          [mn.id, it.id, res?.id || null, it.itemNo, it.title, it.sortOrder, it.isConfidential, body,
           res ? 'resolution' : 'agenda']);
        written++;
      }
      await this.snapshot(c, mn.id, actor.userId, 'pre-populated from the agenda and the resolutions taken');
      return { id: mn.id, items: written };
    });
  }

  /** The council's standard minute wording, assembled from what was captured. */
  private minuteWording(item: any, res: any, votes: any[], declarations: any[]): string {
    const lines: string[] = [];
    if (declarations.length) {
      for (const d of declarations) {
        lines.push(`${d.name} declared a ${String(d.kind).replace(/_/g, ' ')} interest in this item (${d.nature}) and ${
          d.action === 'left_chamber' ? 'left the chamber, taking no part in the debate or the vote'
          : d.action === 'did_not_vote' ? 'took no part in the vote' : 'remained in the chamber'}.`);
      }
      lines.push('');
    }
    if (!res) {
      lines.push(item.status === 'deferred' ? 'The item was deferred.'
        : item.status === 'noted' ? 'The item was noted.'
        : 'The item was listed. No resolution was recorded.');
      return lines.join('\n');
    }
    if (res.movedBy) lines.push(`Moved by ${res.movedBy}${res.secondedBy ? `, seconded by ${res.secondedBy}` : ''}:`);
    lines.push('');
    lines.push(`RESOLVED (${res.resolutionNo})`);
    lines.push(res.body);
    lines.push('');
    const outcome = res.outcome === 'carried_unanimously' ? 'The motion was CARRIED unanimously.'
      : res.outcome === 'carried' ? 'The motion was CARRIED.'
      : res.outcome === 'lost' ? 'The motion was LOST.'
      : res.outcome === 'tied_chair_casting' ? 'The voting being equal, the Chairperson exercised a casting vote and the motion was CARRIED.'
      : `The motion was ${String(res.outcome).replace(/_/g, ' ')}.`;
    lines.push(outcome);
    if (res.divisionCalled) {
      const f = votes.filter((v) => v.vote === 'for').map((v) => v.name);
      const a = votes.filter((v) => v.vote === 'against').map((v) => v.name);
      const ab = votes.filter((v) => v.vote === 'abstain').map((v) => v.name);
      const ex = votes.filter((v) => v.vote === 'excluded').map((v) => v.name);
      lines.push('A division was called.');
      lines.push(`For (${f.length}): ${f.join(', ') || 'nil'}`);
      lines.push(`Against (${a.length}): ${a.join(', ') || 'nil'}`);
      if (ab.length) lines.push(`Abstained (${ab.length}): ${ab.join(', ')}`);
      if (ex.length) lines.push(`Absent from the chamber having declared an interest (${ex.length}): ${ex.join(', ')}`);
    } else {
      lines.push(`For: ${res.votesFor}   Against: ${res.votesAgainst}${res.votesAbstain ? `   Abstained: ${res.votesAbstain}` : ''}`);
    }
    lines.push(`Quorum: ${res.quorumPresent} present, ${res.quorumRequired} required.`);
    return lines.join('\n');
  }

  // =========================================================================
  //  Reading the minutes
  // =========================================================================
  async get(council: string, actor: Actor, meetingId: string, mayReadConfidential: boolean) {
    this.compliance.assertId(meetingId, 'meeting');
    const mn = (await this.tenant.query<any>(council,
      `SELECT mn.id::text, mn.meeting_id::text AS "meetingId", mn.status, mn.version_no AS "versionNo",
              mn.drafted_at AS "draftedAt", mn.published_at AS "publishedAt", mn.confirmed_at AS "confirmedAt",
              mn.confirmed_at_meeting_id::text AS "confirmedAtMeetingId",
              m.title AS "meetingTitle", m.meeting_date AS "meetingDate", m.reference AS "meetingReference"
         FROM property.gov_minutes mn JOIN property.gov_meeting m ON m.id = mn.meeting_id
        WHERE mn.meeting_id=$1`, [meetingId]))[0];
    if (!mn) throw new NotFoundException('No minutes have been started for that meeting yet.');
    const items = await this.tenant.query<any>(council,
      `SELECT mi.id::text, mi.item_no AS "itemNo", mi.title, mi.sort_order AS "sortOrder",
              mi.is_confidential AS "isConfidential", mi.body, mi.source,
              -- The working copy and the published copy, side by side. A screen
              -- that shows only one of them cannot tell an officer that their
              -- correction has not reached the public yet.
              mi.published_body AS "publishedBody", mi.published_body_at AS "publishedBodyAt",
              mi.pending_amendment AS "pendingAmendment", mi.amendment_count AS "amendmentCount",
              mi.ai_draft AS "aiDraft", mi.ai_drafted_at AS "aiDraftedAt", mi.ai_model AS "aiModel",
              mi.confirmed_at AS "confirmedAt", mi.agenda_item_id::text AS "agendaItemId",
              mi.resolution_id::text AS "resolutionId", r.resolution_no AS "resolutionNo",
              trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "confirmedByName",
              p.title AS "confirmedByPosition"
         FROM property.gov_minute_item mi
         LEFT JOIN property.gov_resolution r ON r.id = mi.resolution_id
         LEFT JOIN property.employee e ON e.id = mi.confirmed_by_employee_id
         LEFT JOIN property.position p ON p.id = e.position_id
        WHERE mi.minutes_id=$1 ORDER BY mi.sort_order`, [mn.id]);
    mn.items = mayReadConfidential ? items : items.filter((i: any) => !i.isConfidential);
    mn.confidentialItemsHidden = mayReadConfidential ? 0 : items.filter((i: any) => i.isConfidential).length;
    mn.unconfirmedAiDrafts = items.filter((i: any) => i.aiDraft && !i.confirmedAt).length;
    mn.pendingAmendments = items.filter((i: any) => i.pendingAmendment).length;
    mn.amendments = await this.amendments(council, meetingId);
    return mn;
  }

  /** Every post-publication correction to these minutes, attributed, with the
   *  wording it replaced and whether the public has seen it yet. */
  amendments(council: string, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    return this.tenant.query(council,
      `SELECT am.id::text, am.amendment_no AS "amendmentNo", am.minute_item_id::text AS "minuteItemId",
              am.item_no AS "itemNo", am.title, am.previous_body AS "previousBody", am.new_body AS "newBody",
              am.reason, am.amended_at AS "amendedAt", am.published_at AS "publishedAt",
              trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "amendedByName",
              p.title AS "amendedByPosition"
         FROM property.gov_minute_amendment am
         JOIN property.gov_minutes mn ON mn.id = am.minutes_id
         LEFT JOIN property.employee e ON e.id = am.amended_by_employee_id
         LEFT JOIN property.position p ON p.id = e.position_id
        WHERE mn.meeting_id=$1 ORDER BY am.amendment_no`, [meetingId]);
  }

  /**
   * Edit one minute item.
   *
   * Which of the three answers in the header applies is decided here, from the
   * state of the minutes and nowhere else.
   */
  async saveItem(council: string, actor: Actor, itemId: string, dto: any) {
    this.compliance.assertId(itemId, 'minute item');
    const employeeId = this.authority.requireEmployee(actor);
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const mi = (await c.query(
        `SELECT mi.id::text, mi.minutes_id::text AS "minutesId", mi.body, mi.item_no AS "itemNo", mi.title,
                mi.published_body AS "publishedBody", mn.status, mn.published_at AS "publishedAt"
           FROM property.gov_minute_item mi JOIN property.gov_minutes mn ON mn.id = mi.minutes_id
          WHERE mi.id=$1 FOR UPDATE OF mi`, [itemId])).rows[0];
      if (!mi) throw new NotFoundException('That minute item could not be found.');

      // CONFIRMED — final. The correction route is a resolution of the council
      // at a later meeting, not this endpoint.
      if (mi.status === 'confirmed') {
        throw new ConflictException({
          code: 'MINUTES_CONFIRMED',
          message: 'These minutes were confirmed by the council and are final. An error found after confirmation is corrected by resolution at a subsequent meeting — an amendment or rescission motion, minuted there — not by editing the confirmed record.',
        });
      }

      // PUBLISHED — an amendment: recorded, attributed, and not public until the
      // minutes are published again.
      if (mi.publishedAt) return this.amendItem(c, actor, employeeId, mi, dto);

      // DRAFT — ordinary editing.
      const confirm = dto?.confirm !== false;
      await c.query(
        `UPDATE property.gov_minute_item
            SET body = coalesce($2, body), source = $3,
                confirmed_by_employee_id = CASE WHEN $4 THEN $5::uuid ELSE confirmed_by_employee_id END,
                confirmed_at = CASE WHEN $4 THEN now() ELSE confirmed_at END,
                updated_at = now()
          WHERE id=$1`,
        [itemId, dto?.body ?? null, dto?.acceptAiDraft ? 'ai_draft' : 'officer', confirm, employeeId]);
      await this.snapshot(c, mi.minutesId, actor.userId, 'an item was edited');
      return { ok: true, amended: false };
    });
  }

  /**
   * A correction to a minute that is already out in the world.
   *
   * Three things happen and none of them is optional: the previous wording is
   * captured, the officer and their reason are captured, and the PUBLISHED
   * wording is left exactly as it was. The last of those is the one that matters
   * — it is why the public record and the audit trail cannot drift apart.
   */
  private async amendItem(c: PoolClient, actor: Actor, employeeId: string, mi: any, dto: any) {
    const body = dto?.body === undefined || dto?.body === null ? null : String(dto.body);
    if (body === null) {
      throw new BadRequestException('These minutes have been published. Send the corrected wording, with the reason for the correction.');
    }
    const reason = String(dto?.amendmentReason ?? dto?.reason ?? '').trim();
    if (reason.length < MIN_AMENDMENT_REASON) {
      throw new ConflictException({
        code: 'AMENDMENT_REASON_REQUIRED',
        message: 'These minutes have been published, so this is a correction to a public record and needs a reason on it — what was wrong, and what is being corrected. The previous wording is kept, the correction is attributed to you, and it does not reach the public until the amended minutes are published again.',
        minuteItemId: mi.id,
      });
    }
    if (String(mi.body ?? '') === body) {
      return { ok: true, amended: false, message: 'The wording is unchanged, so nothing was recorded as a correction.' };
    }

    const amendmentNo = Number((await c.query(
      `SELECT coalesce(max(amendment_no), 0) + 1 AS n FROM property.gov_minute_amendment WHERE minutes_id=$1`,
      [mi.minutesId])).rows[0].n);
    await c.query(
      `INSERT INTO property.gov_minute_amendment
         (minutes_id, minute_item_id, amendment_no, item_no, title, previous_body, new_body, reason,
          amended_by_employee_id, amended_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [mi.minutesId, mi.id, amendmentNo, mi.itemNo, mi.title, String(mi.body ?? ''), body, reason, employeeId, actor.userId]);
    await c.query(
      `UPDATE property.gov_minute_item
          SET body=$2, source='officer', pending_amendment=true, amendment_count=amendment_count+1,
              confirmed_by_employee_id=$3, confirmed_at=now(), updated_at=now()
        WHERE id=$1`, [mi.id, body, employeeId]);
    await this.snapshot(c, mi.minutesId, actor.userId,
      `amendment ${amendmentNo} to the published minutes — ${reason}`);
    return {
      ok: true, amended: true, amendmentNo,
      publicWordingUnchanged: true,
      message: 'The correction is on the record with your name, the time and your reason, and the previous wording is kept. The public still sees the wording that was published — publish the amended minutes to release the correction.',
    };
  }

  /** Accept the language model's draft as the wording, with a person's name
   *  against it. This is the ONLY way a draft becomes the record. */
  async confirmAiDraft(council: string, actor: Actor, itemId: string, dto: any) {
    this.compliance.assertId(itemId, 'minute item');
    const employeeId = this.authority.requireEmployee(actor);
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const mi = (await c.query(
        `SELECT mi.ai_draft AS "aiDraft", mi.minutes_id::text AS "minutesId", mn.status,
                mn.published_at AS "publishedAt"
           FROM property.gov_minute_item mi JOIN property.gov_minutes mn ON mn.id=mi.minutes_id WHERE mi.id=$1`, [itemId])).rows[0];
      if (!mi) throw new NotFoundException('That minute item could not be found.');
      if (mi.status === 'confirmed') throw new ConflictException('These minutes have been confirmed by the council.');
      // After publication there is no such thing as an unreviewed draft to
      // accept — the publisher refused to publish while one existed, and
      // drafting is closed off below. Any change now is an amendment, with a
      // reason, through saveItem.
      if (mi.publishedAt) {
        throw new ConflictException('These minutes have been published. A change to a published minute is a recorded amendment with a stated reason, not the acceptance of a draft.');
      }
      const body = String(dto?.body ?? mi.aiDraft ?? '').trim();
      if (!body) throw new BadRequestException('There is no draft to confirm for that item.');
      await c.query(
        `UPDATE property.gov_minute_item
            SET body=$2, source='ai_draft', confirmed_by_employee_id=$3, confirmed_at=now(), updated_at=now()
          WHERE id=$1`, [itemId, body, employeeId]);
      await this.snapshot(c, mi.minutesId, actor.userId, 'an AI draft was reviewed and confirmed by a governance officer');
      return { ok: true };
    });
  }

  // =========================================================================
  //  Confirmation at the next meeting (§9)
  // =========================================================================
  async confirm(council: string, actor: Actor, meetingId: string, dto: any) {
    this.compliance.assertId(meetingId, 'meeting');
    const atMeetingId = this.compliance.assertId(dto?.atMeetingId, 'meeting');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const mn = (await c.query(
        `SELECT id::text, status, published_at AS "publishedAt" FROM property.gov_minutes WHERE meeting_id=$1`, [meetingId])).rows[0];
      if (!mn) throw new NotFoundException('No minutes exist for that meeting.');
      if (!mn.publishedAt) throw new ConflictException('Draft minutes have to be published before the council can confirm them.');
      if (mn.status === 'confirmed') throw new ConflictException('Those minutes have already been confirmed.');
      // The council confirms what was PUBLISHED. A correction sitting in the
      // working copy that the public and the councillors have never seen is not
      // part of the document being put to the meeting, so it has to be published
      // first — otherwise the confirmed record and the published record would be
      // two different documents.
      const unpublished = (await c.query(
        `SELECT item_no AS "itemNo", title FROM property.gov_minute_item
          WHERE minutes_id=$1 AND pending_amendment ORDER BY sort_order`, [mn.id])).rows;
      if (unpublished.length) {
        throw new ConflictException({
          code: 'AMENDMENTS_UNPUBLISHED',
          message: `${unpublished.length} item${unpublished.length === 1 ? ' has' : 's have'} been corrected since these minutes were published, and the correction${unpublished.length === 1 ? ' has' : 's have'} not been published: ${unpublished.map((u: any) => `${u.itemNo || ''} ${u.title}`.trim()).join('; ')}. Publish the amended minutes before the council confirms them — a council confirms the document that was circulated, not one only the governance team has seen.`,
          items: unpublished,
        });
      }
      const at = (await c.query(`SELECT id::text, meeting_date AS "meetingDate" FROM property.gov_meeting WHERE id=$1`, [atMeetingId])).rows[0];
      if (!at) throw new NotFoundException('The confirming meeting could not be found.');
      if (atMeetingId === meetingId) throw new BadRequestException('Minutes are confirmed at the NEXT meeting, not at the meeting they record.');
      const resolutionId = dto?.resolutionId ? this.compliance.assertId(dto.resolutionId, 'resolution') : null;
      await c.query(
        `UPDATE property.gov_minutes SET status='confirmed', confirmed_at=now(),
                confirmed_at_meeting_id=$2, confirmed_resolution_id=$3 WHERE id=$1`,
        [mn.id, atMeetingId, resolutionId]);
      await c.query(
        `UPDATE property.gov_meeting SET status='confirmed', minutes_confirmed_at=now(), minutes_confirmed_meeting_id=$2 WHERE id=$1`,
        [meetingId, atMeetingId]);
      await this.snapshot(c, mn.id, actor.userId, `confirmed by the council on ${at.meetingDate}`);
      return { ok: true, confirmedAtMeetingId: atMeetingId };
    });
  }

  private async snapshot(c: PoolClient, minutesId: string, userId: string | null, reason: string) {
    const items = (await c.query(
      `SELECT item_no, title, body, published_body, is_confidential, source FROM property.gov_minute_item
        WHERE minutes_id=$1 ORDER BY sort_order`, [minutesId])).rows;
    const next = Number((await c.query(
      `UPDATE property.gov_minutes SET version_no = version_no + 1 WHERE id=$1 RETURNING version_no`, [minutesId])).rows[0].version_no);
    await c.query(
      `INSERT INTO property.gov_minutes_version (minutes_id, version_no, reason, snapshot, created_by)
       VALUES ($1,$2,$3,$4::jsonb,$5)`,
      [minutesId, next, reason, JSON.stringify({ items }), userId]);
    return next;
  }

  versions(council: string, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    return this.tenant.query(council,
      `SELECT v.version_no AS "versionNo", v.reason, v.created_at AS "createdAt"
         FROM property.gov_minutes_version v JOIN property.gov_minutes mn ON mn.id = v.minutes_id
        WHERE mn.meeting_id = $1 ORDER BY v.version_no`, [meetingId]);
  }

  // =========================================================================
  //  §8.1 — the transcript
  // =========================================================================
  /**
   * Take a transcript that already exists: pasted in, or uploaded as text. This
   * is the door that works on an offline install.
   *
   * Alignment to agenda items is by ITEM NUMBER in a marker line — `[8.3]` or
   * `ITEM 8.3` at the start of a line — which is what a chamber operator, a
   * stenographer's export and most livestream caption formats can all produce.
   * A segment that matches no item is kept, unaligned, rather than discarded:
   * the transcript is retained as a searchable reference in its own right (§8.1)
   * and losing the parts nobody could file would defeat that.
   */
  async ingestTranscript(council: string, actor: Actor, meetingId: string, dto: any) {
    this.compliance.assertId(meetingId, 'meeting');
    const employeeId = this.authority.requireEmployee(actor);
    const text = String(dto?.text || '');
    if (!text.trim()) throw new BadRequestException('There is no transcript text to file.');
    if (text.length > 4_000_000) throw new BadRequestException('That transcript is larger than the 4 MB limit.');
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const t = (await c.query(
        `INSERT INTO property.gov_transcript (meeting_id, source, provider, recording_url, status, raw_text, byte_size, uploaded_by_employee_id, uploaded_by)
         VALUES ($1,$2,$3,$4,'received',$5,$6,$7,$8) RETURNING id::text`,
        [meetingId, dto?.source === 'uploaded' ? 'uploaded' : 'pasted', dto?.provider || null,
         dto?.recordingUrl || null, text, Buffer.byteLength(text), employeeId, actor.userId])).rows[0];

      return { id: t.id, ...(await this.alignInto(c, t.id, meetingId, text)) };
    });
  }

  /** Split a transcript into segments, each aligned to the agenda item its marker names. */
  private async alignInto(c: PoolClient, transcriptId: string, meetingId: string, text: string) {
    const items = (await c.query(
      `SELECT id::text, item_no AS "itemNo" FROM property.agenda_item WHERE meeting_id=$1 AND item_no IS NOT NULL`, [meetingId])).rows;
    const byNo = new Map(items.map((i: any) => [String(i.itemNo), i.id]));
    const t = { id: transcriptId };
    let currentItem: string | null = null;
    let currentNo: string | null = null;
    let order = 0, aligned = 0, unaligned = 0;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const marker = line.match(/^(?:\[\s*(?:item\s*)?([0-9]+(?:\.[0-9]+)?)\s*\]|item\s+([0-9]+(?:\.[0-9]+)?)\b)/i);
      if (marker) {
        const no = (marker[1] || marker[2]) as string;
        currentNo = no;
        currentItem = byNo.get(no) || null;
        const rest = line.slice(marker[0].length).trim();
        if (!rest) continue;
        await this.segment(c, t.id, currentItem, currentNo, rest, order++);
        currentItem ? aligned++ : unaligned++;
        continue;
      }
      await this.segment(c, t.id, currentItem, currentNo, line, order++);
      currentItem ? aligned++ : unaligned++;
    }
    await c.query(`UPDATE property.gov_transcript SET status=$2, status_detail=$3 WHERE id=$1`,
      [t.id, 'aligned', `${aligned} segment(s) aligned to an agenda item, ${unaligned} kept unaligned`]);
    return { segments: order, aligned, unaligned };
  }

  private segment(c: PoolClient, transcriptId: string, itemId: string | null, itemNo: string | null, body: string, order: number) {
    const speaker = body.match(/^([A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*){0,3})\s*:\s*/);
    return c.query(
      `INSERT INTO property.gov_transcript_segment (transcript_id, agenda_item_id, item_no, speaker, body, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [transcriptId, itemId, itemNo, speaker ? speaker[1] : null,
       speaker ? body.slice(speaker[0].length) : body, order]);
  }

  /**
   * ASKING FOR A TRANSCRIPT.
   *
   * With the transcription connection on (ML-05), the recording is sent and
   * the transcript collected when ready. Without it, rather than return a
   * cheerful 200 and never produce anything, this says so, records the intent
   * against the meeting, and leaves the transcript row in 'awaiting_provider'
   * where somebody can see it.
   */
  async requestTranscription(council: string, actor: Actor, meetingId: string, dto: any) {
    this.compliance.assertId(meetingId, 'meeting');
    const employeeId = this.authority.requireEmployee(actor);
    /* ML-05: the transcription connection, when the council has switched it on. */
    if (await this.exchange.isOn(council, 'transcription')) {
      const queued = await this.tenant.withUser(council, actor.userId, async (c) => {
        const url = String(dto?.recordingUrl || '') ||
          (await c.query(`SELECT recording_url FROM property.gov_meeting WHERE id=$1`, [meetingId])).rows[0]?.recording_url || null;
        if (!url) throw new BadRequestException('Give the address of the meeting recording (or save it on the meeting) so the service can fetch it.');
        const times = dto?.itemTimes && typeof dto.itemTimes === 'object' ? dto.itemTimes : null;
        const t = (await c.query(
          `INSERT INTO property.gov_transcript (meeting_id, source, provider, recording_url, status, status_detail, item_times, uploaded_by_employee_id, uploaded_by)
           VALUES ($1,'provider','transcription connection',$2,'transcribing',$3,$4,$5,$6) RETURNING id::text`,
          [meetingId, url, 'Sent to the transcription service. The transcript is collected when it is ready.', times ? JSON.stringify(times) : null, employeeId, actor.userId])).rows[0];
        return { id: t.id, url };
      });
      const m = await this.exchange.enqueue(council, actor.userId, {
        channel: 'transcription', kind: 'transcribe', subjectType: 'gov_transcript', subjectId: queued.id, subjectLabel: `Meeting recording`, key: queued.id,
        payload: { recordingUrl: queued.url, language: 'en-AU', speakerLabels: true, dataResidency: 'AU', reference: queued.id },
      });
      if (m?.id) await this.tenant.query(council, `UPDATE property.gov_transcript SET agency_message_id=$2 WHERE id=$1`, [queued.id, m.id]);
      return { id: queued.id, status: 'transcribing', transcribed: false, sent: true, message: 'The recording has been sent to the transcription service. The transcript appears here, aligned to the agenda, when it is ready.' };
    }
    return this.tenant.withUser(council, actor.userId, async (c) => {
      const s = await this.compliance.settings(council, c);
      const url = String(dto?.recordingUrl || '') ||
        (await c.query(`SELECT recording_url FROM property.gov_meeting WHERE id=$1`, [meetingId])).rows[0]?.recording_url || null;
      if (!s?.transcriptionProvider || !s?.transcriptionEndpoint) {
        const t = (await c.query(
          `INSERT INTO property.gov_transcript (meeting_id, source, recording_url, status, status_detail, uploaded_by_employee_id, uploaded_by)
           VALUES ($1,'provider',$2,'awaiting_provider',$3,$4,$5) RETURNING id::text`,
          [meetingId, url,
           'No transcription provider is configured for this council, so nothing was sent anywhere. Paste or upload a transcript instead, or configure a provider under Governance → Settings.',
           employeeId, actor.userId])).rows[0];
        return {
          id: t.id, status: 'awaiting_provider', transcribed: false,
          message: 'This install has no speech-to-text provider configured, and no transcript has been produced. Paste or upload one, or configure a provider.',
        };
      }
      // A provider IS configured. Everything below the seam belongs to whoever
      // attaches it; the module deliberately does not guess an API shape.
      const t = (await c.query(
        `INSERT INTO property.gov_transcript (meeting_id, source, provider, recording_url, status, status_detail, uploaded_by_employee_id, uploaded_by)
         VALUES ($1,'provider',$2,$3,'awaiting_provider',$4,$5,$6) RETURNING id::text`,
        [meetingId, s.transcriptionProvider, url,
         `Queued for ${s.transcriptionProvider}. This build has no adapter for that provider; the transcript will stay in this state until one is attached or a transcript is supplied by hand.`,
         employeeId, actor.userId])).rows[0];
      return { id: t.id, status: 'awaiting_provider', transcribed: false, provider: s.transcriptionProvider };
    });
  }

  async transcripts(council: string, meetingId: string) {
    this.compliance.assertId(meetingId, 'meeting');
    return this.tenant.query(council,
      `SELECT t.id::text, t.source, t.provider, t.status, t.status_detail AS "statusDetail",
              t.recording_url AS "recordingUrl", t.byte_size AS "byteSize", t.created_at AS "createdAt",
              (SELECT count(*)::int FROM property.gov_transcript_segment s WHERE s.transcript_id=t.id) AS "segments"
         FROM property.gov_transcript t WHERE t.meeting_id=$1 ORDER BY t.created_at DESC`, [meetingId]);
  }

  /**
   * The retained transcript, searchable, kept separate from the minutes (§8.1).
   *
   * ---- WHY THIS TAKES A CONFIDENTIALITY FLAG ------------------------------
   * A transcript is the VERBATIM record of a whole council meeting, and a
   * council meeting has a closed part. Everywhere else in this module a
   * confidential item is invisible without governance.confidential — the report
   * refuses to open, the item is not on the public agenda, the resolution is
   * not in the register, the minute item is filtered out. This route used to
   * hand back every segment to anybody holding governance.view, which meant the
   * words themselves were readable when the item they belong to was not: the
   * tendered prices, the legal advice, the personnel matter, spoken aloud.
   *
   * Two rules, and the first is the one that matters:
   *
   *  1. If the meeting had ANY confidential business, reading its transcript
   *     needs governance.confidential. Alignment of a segment to an agenda item
   *     is BEST-EFFORT — it depends on somebody having typed "[item 10.1]" into
   *     the transcript — so an unaligned segment cannot be assumed to be from
   *     the open part. Filtering only what we managed to align would leak
   *     precisely the transcripts nobody tidied up.
   *
   *  2. And even for a caller who may read confidential business, segments on a
   *     confidential item are still marked, so a screen can show what it is.
   *     (Belt and braces: it also covers an item that becomes confidential
   *     after the transcript was filed.)
   */
  async searchTranscript(council: string, transcriptId: string, q: string, mayReadConfidential: boolean) {
    this.compliance.assertId(transcriptId, 'transcript');
    const meeting = (await this.tenant.query<any>(council,
      `SELECT t.meeting_id::text AS "meetingId",
              EXISTS (SELECT 1 FROM property.agenda_item ai
                       WHERE ai.meeting_id = t.meeting_id AND ai.is_confidential) AS "hasConfidential"
         FROM property.gov_transcript t WHERE t.id=$1`, [transcriptId]))[0];
    if (!meeting) throw new NotFoundException('That transcript could not be found.');
    if (meeting.hasConfidential && !mayReadConfidential) {
      throw new ForbiddenException(
        'This meeting had business considered in closed session, and a transcript is the verbatim record of the whole meeting — '
        + 'including that part. Reading it needs the governance.confidential permission.');
    }
    const term = String(q || '').trim().slice(0, 200);
    return this.tenant.query(council,
      `SELECT s.id::text, s.item_no AS "itemNo", s.speaker, s.body, s.sort_order AS "sortOrder",
              s.started_offset_seconds AS "startedOffsetSeconds", ai.title AS "itemTitle",
              COALESCE(ai.is_confidential, false) AS "isConfidential"
         FROM property.gov_transcript_segment s
         LEFT JOIN property.agenda_item ai ON ai.id = s.agenda_item_id
        WHERE s.transcript_id=$1 ${term ? 'AND s.body ILIKE $2' : ''}
        ORDER BY s.sort_order LIMIT 500`, term ? [transcriptId, `%${term}%`] : [transcriptId]);
  }

  // =========================================================================
  //  §8.1 — the drafting itself
  // =========================================================================
  /**
   * Draft the minute wording for the resolved items of a meeting from the
   * transcript.
   *
   * Uses SrService.llmComplete — the council's own configured model, behind the
   * shared circuit breaker and concurrency cap. It returns null on any problem
   * (no key, provider down, timeout), and this method treats that as "no draft",
   * which is the correct outcome: the pre-populated wording from §9 is already
   * there and is perfectly publishable on its own. The AI is an accelerator, not
   * a dependency.
   */
  async draftFromTranscript(council: string, actor: Actor, meetingId: string, dto: any = {}) {
    this.compliance.assertId(meetingId, 'meeting');
    this.authority.requireEmployee(actor);
    const settings = await this.compliance.settings(council);
    if (settings?.aiMinutesEnabled === false) {
      return { drafted: 0, skipped: 0, message: 'AI minute drafting is switched off for this council.' };
    }
    const onlyItem = dto?.agendaItemId ? this.compliance.assertId(dto.agendaItemId, 'agenda item') : null;

    const mn = (await this.tenant.query<any>(council,
      `SELECT id::text, status, published_at AS "publishedAt" FROM property.gov_minutes WHERE meeting_id=$1`, [meetingId]))[0];
    if (!mn) throw new NotFoundException('Pre-populate the minutes before drafting from a transcript.');
    if (mn.status === 'confirmed') throw new ConflictException('Those minutes have been confirmed by the council.');
    // A language model does not amend a published statutory record. Once the
    // minutes are out, a change is a person's correction with a person's reason
    // on it (saveItem), which is a different act from generating a draft.
    if (mn.publishedAt) {
      throw new ConflictException('Those minutes have been published. Correcting a published minute is a recorded amendment made by a governance officer, not a re-draft.');
    }

    /* CONFIDENTIAL ITEMS ARE NEVER SENT TO A LANGUAGE MODEL.
     *
     * What this method does is take the verbatim debate on an agenda item and
     * post it to the council's configured provider — which, on the shipped
     * default, is a public API over the internet. For an item considered in
     * CLOSED session that is a disclosure of the exact material the council
     * resolved not to disclose: the tendered prices and the panel's scoring, the
     * legal advice on a claim, the personnel matter. It was doing that for every
     * resolved item, triggered by anybody holding governance.meeting — including
     * an officer who is not entitled to read the item themselves.
     *
     * There is no "unless they have governance.confidential" here on purpose.
     * The permission decides who inside the council may read a closed item; it
     * cannot consent on the council's behalf to sending it outside. A council
     * that genuinely wants this made a decision, and a decision needs a setting
     * and a conversation, not a permission check nobody would notice.
     *
     * The items are counted and named in the response rather than silently
     * dropped, so the officer knows those minutes are theirs to write. The
     * wording pre-populated from the resolution and the vote is already there. */
    const items = await this.tenant.query<any>(council,
      `SELECT mi.id::text, mi.item_no AS "itemNo", mi.title, mi.body, mi.agenda_item_id::text AS "agendaItemId",
              mi.confirmed_at AS "confirmedAt",
              (ai.is_confidential OR COALESCE(r.is_confidential, false)) AS "isConfidential"
         FROM property.gov_minute_item mi
         JOIN property.agenda_item ai ON ai.id = mi.agenda_item_id
         LEFT JOIN property.gov_report r ON r.id = ai.report_id
        WHERE mi.minutes_id=$1 AND ai.status IN ('resolved','noted','deferred')
          ${onlyItem ? 'AND ai.id = $2::uuid' : ''}
        ORDER BY mi.sort_order`, onlyItem ? [mn.id, onlyItem] : [mn.id]);

    let drafted = 0, skipped = 0, noTranscript = 0;
    const confidential: string[] = [];
    for (const it of items) {
      if (it.confirmedAt) { skipped++; continue; }
      if (it.isConfidential) { confidential.push(String(it.itemNo || it.title)); continue; }
      const segments = await this.tenant.query<any>(council,
        `SELECT s.speaker, s.body FROM property.gov_transcript_segment s
           JOIN property.gov_transcript t ON t.id = s.transcript_id
          WHERE s.agenda_item_id = $1 AND t.meeting_id = $2 ORDER BY s.sort_order LIMIT 400`,
        [it.agendaItemId, meetingId]);
      if (!segments.length) { noTranscript++; continue; }
      const transcript = segments.map((s: any) => `${s.speaker ? s.speaker + ': ' : ''}${s.body}`).join('\n').slice(0, 24_000);

      const system = [
        'You draft the minutes of an Australian local government council meeting.',
        'You are given the transcript of the debate on ONE agenda item, and the resolution and vote that were already captured by the governance officer.',
        'Write the minute wording for that item only.',
        settings?.minuteStyle || 'Third person, past tense, no adjectives.',
        'Do NOT invent a resolution, a vote, a mover or a seconder — those are supplied and are the record.',
        'Do NOT include a heading or the item number. Return the minute wording as plain text and nothing else.',
      ].join(' ');
      const user = [
        `AGENDA ITEM ${it.itemNo || ''}: ${it.title}`,
        '',
        'ALREADY CAPTURED (authoritative — reproduce, do not alter):',
        it.body || '(nothing captured)',
        '',
        'TRANSCRIPT OF THE DEBATE:',
        transcript,
      ].join('\n');

      const answer = await this.sr.llmComplete(council, system, user, { maxTokens: 900 });
      if (!answer) { noTranscript++; continue; }
      await this.tenant.withUser(council, actor.userId, async (c) => {
        await c.query(
          `UPDATE property.gov_minute_item SET ai_draft=$2, ai_drafted_at=now(), ai_model=$3, updated_at=now() WHERE id=$1`,
          [it.id, String(answer).trim(), 'council-configured language model']);
      });
      drafted++;
    }
    const closedNote = confidential.length
      ? ` ${confidential.length} confidential item${confidential.length === 1 ? '' : 's'} (${confidential.join(', ')}) `
        + 'were not drafted: the debate on an item considered in closed session is never sent to a language model. '
        + 'Their wording is already pre-populated from the resolution and the vote, and is yours to finish.'
      : '';
    return {
      drafted, skipped, itemsWithoutTranscript: noTranscript,
      confidentialSkipped: confidential.length,
      message: (drafted
        ? `${drafted} item${drafted === 1 ? '' : 's'} drafted. Nothing is published until a governance officer reviews and confirms each one.`
        : 'No drafts were produced — either there is no transcript aligned to these items, or the language model is not configured or not reachable. The wording pre-populated from the agenda and the resolutions is unaffected.')
        + closedNote,
    };
  }
}

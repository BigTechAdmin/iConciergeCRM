import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { MaintenanceService } from '../jobs/maintenance.service';
import { sentenceFromMappingSql } from './disposal.sql';

/* =============================================================================
 * THE CATCH-UP: SENTENCING EVERYTHING THAT WAS NOT SENTENCED WHEN IT ARRIVED.
 *
 * ============================ WHAT THIS IS =================================
 *
 * A document is now sentenced in the same operation that DESCRIBES it — see
 * RecordMetadataService.captureBatch, and the header there for why that could
 * not go on waiting for a button. This pass is what covers everything that was
 * not:
 *
 *   • a council that has just loaded FA450 and holds four hundred thousand
 *     documents described and none of them sentenced;
 *   • a document whose capture-time sentencing FAILED. Capture must never fail
 *     an upload, so a sentence it could not compose is logged and skipped, and
 *     the row is left with no sentence at all — which is exactly what this
 *     pass's anti-join looks for;
 *   • a document whose record type or register was mapped AFTER it was filed.
 *     Nothing existed to sentence it under at capture, and a records manager
 *     finishing their mappings in week three must not have to know that;
 *   • a document brought in by the cutover document loader.
 *
 * It is therefore no longer only an upgrade tool, and it does not wait to be
 * asked: it runs from the ordinary maintenance tick (see `onModuleInit`), so
 * nothing accumulates unsentenced between one administrator's visits to a
 * screen.
 *
 * ====================== IDEMPOTENT, RESUMABLE, BATCHED ======================
 *
 * All three fall out of ONE property, copied deliberately from
 * RecordBackfillService (which describes the documents this then sentences):
 *
 *     a pass only ever looks at records that have NO sentence row at all.
 *
 * That is an anti-join on the primary key. There is no cursor to store, nothing
 * to resume from and no state that can go stale. Kill it half way and the next
 * pass carries on from where the data is, not from where a bookmark said it was.
 * Run it twice and the second run changes nothing — and it cannot overwrite a
 * MANUAL sentence a records officer made, because a sentenced record is not in
 * the candidate set. The `ON CONFLICT DO NOTHING` behind it is belt and braces.
 *
 * ON THE QUEUE, ONE BATCH PER JOB. The measured ceiling is 2.5 jobs per second
 * per instance, so a job per document would take a day and a half for 400,000 of
 * them and would crowd out every notification and every email while it did. A
 * job per batch of five hundred is roughly a thousand jobs, at a rate the queue
 * does not notice, and it re-enqueues itself only while there is more to do.
 *
 * ================= WHY A RECORD CAN COME OUT UNSENTENCED ===================
 *
 * The candidate must resolve to a real disposal class through the ONE function
 * that answers it — `disposal.class_for_record` (migration 0222): the mapping on
 * the record's own TYPE first ("an Illegal Dumping request is 450.28.03"), then
 * the register and document type through the classification map, typed row
 * first, the register's fallback second. Where nothing in that chain names a
 * usable disposal class, the record is LEFT ALONE and counted — it is not
 * sentenced under something nobody chose.
 *
 * That is a deliberate refusal to be helpful. A mapping for "property +
 * Certificate" exists because a records manager decided certificates are their
 * own filing category; sentencing one under the property register's catch-all
 * because nobody has finished the typed rows yet would apply a retention period
 * they did not choose, and it would look finished. The count appears on the
 * screen as work still to do, which is what it is.
 * ===========================================================================*/

const QUEUE = 'disposal.sentence';

/** Records sentenced per job. Same reasoning and same order of magnitude as the
 *  records backfill: a whole holding is a thousand jobs rather than four hundred
 *  thousand, and a restart loses at most this much work — which costs nothing,
 *  because the next pass simply finds them again. */
const BATCH = Number(process.env.DISPOSAL_SENTENCE_BATCH ?? 500);

/** A pause between self-enqueued passes. This work is never urgent. */
const PASS_DELAY_MS = Number(process.env.DISPOSAL_SENTENCE_DELAY_MS ?? 2000);

/**
 * HOW OFTEN THE CATCH-UP LOOKS, PER COUNCIL.
 *
 * The maintenance tick fires every minute. Asking this question every minute is
 * the wrong trade: on a council whose remainder is permanently unmapped — a
 * register nobody has finished mapping — the candidate query would evaluate
 * `disposal.class_for_record` over every unsentenced description sixty times an
 * hour, for ever, and find nothing every time. That is not a background task,
 * it is the load.
 *
 * Fifteen minutes is chosen against what the delay actually costs. Nothing is
 * destroyed early by a document being unsentenced for a quarter of an hour; the
 * ordinary path is capture, which sentences the document in the same operation
 * that stores it, and this only ever picks up what capture could not. A council
 * that wants it sooner has the button, which is unchanged.
 */
const SWEEP_MS = Number(process.env.DISPOSAL_SENTENCE_SWEEP_MS ?? 900_000);

@Injectable()
export class SentenceBackfillService implements OnModuleInit {
  private readonly log = new Logger('DisposalSentencing');

  constructor(
    private readonly tenant: TenantService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    private readonly maintenance: MaintenanceService,
  ) {}

  onModuleInit(): void {
    this.registry.register(QUEUE, async ({ council }) => this.runJob(council));

    /* ------------------------------------------------------------------------
     * THE CALENDAR MOVING IS NOBODY'S ACTION, SO IT HAS TO BE SOMEBODY'S JOB.
     *
     * Every other input to a due date is an event somebody caused: a record is
     * sentenced, a trigger date is entered, a retention is corrected. The last
     * one is not. A record sentenced 'destroy 7 years after action completed' on
     * a service request finalised in 2019 becomes due at midnight on an ordinary
     * Tuesday in 2026 with nobody touching anything.
     *
     * `state` is stored (0215), so without this it would simply stay 'sentenced'
     * for ever and never appear on a disposal run. So it runs on the ordinary
     * maintenance tick beside the records prune, rather than being a button
     * somebody has to know to press.
     *
     * ONLY THE ROWS THE CALENDAR CAN MOVE. The tick fires every minute, and a
     * full recompute is a scan of every sentence a council holds — four hundred
     * thousand of them, joined to three other tables, with a per-row function
     * call. Once a minute, for ever, that is not a background task; it is the
     * load. `p_only_movable` narrows it to the two index-supported arms that can
     * change without an event: a due date that has now passed, and a record
     * waiting on a trigger a register can supply. See migrations 0216 and 0220.
     *
     * Not leader-gated and safe to race: two instances recomputing at once
     * compute the same answer and the second writes nothing.
     * ---------------------------------------------------------------------- */
    this.maintenance.onCouncilTick('disposal.recompute', async (council) => {
      const moved = await this.recomputeDue(council);
      const pruned = await this.prune(council);
      if (moved > 0) this.log.log(`${moved} sentence(s) changed state as the calendar moved (${council}).`);
      if (pruned > 0) this.log.log(`Pruned ${pruned} sentence(s) whose record is gone (${council}).`);
    });

    /* ------------------------------------------------------------------------
     * AND THE CATCH-UP ITSELF, BECAUSE A BUTTON IS NOT A GUARANTEE.
     *
     * This pass existed and was correct, and nothing ever queued it. The tick
     * above registered `disposal.recompute`, which moves sentences that ALREADY
     * EXIST as the calendar passes their due date; `disposal.sentence` was
     * enqueued only by `start()`, from an administrator pressing "sentence
     * everything". So a document whose capture-time sentencing failed, or whose
     * type was mapped after it was filed, sat unsentenced until somebody
     * happened to open that screen — which on a council that has finished its
     * implementation is never.
     *
     * Same shape as `records.prune` beside it: not leader-gated, safe to race,
     * and it enqueues rather than doing the work inline — a tick hook that ran a
     * batch of five hundred sentences would hold the maintenance sweep for every
     * council behind it.
     *
     * THE DEDUPE KEY IS RIGHT HERE AND WRONG ON THE SELF-ENQUEUE. `uq_job_dedupe`
     * (0179) is partial over status IN ('queued','running'), so this key gives
     * at-most-one-pending: a tick that fires while a chain is still working adds
     * nothing, which is exactly what is wanted. See `runJob` for the other half
     * of that sentence, and for the bug it used to be.
     *
     * The cheap probe first. `remaining()` is the honest question and the one
     * the button asks, but it evaluates class_for_record per candidate; asking
     * it on a schedule would make a council with a large unmapped remainder pay
     * for it for ever. "Is there ANY described document with no sentence row"
     * is one anti-join that stops at the first row, and when the answer is no —
     * the steady state, once capture is doing the work — nothing else runs.
     * ---------------------------------------------------------------------- */
    this.maintenance.onCouncilTick('disposal.sentence.catchup', async (council) => {
      const last = this.lastSweep.get(council) ?? 0;
      if (Date.now() - last < SWEEP_MS) return;
      this.lastSweep.set(council, Date.now());
      if (!await this.anyUnsentenced(council)) return;
      const r = await this.jobs.enqueue(council, QUEUE, {}, { dedupeKey: QUEUE, maxAttempts: 3 });
      if (!r.deduped) this.log.log(`Sentencing catch-up queued for ${council}: described documents are waiting for a sentence.`);
    });
  }

  /** When this instance last let the catch-up look, per council. In memory on
   *  purpose: it is a rate limit on a cheap query, not a fact about the council,
   *  and a restart that makes one extra sweep happen costs one query. */
  private readonly lastSweep = new Map<string, number>();

  /** Ask for the pass to run. `dedupeKey` gives at-most-one-pending, so pressing
   *  the button four times gets one pass rather than four competing ones. */
  async start(council: string, userId: string | null) {
    const remaining = await this.remaining(council);
    const unmapped = await this.unmapped(council);
    if (!remaining) {
      return { started: false, remaining: 0, unmapped, message: unmapped
        ? `Every document that can be sentenced already is. ${unmapped.toLocaleString('en-AU')} more are waiting on a classification mapping that has no disposal class — set those and run this again.`
        : 'Every described document is already sentenced. There is nothing to do.' };
    }
    const r = await this.jobs.enqueue(council, QUEUE, {}, { dedupeKey: QUEUE, maxAttempts: 3, userId });
    return {
      started: !r.deduped, remaining, unmapped,
      message: r.deduped
        ? 'A sentencing pass is already running. It will work through the rest on its own.'
        : `Sentencing ${remaining.toLocaleString('en-AU')} document(s) from the classification map`
          + (unmapped ? `. A further ${unmapped.toLocaleString('en-AU')} are waiting on a mapping with no disposal class` : '')
          + '.',
    };
  }

  private async runJob(council: string) {
    const pass = await this.runPass(council, BATCH);
    if (pass.sentenced > 0) {
      /* ----------------------------------------------------------------------
       * NO DEDUPE KEY ON THE SELF-ENQUEUE, AND THIS IS THE WHOLE CHAIN.
       *
       * The same bug RecordBackfillService documents, in the same words, because
       * this file copied its pattern before that one was corrected: the
       * re-enqueue carried `dedupeKey: QUEUE`, exactly like `start()` does. But
       * `uq_job_dedupe` (0179) is partial over status IN ('queued','running'),
       * and at this moment THIS job is still 'running' and still holds the key —
       * so the insert hit ON CONFLICT DO NOTHING and returned nothing. The chain
       * died after ONE pass: five hundred documents were sentenced and the
       * remaining three hundred and ninety-nine thousand five hundred were never
       * touched. Nothing failed and nothing said so; the count on the screen
       * simply stopped moving.
       *
       * `start()` and the maintenance tick keep their key, which is what
       * actually prevents a second chain: a chain always has a job queued or
       * running (this enqueue happens before the current job completes), so a
       * button press or a tick during a chain is still deduped by it.
       *
       * And if two chains ever did overlap, a pass is an anti-join plus ON
       * CONFLICT DO NOTHING — the cost is duplicated work for one batch, not
       * duplicated rows and never a second sentence.
       * -------------------------------------------------------------------- */
      await this.jobs.enqueue(council, QUEUE, {}, {
        maxAttempts: 3, runAt: new Date(Date.now() + PASS_DELAY_MS),
      });
    } else {
      this.log.log(`Disposal sentencing for ${council} has nothing left to sentence.`);
    }
    return pass;
  }

  /**
   * Sentence up to `limit` described records from the classification map.
   *
   * ONE statement. The trigger date, the due date and the state all come out of
   * the functions in migration 0216 — the same three functions the single-record
   * path uses — so a record sentenced in bulk and a record sentenced by hand
   * cannot end up with different arithmetic behind the same class.
   */
  async runPass(council: string, limit = BATCH) {
    /* Every class that can be sentenced to has its periods in the trigger table
     * before anything is sentenced against it. A class loaded under 0215/0216
     * carries them on the legacy columns instead, and a due date computed from a
     * class with no trigger rows is no due date at all — the whole register
     * would come back blank. One direction, idempotent; see migration 0220. */
    await this.tenant.query(council, `SELECT disposal.ensure_class_triggers()`);

    // The statement itself is in disposal.sql.ts, because capture runs the same
    // one at upload time. Two spellings of "what is this document sentenced
    // under" is how a resident's photograph and a migrated scan come out with
    // different arithmetic behind the same class.
    const rows = await this.tenant.query<{ n: number }>(council,
      sentenceFromMappingSql('true', 'ORDER BY m.registered_at LIMIT $1'), [limit]);
    return { sentenced: rows.length, batch: limit };
  }

  /**
   * THROW AWAY THE SENTENCE OF A RECORD THAT IS NO LONGER THERE.
   *
   * record_sentence is keyed by the polymorphic (table, column, row) identity, so
   * it has no foreign key and nothing removes its rows when a document goes — an
   * attachment deleted, a migration reverted, a privacy erasure run. Exactly the
   * problem RecordBackfillService.prune() solves for descriptions, and for the
   * same reason: a leftover row is a claim about a record the council no longer
   * holds.
   *
   * A sentence in a DECIDED state is never pruned. 'disposed' and 'transferred'
   * are the two cases where the record is SUPPOSED to be gone — pruning those
   * would delete the trail on the way to the disposal register — and 'on_hold'
   * and 'approved' are decisions a person made that must survive.
   */
  async prune(council: string, limit = BATCH): Promise<number> {
    const rows = await this.tenant.query<{ n: number }>(council,
      `DELETE FROM disposal.record_sentence s
        WHERE (s.blob_table, s.blob_column, s.row_id) IN (
              SELECT x.blob_table, x.blob_column, x.row_id
                FROM disposal.record_sentence x
                LEFT JOIN platform.record_metadata m
                       ON m.blob_table = x.blob_table AND m.blob_column = x.blob_column AND m.row_id = x.row_id
               WHERE m.row_id IS NULL
                 AND x.state NOT IN ('disposed','transferred','on_hold','approved')
               LIMIT $1)
        RETURNING 1 AS n`, [limit]);
    return rows.length;
  }

  /**
   * Recompute only the sentences the CALENDAR can have moved — what the
   * once-a-minute maintenance tick calls. Two index-supported arms; see the note
   * on the tick above and the header of migration 0216.
   */
  async recomputeDue(council: string): Promise<number> {
    const rows = await this.tenant.query<{ n: number }>(council,
      `SELECT disposal.recompute(NULL, NULL, NULL, NULL, true) AS n`);
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * Recompute EVERY sentence. A whole-register pass, for a records manager who
   * has just corrected something and wants to see the effect now, and for the
   * self-test. Not on the tick — see `recomputeDue`.
   */
  async recomputeAll(council: string): Promise<number> {
    const rows = await this.tenant.query<{ n: number }>(council, `SELECT disposal.recompute() AS n`);
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * IS THERE ANY DESCRIBED DOCUMENT WITH NO SENTENCE AT ALL — the cheap probe
   * the maintenance tick asks before it queues anything.
   *
   * Deliberately NOT `remaining()`. That one resolves `disposal.class_for_record`
   * for every candidate to answer the honest question "how many of these can we
   * actually sentence", which is the right question for a screen and the wrong
   * one for a schedule: a council with a large permanently-unmapped remainder
   * would pay for that resolution every sweep, for ever, to be told nothing has
   * changed. This is one anti-join on the primary key with LIMIT 1, and in the
   * steady state — every capture sentencing its own document — the answer is
   * false and the tick costs a single indexed probe.
   *
   * It over-answers, on purpose: it says yes when everything left is unmapped,
   * and the pass that follows sentences nothing and stops (runJob does not chain
   * on a pass that sentenced nothing). One wasted pass per sweep interval is the
   * price of never needing a person to notice.
   */
  async anyUnsentenced(council: string): Promise<boolean> {
    const r = (await this.tenant.query<{ any: boolean }>(council,
      `SELECT EXISTS (
         SELECT 1
           FROM platform.record_metadata m
           LEFT JOIN disposal.record_sentence s
                  ON s.blob_table = m.blob_table AND s.blob_column = m.blob_column AND s.row_id = m.row_id
          WHERE s.row_id IS NULL
          LIMIT 1) AS any`))[0];
    return !!r?.any;
  }

  /** Described records that can be sentenced from the mapping and are not yet.
   *  Same resolution as the pass — disposal.class_for_record — so this number
   *  and what the pass actually does cannot disagree. */
  async remaining(council: string): Promise<number> {
    const r = (await this.tenant.query<{ n: number }>(council,
      `SELECT count(*)::int AS n
         FROM platform.record_metadata m
         LEFT JOIN disposal.record_sentence s
                ON s.blob_table=m.blob_table AND s.blob_column=m.blob_column AND s.row_id=m.row_id
         JOIN LATERAL (SELECT disposal.class_for_record(m.blob_table, m.row_id,
                                                        m.register_code, m.document_type) AS class_id) map ON true
         JOIN disposal.class dc ON dc.id = map.class_id AND dc.is_active AND NOT dc.is_heading
        WHERE s.row_id IS NULL`))[0];
    return Number(r?.n ?? 0);
  }

  /**
   * Described records that resolve to NO usable class — the work list.
   *
   * A record type nobody has mapped whose register default is missing, or points
   * at nothing, or points at a HEADING (which authorises nothing and sentences
   * nothing) all come out the same way: `class_for_record` answers NULL and the
   * document is COUNTED rather than sentenced under something nobody chose.
   * Counting it is the whole point — a document left silently unsentenced is a
   * council that believes it has finished.
   */
  async unmapped(council: string): Promise<number> {
    const r = (await this.tenant.query<{ n: number }>(council,
      `SELECT count(*)::int AS n
         FROM platform.record_metadata m
         LEFT JOIN disposal.record_sentence s
                ON s.blob_table=m.blob_table AND s.blob_column=m.blob_column AND s.row_id=m.row_id
         LEFT JOIN LATERAL (SELECT disposal.class_for_record(m.blob_table, m.row_id,
                                                             m.register_code, m.document_type) AS class_id) map ON true
         LEFT JOIN disposal.class hc ON hc.id = map.class_id
        WHERE s.row_id IS NULL AND (map.class_id IS NULL OR hc.is_heading OR NOT hc.is_active)`))[0];
    return Number(r?.n ?? 0);
  }
}

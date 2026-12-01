import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../../database/tenant.service';
import { JobService } from '../../jobs/job.service';
import { JobRegistry } from '../../jobs/job.registry';
import { AttachmentStorageService } from '../../storage/attachment-storage.service';
import { CATEGORY_REASON, candidateSql, holdExplain } from './disposal-run.sql';
import { DisposalDueService, DueFilter } from './disposal-due.service';
import { destroySql, disposalTarget, rowStateSql } from './disposal-targets';

/* =============================================================================
 * PROPOSE → AUTHORISE → EXECUTE.
 *
 * This is the highest-consequence code in the product. Destroyed is destroyed:
 * there is no recovery path from a wrong answer here, so every decision below is
 * made the way that fails toward NOTHING WAS DESTROYED rather than toward THE
 * RUN COMPLETED.
 *
 * ========================= 1. THE TWO-PERSON RULE ===========================
 *
 * 0215 puts `authorised_by <> proposed_by` in the schema, and it belongs there —
 * a run inserted by a script is subject to it too. But a constraint violation
 * surfacing at the browser as `new row for relation "run" violates check
 * constraint "run_two_person_chk"` is not a control anybody can act on. So the
 * rule is enforced HERE, first, with the sentence that explains it: one person
 * who can both propose and authorise is not a control, it is a button.
 *
 * ================== 2. A PROPOSAL IS A SNAPSHOT, NOT A QUERY =================
 *
 * `disposal.item` rows are written at PROPOSAL time and the execution works
 * from them. Authorising a list is not authorising whatever that query returns
 * later, and between the two the world moves: a hold appears, a record is
 * deleted, a class is corrected, a trigger date is entered, custody passes to an
 * EDRMS. So every item is RE-VERIFIED at execution against the same candidate
 * query the due list uses, and anything that no longer qualifies is skipped and
 * REPORTED — `skipped_hold` or `skipped_changed`, never silence.
 *
 * =================== 3. PER-ITEM FAILURE IS NOT RUN FAILURE ==================
 *
 * An unreachable object store is one item's problem. A run that aborted on it
 * would leave a council with a half-finished destruction and no register entry
 * for the half that worked. The item is `failed`, the run carries on, and the
 * failed items are re-runnable — the same authorisation, the same snapshot.
 *
 * =================== 4. THE ORDER: BYTES FIRST, ROW SECOND ===================
 *
 * The external object is deleted BEFORE the row that points at it. The other
 * order orphans bytes: the row goes, nothing knows the key any more, and the
 * council's "destroyed" document sits in a bucket for ever. This order can
 * leave a row pointing at an object that is already gone, which is recoverable
 * — a re-run finds the row, the delete is a no-op, and the row goes.
 *
 * And the delete is VERIFIED. AttachmentStorageService.remove is best-effort by
 * design (an orphaned object is cheaper than a record that cannot be deleted),
 * so it swallows errors — which is exactly wrong for a destruction. `stat()`
 * afterwards is what turns "we asked" into "it is gone": absent is null, and
 * anything that means "I could not ask" throws and the item fails.
 *
 * ======================== 5. `partially_completed` ==========================
 *
 * A run that finishes with failed items is FINISHED. There is no
 * `partially_completed` state here, and `getOne` publishes `finished` and
 * `terminalStatuses` from the server so no poller has to keep its own copy of
 * the terminal list — the bug where a "finished with problems" status is read as
 * "still running" has been made in this product before, and a poller waiting for
 * a disposal run to finish would wait for ever.
 *
 * ================= 6. `finished` IS NOT "THE STATE IS TERMINAL" =============
 *
 * That sentence used to be implemented as `state IN ('executed','cancelled')`,
 * and it was wrong in the one direction this file is not allowed to be wrong in:
 * it said the work was over while the work was still to come.
 *
 * `retryFailed` clears the outcome on the failed items and queues another pass.
 * The run's STATE does not change — it is still `executed`, correctly, because
 * the authorisation and the register entries are unchanged — so from the moment
 * that button is pressed until the retry pass claims the items, the run had
 * items with no outcome, a job on the queue, and `finished: true` on the wire.
 * A records officer watching the screen saw the poll stop (DisposalRuns.tsx
 * stops polling on `finished`) and the counts freeze; any other poller was told
 * the destruction was over while records were still to be destroyed.
 *
 * There was a second, narrower window with the same shape: the counters on the
 * run row are recomputed at the END of a batch, so between the commit that wrote
 * the last item's outcome and the recount that followed it, a reader saw zero
 * items outstanding beside a `failed_count` left over from the previous pass —
 * a run reporting a failure it no longer had.
 *
 * Both are gone, and both by the same rule: WHAT THIS SERVICE PUBLISHES ABOUT A
 * RUN IS DERIVED FROM ITS ITEMS, IN THE SAME READ. `finished` means cancelled
 * (nothing more will ever happen to it) or executed WITH NOTHING LEFT TO DO, and
 * the counts come from `disposal.item` rather than from a column that is correct
 * only at rest. The stored counters remain — the certificate is a snapshot and
 * wants one — but nothing decides anything from them while a run is moving.
 *
 * Destroyed is destroyed, so this fails toward NOT FINISHED: a run with an
 * unresolved item reports unfinished even if its state says otherwise.
 * ===========================================================================*/

import { RegisterCount } from '../../common/register-cap';

const QUEUE = 'disposal.run';

/** How many disposal runs the register returns, named once so the list read and the
 *  count endpoint beside it cannot drift apart. */
const RUNS_REGISTER_CAP = 200;

/** Items destroyed per job. One job is one short transaction per item and a
 *  restart loses at most this many items of PROGRESS — never any work, because
 *  an item with no outcome is simply picked up again. The measured queue
 *  ceiling is 2.5 jobs/s per instance, so a job per item would make a 5,000
 *  item run take half an hour of queue and crowd out every notification while
 *  it did. */
const BATCH = Number(process.env.DISPOSAL_BATCH ?? 200);

/** A pause between self-enqueued passes. Nothing about a disposal run is
 *  urgent; the records have been due for months. */
const PASS_DELAY_MS = Number(process.env.DISPOSAL_PASS_DELAY_MS ?? 1000);

/**
 * The most items one run may carry.
 *
 * Not a performance limit — a bound on what a person can actually authorise. A
 * disposal certificate is a document a council files and answers a GIPA
 * application from; a run of 200,000 items is not a list anybody read before
 * signing it. Narrowing the scope and running several is the honest shape of the
 * work, and it also keeps each certificate small enough to print.
 */
const MAX_ITEMS = Number(process.env.DISPOSAL_MAX_ITEMS ?? 5000);

@Injectable()
export class DisposalRunService implements OnModuleInit {
  private readonly log = new Logger('DisposalRun');

  constructor(
    private readonly tenant: TenantService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    private readonly storage: AttachmentStorageService,
    private readonly due: DisposalDueService,
  ) {}

  onModuleInit(): void {
    this.registry.register(QUEUE, async ({ council, payload }) => this.runJob(council, payload?.runId));
  }

  // =========================================================================
  //  Propose
  // =========================================================================

  /**
   * What a run over this filter would contain, WITHOUT creating one. The held
   * records are counted separately and shown, because "nothing is due" and
   * "everything that is due is frozen by a GIPA application" are different
   * answers and only one of them means there is nothing to do.
   */
  async preview(council: string, f: DueFilter) {
    const rows = await this.due.proposable(council, f, MAX_ITEMS);
    const over = rows.length > MAX_ITEMS;
    const take = rows.slice(0, MAX_ITEMS);
    const held = take.filter((r) => r.held);
    return {
      total: take.length,
      toDestroy: take.length - held.length,
      held: held.length,
      overLimit: over, maxItems: MAX_ITEMS,
      note: over
        ? `More than ${MAX_ITEMS} records are due under this filter. Narrow it — by register, authority, class or date — `
          + 'and run several. A disposal certificate is a document somebody has to be able to read before they sign it.'
        : null,
      items: take.map((r) => this.due.shape(r)),
    };
  }

  async propose(council: string, userId: string | null, dto: any) {
    if (!userId) throw new BadRequestException('A disposal run has to be proposed by a signed-in officer.');
    const f: DueFilter = dto?.filter || {};
    const rows = await this.due.proposable(council, f, MAX_ITEMS);
    if (rows.length > MAX_ITEMS) {
      throw new BadRequestException(
        `More than ${MAX_ITEMS} records are due under this filter. Narrow it and run several — a certificate nobody `
        + 'can read is not evidence that anybody authorised anything.');
    }
    if (!rows.length) throw new BadRequestException('Nothing is due under that filter, so there is nothing to propose.');

    // The sizes and checksums, read now, because after the destruction there is
    // nothing left to read them from. A checksum on the register is what lets a
    // council answer "was THIS the document?" years later without holding it.
    const sizes = await this.sizes(council, rows);

    return this.tenant.withUser(council, userId, async (c) => {
      const reference = await this.nextReference(c);
      const run = (await c.query(
        `INSERT INTO disposal.run (reference, state, scope_note, proposed_by, proposed_at, item_count, held_count)
              VALUES ($1, 'proposed', $2, $3::uuid, now(), 0, 0) RETURNING *`,
        [reference, String(dto?.scopeNote || '').trim() || this.describeFilter(f), userId])).rows[0];

      const col = <T>(fn: (r: any) => T) => rows.map(fn);
      await c.query(
        `INSERT INTO disposal.item (run_id, blob_table, blob_column, row_id, title_at_disposal, register_code,
                                    external_container, document_date, authority_number, class_no, class_description,
                                    disposal_action, due_on, byte_size, checksum_sha256, outcome, outcome_detail)
         SELECT $1::uuid, t.* FROM unnest(
                $2::text[], $3::text[], $4::uuid[], $5::text[], $6::text[], $7::text[], $8::date[], $9::text[],
                $10::text[], $11::text[], $12::text[], $13::date[], $14::bigint[], $15::text[], $16::text[], $17::text[]
              ) AS t(blob_table, blob_column, row_id, title_at_disposal, register_code, external_container,
                     document_date, authority_number, class_no, class_description, disposal_action, due_on,
                     byte_size, checksum_sha256, outcome, outcome_detail)`,
        [run.id,
         col((r) => r.blob_table), col((r) => r.blob_column), col((r) => r.row_id),
         col((r) => r.title), col((r) => r.register_code), col((r) => r.external_container),
         col((r) => r.document_date), col((r) => r.authority_number), col((r) => r.class_no),
         col((r) => r.class_description), col((r) => r.disposal_action), col((r) => r.due_on),
         col((r) => sizes.get(this.key(r))?.byte_size ?? null),
         col((r) => sizes.get(this.key(r))?.checksum ?? null),
         // A HELD RECORD IS NOT LEFT OUT OF THE PROPOSAL — it is put IN it,
         // already marked. The person authorising has to see what was held back
         // and why; a hold that removed rows from the list before anybody saw it
         // would be a silent skip, which is the thing 0215 explicitly forbids.
         col((r) => (r.held ? 'skipped_hold' : null)),
         col((r) => (r.held ? holdExplain(r) : null))]);

      await this.recount(c, run.id);
      return this.detail(c, run.id);
    });
  }

  // =========================================================================
  //  Authorise, cancel
  // =========================================================================

  async authorise(council: string, userId: string | null, id: string, dto: any = {}) {
    if (!userId) throw new BadRequestException('A disposal run has to be authorised by a signed-in officer.');
    return this.tenant.withUser(council, userId, async (c) => {
      const run = (await c.query(`SELECT * FROM disposal.run WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!run) throw new NotFoundException('Disposal run not found');
      if (run.state === 'executed') throw new BadRequestException('That run has already been executed. An executed run cannot be changed.');
      if (run.state === 'cancelled') throw new BadRequestException('That run was cancelled.');
      if (run.state !== 'proposed') throw new BadRequestException('Only a proposed run can be authorised.');

      /* THE TWO-PERSON RULE. Refused here, in words, before the schema refuses
       * it in constraint language. The whole defence of an automated
       * destruction is that a second human with the authority to do so looked
       * at the list. */
      if (run.proposed_by && run.proposed_by === userId) {
        throw new ForbiddenException(
          'The officer who proposed a disposal run cannot authorise it. This is an irreversible destruction of '
          + 'council records — a second authorised officer has to look at the list and approve it. One person who '
          + 'can both propose and authorise is not a control, it is a button.');
      }

      const updated = (await c.query(
        `UPDATE disposal.run
            SET state = 'authorised', authorised_by = $2::uuid, authorised_at = now(),
                scope_note = COALESCE(NULLIF($3, ''), scope_note), updated_at = now()
          WHERE id = $1 RETURNING *`,
        [id, userId, String(dto?.note || '').trim()])).rows[0];
      this.log.warn(`Disposal run ${updated.reference} authorised (${updated.item_count} record(s) to destroy).`);
      return this.detail(c, id);
    });
  }

  async cancel(council: string, userId: string | null, id: string, dto: any = {}) {
    const why = String(dto?.reason || '').trim();
    if (!why) throw new BadRequestException('Say why the run is being cancelled.');
    return this.tenant.withUser(council, userId, async (c) => {
      const run = (await c.query(`SELECT * FROM disposal.run WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!run) throw new NotFoundException('Disposal run not found');
      if (run.state === 'executed') {
        throw new BadRequestException(
          'An executed run cannot be cancelled. The records are gone; the register entry is the evidence that they '
          + 'went lawfully, and it does not get to be withdrawn.');
      }
      await c.query(
        `UPDATE disposal.run SET state='cancelled', cancelled_at=now(), cancel_reason=$2, updated_at=now() WHERE id=$1`,
        [id, why]);
      return this.detail(c, id);
    });
  }

  // =========================================================================
  //  Execute
  // =========================================================================

  async execute(council: string, userId: string | null, id: string) {
    const run = await this.tenant.withUser(council, userId, async (c) => {
      const r = (await c.query(`SELECT * FROM disposal.run WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new NotFoundException('Disposal run not found');
      if (r.state === 'draft' || r.state === 'proposed') {
        throw new ForbiddenException(
          'That run has not been authorised. A disposal run cannot be executed until a second officer has authorised '
          + 'it — see the two-person rule.');
      }
      if (r.state === 'cancelled') throw new BadRequestException('That run was cancelled.');
      if (!r.authorised_by || !r.authorised_at) {
        throw new ForbiddenException('That run has no authorisation recorded against it and cannot be executed.');
      }
      const left = Number((await c.query(
        `SELECT count(*)::int AS n FROM disposal.item WHERE run_id = $1 AND outcome IS NULL`, [id])).rows[0]?.n || 0);
      if (!left) throw new BadRequestException('Every item in that run has already been dealt with.');
      return r;
    });

    // Enqueued after the transaction commits, so the worker cannot start before
    // the state it is about to read is visible. `dedupeKey` gives at-most-one
    // pending pass per run, so pressing the button twice does not start two.
    const job = await this.jobs.enqueue(council, QUEUE, { runId: id },
      { dedupeKey: `${QUEUE}:${id}`, maxAttempts: 3, priority: 20, userId });
    return { id, reference: run.reference, state: run.state, jobId: job.id, queued: !job.deduped };
  }

  /**
   * Re-run the items that failed.
   *
   * An executed run is immutable in every way that matters — the item list, the
   * authorisation, the register entries. This is not an exception to that: it
   * clears the outcome on `failed` items ONLY, keeping what went wrong in
   * `outcome_detail`, and puts them back through the same verification. A hold
   * placed since still stops them, a record deleted since is still reported as
   * changed. Finishing an authorised destruction that a broken file share
   * interrupted is completing the authorisation, not re-issuing it.
   */
  async retryFailed(council: string, userId: string | null, id: string) {
    const n = await this.tenant.withUser(council, userId, async (c) => {
      const run = (await c.query(`SELECT * FROM disposal.run WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!run) throw new NotFoundException('Disposal run not found');
      if (run.state !== 'executed' && run.state !== 'authorised') {
        throw new BadRequestException('Only an authorised or executed run has items that can be retried.');
      }
      const r = await c.query(
        `UPDATE disposal.item
            SET outcome = NULL,
                outcome_detail = 'Retried after: ' || COALESCE(outcome_detail, 'failure')
          WHERE run_id = $1 AND outcome = 'failed' RETURNING id`, [id]);
      /* IN THE SAME TRANSACTION AS THE CLEAR, because an item whose outcome has
       * been cleared is not a failure any more — it is unattempted. Without this
       * the run row went on saying `failed_count = 1` with no failed item under
       * it until the retry pass happened to recount, and that number is what a
       * disposal certificate prints. The counters on this table are DERIVED
       * (see `recount`); a derivation that is only true between passes is not a
       * derivation, it is a cache with no invalidation. */
      if (r.rowCount) await this.recount(c, id);
      return r.rowCount || 0;
    });
    if (!n) return { id, retried: 0, message: 'Nothing in that run failed.' };
    const job = await this.jobs.enqueue(council, QUEUE, { runId: id },
      { dedupeKey: `${QUEUE}:${id}`, maxAttempts: 3, priority: 20, userId });
    return { id, retried: n, jobId: job.id, queued: !job.deduped };
  }

  /** One job = one batch, plus a re-enqueue while there is more to do. */
  private async runJob(council: string, runId: string) {
    if (!runId) throw new Error('disposal.run job with no runId');
    const run = (await this.tenant.query<any>(council, `SELECT * FROM disposal.run WHERE id = $1`, [runId]))[0];
    if (!run) throw new Error(`Disposal run ${runId} not found`);
    if (run.state === 'cancelled') return { cancelled: true };
    if (!run.authorised_by || !run.authorised_at) {
      // Belt and braces with the check in execute(). A job payload is not an
      // authorisation, and a run whose authorisation vanished between the
      // button and the worker must not destroy anything.
      throw new Error(`Disposal run ${run.reference} has no authorisation recorded; refusing to execute it.`);
    }

    const pass = await this.processBatch(council, run, BATCH);

    const left = Number((await this.tenant.query<{ n: number }>(council,
      `SELECT count(*)::int AS n FROM disposal.item WHERE run_id = $1 AND outcome IS NULL`, [runId]))[0]?.n || 0);

    if (left > 0) {
      /* NO `dedupeKey` ON THE SELF-ENQUEUE, and this is not an oversight.
       *
       * `uq_job_dedupe` is a partial unique index over status IN ('queued',
       * 'running') (0179). A handler runs while its OWN job row is still
       * 'running', so a pass that re-enqueued itself under the same dedupe key
       * would collide with itself, be silently deduped by the ON CONFLICT DO
       * NOTHING in JobService.enqueue, and the chain would stop after one batch
       * — a disposal run that reported 200 records destroyed and quietly
       * abandoned the other 4,800. The user-initiated enqueue in execute() DOES
       * carry the key, which is where at-most-one-pending actually matters.
       *
       * Two chains draining one run at once is therefore possible (an operator
       * pressing the button again while a pass is queued) and is safe: items are
       * claimed one at a time with FOR UPDATE SKIP LOCKED inside the transaction
       * that destroys them, so no item can be taken twice. */
      await this.jobs.enqueue(council, QUEUE, { runId }, {
        maxAttempts: 3, priority: 20,
        runAt: new Date(Date.now() + PASS_DELAY_MS),
      });
    } else {
      await this.tenant.withUser(council, run.authorised_by, async (c) => {
        await c.query(
          `UPDATE disposal.run SET state='executed', executed_at = COALESCE(executed_at, now()), updated_at = now()
            WHERE id = $1`, [runId]);
        await this.recount(c, runId);
      });
      this.log.warn(`Disposal run ${run.reference} finished: ${pass.destroyed} destroyed in this pass, ${left} left.`);
    }
    return { ...pass, remaining: left };
  }

  /**
   * One batch of items, ONE AT A TIME.
   *
   * Not a batched transaction, and the reason is worth stating: the bytes on a
   * share are destroyed inside the same transaction that removes the row, and a
   * transaction covering two hundred items would, on a failure at item 150, roll
   * back 149 rows whose FILES ARE ALREADY GONE. The database would then hold
   * records pointing at nothing, and the register would say nothing was
   * destroyed. A per-item transaction cannot produce that: the worst case is one
   * item whose object went and whose row survives, which the next pass finishes.
   *
   * The claim is FOR UPDATE SKIP LOCKED inside that same transaction — the
   * competing-consumers pattern the job queue itself uses — so two workers, or
   * two chains of passes, can drain one run without either taking an item the
   * other has. Taking an item twice would not merely be wasteful; it would be a
   * second destruction reported twice on a register that is meant to be evidence.
   */
  private async processBatch(council: string, run: any, limit: number) {
    let destroyed = 0, skipped = 0, failed = 0, claimed = 0;
    for (let i = 0; i < limit; i++) {
      const outcome = await this.destroyOne(council, run);
      if (outcome === null) break;              // nothing left to claim
      claimed++;
      if (outcome === 'destroyed') destroyed++;
      else if (outcome === 'failed') failed++;
      else skipped++;
    }
    await this.tenant.withUser(council, run.authorised_by, async (c) => this.recount(c, run.id));
    return { destroyed, skipped, failed, claimed };
  }

  /**
   * ONE RECORD: claim, re-verify, destroy, register — in one transaction.
   *
   * Returns null when there was nothing left to claim.
   *
   * Every path through this function writes an outcome onto the item before it
   * commits. An item with a NULL outcome means "not yet attempted", which is the
   * right reading after a crash and the wrong reading after a decision — so a
   * decision is never left unwritten. Nothing here re-throws: a failure is an
   * outcome, because a per-item failure must not fail the run.
   */
  private async destroyOne(council: string, run: any): Promise<string | null> {
    return this.tenant.withUser(council, run.authorised_by, async (c) => {
      const item = (await c.query(
        `SELECT * FROM disposal.item
          WHERE run_id = $1 AND outcome IS NULL
          ORDER BY created_at
          LIMIT 1 FOR UPDATE SKIP LOCKED`, [run.id])).rows[0];
      if (!item) return null;

      const finish = async (outcome: string, detail: string | null) => {
        await c.query(
          `UPDATE disposal.item SET outcome = $2, outcome_detail = $3, executed_at = now() WHERE id = $1`,
          [item.id, outcome, detail ? detail.slice(0, 2000) : null]);
        return outcome;
      };

      const target = disposalTarget(item.blob_table, item.blob_column);
      if (!target) {
        return finish('failed',
          `There is no destruction strategy for ${item.blob_table}.${item.blob_column} `
          + '(apps/api/src/disposal/run/disposal-targets.ts). Nothing was destroyed.');
      }

      /* ---- RE-VERIFY. The same query the due list uses, pinned to this record.
       * Authorising a list is not authorising whatever the query returns later. */
      const check = (await c.query(
        `SELECT * FROM (${candidateSql(
          `s.blob_table = $2 AND s.blob_column = $3 AND s.row_id = $4::uuid`, '$1')}) x`,
        [0, item.blob_table, item.blob_column, item.row_id])).rows[0];

      if (!check) {
        return finish('skipped_changed',
          'The sentence for this record no longer exists, so nothing authorises destroying it. Nothing was destroyed.');
      }
      if (check.held) return finish('skipped_hold', holdExplain(check));
      if (check.base_category !== 'due') {
        return finish('skipped_changed',
          `This record is no longer due: ${CATEGORY_REASON[check.base_category] || check.base_category} Nothing was destroyed.`);
      }
      // The class or the date moved between the authorisation and now. The
      // officer authorised THESE words on the certificate — a corrected class or
      // a re-entered trigger date is a different sentence and needs a new run.
      if ((check.class_no || null) !== (item.class_no || null)
          || (check.authority_number || null) !== (item.authority_number || null)) {
        return finish('skipped_changed',
          `The sentence changed after this run was authorised (was ${item.authority_number || '?'} ${item.class_no || '?'}, `
          + `now ${check.authority_number || '?'} ${check.class_no || '?'}). Nothing was destroyed — propose it again.`);
      }
      if (this.day(check.due_on) !== this.day(item.due_on)) {
        return finish('skipped_changed',
          `The due date changed after this run was authorised (was ${this.day(item.due_on)}, now ${this.day(check.due_on)}). `
          + 'Nothing was destroyed — propose it again.');
      }

      /* ---- WHERE ARE THE BYTES? Read from the ROW, never from configuration. */
      const state = (await c.query(rowStateSql(target), [item.row_id])).rows[0];
      if (!state || !state.present) {
        return finish('skipped_changed',
          'The document is no longer there — it was deleted or cleared after this run was authorised.');
      }

      /* ---- 1. THE BYTES OUTSIDE THE DATABASE, FIRST AND VERIFIED. */
      if (state.storage && state.storage !== 'database' && state.storage_key) {
        try {
          await this.storage.remove(state.storage, state.storage_key);
          // `remove` is best-effort and swallows its errors, which is right for
          // a deletion and wrong for a destruction. This is the line that turns
          // "we asked" into "it is gone": null means absent, and anything that
          // means "I could not ask" throws — so the item fails instead of the
          // register recording a destruction that did not happen.
          const still = await this.storage.stat(state.storage, state.storage_key);
          if (still) {
            return finish('failed',
              `The file is still in ${state.storage} storage after the delete (${still.size} bytes at `
              + `${state.storage_key}). Nothing was destroyed. Fix the store and retry the failed items.`);
          }
        } catch (e: any) {
          return finish('failed',
            `The ${state.storage} store could not be reached to destroy this file `
            + `(${String(e?.message || e).slice(0, 300)}). Nothing was destroyed. Fix the store and retry the failed items.`);
        }
      }

      /* ---- 2. THE ROW, THE DESCRIPTION AND THE SENTENCE. */
      try {
        // A SAVEPOINT, because a failed statement poisons the whole transaction
        // in PostgreSQL: without it the `failed` outcome written in the catch
        // below would itself be refused ("current transaction is aborted"), the
        // exception would escape, and a per-item failure would have become a run
        // failure — the exact thing this design refuses to do.
        await c.query('SAVEPOINT disposal_destroy');
        await c.query(destroySql(target), [item.row_id]);
        // A title carries a property address BY DESIGN (0214) — it is what makes
        // it a usable record. Leaving it behind is a destruction that did not
        // destroy: a resident's address sitting in a register the council has
        // certified as empty. The disposal register keeps the title instead,
        // which is the copy that is meant to survive.
        await c.query(
          `DELETE FROM platform.record_metadata WHERE blob_table=$1 AND blob_column=$2 AND row_id=$3::uuid`,
          [item.blob_table, item.blob_column, item.row_id]);
        await c.query(
          `UPDATE disposal.record_sentence
              SET state = 'disposed', updated_at = now(),
                  note = COALESCE(note || ' | ', '') || 'Destroyed under disposal run ' || $4
            WHERE blob_table=$1 AND blob_column=$2 AND row_id=$3::uuid`,
          [item.blob_table, item.blob_column, item.row_id, run.reference]);
        await c.query('RELEASE SAVEPOINT disposal_destroy');
        return finish('destroyed', `Destroyed under ${run.reference}, authorised ${this.day(run.authorised_at)}.`);
      } catch (e: any) {
        await c.query('ROLLBACK TO SAVEPOINT disposal_destroy').catch(() => undefined);
        // The row could not go. The bytes on the share may already have — which
        // is why they go first: a retry finds the row, the object delete is a
        // no-op, and the row goes then. Nothing is lost that the register does
        // not record.
        return finish('failed',
          `The record could not be removed from the database (${String(e?.message || e).slice(0, 300)}).`);
      }
    });
  }

  // =========================================================================
  //  Reading
  // =========================================================================

  /**
   * How many disposal runs the council has, against the 200 the register shows.
   *
   * These are the least deletable records in the product: a run is the authorised
   * destruction of records under a retention authority, with a certificate, a
   * proposer and a different officer's authorisation on it. They are the evidence
   * that a destruction was lawful, and they are what an auditor or the State
   * Archives asks to see - years later, by date. Ordered newest first, so what
   * fell off the end of the register was exactly the old run somebody had gone
   * looking for, and the screen said nothing.
   *
   * Two hundred runs is a few years of monthly disposal on a council that does this
   * properly, and the whole point of the module is that they should.
   *
   * A bare count over the same one-column predicate. The per-run item tallies are
   * NOT summed here: each run's counts are derived from its own items on the row
   * (see the LATERAL in `list`), and a "records destroyed in total" figure across
   * every run would be a new number nobody asked for, which this pass is not in the
   * business of inventing.
   */
  async listCount(council: string, opts: { state?: string } = {}): Promise<RegisterCount> {
    const rows = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM disposal.run r
        WHERE ($1::text IS NULL OR r.state = $1)`, [opts.state?.trim() || null]);
    return { total: Number(rows[0]?.n || 0), cap: RUNS_REGISTER_CAP };
  }

  async list(council: string, opts: { state?: string } = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT r.*, p.display_name AS proposed_by_name, a.display_name AS authorised_by_name,
              x.live_total, x.live_destroyed, x.live_held, x.live_failed, x.live_pending
         FROM disposal.run r
         LEFT JOIN platform.app_user p ON p.id = r.proposed_by
         LEFT JOIN platform.app_user a ON a.id = r.authorised_by
         /* THE SAME NUMBERS THE DETAIL SCREEN SHOWS, and for the same reason it
          * derives them: a list that reads the stored counters while the detail
          * reads the items is a table saying one thing and the row it opens
          * saying another. idx_item_run (0215) makes this one index scan per
          * run, over a table bounded at MAX_ITEMS rows per run. */
         CROSS JOIN LATERAL (
           SELECT count(*)::int                                          AS live_total,
                  count(*) FILTER (WHERE i.outcome = 'destroyed')::int    AS live_destroyed,
                  count(*) FILTER (WHERE i.outcome = 'skipped_hold')::int AS live_held,
                  count(*) FILTER (WHERE i.outcome = 'failed')::int       AS live_failed,
                  count(*) FILTER (WHERE i.outcome IS NULL)::int          AS live_pending
             FROM disposal.item i WHERE i.run_id = r.id) x
        WHERE ($1::text IS NULL OR r.state = $1)
        ORDER BY r.created_at DESC LIMIT ${RUNS_REGISTER_CAP}`,
      [opts.state?.trim() || null]);
    return rows.map((r) => this.shapeRun(r, {
      total: r.live_total, destroyed: r.live_destroyed, held: r.live_held,
      failed: r.live_failed, pending: r.live_pending,
    }));
  }

  async getOne(council: string, id: string) {
    return this.tenant.withUser(council, null, async (c) => this.detail(c, id));
  }

  private async detail(c: any, id: string) {
    const run = (await c.query(
      `SELECT r.*, p.display_name AS proposed_by_name, a.display_name AS authorised_by_name
         FROM disposal.run r
         LEFT JOIN platform.app_user p ON p.id = r.proposed_by
         LEFT JOIN platform.app_user a ON a.id = r.authorised_by
        WHERE r.id = $1`, [id])).rows[0];
    if (!run) throw new NotFoundException('Disposal run not found');
    const items = (await c.query(
      `SELECT * FROM disposal.item WHERE run_id = $1 ORDER BY outcome NULLS FIRST, title_at_disposal`, [id])).rows;
    /* Counted off the ITEMS THIS READ ALREADY LOADED, in the same snapshot as
     * everything else on the response. Free — the rows are in hand — and it is
     * the only way the counts and `pending` cannot contradict each other. */
    const n = (o: string | null) => items.filter((i: any) => (i.outcome ?? null) === o).length;
    const live = {
      total: items.length, destroyed: n('destroyed'), held: n('skipped_hold'),
      failed: n('failed'), pending: n(null),
    };
    return {
      ...this.shapeRun(run, live),
      items: items.map((i: any) => this.shapeItem(i)),
    };
  }

  /**
   * One run on the wire.
   *
   * `live` is the count of this run's items AS READ IN THIS REQUEST — never the
   * stored counters, which are a snapshot recomputed at the end of a pass and are
   * therefore right only when nothing is happening. See section 6 of the header.
   */
  private shapeRun(r: any, live: { total: number; destroyed: number; held: number; failed: number; pending: number }) {
    const terminalStatuses = ['executed', 'cancelled'];
    /* WHAT "FINISHED" MEANS, IN ONE PLACE, ON THE SERVER.
     *
     *   • `cancelled` is finished unconditionally. A cancelled run's items are
     *     abandoned where they stand and no pass will ever pick them up, so a
     *     poller that waited for them to drain would wait for ever — which is
     *     the bug at the other end of this same sentence.
     *   • `executed` is finished only when NOTHING IS LEFT TO DO. The state stays
     *     `executed` across a retry (the authorisation and the register entries
     *     are unchanged and must be), so the state alone cannot answer this: a
     *     retry puts items back with no outcome under a state that already said
     *     the run was over.
     *   • Everything else — proposed, authorised — is not finished.
     *
     * A run that finished WITH FAILURES is still finished: a failed item HAS an
     * outcome, so it is not pending, and `failedCount` is how the screen says so.
     * The failure this guards against is the opposite one and it is the dangerous
     * one: reporting the destruction over while it is still running. */
    const finished = r.state === 'cancelled' || (r.state === 'executed' && live.pending === 0);
    return {
      id: r.id, reference: r.reference, state: r.state, scopeNote: r.scope_note,
      proposedBy: r.proposed_by, proposedByName: r.proposed_by_name ?? null, proposedAt: r.proposed_at,
      authorisedBy: r.authorised_by, authorisedByName: r.authorised_by_name ?? null, authorisedAt: r.authorised_at,
      executedAt: r.executed_at, cancelledAt: r.cancelled_at, cancelReason: r.cancel_reason,
      itemCount: live.total, destroyedCount: live.destroyed, heldCount: live.held, failedCount: live.failed,
      /* Published by the SERVER so no poller keeps its own copy of the rule. A
       * client that carried its own — `state === 'executed'`, as the terminal
       * list invites — would stop polling the moment a retry was queued and show
       * a frozen half-finished run for ever. `terminalStatuses` is still
       * published for the states it names, but `finished` is the answer. */
      finished,
      terminalStatuses,
      /** Still to be attempted. Published on every run, not only on the detail,
       *  so a list can show "3 still to do" without opening the run. */
      pending: live.pending,
      immutable: r.state === 'executed',
    };
  }

  private shapeItem(i: any) {
    return {
      id: i.id, blobTable: i.blob_table, blobColumn: i.blob_column, rowId: i.row_id,
      title: i.title_at_disposal, registerCode: i.register_code, container: i.external_container,
      documentDate: i.document_date, authorityNumber: i.authority_number, classNo: i.class_no,
      classDescription: i.class_description, disposalAction: i.disposal_action, dueOn: i.due_on,
      byteSize: i.byte_size === null ? null : Number(i.byte_size), checksum: i.checksum_sha256,
      outcome: i.outcome, outcomeDetail: i.outcome_detail, executedAt: i.executed_at,
    };
  }

  // =========================================================================
  //  Helpers
  // =========================================================================

  /** The counts on the run, recomputed from the items. Derived rather than
   *  incremented, because an incremented counter that drifts is a certificate
   *  that says something different from the register underneath it. */
  private async recount(c: any, runId: string) {
    await c.query(
      `UPDATE disposal.run r
          SET item_count      = x.total,
              destroyed_count = x.destroyed,
              held_count      = x.held,
              failed_count    = x.failed,
              updated_at      = now()
         FROM (SELECT count(*)::int AS total,
                      count(*) FILTER (WHERE outcome = 'destroyed')::int   AS destroyed,
                      count(*) FILTER (WHERE outcome = 'skipped_hold')::int AS held,
                      count(*) FILTER (WHERE outcome = 'failed')::int      AS failed
                 FROM disposal.item WHERE run_id = $1) x
        WHERE r.id = $1`, [runId]);
  }

  private key(r: any) { return `${r.blob_table}|${r.blob_column}|${r.row_id}`; }

  private day(v: any): string { return v ? String(new Date(v).toISOString()).slice(0, 10) : '—'; }

  /** Sizes and checksums for the snapshot, one query per blob table. */
  private async sizes(council: string, rows: any[]) {
    const out = new Map<string, { byte_size: number | null; checksum: string | null }>();
    const byTable = new Map<string, string[]>();
    for (const r of rows) {
      const k = `${r.blob_table}|${r.blob_column}`;
      if (!byTable.has(k)) byTable.set(k, []);
      byTable.get(k)!.push(r.row_id);
    }
    for (const [k, ids] of byTable) {
      const [table, column] = k.split('|');
      const t = disposalTarget(table, column);
      if (!t) continue;
      const res = await this.tenant.query<any>(council,
        `SELECT t.id,
                ${t.col.sizeCol ? `t.${t.col.sizeCol}::bigint` : 'NULL::bigint'} AS byte_size,
                ${t.col.checksumCol ? `t.${t.col.checksumCol}::text` : 'NULL::text'} AS checksum
           FROM ${table} t WHERE t.id = ANY($1::uuid[])`, [ids]);
      for (const row of res) out.set(`${k}|${row.id}`, { byte_size: row.byte_size, checksum: row.checksum });
    }
    return out;
  }

  /** DR-2026-0001. Retried on collision rather than locked, because two officers
   *  proposing at the same moment is a normal Tuesday and neither should fail. */
  private async nextReference(c: any): Promise<string> {
    const year = new Date().getFullYear();
    for (let i = 0; i < 25; i++) {
      const n = Number((await c.query(
        `SELECT COALESCE(max(NULLIF(regexp_replace(reference, '^DR-\\d{4}-', ''), '')::int), 0) AS n
           FROM disposal.run WHERE reference LIKE $1`, [`DR-${year}-%`])).rows[0]?.n || 0);
      const ref = `DR-${year}-${String(n + 1 + i).padStart(4, '0')}`;
      const clash = (await c.query(`SELECT 1 FROM disposal.run WHERE reference = $1`, [ref])).rows[0];
      if (!clash) return ref;
    }
    return `DR-${year}-${Date.now().toString().slice(-6)}`;
  }

  private describeFilter(f: DueFilter): string {
    const bits: string[] = [];
    if (f.registerCode) bits.push(`register ${f.registerCode}`);
    if (f.authorityNumber) bits.push(`authority ${f.authorityNumber}`);
    if (f.classId) bits.push('one disposal class');
    if (f.dueBefore) bits.push(`due on or before ${String(f.dueBefore).slice(0, 10)}`);
    return bits.length ? `Everything due: ${bits.join(', ')}` : 'Everything due for destruction';
  }
}

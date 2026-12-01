import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { MaintenanceService } from '../jobs/maintenance.service';
import { environment } from '../config/environment';
import { EdrmsDropWriterService, MAX_WRITE_ATTEMPTS, tidyDropError } from './drop-writer.service';
import { EdrmsReturnReaderService } from './return-reader.service';
import { EDRMS_DROP_QUEUE, edrmsAutoResumeAt } from './drop-schedule';

/* =============================================================================
 * THE THING THAT ACTUALLY RUNS THE ADAPTER.
 *
 * Migration 0238 argues every one of its fences on the grounds that the writer
 * "runs unattended on a schedule" — the reason a folder path cannot be typed on
 * a screen, the reason a refusal is a first-class batch status, the reason the
 * claim file is checked on the folder rather than in configuration. Nothing ran
 * it. The only callers of `runPass` and `readReturns` were two buttons, and an
 * adapter somebody has to remember to press is 0213's hand-run export with extra
 * steps: its failure is the one rule 4 names, a council discovering at audit that
 * eighteen months of documents were never captured.
 *
 * -----------------------------------------------------------------------------
 * ONE TICK, ONE JOB, BOTH HALVES IN ORDER — and why not two of each
 * -----------------------------------------------------------------------------
 * The obvious shape is two ticks, `edrms.drop` and `edrms.returns`. It is the
 * wrong one, because two ticks is two queues, two dedupe keys and therefore two
 * independent single-flight guarantees — and the read and the write are not
 * independent. Both call `prepareDropRoot`, which creates the four subfolders and
 * writes the claim; the reader MOVES files inside the same folder tree the writer
 * is renaming into. Interleaving them is exactly the class of thing this design
 * says it cannot tolerate, and nothing would have been bought with it.
 *
 * So: one cycle, and the returns are read FIRST. A return line moves a document
 * from 'written' to 'captured', so reading first means the pass that follows is
 * working from an accurate queue — and if the pass then falls over, the custody
 * transfers have already been applied and committed rather than being lost with
 * it.
 *
 * -----------------------------------------------------------------------------
 * WHY IT GOES ON THE QUEUE RATHER THAN RUNNING ON THE TICK
 * -----------------------------------------------------------------------------
 * MaintenanceService runs its hooks one after another, per council, inside one
 * sweep. A pass of two hundred documents — read, decrypt, checksum, fsync,
 * rename, each of them across a council's file share — is minutes of work, and
 * doing it on the tick would hold every other council's session pruning, audit
 * retention and health check behind this council's file share. `platform.job`
 * exists for precisely this, and it brings two things a timer does not: the
 * worker HEARTBEATS while a handler runs (so a long pass is not reaped and handed
 * to a second worker mid-flight — see JobService.heartbeat), and the dedupe key
 * below is enforced by a unique index in the database rather than by a flag in
 * one process's memory.
 *
 * -----------------------------------------------------------------------------
 * SINGLE-FLIGHT, AND WHAT IT ACTUALLY PROTECTS AGAINST
 * -----------------------------------------------------------------------------
 * `uq_job_dedupe` (0179) is UNIQUE over (queue, dedupe_key) WHERE status IN
 * ('queued','running'). Every automatic cycle is enqueued under the same key, so
 * at most one is queued or running per council AT ANY INSTANT ACROSS EVERY API
 * INSTANCE. That is the guarantee: four instances all ticking every sixty seconds
 * produce one cycle, and a cycle that takes twenty minutes is not joined by
 * nineteen more behind it. An in-process guard could not have said that — two
 * instances share a database and share no memory.
 *
 * What it does NOT protect against is a records officer pressing "Run one pass
 * now" while an automatic cycle is running, and it is worth being exact about why
 * that is survivable rather than pretending it cannot happen. The work is claimed
 * with `FOR UPDATE SKIP LOCKED` (EdrmsDropWriterService.claimRows), so two passes
 * take DISJOINT rows; every staged file is named from the capture token, which is
 * unique per document; and the manifest carries the batch id in its name. Two
 * passes therefore divide the queue rather than colliding inside `staging/`. That
 * is the same argument the controller already makes about pressing the button
 * twice, and it is the reason the button is left alone here.
 *
 * -----------------------------------------------------------------------------
 * NO SELF-ENQUEUE, DELIBERATELY. THE TICK IS THE CHAIN.
 * -----------------------------------------------------------------------------
 * RecordBackfillService and SentenceBackfillService both carry the same scar,
 * written up at length in both files: a self-enqueueing job that re-enqueued
 * itself with its own `dedupeKey` died after one pass, because the partial index
 * covers 'queued' AND 'running' and the job holding the key was still running.
 * The fix there was to drop the key from the self-enqueue — which is right for
 * work where two overlapping chains cost nothing but duplicated effort.
 *
 * It is not right here. A keyless self-enqueue would leave the key free the
 * moment the current job completed, so the next tick would start a SECOND chain
 * alongside the first, and two chains is two passes into one drop folder. The
 * key is the single-flight guarantee, so it cannot be given up, and a keyed
 * self-enqueue is the bug those two files document.
 *
 * So there is no chain. One cycle per tick, one bounded pass per cycle, and the
 * maintenance timer — which is already once a minute, per council, for ever — is
 * what comes back for the rest. A council with four hundred thousand documents
 * works the backlog off at `batch_size` a minute, which is the same discipline
 * RecordBackfillService follows and considerably faster than the council's
 * ingestion will take them.
 * ===========================================================================*/

/**
 * How long this instance waits before looking at the return folder again when
 * there is nothing waiting to be written.
 *
 * A return file can arrive with an EMPTY queue — every document written last
 * week, their record numbers coming back this morning — so the cycle cannot be
 * driven by pending work alone, or a council that has finished writing would stop
 * taking custody of anything and every one of those documents would sit at
 * 'written' until it reached the chase-up list.
 *
 * But a return read is a `readdir` plus a claim-file read on what is usually a
 * council's SMB share, so doing it sixty times an hour per council for ever, to
 * find an empty folder, is chatter with no reader. Fifteen minutes is far inside
 * the "captured on Tuesday" promise and quiet enough not to be noticed.
 *
 * In memory, per instance, exactly as SentenceBackfillService holds its sweep
 * clock: it is a rate limit on this process's willingness to look, not a fact
 * about the council, and a restart that costs one extra look costs one readdir.
 */
const RETURN_LOOK_MS = Math.max(60_000, Number(process.env.EDRMS_DROP_RETURN_LOOK_MINUTES ?? 15) * 60_000 || 15 * 60_000);

/** What the tick learned in its one query. */
type DropTickState = {
  enabled: boolean;
  autoRun: boolean;
  lastStatus: string | null;
  lastAt: string | null;
  /** Pending work a pass could write TODAY — held rows excluded, because a row
   *  held on an unmapped security marking is not work until somebody maps it,
   *  and treating it as work would open a batch row every minute to hold the
   *  same twelve documents again. Held rows are re-tested on the slower cycle
   *  below, which is what unblocks them once a council adds the mapping. */
  workNow: boolean;
};

export type DropCycleResult = {
  ran: boolean;
  returnsRead: number;
  captured: number;
  written: number;
  detail: string;
};

@Injectable()
export class EdrmsDropScheduleService implements OnModuleInit {
  private readonly log = new Logger('EdrmsDropSchedule');

  /** When this instance last read the return folder for a council. See
   *  RETURN_LOOK_MS. */
  private readonly lastLook = new Map<string, number>();

  constructor(
    private readonly tenant: TenantService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    private readonly maintenance: MaintenanceService,
    private readonly writer: EdrmsDropWriterService,
    private readonly reader: EdrmsReturnReaderService,
  ) {}

  onModuleInit(): void {
    this.registry.register(EDRMS_DROP_QUEUE, async ({ council }) => this.runCycle(council));

    /* ------------------------------------------------------------------------
     * ON THE ONE MAINTENANCE TIMER, not a timer of its own.
     *
     * MaintenanceService's header states the rule and the reason: one timer, so
     * there is one thing to disable, one thing to reason about, and no two
     * schedules drifting against each other. The watchdog, the holiday
     * recompute, the records prune and the sentencing catch-up are all already
     * here.
     *
     * This hook is not leader-gated and does not need to be: it enqueues, and the
     * dedupe key decides. Four instances ticking at once insert one job row and
     * three no-ops.
     * ---------------------------------------------------------------------- */
    this.maintenance.onCouncilTick('edrms.drop', async (council) => { await this.consider(council); });
  }

  // ===========================================================================
  //  THE TICK
  // ===========================================================================
  /**
   * Decide whether this council is owed a cycle, and enqueue one if it is.
   *
   * SILENT AND CHEAP WHEN THE ADAPTER IS OFF, which is most councils on most
   * days. One statement answers everything this decision needs; nothing is
   * logged, nothing touches the filesystem, and nothing is allocated past the row
   * that comes back. An adapter that is off costs one indexed read of a one-row
   * table per minute and not a line of log in a year.
   */
  private async consider(council: string): Promise<void> {
    const state = await this.state(council);
    if (!state || !state.enabled) return;

    /* FIRST, BEFORE ANYTHING IS ENQUEUED: a pass that died is in the way.
     *
     * A batch left at 'running' by an API that stopped mid-pass holds every row
     * it had claimed and not written, and `claimRows` will not take a pending row
     * stamped with a running batch — so until that batch is ended, the next pass
     * writes around those documents and they are never captured at all. Reaping
     * has to happen before the cycle is enqueued or the cycle it would have
     * unblocked runs without them. See `EdrmsDropWriterService.reapInterrupted`
     * and migration 0241.
     *
     * HERE, RATHER THAN INSIDE THE CYCLE, for two reasons. The cycle is
     * single-flight through the dedupe key, so a cycle that is already queued or
     * running would leave a dead batch sitting until it finished; and this runs
     * even when `auto_run` is off, because a hand-run pass interrupted by a
     * restart strands its documents identically and the button cannot free them
     * either.
     *
     * SAFE ON EVERY INSTANCE AT ONCE. The tick is not leader-gated, and this does
     * not need it to be: the reap is one statement whose predicate is the batch's
     * own status, so the first instance to reach the row takes it and every other
     * instance matches nothing. */
    for (const reaped of await this.reap(council)) {
      this.log.warn(
        `An EDRMS drop pass for ${council} (batch ${reaped.batchId}) was interrupted and did not finish. `
        + `${reaped.released} document(s) it had claimed have been put back on the queue. `
        + 'Everything it had already written is in the outbox and is untouched.');
    }

    if (!state.autoRun) return;

    /* THE REFUSAL BACK-OFF — the whole reason this is not just "enqueue a job".
     *
     * Rule 5's claim mismatch refuses identically on every pass, for as long as
     * the environments disagree, and a refusal is RECORDED in
     * `platform.edrms_batch` because that is the table that answers "which
     * environment wrote into this folder". Left alone that is one refused row a
     * minute per council — the evidence table filling with copies of one
     * sentence, and the refusal that matters buried under them.
     *
     * The refusal is not suppressed; it is not repeated. The row is already
     * there, it is the most recent pass on the screen with its reason on it, and
     * the status block says when passes resume. Pressing "Run one pass now" never
     * consults this, so a records officer who has just fixed the cause does not
     * wait for the window. */
    if (edrmsAutoResumeAt({ status: state.lastStatus, at: state.lastAt })) return;

    /* Work to do, or time to look. See RETURN_LOOK_MS for why an empty queue is
     * not the same as nothing to do. */
    const last = this.lastLook.get(council) ?? 0;
    if (!state.workNow && Date.now() - last < RETURN_LOOK_MS) return;
    this.lastLook.set(council, Date.now());

    // `maxAttempts: 1` on purpose. The cycle records its own refusals and
    // failures and returns rather than throwing, so the queue's exponential
    // backoff would be a second, invisible retry schedule underneath this one —
    // and the honest retry for this work is the next tick.
    await this.jobs.enqueue(council, EDRMS_DROP_QUEUE, {}, { dedupeKey: EDRMS_DROP_QUEUE, maxAttempts: 1 })
      .catch((e: any) => {
        // A queue insert that failed is a database that is not answering, which
        // the watchdog reports. Debug, not warn: at warn this is one line a
        // minute for as long as the outage lasts.
        this.log.debug?.(`Could not queue the EDRMS drop cycle for ${council}: ${e?.message || e}`);
        return { id: null, deduped: true };
      });
  }

  /**
   * The reap, with its failure kept off the tick.
   *
   * Quiet on the way down, exactly as `state` is: the two ways this fails are a
   * database that is not answering and a database that has not reached migration
   * 0241, and neither is worth a warning a minute — the first is the watchdog's
   * to report and the second is fixed by running the migrations. What IS worth a
   * warning is a reap that actually happened, and the caller logs that.
   */
  private async reap(council: string): Promise<Array<{ batchId: string; released: number }>> {
    try {
      return await this.writer.reapInterrupted(council);
    } catch (e: any) {
      this.log.debug?.(`Could not check for interrupted EDRMS drop passes for ${council}: ${e?.message || e}`);
      return [];
    }
  }

  /**
   * Everything the tick needs, in one statement.
   *
   * `workNow` deliberately EXCLUDES documents held on an unmapped security
   * marking. They are not work until a council maps the marking, and counting
   * them would open a batch row every minute to hold the same twelve documents
   * again — a pass an hour saying nothing new, for ever. They are still re-tested,
   * on the slower cycle: `claimRows` re-claims held rows on every pass on purpose,
   * because a council adding a mapping is the only thing that unblocks them and
   * nothing else would ever look again.
   *
   * A failure here is quiet. The two ways this statement fails are a database
   * that is not answering and a database that has not reached migration 0240, and
   * neither is worth a warning a minute — the first is the watchdog's to report
   * and the second is fixed by running the migrations.
   */
  private async state(council: string): Promise<DropTickState | null> {
    try {
      const rows = await this.tenant.query<DropTickState>(council,
        /* The work probe sits inside a CASE so an adapter that is switched off
         * does not pay for it. Postgres does not evaluate an untaken CASE arm,
         * so a council with the adapter off costs one indexed read of a one-row
         * table and never touches `edrms_capture` — which on a council that had
         * the adapter on and turned it off again could still hold six figures of
         * rows. */
        `SELECT cfg.enabled,
                cfg.auto_run AS "autoRun",
                b.status     AS "lastStatus",
                b.at         AS "lastAt",
                CASE WHEN cfg.enabled AND cfg.auto_run THEN EXISTS (
                       SELECT 1 FROM platform.edrms_capture c
                        WHERE c.status = 'pending' AND c.attempts < $1
                          AND NOT platform.edrms_capture_is_held(c.status, c.status_detail))
                     ELSE false END AS "workNow"
           FROM platform.edrms_drop_config cfg
           LEFT JOIN LATERAL (
                /* THE SCHEDULE BACKS OFF FROM ITS OWN REFUSALS AND NOBODY ELSE'S.
                 * started_by IS NULL is what an automatic pass looks like — no
                 * person started it. A pass a records officer ran by hand is
                 * theirs: they were standing in front of the answer, they may
                 * have been deliberately probing a folder they knew was claimed,
                 * and it must not silence the schedule for an hour afterwards.
                 * Without this predicate, one hand-run refusal during a morning's
                 * configuration stops every automatic pass until lunchtime. */
                /* AND A PASS THAT WAS INTERRUPTED IS NOT A REASON TO WAIT.
                 * reaped_at marks a batch the reaper ended: the API stopped
                 * while it was writing. The stand-down exists for a cause that
                 * repeats identically on every pass — rule 5's claim mismatch —
                 * and an interruption is the opposite of that. It has already
                 * happened, it will not happen again on the next pass, and the
                 * documents it stranded are back on the queue waiting for exactly
                 * the pass this would stop. Without this predicate, every nightly
                 * reboot would buy an hour of silence from the mechanism that
                 * exists to end the stall. */
                SELECT status, COALESCE(finished_at, started_at) AS at
                  FROM platform.edrms_batch
                 WHERE started_by IS NULL AND reaped_at IS NULL
                 ORDER BY started_at DESC
                 LIMIT 1) b ON true
          WHERE cfg.id = 1`,
        [MAX_WRITE_ATTEMPTS]);
      return rows[0] ?? null;
    } catch (e: any) {
      this.log.debug?.(`EDRMS drop schedule could not read its configuration for ${council}: ${e?.message || e}`);
      return null;
    }
  }

  // ===========================================================================
  //  ONE CYCLE
  // ===========================================================================
  /**
   * The returns, then one bounded pass.
   *
   * NOTHING THROWN HERE REACHES THE QUEUE. A cycle that threw would dead-letter,
   * the watchdog would raise it as a stuck queue, and the next tick would enqueue
   * an identical one a minute later — a stack trace an hour, for ever, for a
   * cause that is usually a share that is not mounted. So the whole cycle is
   * wrapped: an unexpected failure is recorded ONCE as a refused batch row, in
   * the same table and on the same screen as every other refusal, and that row
   * then stands the schedule down for the back-off window. One row and one line
   * of log per hour, rather than sixty of each.
   */
  private async runCycle(council: string): Promise<DropCycleResult> {
    try {
      const returns = await this.reader.readReturns(council, { userId: null });

      /* ONE EVENT, ONE ROW. The read and the pass open the same folder with the
       * same arguments, so a folder that turned the read away — rule 5's claim
       * mismatch, a root that is not declared, a share that is not mounted —
       * turns the pass away identically a moment later. The reader has already
       * recorded that refusal in `edrms_batch`, which is where it belongs; going
       * on would record the same refusal a second time, and a refusal written
       * twice per cycle is the evidence table filling with two copies of every
       * sentence. Only the FOLDER's refusal stops the cycle: returns being
       * switched off is a configuration that says nothing about the writer, and
       * the pass below still runs. */
      if (returns.folderRefusal) {
        return { ran: false, returnsRead: 0, captured: 0, written: 0, detail: returns.detail };
      }

      /* Asked again here rather than trusted from the tick. A cycle can wait in
       * the queue behind a long one, and a pass opened on a queue that has since
       * emptied would write a batch row saying "there was nothing waiting to be
       * written" — a row a person has to read and dismiss, produced by nobody.
       * A HAND-RUN pass still writes one, and should: somebody pressed a button
       * and is owed an answer.
       *
       * HELD ROWS COUNT AS PENDING HERE, and must. They are re-tested by every
       * pass because a council adding the missing mapping is the only thing that
       * releases them and nothing else would ever look again. What used to make
       * that expensive was the batch row each of those passes left behind —
       * ninety-six a day saying the same twelve documents were still held — and
       * that is now handled where it belongs, by the pass declining to leave a row
       * when it changed nothing (`EdrmsDropWriterService.discardIdleBatch`). The
       * re-testing is not what stops. */
      const [work] = await this.tenant.query<{ anyPending: boolean }>(council,
        `SELECT EXISTS (SELECT 1 FROM platform.edrms_capture
                         WHERE status = 'pending' AND attempts < $1) AS "anyPending"`,
        [MAX_WRITE_ATTEMPTS]);

      if (!work?.anyPending) {
        return {
          ran: false, returnsRead: returns.files.length, captured: returns.matched, written: 0,
          detail: returns.files.length
            ? `${returns.files.length} return file(s) read. There was nothing waiting to be written.`
            : 'There were no return files waiting and nothing waiting to be written.',
        };
      }

      // ONE pass of `batch_size`, never a loop to exhaustion. A council's corpus
      // is six figures and the next tick is sixty seconds away.
      const pass = await this.writer.runPass(council, { userId: null, limit: null });
      return {
        ran: true, returnsRead: returns.files.length, captured: returns.matched, written: pass.written,
        detail: `${pass.detail}${returns.files.length ? ` ${returns.files.length} return file(s) were read first.` : ''}`,
      };
    } catch (e) {
      const detail = tidyDropError(e);
      // Warn, not error, and the message rather than the stack: this is a
      // condition with an answer on a screen, not a crash. It happens at most
      // once per back-off window, because the row written below stands the
      // schedule down.
      this.log.warn(`The automatic EDRMS drop cycle for ${council} could not finish: ${detail}`);
      await this.recordFailure(council, detail);
      return { ran: false, returnsRead: 0, captured: 0, written: 0, detail };
    }
  }

  /**
   * An unexpected failure, written where every other refusal is written.
   *
   * `platform.edrms_batch` is described in 0238 as "the evidence that a pass
   * happened at all", and a cycle that could not run is a pass that did not
   * happen — so it belongs on the same list, in front of the records officer,
   * rather than in a log file on a server nobody opens. It is also what stands
   * the schedule down: `edrmsAutoResumeAt` reads this row on the next tick.
   *
   * Best effort. The failure is already being reported to the caller and to the
   * log; a database that cannot record it must not turn a handled condition into
   * a dead-lettered job.
   */
  private async recordFailure(council: string, detail: string): Promise<void> {
    try {
      const [cfg] = await this.tenant.query<{ rootId: string | null }>(council,
        `SELECT root_id AS "rootId" FROM platform.edrms_drop_config WHERE id = 1`);
      await this.tenant.query(council,
        `INSERT INTO platform.edrms_batch (status, environment, root_id, started_by, finished_at, detail)
         VALUES ('refused', $1, $2, NULL, now(), $3)`,
        [environment().name, cfg?.rootId ?? null,
         (`The automatic pass could not run: ${detail} Automatic passes will try again shortly; `
          + 'use "Run one pass now" if the cause has been fixed and you do not want to wait.').slice(0, 4000)]);
    } catch (e: any) {
      this.log.debug?.(`Could not record the EDRMS drop cycle failure for ${council}: ${e?.message || e}`);
    }
  }
}

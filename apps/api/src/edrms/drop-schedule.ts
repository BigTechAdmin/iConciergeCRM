/* =============================================================================
 * WHAT THE SCHEDULE AND THE SCREEN BOTH HAVE TO AGREE ABOUT.
 *
 * The automatic passes back off after a refusal (see drop-schedule.service.ts
 * for the failure that prevents). The screen has to be able to say WHEN they
 * will try again — "automatic passes are paused until 14:20" is an answer, and
 * "something is wrong, we think" is not — so the window and the arithmetic live
 * here rather than in the service that uses them.
 *
 * Two spellings of "when does it try again" would be two answers on one screen:
 * a status block saying passes resume in an hour beside a scheduler that had
 * already resumed, or worse, had not. This module imports nothing, so both the
 * scheduler and EdrmsDropService can read it without either depending on the
 * other.
 * ===========================================================================*/

/** The queue one automatic cycle runs on: the return read, then one writer pass.
 *  One queue and therefore one dedupe key, which is what makes a cycle
 *  single-flight across every API instance — see drop-schedule.service.ts. */
export const EDRMS_DROP_QUEUE = 'edrms.drop';

/**
 * How long the automatic passes stand down after one has refused or failed.
 *
 * THE FAILURE THIS PREVENTS. Rule 5's claim mismatch — a test environment
 * pointed at production's drop folder — refuses on EVERY pass, identically,
 * for as long as the two disagree. The maintenance tick fires once a minute per
 * council, and `platform.edrms_batch` is where a refusal is recorded, so without
 * a stand-down that is 1,440 identical refused rows a day, per council, for ever:
 * the table that exists to answer "which environment wrote into this folder" is
 * then almost entirely one sentence repeated, and the refusal that matters is
 * buried under copies of itself. A refusal has to be VISIBLE, which it is — it
 * is the most recent pass on the screen, with its reason — and visible is not
 * the same as repeated.
 *
 * An hour is chosen so that a council that fixes the cause (declares the root,
 * clears the claim file, mounts the share) sees passes resume without anybody
 * restarting anything, and so that the button on the screen is still there for
 * somebody who does not want to wait — a hand-run pass never consults this.
 */
export const EDRMS_DROP_RETRY_MS = Math.max(
  60_000,
  Number(process.env.EDRMS_DROP_RETRY_MINUTES ?? 60) * 60_000 || 60 * 60_000,
);

/**
 * How often a pass says "still here" while it works.
 *
 * Not configurable, and it is on a TIMER rather than once per document. A beat
 * per document would be silent for the whole of one large document — a 400 MB
 * file read out of storage, decrypted, hashed, staged, fsynced and renamed across
 * a council's SMB share — and that silence is exactly what the reaper below must
 * never mistake for a dead process. See JobService.heartbeat for the same
 * mechanism and the cutover it was written after.
 */
export const EDRMS_DROP_HEARTBEAT_MS = 30_000;

/**
 * How long a batch may go without breathing before it is treated as a pass that
 * died holding its documents.
 *
 * FIFTEEN MINUTES IS THIRTY MISSED BEATS, and it is deliberately not tight. The
 * two ways of being wrong cost completely different amounts: reaping late leaves
 * documents waiting a few minutes longer, which the next tick repairs by itself;
 * reaping early releases a row a LIVE pass is still holding, a second pass writes
 * the same document into the council's ingestion folder, and the council ends up
 * with two records for one document — two record numbers, two retention
 * decisions, and nothing LGERP can do about either. The threshold is set by the
 * expensive side.
 *
 * The floor is five minutes and it is a clamp rather than the warning
 * `JobWorker` logs about JOB_HEARTBEAT_MS, because the consequence here is not a
 * job run twice. An installation that set this to thirty seconds would be one
 * slow share away from duplicating a council's records, and a warning in a log
 * file is not a defence against that.
 */
export const EDRMS_DROP_STALE_MS = Math.max(
  5 * 60_000,
  Number(process.env.EDRMS_DROP_STALE_MINUTES ?? 15) * 60_000 || 15 * 60_000,
);

/** What one pass came to, as little of it as deciding the next one needs. */
export type LastPass = {
  status: string | null;
  /** When it ended, or began if it never ended. */
  at: string | Date | null;
};

/**
 * When the automatic passes will try again, or null when nothing is holding them.
 *
 * Only a refusal or a failure stands the schedule down. A pass that FINISHED
 * with some documents failed is a finished pass with a work list — the normal
 * shape of a real corpus — and standing the schedule down for an hour over one
 * unreadable PDF would leave the other 399,999 documents waiting on it.
 */
export function edrmsAutoResumeAt(last: LastPass | null | undefined, now = Date.now()): Date | null {
  if (!last || (last.status !== 'refused' && last.status !== 'failed')) return null;
  const at = last.at instanceof Date ? last.at.getTime() : Date.parse(String(last.at ?? ''));
  if (!Number.isFinite(at)) return null;
  const resume = at + EDRMS_DROP_RETRY_MS;
  return resume > now ? new Date(resume) : null;
}

import { BadRequestException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { CoerceOptions } from './csv';

/* =============================================================================
 * loader.types.ts — THE SEAM.
 *
 * Everything about loading a council's data that is the SAME for every dataset
 * lives in MigrationBatchService: chunked upload, the batch ledger, parsing,
 * column and value mapping, dry run, per-row error capture, re-run by natural
 * key, chunked application, sequence catch-up, the audit summary, progress and
 * revert.
 *
 * Everything that is DIFFERENT for a dataset lives in a LoaderDefinition, and a
 * new dataset is added by writing one and registering it. That is the whole
 * contract. A loader never touches imports.import_batch, never decides whether
 * this is a dry run, never worries about being run twice, and never writes an
 * audit row.
 *
 * ---------------------------------------------------------------------------
 * ADDING A DATASET — the five things you must supply
 * ---------------------------------------------------------------------------
 *   1. `fields`      the columns a council can map onto, with their kind. The
 *                    kind is what makes value mapping work: a field declared
 *                    `lookup` gets "the distinct values in your file" shown
 *                    beside a dropdown of ours; a `date` field is read with the
 *                    file's chosen date format; a `boolean` field accepts Y/N.
 *   2. `naturalKey`  the identity of a row. NOTHING else makes a re-run safe.
 *                    Say which field carries it, whether a sequence backs it,
 *                    and what a human should call it in an error message.
 *   3. `validate`    one row in, a resolved payload out — or throw, and the
 *                    framework records a per-row error and carries on. Runs
 *                    identically for a dry run and a commit, which is what lets
 *                    a preview honestly promise what the commit will do.
 *   4. `apply`       a CHUNK of resolved rows in, one outcome per row out. This
 *                    is where you write. Do it set-based if the dataset is big
 *                    (see `bulk` in migration-batch.service.ts); a plain loop is
 *                    fine and clearer for the small ones.
 *   5. `finalize`    optional: anything that must happen once for the whole
 *                    batch — an opening journal, a reconciliation, a derived
 *                    column refresh.
 *
 * ---------------------------------------------------------------------------
 * TWO MORE OPTIONAL HOOKS, for datasets whose truth is about the FILE and not
 * about any one row in it
 * ---------------------------------------------------------------------------
 *   `gate`    runs ONCE over the whole staged file, before the first row is
 *             written, in a dry run AND in a commit. It throws to refuse the
 *             load outright. This is for the checks that cannot be expressed
 *             per row and must not be discovered halfway through:
 *               • an opening trial balance whose debits do not equal its
 *                 credits — posting half of it is worse than posting none;
 *               • a reports-to cycle in the position file — four positions
 *                 approving each other in a circle hangs every approval in the
 *                 product, and the file that would create it must not load.
 *             A gate reads every staged row into memory, so only declare one on
 *             a dataset that is inherently small (an org chart, a trial
 *             balance). Never on properties.
 *
 *   `report`  runs ONCE after the drain, in a dry run AND in a commit, and
 *             returns checks and WARNINGS that go on the batch summary. This is
 *             for the truths that span rows but must not stop a load:
 *               • ownership shares that do not sum to 1.0 for a property —
 *                 councils genuinely carry odd historical splits, and refusing
 *                 them would strand a cutover;
 *               • aged arrears that do not sum to their assessment's opening
 *                 balance;
 *               • positions pointing at an org unit that is not in this file.
 *             It reads the LEDGER (imports.import_row), not memory, so it works
 *             identically for a dry run, a commit and a resumed load.
 *
 * ---------------------------------------------------------------------------
 * THE RULES A LOADER MUST FOLLOW
 * ---------------------------------------------------------------------------
 *   * `apply` MUST be an upsert on the natural key. It is given `existing`, the
 *     id already in the register for that key (or null), so there is no excuse.
 *   * `apply` MUST call `ctx.record(...)` for every record it writes, or revert
 *     will not know about it and an operator will be told a load was undone when
 *     it was not. Recording is how "what did this batch do" stays true.
 *   * When the FILE SUPPLIES AN IDENTIFIER, USE IT. Only mint from a sequence
 *     when the column is absent or blank, and call `ctx.claimSequence()` with
 *     the supplied value so the generator is pushed past it afterwards. A
 *     council's assessment numbers are printed on rate notices already in
 *     letterboxes; minting a fresh one is data loss that cannot be undone.
 *   * `validate` must not write. The dry run relies on it.
 *   * A `lookup` field is resolved with `resolveLookup()` in loaders.ts and
 *     NOTHING ELSE. It scopes the query to one reference set and, when a value
 *     misses, names the values that WOULD have been accepted. A lookup that
 *     silently resolves nothing does not fail here — it fails three steps later
 *     as "load properties first", which is the single hardest kind of migration
 *     bug to diagnose from the message.
 *
 * ---------------------------------------------------------------------------
 * THE BATCH STATUS VOCABULARY — the one place it is written down
 * ---------------------------------------------------------------------------
 * `imports.import_batch.status` moves through these and only these. Anything
 * polling a load MUST treat all four terminal values as terminal; waiting for
 * `completed` alone hangs forever on a file with one bad row.
 *
 *   uploading            a batch is open and slices are arriving
 *   queued               the upload is closed and a worker has been asked for
 *   processing           a worker has it  (see `stage` for where it is up to)
 *   reverting            an undo is in progress
 *
 *   completed            TERMINAL — every row decided, none failed
 *   partially_completed  TERMINAL — every row decided, at least one failed.
 *                        The load HAPPENED: the good rows are in. This is the
 *                        normal outcome of a real council extract.
 *   failed               TERMINAL — the run itself broke (bad file, no header,
 *                        a database error). Resumable.
 *   cancelled            TERMINAL — abandoned by an operator
 *   reverted             TERMINAL — undone; what it created has been removed
 *
 * `stage` is the human-facing sub-state within `processing` and carries no
 * contractual meaning: uploading, queued, checking, parsing, validating,
 * applying, sequences, finalising, done — plus `failed` and `refused`, which
 * say which KIND of failure a `failed` batch had. `refused` means the file was
 * decided against and will not be retried; `failed` means the run broke and the
 * queue may try again. The batch summary carries `refused: true` to match.
 * `abandoned` is a third: an upload whose slices stopped arriving, swept by
 * MaintenanceService — the partial file is deleted and the batch is closed as
 * `cancelled`, so it leaves the "still running" list instead of sitting in
 * `uploading` for ever, offering the wizard a reattach to bytes that are gone.
 * ===========================================================================*/

/** Every status a dataset batch can be in. */
export const BATCH_STATUSES = [
  'uploading', 'queued', 'processing', 'reverting',
  'completed', 'partially_completed', 'failed', 'cancelled', 'reverted',
] as const;

/**
 * The statuses that mean "this load is not going to change again".
 * `partially_completed` is one of them: a file with one bad row still LOADED.
 */
export const TERMINAL_BATCH_STATUSES: readonly string[] =
  ['completed', 'partially_completed', 'failed', 'cancelled', 'reverted'];

export const isTerminalBatchStatus = (s: string | null | undefined): boolean =>
  TERMINAL_BATCH_STATUSES.includes(String(s ?? ''));

/* =============================================================================
 * THE TWO KINDS OF FAILURE A LOAD CAN HAVE, and why a loader author must choose
 * =============================================================================
 * A load runs on the job queue, and the queue retries. That is right for the
 * failures a queue exists for — a dropped connection, a lock timeout, a worker
 * killed mid-chunk, a database restarted underneath it. Running the file again
 * fixes those, and the ledger makes the retry a resume rather than a replay.
 *
 * It is exactly WRONG for a REFUSAL. A gate that finds an unbalanced opening
 * trial balance, or a reporting-line cycle in a position file, has decided
 * about the FILE. Running it again produces the same decision, every time. Yet
 * the load was enqueued with `maxAttempts: 3`, so a refused file went
 *
 *      failed → queued → processing → failed → queued → processing → failed
 *
 * and the wizard, which polls, showed the refusal, then showed the load RUNNING
 * AGAIN, then showed the refusal again. An operator watching that reasonably
 * concludes the system is retrying because it might work — so they wait, and
 * then they wonder whether the file half-loaded on one of those attempts.
 *
 * So the distinction is explicit and lives in the type system:
 *
 *   THROW `LoadRefusedError`  when you have decided about the file. The message
 *                             is what the operator reads, the batch stops on the
 *                             FIRST attempt, and the job is not retried.
 *
 *   THROW ANYTHING ELSE       when the run broke rather than the file. It is
 *                             retried with backoff, exactly as before.
 *
 * A `gate` almost always raises the first — that is what a gate is for — but not
 * always: a gate that queries the database can still be interrupted by a dropped
 * connection, and THAT must retry. Which is why the gate's own throw decides,
 * and not the fact that it came from a gate.
 * ===========================================================================*/

/**
 * "This file is refused, and running it again will not change that."
 *
 * Extends BadRequestException so the row-at-a-time path (`POST
 * /api/migration/load/:entity`) answers 400 with the message, exactly as it did
 * before this class existed. The batch path additionally treats it as terminal.
 */
export class LoadRefusedError extends BadRequestException {
  constructor(message: string) {
    super(message);
    // Carried by name as well as by prototype: the check has to survive being
    // asked about an error that crossed a module boundary or was rebuilt from a
    // rejected promise, and a silent `instanceof` miss here would restore the
    // retry loop this class exists to stop.
    this.name = 'LoadRefusedError';
  }
}

/** Is this a decision about the file (terminal) rather than a broken run? */
export const isLoadRefusal = (e: unknown): boolean =>
  e instanceof LoadRefusedError || (e as any)?.name === 'LoadRefusedError';

export type FieldKind = 'text' | 'number' | 'money' | 'date' | 'boolean' | 'lookup';

/**
 * Everything a `lookup` field will accept, and everything it will offer.
 *
 * ONE OBJECT, because they used to be two and the two disagreed. `byKey` is
 * what `resolveLookup()` matches against — a code, a display label, and any
 * ALIAS or ABBREVIATION the reference table carries. `options` is what the
 * value-mapping screen puts in its dropdown. When those were built by two
 * separate queries written next to each other, the street-type index accepted
 * `AVE` and the dropdown offered only `Avenue`, so a legacy file's whole street
 * column was reported as "48 values unmapped" on the screen an operator uses to
 * decide whether the file is ready — and then loaded without a single problem.
 *
 * A warning that is usually wrong is a warning people learn to ignore, which
 * costs far more than the one it was raised for. So both come out of
 * `lookupIndex()` together, from the same rows.
 */
export type LookupIndex = {
  /** lower-cased code, label or alias → id. What the resolver matches. */
  byKey: Map<string, string>;
  /** The accepted values, in display order, for the error message. */
  accepted: string[];
  /** What the value-mapping screen offers. Every `value` here is a key in
   *  `byKey`; `byKey` may hold more (the aliases), which is the point. */
  options: Array<{ value: string; label: string }>;
  /** Where these came from, for the error message: 'the Property Classification (Zoning) list'. */
  source: string;
};

/** The uniform query shape an index builder is handed, so ONE builder serves
 *  both `prepare()` (which has a transaction's PoolClient) and `accepts()`
 *  (which has the tenant pool). */
export type IndexQuery = <T = any>(sql: string, params?: any[]) => Promise<T[]>;

export type LoaderField = {
  code: string;
  label: string;
  required?: boolean;
  hint?: string;
  kind?: FieldKind;
  /**
   * Other headings a council's file calls this column, matched after the code
   * and the label. This is not convenience: when two of our fields could
   * plausibly answer to one of their headings — "Classification" is land use in
   * every legacy rates extract and zoning in ours — the alias is what decides,
   * and the alternative is an operator silently mapping their land use onto our
   * zone and losing the column.
   */
  aliases?: string[];
  /**
   * REQUIRED on every `lookup` field: the index this field is resolved through.
   *
   * It must be the SAME builder `prepare()` calls, so the value-mapping screen
   * and the loader cannot disagree about what will be accepted. That is not
   * style — it is the fix for a defect. The screen used to build its accepted
   * set from `options()` (values and labels only), while `resolveLookup()`
   * matched through an index that ALSO carries abbreviations and aliases. A
   * street type of `AVE` was therefore reported as "unmapped", counted into the
   * "N values unmapped" warning the whole screen is built around, and then
   * loaded perfectly. A warning that is usually wrong teaches people to ignore
   * the one time it is right.
   *
   * The dropdown of our values comes out of the same object (`options` on the
   * LookupIndex), so there is nothing left to keep in step by hand.
   * `db/cutovertest.js` asserts, for every lookup field on every loader, that
   * `analyse` and `resolveLookup` agree — accepted values resolve, unmapped
   * values do not.
   */
  accepts?: (ctx: OptionsContext) => Promise<LookupIndex>;
};

export type OptionsContext = { council: string; query: <T = any>(sql: string, params?: any[]) => Promise<T[]> };

export type NaturalKeySpec = {
  /** The field code that carries the key. */
  field: string;
  /** What to call it to a human: 'Assessment Number'. */
  label: string;
  /** One sentence for the operator: what identity this is and why it matters. */
  describe: string;
  /** The meta.sequence_generator code that backs it, when one does. Supplying a
   *  value in the file means the sequence is pushed past it after the load;
   *  omitting one means a number is minted. */
  sequence?: string;
  /** True when the key lives in the nullable `legacy_ref` column rather than in
   *  a register identifier of our own. */
  legacy?: boolean;
};

/** One row, already mapped from their column names onto our field codes. */
export type MappedRow = {
  /** 1-based line number in the file, for error messages an operator can act on. */
  line: number;
  /** field code → raw cell text, as it appeared in the file. */
  cells: Record<string, string>;
  /** The whole raw row keyed by THEIR headers — kept on import_row. */
  raw: Record<string, string>;
};

/** What validate() returns: the row, resolved, ready to write. */
export type ResolvedRow = {
  line: number;
  naturalKey: string | null;
  /** Whatever the loader wants; the framework only passes it back to apply(). */
  data: any;
  /**
   * Small facts validate() LEARNED that belong on the ledger — merged into
   * `import_row.mapped` under `__`-prefixed keys, so `report()` can read them
   * back from the ledger instead of from memory.
   *
   * This exists because of the document loader and the rule `report` already
   * follows: it reads imports.import_row, NEVER memory, so a dry run, a straight
   * commit and a load resumed in another process all say the same thing. The
   * fact in question is a file's SIZE, which validate discovers by stat-ing the
   * file and which nothing else in the system knows — and "this load will write
   * 812 GB to the file share" is the single most useful sentence a preview of a
   * document manifest can produce.
   *
   * Keep them SMALL and keep them FACTS. Anything that is a copy of the source
   * belongs nowhere near here: the ledger is redacted after thirty days
   * precisely because it must not become a second copy of the register, and a
   * loader that put a file's bytes in `facts` would defeat that in one line.
   */
  facts?: Record<string, string | number | boolean | null>;
};

export type ApplyOutcome = {
  line: number;
  /**
   * `error` exists for ONE kind of loader: the kind whose apply() reaches
   * outside the database.
   *
   * Every register loader can decide a row entirely in `validate`, so by the
   * time `apply` runs the only thing that can go wrong is the whole chunk. The
   * document loader cannot: `validate` checks that a file is there, readable and
   * a plausible size, and then `apply` READS IT — and between those two moments
   * a records officer can move the folder, a share can drop, a file can be
   * locked. Reporting that as a skip would say the row was fine and we chose not
   * to load it; reporting it by throwing would abandon the other 199 files in
   * the chunk for one that was moved.
   *
   * So the row gets the same verdict a validation failure gets — status `error`,
   * `note` as the message, counted in `failed`, downloadable with the other
   * failures and re-runnable once the file is back. No existing loader returns
   * it, and nothing changes for the ones that do not.
   */
  action: 'insert' | 'update' | 'skip' | 'error';
  id: string | null;
  /** Overrides the natural key recorded on the row — for a key minted here. */
  naturalKey?: string | null;
  /** Why it was skipped, or — for `error` — what went wrong. Shown to the operator. */
  note?: string;
};

export type LoaderContext = {
  council: string;
  userId: string | null;
  /** The transaction the chunk runs in. Everything a loader does goes through it. */
  c: PoolClient;
  batchId: string;
  /** True for a dry run: validate() still runs, apply() is never called. */
  preview: boolean;
  /** The file-level choices: date format, value maps. */
  options: CoerceOptions;

  /** Record a record this batch wrote, so revert can undo it. */
  record(table: string, recordId: string, action: 'insert' | 'update', before?: any): void;
  /** Mint the next value of a sequence. Only when the file supplied nothing. */
  seq(code: string): Promise<string>;
  /**
   * Remember an identifier that came in from the file, so the generator behind
   * it is advanced past the highest one after the load. Cheap and idempotent —
   * call it for every supplied identifier, not just the biggest.
   */
  claimSequence(code: string, value: string): void;
  /** Read a row's already-mapped cell, trimmed. */
  cell(row: MappedRow, field: string): string;

  /**
   * Hand back something the operator must see ONCE and that must never be
   * recoverable from the migration ledger — the one-time passwords a staff
   * login load generates.
   *
   * It does NOT go on import_batch.summary, import_row, or the audit log. It
   * goes to imports.import_credential, which is read exactly once (the read
   * deletes it) through GET /api/migration/batches/:id/credentials, and which
   * expires on its own whether or not anybody collects it. A batch summary that
   * is still readable in six months is the right home for "180 accounts were
   * created" and the wrong home for the passwords.
   */
  secret(kind: string, rows: any[]): void;

  /**
   * Run a set-based write with the per-row triggers the bulk path replaces
   * switched off — audit, the property→assessment auto-create, and the two
   * per-property display refreshes. The triggers that maintain a DERIVED COLUMN
   * are marked ENABLE ALWAYS in migration 0198 and still fire; see the long
   * comment there for the list and the reasoning.
   *
   * Returns true if the suppression was actually available. It needs a superuser
   * connection, which LGERP normally has; where it is not available the write
   * still happens and is still correct, just slower and noisier in the audit log
   * — and the batch summary records `fastPath: false` so nobody has to guess why
   * a load took twenty minutes.
   */
  fast(fn: () => Promise<void>): Promise<boolean>;
};

export type PrepareResult = any;

/** One cross-row finding on a batch. Same shape the readiness checklist uses,
 *  deliberately: an operator should not have to learn two vocabularies. */
export type LoaderCheck = {
  key: string;
  label: string;
  state: 'ok' | 'warn' | 'fail';
  /** A sentence an operator can act on, not a constraint name. */
  detail: string;
  count?: number;
  /** Up to a handful of offending keys, so the file can be corrected. */
  examples?: string[];
};

export type LoaderDefinition = {
  /** URL-safe key: 'assessments'. Also the entity recorded on the ledger. */
  key: string;
  label: string;
  /** Position in the guided wizard. Datasets that others depend on come first. */
  order: number;

  /**
   * How many rows are validated and applied per transaction, when the default
   * (MIGRATION_CHUNK, 1000) is wrong for this dataset.
   *
   * It is wrong in exactly one direction and for one reason: a chunk of a
   * hundred thousand-row register file is a few set-based statements and takes
   * under a second, but a chunk of a thousand DOCUMENTS is a thousand file
   * reads, a thousand encryptions and a gigabyte or two moved. Progress is
   * written once per chunk, so on the default the wizard's bar would not move
   * for minutes at a time and an operator would reasonably conclude the load had
   * stopped. Smaller chunks cost a few more transactions and buy a progress bar
   * that tells the truth.
   */
  chunkSize?: number;

  /**
   * This dataset moves BYTES as well as rows, so the wizard must not offer it a
   * file picker for the data itself. The manifest is still an ordinary CSV and
   * still goes through every part of the seam; what changes is that the operator
   * additionally chooses which declared source folder the manifest's paths are
   * relative to, and that choice arrives as `options.sourceRoot`.
   */
  filesFrom?: 'source-folder';
  /** The GL control account this dataset's money ties to, if any. */
  tiesToAccount?: string | null;
  /** Loader keys that must be loaded before this one, for the wizard and for
   *  a clear error when they are not. */
  dependsOn?: string[];
  fields: LoaderField[];
  /** The example row in the downloadable template, in `fields` order. */
  sample?: string[];
  naturalKey: NaturalKeySpec;
  /** A note shown above the mapping screen — the thing an operator gets wrong. */
  guidance?: string;

  /**
   * The permission module this dataset belongs to, when it belongs to one a
   * council can switch off.
   *
   * ---- WHY A LOADER HAS TO NAME ITS MODULE -------------------------------
   * "Off means off, not hidden" is the rule the module switches were built on,
   * and it is enforced in the authorisation guard rather than in the menu,
   * precisely because a menu is presentation and presentation is not a control.
   *
   * The wizard fell through that. Its controller is `@PermModule('finance')`,
   * because the landing page is a finance read, so the guard asks whether
   * FINANCE is on and nothing else. A council that had switched Water Billing
   * off was therefore still offered five water steps in Set Up Your Council,
   * and `POST /api/migration/load/water_accounts` still answered — filling a
   * register whose own screens refuse to open, which is the worst of the three
   * possible outcomes. It was not offered the sixth: nothing told it why the
   * steps were there.
   *
   * So a dataset that belongs to a switchable module says so, in the same key
   * space the guard uses (`water`, `jobs`, `plant`, `stores`, `contracts`,
   * `registers`, `venue`, `governance`, `requests`, `planning`, `disposal`).
   * The plan then leaves the step out and says how many it left out and why,
   * and every route that can act on a batch refuses it in the guard's own
   * words. Omit it for a dataset in the spine, which is on for every council.
   */
  module?: string;

  /**
   * An ADDITIONAL permission this dataset needs, on top of `migration.run`.
   *
   * ---- WHY A LOADER MAY NEED ONE ------------------------------------------
   * `migration.run` was carved out of `finance.edit` because overwriting opening
   * balances is not the same risk as ordinary editing. That reasoning has a
   * second half which was not written down: a few loaders do not write a
   * REGISTER at all — they write the SECURITY MODEL. The staff sign-in loader
   * creates rows in platform.app_user with the role named in the file, so
   * without this a single CSV line reading
   * `attacker,attacker@example.com,,System Administrator` minted a full
   * administrator, and the very next call handed the caller its one-time
   * password. The same file, carrying an EXISTING username, rewrote the real
   * administrator's email address — which is who can recover that account — and
   * switched a deactivated one back on.
   *
   * A cutover officer needs to load 480 staff accounts. They do not need to be
   * able to do it without holding the permission that creating ONE account
   * through Administration → Users has always required. So a loader that writes
   * the security model names the permission it is really exercising, and every
   * route that can run it — open a batch, upload to it, start it, resume it,
   * revert it, read its raw rows, collect its credentials, or post rows inline —
   * asks for that permission as well.
   *
   * Omit for the ordinary case: a dataset that writes a register is covered by
   * `migration.run` on its own.
   */
  permission?: string;

  /**
   * Refuse the WHOLE file, once, before a row of it is written — in a dry run
   * and in a commit alike. Throw to refuse; the message is what the operator
   * reads. Receives every staged row, so declare it only on datasets that are
   * inherently small (an org chart, a trial balance), never on properties.
   */
  gate?(ctx: LoaderContext, rows: MappedRow[]): Promise<void>;

  /** Resolve reference data ONCE per batch (categories, classes, streets…). */
  prepare?(ctx: LoaderContext): Promise<PrepareResult>;

  /** Validate + resolve one row. Throw to reject it with a message. */
  validate(ctx: LoaderContext, row: MappedRow, prep: PrepareResult): Promise<ResolvedRow>;

  /**
   * Write a chunk. `existing` maps natural key → the id already in the register,
   * pre-resolved by the framework in one query for the whole chunk, so a loader
   * never has to do a lookup per row to know whether this is an insert.
   */
  apply(ctx: LoaderContext, rows: ResolvedRow[], prep: PrepareResult,
        existing: Map<string, string>): Promise<ApplyOutcome[]>;

  /** Look up which of these natural keys already exist. Defaults to a single
   *  `SELECT id, <key> FROM <table> WHERE <key> = ANY($1)` built from `table`
   *  and `keyColumn`; override when the key is composite. */
  table?: string;
  keyColumn?: string;
  findExisting?(ctx: LoaderContext, keys: string[]): Promise<Map<string, string>>;

  /**
   * Once per batch after the drain, in a dry run AND in a commit: cross-row
   * truths that must be SAID but must not stop a load. Reads the ledger
   * (imports.import_row), never memory, so a resumed load reports the same
   * thing a straight-through one does. Return `{ checks: [...] }` — each check
   * `{ key, label, state: 'ok'|'warn'|'fail', detail, count? }`.
   */
  report?(ctx: LoaderContext, stats: BatchStats): Promise<{ checks: LoaderCheck[] } | null>;

  /** Once per batch, after every chunk: journals, reconciliation, refreshes. */
  finalize?(ctx: LoaderContext, stats: BatchStats, prep: PrepareResult): Promise<any>;

  /**
   * Reverting this dataset. Omit for the ordinary case (revert deletes what the
   * batch inserted and restores what it updated). Set `blocked` to refuse, with
   * the sentence the operator will read — use it when undoing would have to
   * touch something that must never be deleted, such as a posted GL journal.
   */
  revert?: { blocked?: string };
};

export type BatchStats = {
  seen: number; valid: number; inserted: number; updated: number;
  skipped: number; failed: number;
  /** Ids of every record inserted or updated, by table — for finalize(). */
  touched: Map<string, string[]>;
  /** Totals a loader accumulated during apply(), e.g. opening balances. */
  totals: Record<string, number>;
};

import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { MigrationLoaders, lookupIndex, resolveLookup } from '../migration/loaders';
import { toBoolean, toNumber } from '../migration/csv';
import {
  ApplyOutcome, IndexQuery, LoadRefusedError, LoaderContext, LoaderDefinition, LoaderField, LookupIndex, MappedRow, ResolvedRow,
} from '../migration/loader.types';
import {
  AuthorityClass, AuthorityClassification, classificationFileRefusal, classificationRowToRecord,
  columnRefusal, hasArchiveTrigger, scheduleFileRefusal, scheduleRowToClass,
} from './authority-file';
import {
  deriveFunctionAndActivity, ensureAuthorityFromSchedule, settleAfterLoad,
  writeClassification, writeScheduleClass,
} from './authority-write';
import { DisposalAuthorityService } from './authority.service';
import { CLASS_MAP_CHANGE_SQL } from './disposal.sql';
import { DISPOSAL_ACTIONS, classRefusal } from './disposal.vocabulary';

/* =============================================================================
 * LOADING A LEGAL INSTRUMENT.
 *
 * ==================== WHY THIS IS A MIGRATION LOADER ========================
 *
 * A disposal authority's class list is a CSV that a council uploads once, and
 * everything that makes a council data load survivable applies to it exactly as
 * it applies to a property register: a chunked upload so the browser is not
 * holding a 4MB request open, a DRY RUN so an operator sees what will happen
 * before it happens, a per-row error they can download and correct, a re-run
 * that upserts on the natural key instead of reporting 480 duplicates, and a
 * REVERT for the file that turned out to be the wrong export.
 *
 * Writing a second import mechanism here would mean writing all of that again,
 * worse, and it would mean a records officer learning a second way to load a
 * file. So there are two LoaderDefinitions and no new machinery — the seam in
 * loader.types.ts is exactly what it says it is.
 *
 * They are registered from HERE rather than from migration/loaders.ts, through
 * the public `MigrationLoaders.register()`, so the disposal module owns its own
 * datasets and the migration module keeps knowing nothing about disposal.
 *
 * ===================== THE FOUR DATASETS, AND WHY FOUR ======================
 *
 *   disposal_authority_schedule        the PUBLISHED schedule export, loaded as
 *                                      issued. Fixed columns, no mapping, every
 *                                      trigger leg, months and all.
 *   disposal_authority_classification  the PUBLISHED classification export — the
 *                                      business classification scheme.
 *   disposal_classes                   a council's OWN authority, or a hand-made
 *                                      correction, as an ordinary mapped CSV.
 *   disposal_class_map                 the mapping table between a superseded
 *                                      authority and the one that replaced it.
 *
 * The first two exist because an authority a council DOWNLOADS has a fixed,
 * published shape and there is nothing to map. Offering a mapping screen for it
 * would invite somebody to point "Retain Style" at "Retention (years)" and turn
 * "required as State archives" into "destroy after one year". The shape is
 * asserted instead, by apps/api/src/disposal/authority-file.ts — which is the
 * SAME parser db/gen-authority-seed.js uses to build the shipped seed, so an
 * authority LGERP ships and one a council loads can never be read differently.
 *
 * There is still no spreadsheet parser, for MIGRATION.md's reason: the published
 * exports are TEXT (Excel "Unicode Text" — UTF-16, tab separated), and a parser
 * that reads .xlsx wrongly on a legal instrument gets a retention period wrong.
 *
 * ===================== THE PERIOD IS A NUMBER, FULL STOP ====================
 *
 * FA450's own wording is prose — "retain minimum of 7 years after action
 * completed, then destroy". It would be a short afternoon's work to read the
 * number out of that with a regular expression, and it would be the worst code
 * in this product. "Retain minimum of 7 years after the last action on the file,
 * or 25 years after the date of birth of the youngest person, whichever is the
 * later" is a real sentence from a real authority, and a regular expression
 * confidently returns 7.
 *
 * So the period comes from its own column, as a whole number of years, and a
 * `destroy` class that has neither a period nor a review flag is REFUSED with a
 * sentence explaining why. The authority's own wording is loaded too, into
 * `retention_note`, and shown beside the computed sentence so a records officer
 * can see the two agree.
 * ===========================================================================*/

/** The five disposal actions, as a lookup index. `id` is the code itself — the
 *  same shape `lookupSetCodes` uses for the fields that store a code rather than
 *  a foreign key. Built once: it is a constant list from 0215's CHECK. */
const ACTION_INDEX: LookupIndex = lookupIndex(
  DISPOSAL_ACTIONS.map((a) => ({ id: a.code, code: a.code, label: a.label })),
  'the five disposal actions a retention and disposal authority can specify');

/** Authorities already in the register, by number. A class file names the
 *  authority it belongs to, because one council runs several at once (FA450 for
 *  local-government records, the general authorities for administrative ones) and
 *  a class list with no authority column would have to be guessed at. */
const authorityIndex = async (q: IndexQuery): Promise<LookupIndex> =>
  lookupIndex(await q(
    `SELECT id, number AS code, title AS label FROM disposal.authority ORDER BY (status='in_force') DESC, number`),
    'the retention and disposal authorities in the register (Administration → Disposal Authorities)');

/** The trigger vocabulary, resolving to the CODE. This index is what refuses an
 *  unknown trigger and names the ones we accept — see resolveLookup. It is the
 *  authorities' own vocabulary now (Completed Date, Expiry Date, DateInactive,
 *  DateSuperseded …), taken from seed 0096, not a list invented here. */
const triggerIndex = async (q: IndexQuery): Promise<LookupIndex> =>
  lookupIndex(await q(
    `SELECT code AS id, code, label FROM disposal.trigger_kind ORDER BY code`),
    'the trigger vocabulary (Administration → Disposal Authorities)');

const viaClient = (ctx: LoaderContext): IndexQuery =>
  (async (sql: string, params?: any[]) => (await ctx.c.query(sql, params as any)).rows) as IndexQuery;

/* =============================================================================
 * ONE ROW, IN ITS OWN SAVEPOINT — the same device the screen door uses.
 *
 * ---- WHAT WAS WRONG --------------------------------------------------------
 * AuthorityFileLoadService (Administration -> Disposal Authorities) fences every
 * row it writes, because in PostgreSQL a statement that raises ABORTS THE WHOLE
 * TRANSACTION: one row the database refuses — a duplicate Unique Identifier, a
 * class that says destroy and does not say when, a value too long for its
 * column — and every statement after it fails with "current transaction is
 * aborted, commands ignored until end of transaction block".
 *
 * These four loaders are the OTHER door to the same writers, through the
 * migration wizard, and they were not fenced. The engine
 * (migration-batch.service.ts) applies one CHUNK per transaction and lets a
 * throw out of apply() propagate: the batch is marked FAILED with the raw
 * PostgreSQL message, the chunk's rows keep the status 'pending' with no verdict
 * on any of them, and the engine then retries the same chunk twice more and
 * fails it the same way.
 *
 * So what a records officer saw at the end of loading a 1,500-row authority was
 * a red batch quoting a constraint name, no failed-row download, no line number,
 * and the classes from earlier chunks already committed — an authority left half
 * loaded with finalize never reached, so it was not even marked PARTIAL and its
 * load state stayed whatever it was before. It reads as "the load crashed", and
 * the one thing the operator needs — WHICH LINE of the export the database would
 * not take — is the one thing nowhere on the screen.
 *
 * That is a strictly worse outcome than the screen door's, for the same file,
 * from the same writer.
 *
 * ---- WHAT THIS DOES --------------------------------------------------------
 * The row's writes run inside a SAVEPOINT. A refusal rolls back that row only
 * and comes back as an error string, which the loader turns into an
 * action:'error' outcome — the verdict the engine already understands: the row
 * is marked 'error' with the message, counted in `failed`, downloadable with the
 * other failures and re-runnable once corrected. finalize then sees
 * `stats.failed > 0` and marks the authority PARTIALLY LOADED, which blocks
 * disposal under it exactly as a refusal through the screen does. Same file,
 * same writer, same report, whichever door it came through.
 *
 * ROLLBACK TO and then RELEASE, in that order: ROLLBACK TO SAVEPOINT undoes the
 * failed row and LEAVES the savepoint on the stack, so without the release a
 * 1,000-row chunk would push 1,000 of them. Both are .catch()ed — if the
 * transaction is already unusable there is nothing left to preserve and the
 * caller's own error is the one worth reporting.
 *
 * THE BODY MUST NOT RECORD AN ARTIFACT. `ctx.record` appends to an in-memory
 * list that a rollback cannot undo, and an artifact for a row that did not land
 * would make REVERT try to undo a write that never happened. So the body returns
 * what it wrote and the caller records it only on success.
 * ===========================================================================*/
async function fencedRow<T>(c: any, body: () => Promise<T>): Promise<{ value: T } | { error: string }> {
  await c.query('SAVEPOINT disposal_row');
  try {
    const value = await body();
    await c.query('RELEASE SAVEPOINT disposal_row');
    return { value };
  } catch (e: any) {
    await c.query('ROLLBACK TO SAVEPOINT disposal_row').catch(() => undefined);
    await c.query('RELEASE SAVEPOINT disposal_row').catch(() => undefined);
    return { error: String(e?.message ?? e) };
  }
}

/** The verdict for a row the DATABASE refused. `action: 'error'` is what the
 *  engine already does with a row that could not be applied (see ApplyOutcome),
 *  so it reaches the operator as a downloadable, correctable, re-runnable line
 *  rather than as a failed batch quoting a constraint name. */
const refusedRow = (line: number, error: string): ApplyOutcome =>
  ({ line, action: 'error', id: null, note: String(error).slice(0, 500) });

/* =============================================================================
 * THE PUBLISHED COLUMNS, DECLARED AS LOADER FIELDS
 *
 * Each field's LABEL is the State Archives column heading, exactly. That is not
 * decoration: `autoMap` in migration-batch.service.ts matches a file's headings
 * against field codes, then labels, then aliases — so declaring the published
 * heading as the label is what makes an unedited export map itself with nobody
 * touching the mapping screen, while still leaving the screen available for the
 * council whose export has been through a spreadsheet and come out re-ordered.
 *
 * None of them is a `lookup`. There is no reference data to resolve against: the
 * values are the authority's own, and a dropdown of ours offered beside them
 * would be an invitation to change one.
 * ===========================================================================*/
const SCHEDULE_FIELDS: LoaderField[] = [
  { code: 'triggers', label: 'Triggers',
    hint: 'Pipe-separated. Each is Action;Years;Months;Field;Rounding;;Name; — up to three on one class, and the LONGEST governs.',
    aliases: ['Trigger', 'Disposal Triggers'] },
  { code: 'activeRange', label: 'Active date range', hint: 'YYYYMMDD|YYYYMMDD. A far-future end date is the export\'s "no end".',
    aliases: ['Active dates', 'Date range'] },
  { code: 'scheduleNumber', label: 'Schedule Number', required: true,
    hint: 'AUTHORITY-CLASS, e.g. FA450-01.02. The authority is read from the part before the dash.',
    aliases: ['Schedule No', 'Class Number', 'Number'] },
  { code: 'title', label: 'Title', required: true, hint: 'The class name, as published.',
    aliases: ['Name', 'Class Title'] },
  { code: 'notes', label: 'Notes', hint: 'The authority\'s own scope note. Kept verbatim and shown beside what LGERP computes.',
    aliases: ['Description', 'Scope'] },
  { code: 'source', label: 'Source', hint: 'SRNSW / SARANSW — who published this entry.', aliases: ['Publisher'] },
  { code: 'agencySpecific', label: 'Agency Specific', aliases: ['Agency-specific'] },
  { code: 'retainStyle', label: 'Retain Style',
    hint: '1 = required as State archives. Stored as published and never derived from the trigger.',
    aliases: ['Retention Style'] },
  { code: 'retainJurisdictions', label: 'Retain Jurisdictions', aliases: ['Jurisdictions'] },
  { code: 'canOnlyDisposeInactive', label: 'Can Only Dispose Inactive records', aliases: ['Only dispose inactive'] },
  { code: 'ignoreBlankDueDate', label: 'Ignore Disposal Triggers with a blank Due Date', aliases: ['Ignore blank due date'] },
  { code: 'useEarliest', label: 'Use Earliest Disposal Date',
    hint: 'False means the LATEST trigger governs — "whichever is the longer". False on every row of all ten published authorities.',
    aliases: ['Use earliest'] },
  { code: 'parentSchedule', label: 'Parent Schedule',
    hint: 'The class this one sits under. The function and the activity are derived from the chain of these.',
    aliases: ['Parent', 'Parent class'] },
  { code: 'uniqueIdentifier', label: 'Unique Identifier',
    hint: 'The authority\'s own row identity, so a revised export can be reconciled against what was loaded.',
    aliases: ['ID', 'Identifier'] },
];

const CLASSIFICATION_FIELDS: LoaderField[] = [
  { code: 'activeRange', label: 'Active date range', aliases: ['Active dates', 'Date range'] },
  { code: 'name', label: 'Name', required: true, hint: 'What the filing place is called.', aliases: ['Title', 'Classification Name'] },
  { code: 'expandedLevelNumber', label: 'Expanded Level Number', aliases: ['Level Number', 'Level'] },
  { code: 'retentionSchedule', label: 'Retention Schedule', required: true,
    hint: 'The schedule class this filing place is sentenced under, e.g. FA450-01.02. This is the join to the retention side.',
    aliases: ['Schedule', 'Disposal Class'] },
  { code: 'recordSecurity', label: 'Record Security', aliases: ['Security'] },
  { code: 'subPattern', label: 'Sub classification Pattern', aliases: ['Sub pattern'] },
  { code: 'recordPattern', label: 'Record Pattern', aliases: ['Pattern'] },
  { code: 'notes', label: 'Notes', aliases: ['Description', 'Scope'] },
  { code: 'approved', label: 'Approved' },
  { code: 'parentClassification', label: 'Parent classification', aliases: ['Parent'] },
  { code: 'recordClass', label: 'Record Class' },
  { code: 'number', label: 'Number', required: true,
    hint: 'The scheme\'s own number, e.g. 450.01.02. What an officer quotes and what an EDRMS already uses.',
    aliases: ['Classification Number', 'Class Number'] },
  { code: 'uniqueIdentifier', label: 'Unique Identifier', aliases: ['ID', 'Identifier'] },
];

/**
 * The mapped cells, put back under the PUBLISHED column names.
 *
 * The parser in authority-file.ts reads the published headings, because that is
 * what a file on disk has and what the shipped seed was generated from. The
 * loader framework hands rows keyed by OUR field codes, because that is what
 * makes a re-ordered or re-headed export still load. This is the one line
 * between them, so there is exactly one transcription rule rather than two that
 * can drift apart into a wrong retention period.
 */
function publishedRow(ctx: LoaderContext, row: MappedRow, fields: LoaderField[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) out[f.label] = ctx.cell(row, f.code);
  return out;
}

/** A placeholder id used only in a DRY RUN, where the authority is not created.
 *  Nothing is ever written against it: `apply` does not run on a preview. */
const PREVIEW_AUTHORITY = '00000000-0000-0000-0000-000000000000';

/**
 * THE FILE'S OWN COLUMN HEADINGS, READ FROM THE LEDGER.
 *
 * Not from `rows[0].raw`, and this is the whole reason the helper exists. The
 * framework hands `gate` only the rows that have at least one MAPPED cell — and
 * a file whose headings match nothing we declare has no mapped cells at all, so
 * the gate is handed an EMPTY array and cannot say what the file actually
 * contained. Which is precisely the case a column check exists for: the refusal
 * said "the file supplied has: " and named nothing, sending an operator to
 * compare fourteen headings by eye.
 *
 * `import_batch.summary.headers` is written by the staging pass before any of
 * that filtering, so it is the file's own header row whether or not a single
 * column matched.
 */
async function stagedHeaders(ctx: LoaderContext): Promise<string[]> {
  const r = await ctx.c.query(
    `SELECT COALESCE(summary->'headers', '[]'::jsonb) AS h FROM imports.import_batch WHERE id = $1`, [ctx.batchId]);
  const h = r.rows[0]?.h;
  return Array.isArray(h) ? h.map((x: any) => String(x ?? '')) : [];
}

@Injectable()
export class DisposalLoaders implements OnModuleInit {
  constructor(
    private readonly loaders: MigrationLoaders,
    private readonly authorities: DisposalAuthorityService,
  ) {}

  onModuleInit(): void {
    this.loaders.register(this.authoritySchedule());
    this.loaders.register(this.authorityClassification());
    this.loaders.register(this.classes());
    this.loaders.register(this.classMap());
  }

  // =========================================================================
  //  0a. THE PUBLISHED SCHEDULE, LOADED AS ISSUED
  // =========================================================================
  /**
   * A State Archives schedule export, uploaded unchanged.
   *
   * This is the loader a council actually uses, and it is deliberately the
   * OPPOSITE of every other one in the product. There is no column mapping and
   * no coercion options, because there is nothing to decide: an authority is a
   * legal instrument with a published shape, and the fourteen columns below are
   * the same in FA450, GA28 and all eight others. A file whose columns are not
   * those is refused, by name, rather than mapped onto something that fits.
   *
   * WHAT MAKES IT SAFE TO SHIP THE SAME AUTHORITIES AND STILL OFFER THIS.
   * LGERP ships all ten authorities already loaded (seed 0098). This exists for
   * the day State Archives REVISE one — they issue a new version, the council
   * downloads it, and it must go in over the top without duplicating a class or
   * silently dropping the periods a council has already sentenced against. So
   * the natural key is the authority and class number, the load is an upsert,
   * and a class the council has amended themselves is left alone.
   */
  private authoritySchedule(): LoaderDefinition {
    const self = this;
    return {
      key: 'disposal_authority_schedule', module: 'disposal',
      label: 'Disposal Authority — published schedule',
      // Before the hand-mapped class list, because this is the one a council
      // reaches for: the published export, loaded as issued.
      order: 8.05,
      table: 'disposal.class',
      // Loading an authority decides how long this council keeps every record it
      // holds and when it may destroy them — the same weight as the rest of the
      // records configuration, which `admin.config` already carries. A cutover
      // officer holding `migration.run` for a fortnight can load the property
      // register without also being able to rewrite the retention schedule.
      permission: 'admin.config',
      naturalKey: {
        field: 'scheduleNumber',
        label: 'Schedule Number',
        describe:
          'A class is identified by its schedule number — FA450-01.02 — which carries the authority in front of the dash. '
        + 'Loading a revised export again therefore updates the classes rather than reporting every one of them as a duplicate.',
      },
      guidance:
        'Upload the schedule export from NSW State Archives EXACTLY AS DOWNLOADED. Do not open it in Excel and save it, do not rename its '
      + 'columns, and do not delete the rows you think you do not need — the headings and the function rows are what the class numbers hang off. '
      + 'The file is tab-separated and may be UTF-16; both are read. LGERP already ships FA450, GA28, FA367, GA37, GA40, FA402, FA404, GDA08, '
      + 'FA428 and GDA17, so you only need this when State Archives issue a revision or when you have an authority of your own. '
      + 'A class you have amended yourself is never overwritten by a load.',
      // Declared so the mapping screen and the template still work, and so a
      // council whose export has the columns in a different ORDER still loads.
      // The label of each field IS the published column heading, which is what
      // the framework's auto-mapping matches on.
      fields: SCHEDULE_FIELDS,
      sample: [
        'Destroyed;5;0;UserDefined;NoRounding;;Completed Date;', '20250218|21110110', 'FA450-01.02',
        'Routine administration and correspondence', 'Records of arrangements and routine correspondence…',
        'SRNSW', 'TRUE', '0', '', 'FALSE', 'FALSE', 'FALSE', 'FA450-01.00', '3336',
      ],

      /* -------------------------------------------------------------------
       * THE GATE: three decisions about the FILE, before a row of it is written.
       *
       * All three are things that cannot be seen one row at a time and must not
       * be discovered halfway through a legal instrument.
       *
       * The last two — the same class twice, and two authorities in one export —
       * are `scheduleFileRefusal` in authority-file.ts, because the Disposal
       * Authorities screen loads the same files through a different door and has
       * to refuse the same ones for the same reasons and in the same words. Two
       * copies of a refusal is one copy that stops being applied.
       * ----------------------------------------------------------------- */
      gate: async (ctx, rows) => {
        const refusal = columnRefusal('schedule', await stagedHeaders(ctx));
        if (refusal) throw new LoadRefusedError(refusal);
        const bad = scheduleFileRefusal(rows.map((r) => ({ line: r.line, classNo: ctx.cell(r, 'scheduleNumber') })));
        if (bad) throw new LoadRefusedError(bad);
      },

      /* -------------------------------------------------------------------
       * PREPARE: make sure the authority exists.
       *
       * The export has no authority column — the authority is the part of the
       * class number in front of the dash, and the instrument's own title and
       * scope note are on its root entry (FA450-00.00). So an authority nobody
       * has created yet is created HERE, from the file's own words, rather than
       * the load failing with "load the authority first" on 1,016 rows.
       *
       * It does not write during a DRY RUN. A preview that created an authority
       * would leave a council with a half-real instrument in the register after
       * they clicked "show me what this would do".
       * ----------------------------------------------------------------- */
      prepare: async (ctx) => {
        const roots = (await ctx.c.query(
          `SELECT DISTINCT ON (upper(split_part(mapped->>'scheduleNumber','-',1)))
                  upper(split_part(mapped->>'scheduleNumber','-',1)) AS number,
                  mapped->>'title'            AS title,
                  mapped->>'notes'            AS notes,
                  mapped->>'activeRange'      AS range,
                  mapped->>'uniqueIdentifier' AS uid
             FROM imports.import_row
            WHERE batch_id = $1 AND COALESCE(mapped->>'scheduleNumber','') <> ''
            ORDER BY upper(split_part(mapped->>'scheduleNumber','-',1)), mapped->>'scheduleNumber'`,
          [ctx.batchId])).rows;

        const byNumber = new Map<string, string>();
        for (const r of roots) {
          const number = String(r.number || '').toUpperCase();
          if (!number) continue;
          const found = await ctx.c.query(`SELECT id FROM disposal.authority WHERE upper(number) = $1`, [number]);
          if (found.rowCount) { byNumber.set(number, found.rows[0].id); continue; }
          if (ctx.preview) { byNumber.set(number, PREVIEW_AUTHORITY); continue; }
          // Created from the file's own root entry, by the same function the
          // Disposal Authorities screen uses — so an authority that arrives
          // through one door is identical to one that arrives through the other.
          const { id, created } = await ensureAuthorityFromSchedule(
            ctx.c, number,
            { title: r.title, notes: r.notes, range: r.range, uid: r.uid },
            `Migration batch ${ctx.batchId}`);
          if (created) ctx.record('disposal.authority', id, 'insert');
          byNumber.set(number, id);
        }
        return { byNumber };
      },

      validate: async (ctx, row, prep): Promise<ResolvedRow> => {
        // scheduleRowToClass reads the PUBLISHED column names, so the mapped
        // cells are put back under them. That keeps one transcription rule for
        // the upload path and the shipped seed instead of two that can drift.
        const parsed = scheduleRowToClass(publishedRow(ctx, row, SCHEDULE_FIELDS));
        const authorityId = prep.byNumber.get(parsed.authorityNumber);
        if (!authorityId) {
          throw new BadRequestException(
            `Class ${parsed.classNo} names authority ${parsed.authorityNumber}, which is not in this file's own root entry. `
            + `Load one authority's export at a time.`);
        }
        // The same refusal the hand-mapped loader applies, so a class that would
        // compute a due date of "now" is caught here rather than by a constraint
        // that names neither the row nor the problem.
        const refusal = classRefusal({
          classNo: parsed.classNo,
          disposalAction: parsed.disposalAction,
          retentionYears: parsed.summaryYears,
          requiresReview: parsed.requiresReview || parsed.triggers.length > 1,
          triggerCode: parsed.summaryTrigger,
        });
        if (refusal) throw new BadRequestException(refusal);

        return {
          line: row.line,
          naturalKey: `${authorityId}|${parsed.classNo.toUpperCase()}`,
          data: { authorityId, parsed },
          facts: { triggers: parsed.triggers.length, heading: parsed.isHeading, archive: hasArchiveTrigger(parsed), retainStyle: parsed.retainStyle ?? -1 },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT id, authority_id::text || '|' || upper(class_no) AS k FROM disposal.class
            WHERE authority_id::text || '|' || upper(class_no) = ANY($1::text[])`, [keys]);
        return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing): Promise<ApplyOutcome[]> => {
        const out: ApplyOutcome[] = [];

        // Prior values first, so a revert puts a council's class back rather
        // than deleting one that records point at.
        const ids = rows.map((r) => existing.get(r.naturalKey!)).filter(Boolean) as string[];
        const before = new Map<string, any>();
        if (ids.length) {
          const snap = await ctx.c.query(
            `SELECT id, class_no, title, description, retention_years, retention_note, trigger_code,
                    disposal_action, requires_review, is_heading, retain_style, is_active
               FROM disposal.class WHERE id = ANY($1::uuid[])`, [ids]);
          for (const s of snap.rows) { const { id, ...rest } = s; before.set(id, rest); }
        }

        /* ONE WRITER, TWO DOORS. `writeScheduleClass` is the same function the
         * Disposal Authorities screen calls, and it carries the rule 0215 asked
         * for and nothing had implemented: A CLASS THIS COUNCIL HAS CORRECTED IS
         * NEVER OVERWRITTEN BY A LOAD. It is reported as kept, and a class that
         * is identical to what is already there is not written at all — so
         * loading the same export twice really does change nothing. */
        for (const r of rows) {
          const c = r.data.parsed as AuthorityClass;
          const id = existing.get(r.naturalKey!);
          // Fenced — see fencedRow. Unfenced, the FIRST row the database refuses
          // aborted the whole chunk and the operator got a failed batch quoting
          // a constraint name instead of the line to correct.
          const fw = await fencedRow(ctx.c, () => writeScheduleClass(ctx.c, r.data.authorityId, c));
          if ('error' in fw) { out.push(refusedRow(r.line, fw.error)); continue; }
          const w = fw.value;

          if (w.outcome === 'kept') {
            // Nothing was written, so nothing is recorded for a revert to undo.
            // Counted as an update in the ledger's terms because the row was
            // reached and decided about; the reconciliation says how many.
            out.push({ line: r.line, action: 'update', id: w.id });
            continue;
          }
          if (id) { ctx.record('disposal.class', w.id, 'update', before.get(id)); }
          else { ctx.record('disposal.class', w.id, w.outcome === 'new' ? 'insert' : 'update'); existing.set(r.naturalKey!, w.id); }
          out.push({ line: r.line, action: w.outcome === 'new' ? 'insert' : 'update', id: w.id });
        }
        return out;
      },

      /* -------------------------------------------------------------------
       * FINALIZE. Does not run on a dry run and does not run when a gate
       * refused the file — a preview must not unblock disposal, and a refused
       * export must not leave the authority looking loaded.
       * ----------------------------------------------------------------- */
      finalize: async (ctx, stats) => {
        const touched = await ctx.c.query(
          `SELECT DISTINCT c.authority_id AS id, a.number
             FROM imports.import_artifact ia
             JOIN disposal.class c ON c.id = ia.record_id
             JOIN disposal.authority a ON a.id = c.authority_id
            WHERE ia.batch_id = $1 AND ia.table_name = 'disposal.class'`, [ctx.batchId]);
        const ids = touched.rows.map((r: any) => r.id);
        if (!ids.length) return { reconciliation: { note: 'Nothing was loaded.' } };

        // The function and the activity come from the authority's own hierarchy,
        // and everything that has to settle after a load — the classification
        // links, the mapping comparisons, the due dates — settles the same way
        // whichever door the load came through. Both live in authority-write.ts.
        await deriveFunctionAndActivity(ctx.c, ids);

        await self.authorities.markLoaded(ctx.c, ids, {
          failed: stats.failed,
          source: `Migration batch ${ctx.batchId}`,
          userId: ctx.userId,
        });

        const { resolved, recomputed } = await settleAfterLoad(ctx.c);

        const counts = (await ctx.c.query(
          `SELECT count(*) FILTER (WHERE c.is_heading)::int                       AS headings,
                  count(*) FILTER (WHERE NOT c.is_heading)::int                   AS classes,
                  count(*) FILTER (WHERE c.retain_style = 1)::int                 AS "retainStyle1",
                  (SELECT count(*)::int FROM disposal.class_trigger t
                     JOIN disposal.class c2 ON c2.id = t.class_id
                    WHERE c2.authority_id = ANY($1::uuid[]))                      AS legs,
                  (SELECT count(*)::int FROM disposal.class_trigger t
                     JOIN disposal.class c2 ON c2.id = t.class_id
                    WHERE c2.authority_id = ANY($1::uuid[]) AND t.action = 'state_archive') AS archived,
                  (SELECT count(*)::int FROM (
                     SELECT t.class_id FROM disposal.class_trigger t
                       JOIN disposal.class c3 ON c3.id = t.class_id
                      WHERE c3.authority_id = ANY($1::uuid[])
                      GROUP BY t.class_id HAVING count(*) > 1) m)                 AS multi,
                  (SELECT count(*)::int FROM disposal.class_trigger t
                     JOIN disposal.class c4 ON c4.id = t.class_id
                    WHERE c4.authority_id = ANY($1::uuid[]) AND t.months > 0)     AS months
             FROM disposal.class c WHERE c.authority_id = ANY($1::uuid[])`, [ids])).rows[0];

        const state = stats.failed > 0 ? 'partial' : 'loaded';
        const numbers = touched.rows.map((r: any) => r.number).join(', ');
        return {
          authorities: touched.rows.map((r: any) => r.number),
          classLoadState: state,
          counts,
          recomputedSentences: recomputed,
          reconciliation: {
            note:
              `${numbers}: ${counts.classes} disposal class(es) and ${counts.headings} heading(s), `
              + `${counts.legs} trigger(s) in total. `
              + (counts.multi ? `${counts.multi} class(es) carry MORE THAN ONE trigger and the longest governs — a record under one of those is not due until every one of its dates is known. ` : '')
              + (counts.months ? `${counts.months} trigger(s) are measured in months rather than years. ` : '')
              + `${counts.retainStyle1} class(es) are marked required as State archives and ${counts.archived} trigger(s) say Archived`
              + (counts.retainStyle1 === counts.archived ? ' — the two agree. ' : ` — THESE DO NOT AGREE, so check the export. `)
              + (state === 'partial'
                ? `${stats.failed} row(s) were refused, so the authority is marked PARTIALLY LOADED and disposal stays blocked under it — correct those rows and load the file again.`
                : 'The authority is fully loaded, so records sentenced under it can fall due.')
              + (resolved ? ` ${resolved} classification(s) that were waiting for these classes now resolve.` : '')
              + (recomputed ? ` ${recomputed} existing sentence(s) had their due date recomputed.` : ''),
          },
        };
      },
    };
  }

  // =========================================================================
  //  0b. THE PUBLISHED CLASSIFICATION SCHEME
  // =========================================================================
  /**
   * The other half: the named, numbered tree an officer files into.
   *
   * Nobody in a council sits down and picks a retention rule; they pick a place
   * to file something, and the retention follows. Migration 0219 has the long
   * version. This loader is what puts the tree in.
   *
   * THE LINK IS REPORTED, NEVER HIDDEN. A classification names a schedule class
   * by number, and the two files load separately in either order — so an entry
   * whose class is not there yet keeps its `schedule_class_no` as text with
   * `class_id` NULL, is resolved by `disposal.resolve_classifications()` the
   * moment the schedule arrives, and is COUNTED in the reconciliation until it
   * does. An unresolved classification sentences nothing; a council must be
   * shown it rather than left to find a filing place that quietly does nothing.
   */
  private authorityClassification(): LoaderDefinition {
    return {
      key: 'disposal_authority_classification', module: 'disposal',
      label: 'Disposal Authority — business classification scheme',
      order: 8.06,
      table: 'disposal.classification',
      dependsOn: ['disposal_authority_schedule'],
      permission: 'admin.config',
      naturalKey: {
        field: 'number',
        label: 'Classification Number',
        describe:
          'An entry is identified by its scheme number — 450.01.02 — which is what an officer quotes and what a council\'s EDRMS already uses. '
        + 'Loading a revised scheme again updates the entries rather than duplicating them.',
      },
      guidance:
        'Upload the classification export from NSW State Archives exactly as downloaded. Load the SCHEDULE for the same authority first, or '
      + 'at least afterwards: each entry names the schedule class it is sentenced under, and an entry whose class is not loaded is reported as '
      + 'unresolved rather than pointed at a guess. The two files may be loaded in either order.',
      fields: CLASSIFICATION_FIELDS,
      sample: [
        '20250221|', 'Routine administration and correspondence', '.02', 'FA450-01.02', '', '', 'GGGGGGG',
        '', 'TRUE', '450.01', '1', '450.01.02', '2005',
      ],

      gate: async (ctx, rows) => {
        const refusal = columnRefusal('classification', await stagedHeaders(ctx));
        if (refusal) throw new LoadRefusedError(refusal);
        // Shared with the Disposal Authorities screen — see the schedule gate.
        const bad = classificationFileRefusal(rows.map((r) => ({ line: r.line, number: ctx.cell(r, 'number') })));
        if (bad) throw new LoadRefusedError(bad);
      },

      /* THE AUTHORITY FOR AN ENTRY THAT NAMES NO SCHEDULE CLASS.
       *
       * Four of the 1,472 published entries carry no schedule reference at all —
       * the scheme roots of FA404 and FA428 and one child of each. They still
       * belong to the scheme they were published in, so the file's DOMINANT
       * authority (read from the ledger, so a resumed or previewed load answers
       * the same) is used for those and only those. It is a fact about the file,
       * not a guess about the number. */
      prepare: async (ctx) => {
        const rows = (await ctx.c.query(
          `SELECT upper(split_part(mapped->>'retentionSchedule','-',1)) AS number, count(*)::int AS n
             FROM imports.import_row
            WHERE batch_id = $1 AND COALESCE(mapped->>'retentionSchedule','') LIKE '%-%'
            GROUP BY 1 ORDER BY n DESC`, [ctx.batchId])).rows;
        const dominant = rows[0]?.number ?? null;
        const known = (await ctx.c.query(`SELECT id, upper(number) AS number FROM disposal.authority`)).rows;
        return { dominant, byNumber: new Map<string, string>(known.map((r: any) => [r.number, r.id])) };
      },

      validate: async (ctx, row, prep): Promise<ResolvedRow> => {
        const parsed = classificationRowToRecord(publishedRow(ctx, row, CLASSIFICATION_FIELDS));
        const number = parsed.authorityNumber || prep.dominant;
        if (!number) {
          throw new BadRequestException(
            `Classification ${parsed.number} names no retention schedule, and no other row in this file names one either — `
            + `so there is nothing to say which authority's scheme this is. Load the schedule export for this authority first.`);
        }
        const authorityId = prep.byNumber.get(number);
        if (!authorityId) {
          throw new BadRequestException(
            `Classification ${parsed.number} belongs to authority ${number}, which is not in the register. `
            + `Load that authority's SCHEDULE export first — the classification scheme is the tree, and the schedule is what each branch of it is sentenced under.`);
        }
        return {
          line: row.line,
          naturalKey: `${authorityId}|${parsed.number.toUpperCase()}`,
          data: { authorityId, parsed },
          facts: { hasSchedule: !!parsed.scheduleClassNo },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT id, authority_id::text || '|' || upper(number) AS k FROM disposal.classification
            WHERE authority_id::text || '|' || upper(number) = ANY($1::text[])`, [keys]);
        return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing): Promise<ApplyOutcome[]> => {
        const out: ApplyOutcome[] = [];
        const ids = rows.map((r) => existing.get(r.naturalKey!)).filter(Boolean) as string[];
        const before = new Map<string, any>();
        if (ids.length) {
          const snap = await ctx.c.query(
            `SELECT id, number, name, parent_number, schedule_class_no, class_id, notes, is_active
               FROM disposal.classification WHERE id = ANY($1::uuid[])`, [ids]);
          for (const s of snap.rows) { const { id, ...rest } = s; before.set(id, rest); }
        }
        // The same writer the Disposal Authorities screen uses, so an entry a
        // council has adjusted is left alone here too: an officer files into
        // these, and a load must not quietly rename the place they file into.
        for (const r of rows) {
          const c = r.data.parsed as AuthorityClassification;
          const id = existing.get(r.naturalKey!);
          // Fenced — see fencedRow. Same reason as the schedule loader above.
          const fw = await fencedRow(ctx.c, () => writeClassification(ctx.c, r.data.authorityId, c));
          if ('error' in fw) { out.push(refusedRow(r.line, fw.error)); continue; }
          const w = fw.value;
          if (w.outcome !== 'kept') {
            ctx.record('disposal.classification', w.id, w.outcome === 'new' ? 'insert' : 'update', before.get(w.id));
          }
          existing.set(r.naturalKey!, w.id);
          out.push({ line: r.line, action: id || w.outcome !== 'new' ? 'update' : 'insert', id: w.id });
        }
        return out;
      },

      finalize: async (ctx, stats) => {
        const resolved = Number((await ctx.c.query(`SELECT disposal.resolve_classifications() AS n`)).rows[0].n);
        const counts = (await ctx.c.query(
          `SELECT count(*)::int                                                            AS total,
                  count(*) FILTER (WHERE cl.class_id IS NOT NULL)::int                     AS linked,
                  count(*) FILTER (WHERE cl.schedule_class_no IS NULL)::int                AS "noReference",
                  count(*) FILTER (WHERE cl.schedule_class_no IS NOT NULL
                                     AND cl.class_id IS NULL)::int                         AS unresolved
             FROM disposal.classification cl
             JOIN imports.import_artifact ia ON ia.record_id = cl.id
            WHERE ia.batch_id = $1 AND ia.table_name = 'disposal.classification'`, [ctx.batchId])).rows[0];

        // Which ones, not just how many. "Six entries are unresolved" sends a
        // records officer to a list of 1,472; naming them is what makes it a
        // work item rather than a worry.
        const examples = (await ctx.c.query(
          `SELECT cl.number, cl.schedule_class_no
             FROM disposal.classification cl
             JOIN imports.import_artifact ia ON ia.record_id = cl.id
            WHERE ia.batch_id = $1 AND ia.table_name = 'disposal.classification'
              AND cl.schedule_class_no IS NOT NULL AND cl.class_id IS NULL
            ORDER BY cl.number LIMIT 10`, [ctx.batchId])).rows;

        return {
          counts,
          unresolvedExamples: examples,
          reconciliation: {
            note:
              `${stats.inserted} classification(s) added and ${stats.updated} updated. `
              + `${counts.linked} of ${counts.total} are joined to the disposal class they are sentenced under. `
              + (counts.unresolved
                ? `${counts.unresolved} name a schedule class that is NOT LOADED — ${examples.map((e: any) => `${e.number} → ${e.schedule_class_no}`).join(', ')}`
                  + `${counts.unresolved > examples.length ? `, and ${counts.unresolved - examples.length} more` : ''}. `
                  + `Filing a record under one of those sentences nothing. Load that authority's schedule export and they will join themselves. `
                : '')
              + (counts.noReference
                ? `${counts.noReference} entry/entries carry NO schedule reference at all in the published scheme — they are scheme headings, and nothing is sentenced through them. `
                : '')
              + (resolved ? `${resolved} link(s) were resolved by this load.` : ''),
          },
        };
      },
    };
  }

  // =========================================================================
  //  1. The class list of an authority
  // =========================================================================
  private classes(): LoaderDefinition {
    const self = this;
    return {
      key: 'disposal_classes', module: 'disposal',
      label: 'Disposal Authority Classes',
      // Last in the wizard: it is not part of a cutover's critical path, and a
      // council loads it when their records manager is ready rather than on the
      // night the finance data goes in.
      order: 8.1,
      table: 'disposal.class',
      // Loading a class list decides how long this council keeps every record it
      // holds and when it may destroy them. That is the same weight as the rest
      // of the records configuration, which `admin.config` already carries — so
      // a cutover officer holding `migration.run` for a fortnight can load the
      // property register without also being able to rewrite the retention
      // schedule. See LoaderDefinition.permission.
      permission: 'admin.config',
      naturalKey: {
        field: 'classNo',
        label: 'Authority and Class Number',
        describe: 'A class is identified by its authority and its class number together, so loading a corrected FA450 export again updates the classes rather than reporting every one of them as a duplicate.',
      },
      guidance:
        'Export the published authority to CSV and map its columns here. The RETENTION PERIOD must be a whole number of years in its own column — '
      + 'LGERP will not read it out of wording like "retain minimum of 7 years after action completed", because a period read wrongly by one year '
      + 'is an unlawful destruction that nothing can undo. Where the authority leaves the decision to a person ("until administrative use ceases"), '
      + 'leave the period blank and tick Requires Review instead. Add an Authority column with the authority number (FA450) in every row.',
      fields: [
        { code: 'authority', label: 'Authority', required: true, kind: 'lookup',
          hint: 'The authority number, e.g. FA450. Fill it down the whole file.',
          aliases: ['Authority Number', 'RDA', 'Disposal Authority', 'Instrument'],
          accepts: (o) => authorityIndex(o.query) },
        { code: 'classNo', label: 'Class Number', required: true,
          hint: 'As printed in the authority, e.g. 1.1.1',
          aliases: ['Class', 'Class No', 'Item', 'Item No', 'Item Number', 'Reference', 'No'] },
        { code: 'functionName', label: 'Function', aliases: ['Function Name', 'Business Function'] },
        { code: 'activityName', label: 'Activity', aliases: ['Activity Name', 'Sub-function'] },
        { code: 'description', label: 'Description',
          hint: 'The authority\'s own description of what the class covers',
          aliases: ['Class Description', 'Records Description', 'Scope'] },
        { code: 'disposalAction', label: 'Disposal Action', required: true, kind: 'lookup',
          hint: 'destroy, required_as_state_archive, retain_in_agency, transfer or retain_permanently',
          aliases: ['Action', 'Disposal', 'Status'],
          accepts: async () => ACTION_INDEX },
        { code: 'retentionYears', label: 'Retention (years)', kind: 'number',
          hint: 'A whole number of years. Leave blank where the authority gives no period.',
          aliases: ['Retention', 'Retention Period', 'Years', 'Minimum Retention'] },
        { code: 'retentionNote', label: 'Retention Wording',
          hint: 'The authority\'s own words, kept verbatim and shown beside what LGERP computes',
          aliases: ['Retention Period Text', 'Disposal Action Text', 'Retention Note'] },
        { code: 'triggerCode', label: 'Trigger', kind: 'lookup',
          hint: 'The event the period runs FROM, in the authority\'s own words — Completed Date, Expiry Date, DateInactive, DateSuperseded …',
          aliases: ['Trigger Event', 'Retention Trigger', 'Runs From', 'From'],
          accepts: (o) => triggerIndex(o.query) },
        { code: 'requiresReview', label: 'Requires Review', kind: 'boolean',
          hint: 'Y where the authority leaves the decision to a person and no date can fall due on its own',
          aliases: ['Review', 'Review Required'] },
      ],
      sample: ['FA450', '1.1.1', 'Governance', 'Council meetings',
               'Records documenting the proceedings of ordinary and extraordinary meetings of council',
               'required_as_state_archive', '', 'Required as State archive', 'DateInactive', ''],

      /* ---------------------------------------------------------------------
       * THE GATE: a duplicated class number is a decision about the FILE.
       *
       * `apply` upserts on (authority, class number), which is what makes a
       * corrected re-load safe. That same behaviour means two rows in ONE file
       * carrying class 12.3.1 would load quietly, with the second silently
       * overwriting the first — and which of the two retention periods survives
       * would depend on row order.
       *
       * A published authority does not contain the same class twice. A file that
       * does is a bad export (a merged cell, a repeated header block, two
       * authorities pasted into one sheet), and the right answer is to refuse it
       * and say which class numbers are duplicated rather than to load half of a
       * legal instrument.
       *
       * A gate reads every staged row into memory. That is exactly the case
       * loader.types.ts permits it for: an authority is a few hundred to a few
       * thousand rows, inherently — never a register.
       * ------------------------------------------------------------------- */
      gate: async (ctx, rows) => {
        const seen = new Map<string, number[]>();
        for (const r of rows) {
          const key = `${ctx.cell(r, 'authority').toUpperCase()}|${ctx.cell(r, 'classNo').toUpperCase()}`;
          if (key === '|') continue;                       // an empty row; validate() will say so
          const at = seen.get(key) ?? [];
          at.push(r.line);
          seen.set(key, at);
        }
        const dupes = [...seen.entries()].filter(([, lines]) => lines.length > 1);
        if (dupes.length) {
          const shown = dupes.slice(0, 8).map(([k, lines]) => `${k.split('|')[1]} (rows ${lines.join(', ')})`);
          throw new LoadRefusedError(
            `This file names the same disposal class more than once: ${shown.join('; ')}`
            + `${dupes.length > 8 ? ` and ${dupes.length - 8} more` : ''}. `
            + `A published authority does not contain a class twice, so this is a bad export — usually two authorities pasted into one sheet, `
            + `or a repeated header block. Loading it would let one row's retention period silently overwrite another's, and which one survived `
            + `would depend on the order of the file. Correct the export and load it again.`);
        }
      },

      prepare: async (ctx) => ({
        authorities: await authorityIndex(viaClient(ctx)),
        triggers: await triggerIndex(viaClient(ctx)),
      }),

      validate: async (ctx, row, prep): Promise<ResolvedRow> => {
        const authorityId = resolveLookup(prep.authorities, ctx.cell(row, 'authority'), 'Authority', { required: true })!;
        const classNo = ctx.cell(row, 'classNo');
        const action = resolveLookup(ACTION_INDEX, ctx.cell(row, 'disposalAction'), 'Disposal Action', { required: true })!;

        const yearsRaw = ctx.cell(row, 'retentionYears');
        const years = yearsRaw === '' ? null : toNumber(yearsRaw);
        if (yearsRaw !== '' && years === null) {
          throw new BadRequestException(
            `Class ${classNo || '(no number)'}: the retention period "${yearsRaw}" is not a number of years. `
            + `Put the number by itself — LGERP does not read a period out of wording, because reading one wrongly is an unlawful destruction.`);
        }
        const requiresReview = boolCell(ctx, row, 'requiresReview');

        // A trigger is REQUIRED, because a retention period runs from something
        // and a silent default would be a guess about a legal instrument. The one
        // class that genuinely has no trigger is one that is never destroyed, and
        // it gets 'never'.
        let trigger = resolveLookup(prep.triggers, ctx.cell(row, 'triggerCode'), 'Trigger');
        if (!trigger) {
          if (action === 'retain_permanently') trigger = 'never';
          else {
            throw new BadRequestException(
              `Class ${classNo || '(no number)'}: a retention period runs FROM something, so a trigger is required. `
              + `${prep.triggers.accepted.length ? `We accept ${prep.triggers.accepted.slice(0, 12).join(', ')}` : 'No triggers are configured'}.`);
          }
        }

        // The one refusal that earns its keep. See disposal.vocabulary.ts.
        const refusal = classRefusal({
          classNo, disposalAction: action,
          retentionYears: years == null ? null : Math.round(years),
          requiresReview, triggerCode: trigger,
        });
        if (refusal) throw new BadRequestException(refusal);

        return {
          line: row.line,
          naturalKey: `${authorityId}|${classNo.toUpperCase()}`,
          data: {
            authorityId, classNo, action, trigger, requiresReview,
            years: years == null ? null : Math.round(years),
            functionName: ctx.cell(row, 'functionName') || null,
            activityName: ctx.cell(row, 'activityName') || null,
            description: ctx.cell(row, 'description') || null,
            retentionNote: ctx.cell(row, 'retentionNote') || null,
          },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT id, authority_id::text || '|' || upper(class_no) AS k FROM disposal.class
            WHERE authority_id::text || '|' || upper(class_no) = ANY($1::text[])`, [keys]);
        return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing): Promise<ApplyOutcome[]> => {
        const out: ApplyOutcome[] = [];
        // Prior values, so a revert can put a council's corrected class back
        // rather than deleting a class other records point at.
        const ids = rows.map((r) => existing.get(r.naturalKey!)).filter(Boolean) as string[];
        const before = new Map<string, any>();
        if (ids.length) {
          const snap = await ctx.c.query(
            `SELECT id, class_no, function_name, activity_name, description, retention_years,
                    retention_note, trigger_code, disposal_action, requires_review, is_active
               FROM disposal.class WHERE id = ANY($1::uuid[])`, [ids]);
          for (const s of snap.rows) { const { id, ...rest } = s; before.set(id, rest); }
        }
        for (const r of rows) {
          const d = r.data;
          const id = existing.get(r.naturalKey!);
          // Fenced — see fencedRow. The artifact is recorded only AFTER the
          // savepoint has been released, because ctx.record appends to a list a
          // rollback cannot undo and a revert must never try to undo a write
          // that never landed.
          const fw = await fencedRow(ctx.c, async () => {
            if (id) {
              await ctx.c.query(
                `UPDATE disposal.class
                    SET class_no=$2, function_name=$3, activity_name=$4, description=$5,
                        retention_years=$6, retention_note=$7, trigger_code=$8, disposal_action=$9,
                        requires_review=$10, is_active=true, updated_at=now()
                  WHERE id=$1`,
                [id, d.classNo, d.functionName, d.activityName, d.description, d.years,
                 d.retentionNote, d.trigger, d.action, d.requiresReview]);
              return { id, inserted: false, existed: true };
            }
            const ins = await ctx.c.query(
              `INSERT INTO disposal.class
                 (authority_id, class_no, function_name, activity_name, description,
                  retention_years, retention_note, trigger_code, disposal_action, requires_review, council_edited)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false)
               ON CONFLICT (authority_id, upper(class_no)) DO UPDATE
                  SET description=EXCLUDED.description, retention_years=EXCLUDED.retention_years,
                      retention_note=EXCLUDED.retention_note, trigger_code=EXCLUDED.trigger_code,
                      disposal_action=EXCLUDED.disposal_action, requires_review=EXCLUDED.requires_review,
                      is_active=true, updated_at=now()
               RETURNING id, (xmax = 0) AS inserted`,
              [d.authorityId, d.classNo, d.functionName, d.activityName, d.description, d.years,
               d.retentionNote, d.trigger, d.action, d.requiresReview]);
            return { id: ins.rows[0].id as string, inserted: !!ins.rows[0].inserted, existed: false };
          });
          if ('error' in fw) { out.push(refusedRow(r.line, fw.error)); continue; }
          const w = fw.value;
          if (w.existed) {
            ctx.record('disposal.class', w.id, 'update', before.get(w.id));
            out.push({ line: r.line, action: 'update', id: w.id });
          } else {
            ctx.record('disposal.class', w.id, w.inserted ? 'insert' : 'update');
            existing.set(r.naturalKey!, w.id);
            out.push({ line: r.line, action: w.inserted ? 'insert' : 'update', id: w.id });
          }
        }
        return out;
      },

      /* ---------------------------------------------------------------------
       * THE LOAD STATE FLIPS HERE, AND ONLY HERE.
       *
       * `finalize` does not run on a dry run and does not run when a gate refused
       * the file, which is exactly right: a preview must not unblock disposal,
       * and a class list that was refused must not leave the authority looking
       * loaded.
       *
       * Where rows FAILED, the state is 'partial' rather than 'loaded'. That
       * distinction is the safety property — 'loaded' is what lets a record fall
       * due, and a council whose FA450 came in with forty unreadable rows must
       * not be quietly authorising destructions against a class list with holes
       * in it. The screen says which, in words.
       * ------------------------------------------------------------------- */
      finalize: async (ctx, stats) => {
        const touched = await ctx.c.query(
          `SELECT DISTINCT c.authority_id AS id, a.number
             FROM imports.import_artifact ia
             JOIN disposal.class c ON c.id = ia.record_id
             JOIN disposal.authority a ON a.id = c.authority_id
            WHERE ia.batch_id = $1 AND ia.table_name = 'disposal.class'`, [ctx.batchId]);
        const ids = touched.rows.map((r: any) => r.id);
        await self.authorities.markLoaded(ctx.c, ids, {
          failed: stats.failed,
          // The batch id, not the file name: the ledger already carries the file
          // name, who uploaded it and when, so pointing at the batch is a
          // pointer to all of it rather than a copy of one part.
          source: `Migration batch ${ctx.batchId}`,
          userId: ctx.userId,
        });

        // A class list that has just arrived changes two things beyond itself:
        // the superseded-authority mapping comparisons that could not be made
        // until now, and every due date computed from a class this load
        // corrected.
        await ctx.c.query(CLASS_MAP_CHANGE_SQL);
        const recomputed = Number((await ctx.c.query(`SELECT disposal.recompute() AS n`)).rows[0].n);

        const state = stats.failed > 0 ? 'partial' : 'loaded';
        return {
          authorities: touched.rows.map((r: any) => r.number),
          classLoadState: state,
          recomputedSentences: recomputed,
          reconciliation: {
            note: `${stats.inserted} class(es) added and ${stats.updated} updated for `
              + `${touched.rows.map((r: any) => r.number).join(', ') || 'no authority'}. `
              + (state === 'partial'
                ? `${stats.failed} row(s) were refused, so the authority is marked PARTIALLY LOADED and disposal stays blocked under it — `
                  + `correct those rows and load the file again.`
                : 'The authority is now fully loaded, so records sentenced under it can fall due.')
              + (recomputed ? ` ${recomputed} existing sentence(s) had their due date recomputed.` : ''),
          },
        };
      },
    };
  }

  // =========================================================================
  //  2. The mapping tables between one authority and its successor
  // =========================================================================
  private classMap(): LoaderDefinition {
    return {
      key: 'disposal_class_map', module: 'disposal',
      label: 'Disposal Class Mapping (superseded authority → its replacement)',
      order: 8.2,
      table: 'disposal.class_map',
      dependsOn: ['disposal_classes'],
      permission: 'admin.config',
      naturalKey: {
        field: 'fromClassNo',
        label: 'Old Authority and Class Number',
        describe: 'A mapping is identified by the authority and class it maps FROM. Loading a corrected mapping table again updates the entries rather than duplicating them.',
      },
      guidance:
        'When State Archives replace an authority they publish a mapping table between the old classes and the new. Export one to CSV and load it here. '
      + 'A class with no successor is a legitimate row: leave the new class number blank and it is reported and left alone rather than guessed at. '
      + 'Loading this changes nothing about any record — the resentence preview is where you decide what moves.',
      fields: [
        { code: 'fromAuthority', label: 'Old Authority', required: true,
          hint: 'The superseded authority\'s reference', aliases: ['From Authority', 'Superseded Authority', 'Old RDA'] },
        { code: 'fromClassNo', label: 'Old Class Number', required: true,
          aliases: ['From Class', 'Old Class', 'Superseded Class'] },
        { code: 'toAuthority', label: 'New Authority', required: true,
          hint: 'e.g. FA450', aliases: ['To Authority', 'New RDA', 'Replacement Authority'] },
        { code: 'toClassNo', label: 'New Class Number',
          hint: 'Leave blank where the published mapping gives no successor',
          aliases: ['To Class', 'New Class', 'Replacement Class'] },
        { code: 'note', label: 'Note', aliases: ['Comment', 'Mapping Note'] },
      ],
      sample: ['GA26', '12.1.1', 'FA450', '2.3.4', ''],

      validate: async (ctx, row): Promise<ResolvedRow> => {
        const fromAuthority = ctx.cell(row, 'fromAuthority');
        const fromClassNo = ctx.cell(row, 'fromClassNo');
        const toAuthority = ctx.cell(row, 'toAuthority');
        if (!fromAuthority) throw new BadRequestException('The old authority is required — a mapping has to say what it maps from.');
        if (!fromClassNo) throw new BadRequestException('The old class number is required.');
        if (!toAuthority) throw new BadRequestException('The new authority is required — a mapping has to say what it maps to.');
        return {
          line: row.line,
          naturalKey: `${fromAuthority.toUpperCase()}|${fromClassNo.toUpperCase()}`,
          data: { fromAuthority, fromClassNo, toAuthority, toClassNo: ctx.cell(row, 'toClassNo') || null, note: ctx.cell(row, 'note') || null },
        };
      },

      findExisting: async (ctx, keys) => {
        const r = await ctx.c.query(
          `SELECT id, upper(from_authority) || '|' || upper(from_class_no) AS k FROM disposal.class_map
            WHERE upper(from_authority) || '|' || upper(from_class_no) = ANY($1::text[])`, [keys]);
        return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
      },

      apply: async (ctx, rows, _prep, existing): Promise<ApplyOutcome[]> => {
        const out: ApplyOutcome[] = [];
        for (const r of rows) {
          const d = r.data;
          const id = existing.get(r.naturalKey!);
          // Fenced — see fencedRow; the artifact is recorded after the savepoint
          // is released, for the reason given there.
          const fw = await fencedRow(ctx.c, async () => {
            if (id) {
              const prior = (await ctx.c.query(
                `SELECT to_authority, to_class_no, note, retention_change FROM disposal.class_map WHERE id=$1`, [id])).rows[0];
              await ctx.c.query(
                // `retention_change` is reset here rather than left: it is a
                // comparison of two named classes, and this row has just named a
                // different one. A stale verdict on a changed mapping is how a
                // shortening would come to be applied as a "same".
                `UPDATE disposal.class_map SET to_authority=$2, to_class_no=$3, note=$4, retention_change=NULL WHERE id=$1`,
                [id, d.toAuthority, d.toClassNo, d.note]);
              return { id, inserted: false, existed: true, prior };
            }
            const ins = await ctx.c.query(
              `INSERT INTO disposal.class_map (from_authority, from_class_no, to_authority, to_class_no, note)
               VALUES ($1,$2,$3,$4,$5)
               ON CONFLICT (upper(from_authority), upper(from_class_no)) DO UPDATE
                  SET to_authority=EXCLUDED.to_authority, to_class_no=EXCLUDED.to_class_no,
                      note=EXCLUDED.note, retention_change=NULL
               RETURNING id, (xmax = 0) AS inserted`,
              [d.fromAuthority, d.fromClassNo, d.toAuthority, d.toClassNo, d.note]);
            return { id: ins.rows[0].id as string, inserted: !!ins.rows[0].inserted, existed: false, prior: null };
          });
          if ('error' in fw) { out.push(refusedRow(r.line, fw.error)); continue; }
          const w = fw.value;
          if (w.existed) {
            ctx.record('disposal.class_map', w.id, 'update', w.prior);
            out.push({ line: r.line, action: 'update', id: w.id });
          } else {
            ctx.record('disposal.class_map', w.id, w.inserted ? 'insert' : 'update');
            existing.set(r.naturalKey!, w.id);
            out.push({ line: r.line, action: w.inserted ? 'insert' : 'update', id: w.id });
          }
        }
        return out;
      },

      finalize: async (ctx, stats) => {
        // Compare every pair now that the mapping exists. Nothing about any
        // RECORD is touched — see the header on ResentenceService.
        const compared = (await ctx.c.query(`${CLASS_MAP_CHANGE_SQL} RETURNING 1`)).rowCount ?? 0;
        const counts = (await ctx.c.query(
          `SELECT count(*) FILTER (WHERE retention_change = 'shorter')::int        AS shorter,
                  count(*) FILTER (WHERE retention_change = 'longer')::int         AS longer,
                  count(*) FILTER (WHERE retention_change = 'not_comparable')::int AS "notComparable",
                  count(*) FILTER (WHERE retention_change = 'no_successor')::int   AS "noSuccessor",
                  count(*) FILTER (WHERE retention_change IS NULL)::int            AS unresolved
             FROM disposal.class_map`)).rows[0];
        return {
          comparisons: counts,
          reconciliation: {
            note: `${stats.inserted} mapping(s) added and ${stats.updated} updated; ${compared} comparison(s) computed. `
              + `${counts.shorter} class(es) map onto a SHORTER retention and ${counts.notComparable} cannot be compared — `
              + `neither is applied to any record until somebody confirms it on the resentence preview. `
              + `${counts.noSuccessor} class(es) have no successor and are left alone. `
              + (counts.unresolved ? `${counts.unresolved} pair(s) could not be compared because one of the two classes is not loaded yet.` : ''),
          },
        };
      },
    };
  }
}

/** Their Y/N against our boolean, refusing a word neither of us knows rather
 *  than reading it as false — the same call every other boolean field makes. */
function boolCell(ctx: LoaderContext, row: MappedRow, field: string): boolean {
  const raw = ctx.cell(row, field);
  if (raw === '') return false;
  const v = toBoolean(raw);
  if (v === null) throw new BadRequestException(`Requires Review: "${raw}" is not a yes or a no. Use Y or N.`);
  return v;
}

import {
  AuthorityClass, AuthorityClassification, parseActiveRange, unescapeExport,
} from './authority-file';
import { CLASS_MAP_CHANGE_SQL, RESENTENCE_EXCLUDED_STATES } from './disposal.sql';

/* =============================================================================
 * authority-write.ts — THE ONE PLACE A PUBLISHED AUTHORITY IS WRITTEN.
 *
 * ============================ WHY THIS FILE EXISTS ===========================
 *
 * There are now two doors onto the same act:
 *
 *   • Administration → Disposal Authorities → Load an authority, which walks a
 *     records officer through choosing the file, seeing what it would do, and
 *     saying yes (authority-load.service.ts);
 *   • Set Up This Council → Data Migration, the ordinary batch loader, which is
 *     what a cutover uses and what handles a 4MB file in slices with a revert
 *     (disposal.loaders.ts).
 *
 * They are two doors, not two loaders. If each wrote its own INSERT the two
 * would eventually disagree about what a load does — and a disagreement here is
 * a retention period, which is a destruction date. So the transcription rule
 * lives in authority-file.ts, the WRITE rule lives here, and both doors call
 * both.
 *
 * ===================== THE RULE THE OVERRIDE DEPENDS ON ======================
 *
 * A COUNCIL'S OWN CORRECTION IS NEVER OVERWRITTEN BY A LOAD.
 *
 * 0215 said so and gave `disposal.class.council_edited` to carry it; nothing
 * read it, and the loader replaced every row it was handed. That is the failure
 * that turns a records officer's careful correction into something that
 * disappears the next time State Archives reissue the authority — silently, in
 * the middle of 1,016 other rows, with the old period quietly computing due
 * dates again.
 *
 * So every class the load meets is one of four things, and it is REPORTED as
 * whichever it is:
 *
 *   NEW        not in the register. Inserted.
 *   CHANGED    in the register, not edited here, and the file says something
 *              different. Replaced, and the differences are named.
 *   UNCHANGED  in the register and identical. NOT WRITTEN AT ALL — so loading
 *              the same export twice really does change nothing, rather than
 *              changing every `updated_at` and calling it nothing.
 *   KEPT       edited by this council. Left exactly as it is, and reported, so
 *              the operator knows which of their corrections survived and can
 *              check them against the new issue.
 *
 * "Identical" is decided by `disposal.class_published_json` (migration 0230) —
 * the published values and the trigger legs, and nothing this council decided.
 * The same function records the snapshot, so the shape that DECIDES and the
 * shape that is STORED cannot drift apart.
 * ===========================================================================*/

/** Anything that can run SQL: a pool, or a transaction's client. Every function
 *  here takes one, because a preview is this same work on a transaction that is
 *  rolled back — see authority-load.service.ts. */
export type SqlClient = { query: (sql: string, params?: any[]) => Promise<any> };

/** What a load did to one row of the file. See the header. */
export type RowOutcome = 'new' | 'changed' | 'unchanged' | 'kept';

export type ClassWriteResult = {
  id: string;
  classNo: string;
  outcome: RowOutcome;
  /** For CHANGED, what moved — "retention period", "what happens at the end".
   *  For KEPT, what the council's version says that the file does not. */
  differences: string[];
  /** How many records lost a recorded trigger date because this class no longer
   *  runs from the same dates in the same order. See `clearRepointedDates`. */
  datesCleared: number;
};

/* ---------------------------------------------------------------------------
 * 1. The published values, in TypeScript, in the shape the database builds them
 * ------------------------------------------------------------------------- */

/**
 * The same object `disposal.class_published_json` returns, built from a parsed
 * file row.
 *
 * These two shapes MUST agree. If they do not, every class of a freshly
 * downloaded FA450 compares as CHANGED against the identical FA450 already in
 * the register, and the first thing a council sees on a re-load is "122 classes
 * changed" — which teaches somebody to click past a preview without reading it,
 * which is the only reason the preview exists.
 *
 * db/authorityloadtest.js asserts the agreement the only way that proves it:
 * load a published export twice and require the second load to report every row
 * unchanged and to write nothing.
 */
export function publishedJsonOf(c: AuthorityClass): Record<string, any> {
  return {
    classNo: c.classNo,
    title: c.title,
    description: c.description,
    retentionNote: c.retentionNote,
    disposalAction: c.disposalAction,
    requiresReview: c.requiresReview,
    isHeading: c.isHeading,
    useEarliest: c.useEarliest,
    retentionYears: c.summaryYears,
    triggerCode: c.summaryTrigger,
    retainStyle: c.retainStyle,
    parentClassNo: c.parentClassNo,
    activeFrom: c.activeFrom,
    activeTo: c.activeTo,
    sourceIdentifier: c.sourceIdentifier,
    triggers: c.triggers.map((t, i) => ({
      seq: i + 1, action: t.action, years: t.years, months: t.months,
      field: t.triggerField, name: t.userDateName,
    })),
  };
}

/**
 * VALUE EQUALITY THAT DOES NOT DEPEND ON KEY ORDER.
 *
 * `JSON.stringify` would be shorter and would be wrong here, and wrong in the
 * direction that matters. Postgres stores a `jsonb` object with its keys sorted
 * by length and then bytewise, so a trigger leg comes back as
 * {seq, name, field, years, action, months} while the same leg built here is
 * {seq, action, years, months, field, name}. Compared as strings those are
 * different, and every class of an identical export would be reported as
 * CHANGED — which is exactly the noise that gets a preview clicked through
 * unread.
 */
function deepEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(x, b[i]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
    if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
    return ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

/**
 * WHAT MOVED, IN WORDS A RECORDS OFFICER READS.
 *
 * Not a JSON diff. "requires_review: false → true" is a column; "the authority
 * now leaves this one to a person to decide" is the change. The ones that alter
 * how long a record is kept are named first and named plainly, because those are
 * the ones somebody has to check against the published instrument before saying
 * yes to a load.
 */
export function describeDifferences(before: any, after: any): string[] {
  const out: string[] = [];
  const b = before ?? {};
  const same = (x: any, y: any) => deepEqual(x ?? null, y ?? null);

  if (!same(b.triggers, after.triggers)) {
    const nb = (b.triggers ?? []).length, na = (after.triggers ?? []).length;
    out.push(nb === na
      ? `how long it is kept, or what the period runs from (${na} trigger${na === 1 ? '' : 's'})`
      : `the number of dates it runs from (${nb} → ${na}) — the longest of them governs`);
  }
  if (!same(b.disposalAction, after.disposalAction)) out.push(`what happens at the end (${b.disposalAction} → ${after.disposalAction})`);
  if (!same(b.requiresReview, after.requiresReview)) {
    out.push(after.requiresReview
      ? 'it now says a person must decide, so it can never fall due on its own'
      : 'it no longer needs a person to decide');
  }
  if (!same(b.useEarliest, after.useEarliest)) out.push(after.useEarliest ? 'the EARLIEST of its dates now governs' : 'the LATEST of its dates now governs');
  if (!same(b.isHeading, after.isHeading)) out.push(after.isHeading ? 'it is now a heading — nothing may be sentenced to it' : 'it is no longer a heading and can be sentenced to');
  if (!same(b.retainStyle, after.retainStyle)) out.push('its Retain Style');
  if (!same(b.title, after.title)) out.push('its title');
  if (!same(b.description, after.description)) out.push('its scope note');
  if (!same(b.retentionNote, after.retentionNote)) out.push("the authority's own wording");
  if (!same(b.parentClassNo, after.parentClassNo)) out.push('where it sits in the authority');
  if (!same(b.activeFrom, after.activeFrom) || !same(b.activeTo, after.activeTo)) out.push('the dates it is in force between');
  if (!same(b.sourceIdentifier, after.sourceIdentifier)) out.push("the authority's own row identity");
  return out;
}

/* ---------------------------------------------------------------------------
 * 2. The authority itself
 * ------------------------------------------------------------------------- */

/**
 * Make sure the authority the file belongs to exists, and say whether it had to
 * be created.
 *
 * A schedule export has NO authority column: the authority is the part of a
 * class number in front of the dash (FA450-01.02 → FA450), and the instrument's
 * own title and scope note are on its root entry. So an authority nobody has
 * created yet is created from the file's own words rather than the load failing
 * with "create the authority first" on 1,016 rows.
 *
 * It is created as `not_loaded`, which BLOCKS disposal, and only the finalize
 * moves it — so an authority that appears mid-load can never authorise anything
 * on the strength of having appeared.
 */
export async function ensureAuthorityFromSchedule(
  client: SqlClient,
  number: string,
  root: { title?: string | null; notes?: string | null; range?: string | null; uid?: string | null },
  source: string,
): Promise<{ id: string; created: boolean }> {
  const num = String(number ?? '').toUpperCase();
  const found = await client.query(`SELECT id FROM disposal.authority WHERE upper(number) = $1`, [num]);
  if (found.rowCount) return { id: found.rows[0].id, created: false };

  const range = parseActiveRange(String(root.range ?? ''));
  const ins = await client.query(
    `INSERT INTO disposal.authority
       (number, title, issuer, kind, status, class_load_state, class_source,
        is_shipped, note, active_from, active_to, source_identifier)
     VALUES ($1,$2,'NSW State Archives and Records',$3,'in_force','not_loaded',$4,false,$5,$6,$7,$8)
     ON CONFLICT (upper(number)) DO NOTHING
     RETURNING id`,
    [num,
     unescapeExport(String(root.title ?? '')) || num,
     // GA/GDA are the general authorities, FA the functional ones. Read off the
     // authority's own reference rather than asked of the operator, because the
     // reference is what says it.
     /^GA|^GDA/.test(num) ? 'general' : 'functional',
     source,
     unescapeExport(String(root.notes ?? '')) || null,
     range.from, range.to, String(root.uid ?? '') || null]);
  if (ins.rowCount) return { id: ins.rows[0].id, created: true };
  return { id: (await client.query(`SELECT id FROM disposal.authority WHERE upper(number) = $1`, [num])).rows[0].id, created: false };
}

/* ---------------------------------------------------------------------------
 * 3. One schedule class
 * ------------------------------------------------------------------------- */

export async function writeScheduleClass(
  client: SqlClient, authorityId: string, parsed: AuthorityClass,
): Promise<ClassWriteResult> {
  const wanted = publishedJsonOf(parsed);

  const existing = (await client.query(
    `SELECT c.id, c.council_edited, c.is_active, disposal.class_published_json(c.id) AS published
       FROM disposal.class c
      WHERE c.authority_id = $1 AND upper(c.class_no) = upper($2)`,
    [authorityId, parsed.classNo])).rows[0];

  /* A CORRECTION THIS COUNCIL MADE IS NOT TOUCHED, AND IS NOT SILENT.
   *
   * The differences are computed against the council's CURRENT values, so the
   * report says what the new issue would have said if the council had not
   * corrected it — which is the thing a records officer has to look at and
   * decide about. Left alone, but never left unmentioned. */
  if (existing?.council_edited) {
    return {
      id: existing.id, classNo: parsed.classNo, outcome: 'kept',
      differences: describeDifferences(existing.published, wanted),
      datesCleared: 0,
    };
  }

  if (existing) {
    const differences = describeDifferences(existing.published, wanted);
    /* A class the council RETIRED is switched back on by a load, and that counts
     * as a change even when every published value is identical. The published
     * authority contains this class; a load of it is a statement that the class
     * is in force. Silently leaving it retired would be a filing place that
     * exists in the instrument and not in the system. */
    if (!differences.length && existing.is_active) {
      return { id: existing.id, classNo: parsed.classNo, outcome: 'unchanged', differences: [], datesCleared: 0 };
    }
    if (!existing.is_active) differences.push('it had been switched off here, and the authority still contains it');
    const w = await applyClass(client, existing.id, authorityId, parsed);
    /* THE COUNCIL IS TOLD, IN THE ROW'S OWN DIFFERENCES. Clearing the dates is
     * the safe direction, but it is still a change to their register made by a
     * load, and a records officer who is not told will find records sitting in
     * "awaiting trigger" with no explanation. `differences` is what the load
     * report prints against a changed class, so this is said where they are
     * already looking. */
    if (w.datesCleared) {
      differences.push(
        `the dates this class runs from are not the same ones in the same order, so the recorded trigger dates of `
        + `${w.datesCleared.toLocaleString('en-AU')} record(s) were cleared and those records are awaiting their trigger again`);
    }
    return { id: existing.id, classNo: parsed.classNo, outcome: 'changed', differences, datesCleared: w.datesCleared };
  }

  const created = await applyClass(client, null, authorityId, parsed);
  return { id: created.id, classNo: parsed.classNo, outcome: 'new', differences: [], datesCleared: created.datesCleared };
}

/**
 * A RECORDED TRIGGER DATE BELONGS TO A LEG, AND THE LEG IS IDENTIFIED BY ITS
 * POSITION.
 *
 * `disposal.record_sentence.trigger_dates` is an array aligned to
 * `class_trigger.seq` (migration 0220), and `disposal.trigger_dates_for` reads
 * it purely positionally. A reload replaces a class's legs in the order the
 * FILE lists them, so a State Archives reissue that lists the same two legs the
 * other way round leaves every stored date pointing at a different event:
 *
 *   FA450-05.03 holds seq 1 = Date of Birth, 25 years and seq 2 = Termination
 *   Date, 7 years. A record with {2019-03-01, 2000-05-01} is due
 *   max(2044, 2007) = 2044-03-01. Swap the legs and the same array now means a
 *   date of birth of 2000-05-01, due max(2025, 2026) = 2026-03-01: a record
 *   about a child destroyable EIGHTEEN YEARS EARLY, with nothing on any screen
 *   to say so. A leg renamed between issues (Completed Date -> Date Closed) does
 *   the same thing, and adding or removing a leg shifts every position after it.
 *
 * So where the identities move, everything recorded is cleared and the records
 * go back to awaiting_trigger. That is the safe direction and it is exactly what
 * the resentence path does through `disposal.same_trigger_identities`, which
 * cannot be used here because the class's ID does not change: only its legs do.
 *
 * Identity is `user_date_name` where there is one and `trigger_field` otherwise,
 * lower-cased and trimmed, which is the expression that function uses, so the two
 * paths cannot come to disagree about what "the same date" means.
 */
async function clearRepointedDates(
  client: SqlClient, classId: string, wanted: AuthorityClass,
): Promise<number> {
  const before: string[] = (await client.query(
    `SELECT lower(btrim(COALESCE(NULLIF(btrim(user_date_name), ''), trigger_field))) AS identity
       FROM disposal.class_trigger WHERE class_id = $1 ORDER BY seq`, [classId])).rows.map((r: any) => String(r.identity));
  const after = wanted.triggers.map((t) => String(t.userDateName || t.triggerField).trim().toLowerCase());
  const same = before.length === after.length && before.every((v, i) => v === after[i]);
  if (same) return 0;

  /* A RECORD ALREADY DISPOSED OF OR TRANSFERRED KEEPS ITS EVIDENCE. The dates
   * under it are part of what authorised the destruction, and rewriting them
   * would leave a certificate that no longer agrees with the register. The same
   * two states the resentence path excludes, from the same constant. */
  const cleared = await client.query(
    `UPDATE disposal.record_sentence
        -- The note of who entered them goes with them (migration 0253): it
        -- describes legs that have just stopped meaning what they meant.
        SET trigger_dates = NULL, trigger_date = NULL,
            trigger_recorded_seqs = '{}'::int[], updated_at = now()
      WHERE class_id = $1
        AND state NOT IN ${RESENTENCE_EXCLUDED_STATES}
        AND (trigger_dates IS NOT NULL OR trigger_date IS NOT NULL)`,
    [classId]);
  return Number(cleared.rowCount ?? 0);
}

/**
 * The write itself. Insert or update, then REPLACE the trigger legs, then record
 * the snapshot.
 *
 * DELETE-THEN-INSERT for the legs, never an upsert on (class_id, seq). `seq` is
 * the ordinal `disposal.due_on_multi` aligns its date array against, so an
 * upsert would update legs 1 and 2 of a revised class and LEAVE LEG 3 of the old
 * one behind — a class the authority reduced from three triggers to two would go
 * on computing against a withdrawn period, and the undated stale leg would keep
 * the record off every disposal run for ever.
 */
async function applyClass(
  client: SqlClient, id: string | null, authorityId: string, c: AuthorityClass,
): Promise<{ id: string; datesCleared: number }> {
  const cols = [
    authorityId, c.classNo, c.parentClassNo, c.title, c.description, c.retentionNote,
    c.disposalAction, c.requiresReview, c.isHeading, c.useEarliest, c.summaryYears, c.summaryTrigger,
    c.retainStyle, c.retainJurisdictions, c.agencySpecific, c.onlyDisposeInactive,
    c.ignoreBlankDueDate, c.sourcePublisher, c.activeFrom, c.activeTo, c.sourceIdentifier,
  ];
  const ins = await client.query(
    `INSERT INTO disposal.class
       (authority_id, class_no, parent_class_no, title, description, retention_note,
        disposal_action, requires_review, is_heading, use_earliest, retention_years, trigger_code,
        retain_style, retain_jurisdictions, agency_specific, only_dispose_inactive,
        ignore_blank_due_date, source_publisher, active_from, active_to, source_identifier,
        is_shipped, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,false,true)
     ON CONFLICT (authority_id, upper(class_no)) DO UPDATE SET
       parent_class_no=EXCLUDED.parent_class_no, title=EXCLUDED.title, description=EXCLUDED.description,
       retention_note=EXCLUDED.retention_note, disposal_action=EXCLUDED.disposal_action,
       requires_review=EXCLUDED.requires_review, is_heading=EXCLUDED.is_heading,
       use_earliest=EXCLUDED.use_earliest, retention_years=EXCLUDED.retention_years,
       trigger_code=EXCLUDED.trigger_code, retain_style=EXCLUDED.retain_style,
       retain_jurisdictions=EXCLUDED.retain_jurisdictions, agency_specific=EXCLUDED.agency_specific,
       only_dispose_inactive=EXCLUDED.only_dispose_inactive, ignore_blank_due_date=EXCLUDED.ignore_blank_due_date,
       source_publisher=EXCLUDED.source_publisher, active_from=EXCLUDED.active_from,
       active_to=EXCLUDED.active_to, source_identifier=EXCLUDED.source_identifier,
       is_active=true, updated_at=now()
     RETURNING id`,
    cols);
  const classId = (ins.rows[0]?.id ?? id) as string;

  /* BEFORE THE LEGS ARE REPLACED, because after the DELETE there is nothing left
   * to compare the recorded dates against. It runs ahead of settleAfterLoad's
   * recompute for the same reason: a recompute against re-pointed dates produces
   * a due date that looks exactly as correct as a right one. */
  const datesCleared = await clearRepointedDates(client, classId, c);

  await client.query(`DELETE FROM disposal.class_trigger WHERE class_id = $1`, [classId]);
  for (let i = 0; i < c.triggers.length; i++) {
    const t = c.triggers[i];
    await client.query(
      `INSERT INTO disposal.class_trigger (class_id, seq, action, years, months, trigger_field, user_date_name, rounding)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [classId, i + 1, t.action, t.years, t.months, t.triggerField, t.userDateName, t.rounding]);
  }

  /* The database's own opinion of the summary columns. It must agree with what
   * the parser computed — both follow 0218's rule — and running it is what
   * guarantees that rather than assuming it. */
  await client.query(`SELECT disposal.sync_class_summary($1::uuid)`, [classId]);

  /* WHAT THE AUTHORITY SAID, recorded from the row that was just written, by the
   * function that also decides whether a later load would change anything. One
   * shape (migration 0230). */
  await client.query(
    `UPDATE disposal.class
        SET shipped_snapshot = disposal.class_published_json(id),
            shipped_fingerprint = md5(disposal.class_published_json(id)::text)
      WHERE id = $1`, [classId]);
  return { id: classId, datesCleared };
}

/* ---------------------------------------------------------------------------
 * 4. One classification entry
 * ------------------------------------------------------------------------- */

export type ClassificationWriteResult = {
  id: string; number: string; outcome: RowOutcome;
  /** The schedule class it names, and whether that class is in the register. An
   *  entry whose class is missing is a filing place that sentences NOTHING. */
  scheduleClassNo: string | null; resolved: boolean;
};

export async function writeClassification(
  client: SqlClient, authorityId: string, c: AuthorityClassification,
): Promise<ClassificationWriteResult> {
  const existing = (await client.query(
    `SELECT id, council_edited, name, parent_number, level_number, schedule_class_no, notes,
            record_pattern, sub_pattern, approved, active_from, active_to, source_identifier, is_active
       FROM disposal.classification
      WHERE authority_id = $1 AND upper(number) = upper($2)`, [authorityId, c.number])).rows[0];

  const iso = (d: any) => (d == null ? null : String(typeof d === 'string' ? d : d.toISOString()).slice(0, 10));
  const identical = existing && existing.is_active
    && existing.name === c.name
    && (existing.parent_number ?? null) === c.parentNumber
    && (existing.level_number ?? null) === c.levelNumber
    && (existing.schedule_class_no ?? null) === c.scheduleClassNo
    && (existing.notes ?? null) === c.notes
    && (existing.record_pattern ?? null) === c.recordPattern
    && (existing.sub_pattern ?? null) === c.subPattern
    && existing.approved === c.approved
    && iso(existing.active_from) === c.activeFrom
    && iso(existing.active_to) === c.activeTo
    && (existing.source_identifier ?? null) === c.sourceIdentifier;

  // The scheme a council has adjusted itself is left alone for the same reason
  // its schedule classes are: an officer files into these, and a load must not
  // quietly rename the place they file into.
  if (existing?.council_edited) {
    return { id: existing.id, number: c.number, outcome: 'kept',
             scheduleClassNo: c.scheduleClassNo, resolved: await isResolved(client, existing.id) };
  }
  if (identical) {
    return { id: existing.id, number: c.number, outcome: 'unchanged',
             scheduleClassNo: c.scheduleClassNo, resolved: await isResolved(client, existing.id) };
  }

  const ins = await client.query(
    `INSERT INTO disposal.classification
       (authority_id, number, name, parent_number, level_number, schedule_class_no, notes,
        record_pattern, sub_pattern, approved, active_from, active_to, source_identifier, is_shipped, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,false,true)
     ON CONFLICT (authority_id, upper(number)) DO UPDATE SET
       name=EXCLUDED.name, parent_number=EXCLUDED.parent_number, level_number=EXCLUDED.level_number,
       schedule_class_no=EXCLUDED.schedule_class_no, notes=EXCLUDED.notes,
       record_pattern=EXCLUDED.record_pattern, sub_pattern=EXCLUDED.sub_pattern,
       approved=EXCLUDED.approved, active_from=EXCLUDED.active_from, active_to=EXCLUDED.active_to,
       source_identifier=EXCLUDED.source_identifier, is_active=true, updated_at=now()
     RETURNING id`,
    [authorityId, c.number, c.name, c.parentNumber, c.levelNumber, c.scheduleClassNo, c.notes,
     c.recordPattern, c.subPattern, c.approved, c.activeFrom, c.activeTo, c.sourceIdentifier]);

  return { id: ins.rows[0].id, number: c.number, outcome: existing ? 'changed' : 'new',
           scheduleClassNo: c.scheduleClassNo, resolved: false };
}

async function isResolved(client: SqlClient, id: string): Promise<boolean> {
  const r = await client.query(`SELECT class_id IS NOT NULL AS ok FROM disposal.classification WHERE id = $1`, [id]);
  return !!r.rows[0]?.ok;
}

/* ---------------------------------------------------------------------------
 * 5. Finishing a load
 * ------------------------------------------------------------------------- */

/**
 * THE FUNCTION AND THE ACTIVITY, FROM THE AUTHORITY'S OWN HIERARCHY.
 *
 * The export gives every row a parent, not a function name — so the function is
 * the ancestor one level under the authority root, and the activity is the
 * immediate parent where that is not the function itself. Derived after every
 * row is in rather than row by row, because a load arrives in file order and a
 * parent may follow its child.
 */
export async function deriveFunctionAndActivity(client: SqlClient, authorityIds: string[]): Promise<void> {
  if (!authorityIds.length) return;
  /* IT WRITES ONLY THE ROWS WHOSE ANSWER ACTUALLY CHANGED.
   *
   * Written unconditionally, this touched every class of the authority on every
   * load — so re-loading an identical export "changed nothing" while stamping
   * 1,016 rows with today's `updated_at`. On a legal instrument that is not
   * cosmetic: it is an audit trail saying the instrument was amended on a day
   * nobody amended it, and it makes "did this load change anything?"
   * unanswerable from the data. */
  await client.query(
    `WITH RECURSIVE t AS (
       SELECT c.id, c.authority_id, c.class_no, c.title, ARRAY[c.title]::text[] AS path
         FROM disposal.class c
        WHERE c.authority_id = ANY($1::uuid[]) AND c.parent_class_no IS NULL
       UNION ALL
       SELECT c.id, c.authority_id, c.class_no, c.title, t.path || c.title
         FROM disposal.class c
         JOIN t ON t.authority_id = c.authority_id AND upper(t.class_no) = upper(c.parent_class_no)
        WHERE array_length(t.path, 1) < 12
     ), want AS (
       -- EXACTLY THE RULE db/gen-authority-seed.js USES, INCLUDING ITS EDGES.
       --
       -- The function is the node one under the authority root; the activity is
       -- the immediate parent where that parent is not the function itself. The
       -- edges are what matter here and they are not obvious:
       --   depth 1  the authority root: neither.
       --   depth 2  a FUNCTION node. It is not its own function (so no function
       --            name), and its "parent" is the authority root, which the
       --            generator does record as the activity.
       --   depth 3  a function's child: its parent IS the function, so no
       --            activity.
       --   depth 4+ the immediate parent.
       --
       -- The generator built the 1,491 shipped rows, so these two must agree to
       -- the character. Where they did not, loading a council's own copy of an
       -- authority LGERP already ships rewrote 23 rows of FA450 to say something
       -- slightly different — on a load that reported every class as unchanged.
       SELECT t.id,
              CASE WHEN array_length(t.path,1) >= 3 THEN t.path[2] END AS fn,
              CASE WHEN array_length(t.path,1) >= 2 AND array_length(t.path,1) <> 3
                   THEN t.path[array_length(t.path,1) - 1] END AS act
         FROM t
     )
     UPDATE disposal.class c
        SET function_name = w.fn, activity_name = w.act, updated_at = now()
       FROM want w
      WHERE w.id = c.id
        AND (c.function_name IS DISTINCT FROM w.fn OR c.activity_name IS DISTINCT FROM w.act)`,
    [authorityIds]);
}

/**
 * Everything that has to happen after the last row of a load, in the order it
 * has to happen in — and identically whichever door the load came through.
 *
 * The classification half may have been waiting for these classes (either file
 * may arrive first, migration 0219), the mapping table's comparisons may now be
 * answerable, and every sentence under the authority has a new answer.
 */
export async function settleAfterLoad(client: SqlClient): Promise<{ resolved: number; recomputed: number }> {
  const resolved = Number((await client.query(`SELECT disposal.resolve_classifications() AS n`)).rows[0].n);
  await client.query(CLASS_MAP_CHANGE_SQL);
  const recomputed = Number((await client.query(`SELECT disposal.recompute() AS n`)).rows[0].n);
  return { resolved, recomputed };
}

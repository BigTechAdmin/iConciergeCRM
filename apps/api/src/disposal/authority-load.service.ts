import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { DisposalAuthorityService } from './authority.service';
import {
  AuthorityClass, AuthorityClassification, classificationFileRefusal, classificationRowToRecord,
  lineOfRow, parseAuthorityFile, scheduleFileRefusal, scheduleRowToClass,
} from './authority-file';
import {
  RowOutcome, deriveFunctionAndActivity, ensureAuthorityFromSchedule, settleAfterLoad,
  writeClassification, writeScheduleClass,
} from './authority-write';

/* =============================================================================
 * LOADING AN AUTHORITY FROM THE SCREEN THAT IS ABOUT AUTHORITIES.
 *
 * ========================= WHY THIS EXISTS AT ALL ===========================
 *
 * The batch loader in the migration wizard already loads a published authority,
 * and it is the right thing for a cutover: a 4MB file in slices, per-row errors
 * to download and correct, a revert. What it is NOT is a place a records officer
 * would ever look. Asked to load FA450, a council's records officer opens
 * Administration → Disposal Authorities — the screen headed "Disposal
 * Authorities", which lists the authorities, says which of them block disposal,
 * and (until now) offered a button that navigated away to a data-migration
 * wizard listing forty datasets, one of which was theirs.
 *
 * So this is a second DOOR, not a second loader. It parses with the one parser
 * (authority-file.ts) and writes with the one writer (authority-write.ts). What
 * it adds is the walk: what file to get, what it would do, and only then, doing
 * it.
 *
 * ==================== THE PREVIEW IS THE LOAD, ROLLED BACK ==================
 *
 * A preview computed by different code from the load is a preview that can be
 * wrong, and the whole point of showing somebody what will happen to a legal
 * instrument is that what they were shown is what happens. So there is one code
 * path. It runs inside a transaction, and for a preview the transaction is
 * ROLLED BACK at the end instead of committed.
 *
 * That is what makes "nothing is written until you say so" a fact about the
 * database rather than a promise in a comment: a preview cannot create the
 * authority, cannot insert a class, cannot mark anything loaded and cannot
 * unblock disposal, because every statement it ran is discarded. The counts it
 * reports are counts of writes that really happened and were then undone.
 *
 * ROLLBACK is reached by throwing a sentinel out of the transaction body, which
 * is the only way `TenantService.withUser` will roll back — it commits on a
 * clean return. The sentinel carries the report, and is caught immediately
 * outside. It is not an error and never reaches the client as one.
 * ===========================================================================*/

/** Thrown to force a ROLLBACK once a preview has computed its answer. Carries
 *  the report, because the report is built from what the writes actually did. */
class PreviewComplete extends Error {
  constructor(readonly report: LoadReport) { super('preview complete'); }
}

export type UnreadableRow = { line: number; reference: string | null; reason: string };

export type LoadReport = {
  kind: 'schedule' | 'classification';
  fileName: string;
  committed: boolean;
  /** A refusal about the FILE — wrong columns, a duplicated class, two
   *  authorities in one export. Nothing is read past it and nothing is written,
   *  in a preview and in a load alike. */
  refusal: string | null;
  authority: {
    number: string; title: string; id: string | null; isNew: boolean;
    status: string | null; loadStateBefore: string | null; loadStateAfter: string | null;
    blocksDisposalAfter: boolean;
  } | null;
  rows: { total: number; written: number; unreadable: number };
  unreadable: UnreadableRow[];
  /** Rows whose cell count differs from the header — a period that has moved
   *  into the wrong column looks exactly like a correct one. */
  ragged: Array<{ line: number; cells: number }>;
  classes: {
    new: number; changed: number; unchanged: number; kept: number;
    /** Named, because "3 changed" is a number and "FA450-05.03: how long it is
     *  kept" is something a records officer can go and check. */
    changedExamples: Array<{ classNo: string; differences: string[] }>;
    keptExamples: Array<{ classNo: string; differences: string[] }>;
  };
  /** What the authority contains once this file is in. */
  contents: {
    classes: number; headings: number; legs: number; multi: number; months: number;
    zeroPeriod: number; stateArchive: number; retainStyle1: number; needingReview: number;
  } | null;
  classification: {
    total: number; new: number; changed: number; unchanged: number; kept: number;
    linked: number; unresolved: number;
    unresolvedExamples: Array<{ number: string; scheduleClassNo: string }>;
    noReference: number;
  } | null;
  /** What it does to records that already exist. Nothing is destroyed by any of
   *  it — see `summary`. */
  affected: { sentencedRecords: number; recomputed: number; classificationsResolved: number };
  summary: string;
};

@Injectable()
export class AuthorityFileLoadService {
  private readonly log = new Logger('AuthorityFileLoad');

  constructor(
    private readonly tenant: TenantService,
    private readonly authorities: DisposalAuthorityService,
  ) {}

  /**
   * Read a State Archives export and either say what it would do (`commit`
   * false) or do it.
   *
   * One method for both, on purpose. See the header.
   */
  async run(
    council: string, userId: string | null,
    dto: { fileName?: string; content?: string; commit?: boolean },
  ): Promise<LoadReport> {
    const fileName = String(dto?.fileName ?? '').trim() || 'the file you chose';
    const content = String(dto?.content ?? '');
    const commit = dto?.commit === true;
    if (!content.trim()) {
      throw new BadRequestException('That file is empty. Download the authority again from State Archives and choose the file you saved.');
    }

    /* THE PARSE HAPPENS BEFORE THE TRANSACTION and its failure is a REFUSAL, not
     * an exception. "This is not a State Archives export, here are the columns
     * it expected and the ones your file has" is the most useful thing this
     * screen ever says, and it belongs in the report beside the file name rather
     * than in a red box with a stack trace behind it. */
    let parsed;
    try {
      parsed = parseAuthorityFile(content);
    } catch (e: any) {
      return this.refused(fileName, 'schedule', String(e?.message ?? e));
    }

    const rows = parsed.rows;
    const ragged = parsed.raggedRows;

    if (parsed.kind === 'classification') {
      const refusal = classificationFileRefusal(
        rows.map((r, i) => ({ line: lineOfRow(i), number: String(r['Number'] ?? '') })));
      if (refusal) return this.refused(fileName, 'classification', refusal);
      return this.transact(commit, council, userId, (c) =>
        this.loadClassification(c, { council, userId, fileName, commit, rows, ragged }));
    }

    const refusal = scheduleFileRefusal(
      rows.map((r, i) => ({ line: lineOfRow(i), classNo: String(r['Schedule Number'] ?? '') })));
    if (refusal) return this.refused(fileName, 'schedule', refusal);

    return this.transact(commit, council, userId, (c) =>
      this.loadSchedule(c, { council, userId, fileName, commit, rows, ragged }));
  }

  /* -----------------------------------------------------------------------
   * The transaction, and the rollback that makes a preview a preview.
   * --------------------------------------------------------------------- */
  private async transact(
    commit: boolean, council: string, userId: string | null,
    body: (c: any) => Promise<LoadReport>,
  ): Promise<LoadReport> {
    try {
      return await this.tenant.withUser(council, userId, async (c) => {
        const report = await body(c);
        if (!commit) throw new PreviewComplete(report);
        return report;
      });
    } catch (e) {
      if (e instanceof PreviewComplete) return e.report;
      throw e;
    }
  }

  /* -----------------------------------------------------------------------
   * ONE ROW, IN ITS OWN SAVEPOINT — which is what makes "the rows the database
   * refused are listed and the rest are loaded" true rather than intended.
   *
   * WHAT WAS WRONG. Both loops below write one row at a time inside a `try` and
   * push the failure onto `unreadable`. In PostgreSQL that catch cannot work on
   * its own: a statement that raises ABORTS THE WHOLE TRANSACTION, and every
   * statement after it — the next fifteen hundred class rows, then
   * `deriveFunctionAndActivity`, then `markLoaded` — fails with "current
   * transaction is aborted, commands ignored until end of transaction block".
   *
   * So one row the DATABASE refused (a duplicate Unique Identifier, a class that
   * says destroy and does not say when, a value too long for its column) did not
   * produce a report naming that row. It produced an unhandled 500 and the words
   * "Something went wrong. Please try again" — with nothing loaded, no list of
   * refused rows, and no way for a records officer to find out which line of a
   * State Archives export was the problem. The `unreadable` list this file is
   * built around, the PARTIAL load state that keeps disposal blocked, and the
   * summary that names the refused rows were all unreachable by the one path
   * that needs them.
   *
   * The same device disposal/run/disposal-run.service.ts uses around a
   * destruction, and for the same stated reason: a failed statement poisons the
   * transaction, so a per-item failure becomes a whole-run failure unless the
   * statement is fenced.
   *
   * ROLLBACK TO and then RELEASE, in that order: `ROLLBACK TO SAVEPOINT` undoes
   * the failed row and LEAVES the savepoint on the stack, so without the release
   * a 1,500-row authority would push 1,500 of them. Both are `.catch`ed because
   * if the transaction is already unusable there is nothing left to preserve and
   * the caller's own error is the one worth reporting.
   * --------------------------------------------------------------------- */
  private async writeRow<T>(c: any, body: () => Promise<T>): Promise<{ value: T } | { error: string }> {
    await c.query('SAVEPOINT authority_row');
    try {
      const value = await body();
      await c.query('RELEASE SAVEPOINT authority_row');
      return { value };
    } catch (e: any) {
      await c.query('ROLLBACK TO SAVEPOINT authority_row').catch(() => undefined);
      await c.query('RELEASE SAVEPOINT authority_row').catch(() => undefined);
      return { error: String(e?.message ?? e) };
    }
  }

  /* -----------------------------------------------------------------------
   * A schedule — the retention rules
   * --------------------------------------------------------------------- */
  private async loadSchedule(c: any, ctx: {
    council: string; userId: string | null; fileName: string; commit: boolean;
    rows: Array<Record<string, string>>; ragged: Array<{ line: number; cells: number }>;
  }): Promise<LoadReport> {
    const unreadable: UnreadableRow[] = [];
    const parsedRows: Array<{ line: number; cls: AuthorityClass }> = [];

    for (let i = 0; i < ctx.rows.length; i++) {
      const line = lineOfRow(i);
      try {
        parsedRows.push({ line, cls: scheduleRowToClass(ctx.rows[i]) });
      } catch (e: any) {
        unreadable.push({ line, reference: String(ctx.rows[i]['Schedule Number'] ?? '').trim() || null,
                          reason: String(e?.message ?? e) });
      }
    }

    if (!parsedRows.length) {
      return this.refused(ctx.fileName, 'schedule',
        'Not one row of this file could be read as a disposal class, so there is nothing to load. '
        + 'The rows and the reasons are listed below — correct the file and try again.',
        { unreadable, ragged: ctx.ragged, total: ctx.rows.length });
    }

    /* THE AUTHORITY THE FILE BELONGS TO. Its root entry carries the
     * instrument's own title and scope note, and the root is the lowest class
     * number — FA450-00.00 sorts before FA450-01.00. */
    const number = parsedRows[0].cls.authorityNumber;
    const rootRow = [...parsedRows].sort((a, b) => a.cls.classNo.localeCompare(b.cls.classNo))[0];
    // `line` is the file line and the header is line 1, so the row's index in
    // the parsed array is two less. Taken from the line rather than from a
    // position in `parsedRows`, which skips the rows that could not be read.
    const rootRaw = ctx.rows[rootRow.line - 2] ?? {};

    const before = (await c.query(
      `SELECT id, status, class_load_state FROM disposal.authority WHERE upper(number) = upper($1)`, [number])).rows[0];

    const { id: authorityId, created } = await ensureAuthorityFromSchedule(
      c, number,
      { title: rootRow.cls.title, notes: rootRow.cls.description,
        range: String(rootRaw['Active date range'] ?? ''), uid: rootRow.cls.sourceIdentifier },
      `${ctx.fileName} — loaded from Disposal Authorities`);

    const tally = { new: 0, changed: 0, unchanged: 0, kept: 0 };
    const changedExamples: Array<{ classNo: string; differences: string[] }> = [];
    const keptExamples: Array<{ classNo: string; differences: string[] }> = [];

    for (const { line, cls } of parsedRows) {
      // Fenced by a SAVEPOINT — see `writeRow`. Without it the FIRST row the
      // database refuses aborts the transaction and every row after it, and the
      // report below never gets built at all.
      const w = await this.writeRow(c, () => writeScheduleClass(c, authorityId, cls));
      if ('error' in w) {
        // A row the DATABASE refused — a check constraint, a class that says
        // destroy and does not say when. It counts as unreadable for the load
        // state, which is what marks the authority PARTIAL and keeps disposal
        // blocked under it.
        unreadable.push({ line, reference: cls.classNo, reason: w.error });
        continue;
      }
      const r = w.value;
      tally[r.outcome as RowOutcome]++;
      if (r.outcome === 'changed' && changedExamples.length < 25) changedExamples.push({ classNo: r.classNo, differences: r.differences });
      if (r.outcome === 'kept') keptExamples.push({ classNo: r.classNo, differences: r.differences });
    }

    await deriveFunctionAndActivity(c, [authorityId]);

    /* PARTIAL WHEN ANY ROW WAS REFUSED, and partial blocks disposal exactly as
     * not-loaded does. A class list with holes in it must never leave the
     * authority looking loaded — 'loaded' is the state that lets a record fall
     * due. */
    await this.authorities.markLoaded(c, [authorityId], {
      failed: unreadable.length,
      source: `${ctx.fileName} — loaded from Disposal Authorities`,
      userId: ctx.userId,
    });

    const settled = await settleAfterLoad(c);
    const after = (await c.query(
      `SELECT number, title, status, class_load_state,
              (class_load_state <> 'loaded' OR status IN ('superseded','withdrawn','draft')) AS blocks,
              (SELECT count(*)::int FROM disposal.record_sentence s
                 JOIN disposal.class cc ON cc.id = s.class_id WHERE cc.authority_id = a.id) AS sentenced
         FROM disposal.authority a WHERE a.id = $1`, [authorityId])).rows[0];

    const contents = await this.contentsOf(c, authorityId);
    const cls = await this.classificationStateOf(c, authorityId);

    const report: LoadReport = {
      kind: 'schedule',
      fileName: ctx.fileName,
      committed: ctx.commit,
      refusal: null,
      authority: {
        number: after.number, title: after.title, id: authorityId, isNew: created,
        status: after.status, loadStateBefore: before?.class_load_state ?? null,
        loadStateAfter: after.class_load_state, blocksDisposalAfter: !!after.blocks,
      },
      rows: { total: ctx.rows.length, written: tally.new + tally.changed, unreadable: unreadable.length },
      unreadable: unreadable.slice(0, 50),
      ragged: ctx.ragged.slice(0, 50),
      classes: { ...tally, changedExamples, keptExamples: keptExamples.slice(0, 25) },
      contents,
      classification: cls,
      affected: {
        sentencedRecords: Number(after.sentenced ?? 0),
        recomputed: settled.recomputed,
        classificationsResolved: settled.resolved,
      },
      summary: '',
    };
    report.summary = scheduleSummary(report);
    return report;
  }

  /* -----------------------------------------------------------------------
   * A classification scheme — the tree an officer files into
   * --------------------------------------------------------------------- */
  private async loadClassification(c: any, ctx: {
    council: string; userId: string | null; fileName: string; commit: boolean;
    rows: Array<Record<string, string>>; ragged: Array<{ line: number; cells: number }>;
  }): Promise<LoadReport> {
    const unreadable: UnreadableRow[] = [];
    const parsedRows: Array<{ line: number; entry: AuthorityClassification }> = [];
    for (let i = 0; i < ctx.rows.length; i++) {
      const line = lineOfRow(i);
      try { parsedRows.push({ line, entry: classificationRowToRecord(ctx.rows[i]) }); }
      catch (e: any) {
        unreadable.push({ line, reference: String(ctx.rows[i]['Number'] ?? '').trim() || null, reason: String(e?.message ?? e) });
      }
    }

    /* WHICH AUTHORITY'S SCHEME THIS IS. Almost every entry names a schedule
     * class and the authority is the part in front of the dash; a handful name
     * none at all (the scheme roots), and those belong to the file's DOMINANT
     * authority. A fact about the file, not a guess about the number. */
    const counts = new Map<string, number>();
    for (const { entry } of parsedRows) {
      if (!entry.authorityNumber) continue;
      counts.set(entry.authorityNumber, (counts.get(entry.authorityNumber) ?? 0) + 1);
    }
    const dominant = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    if (!dominant) {
      return this.refused(ctx.fileName, 'classification',
        'Not one entry in this scheme names a retention schedule, so there is nothing to say which authority it belongs to. '
        + "Load that authority's SCHEDULE export first — the scheme is the tree, and the schedule is what each branch of it is sentenced under.",
        { unreadable, ragged: ctx.ragged, total: ctx.rows.length });
    }
    const auth = (await c.query(
      `SELECT id, number, title, status, class_load_state,
              (class_load_state <> 'loaded' OR status IN ('superseded','withdrawn','draft')) AS blocks
         FROM disposal.authority WHERE upper(number) = upper($1)`, [dominant])).rows[0];
    if (!auth) {
      return this.refused(ctx.fileName, 'classification',
        `This is the business classification scheme for ${dominant}, and ${dominant} is not in the register. `
        + `Load its SCHEDULE export first: the scheme is where an officer files, and the schedule is the retention rule that follows from filing there. `
        + `A scheme loaded with no schedule behind it is a set of filing places that sentence nothing.`);
    }

    const tally = { new: 0, changed: 0, unchanged: 0, kept: 0 };
    for (const { line, entry } of parsedRows) {
      // The same fence as the schedule loop above, for the same reason: a scheme
      // export is thousands of entries and one the database refuses must not
      // take the other thousands, the report, and the load state with it.
      const w = await this.writeRow(c, () => writeClassification(c, auth.id, entry));
      if ('error' in w) { unreadable.push({ line, reference: entry.number, reason: w.error }); continue; }
      tally[w.value.outcome as RowOutcome]++;
    }

    const settled = await settleAfterLoad(c);
    const cls = await this.classificationStateOf(c, auth.id);
    const sentenced = Number((await c.query(
      `SELECT count(*)::int AS n FROM disposal.record_sentence s
         JOIN disposal.class cc ON cc.id = s.class_id WHERE cc.authority_id = $1`, [auth.id])).rows[0].n);

    const report: LoadReport = {
      kind: 'classification',
      fileName: ctx.fileName,
      committed: ctx.commit,
      refusal: null,
      authority: {
        number: auth.number, title: auth.title, id: auth.id, isNew: false, status: auth.status,
        loadStateBefore: auth.class_load_state, loadStateAfter: auth.class_load_state,
        blocksDisposalAfter: !!auth.blocks,
      },
      rows: { total: ctx.rows.length, written: tally.new + tally.changed, unreadable: unreadable.length },
      unreadable: unreadable.slice(0, 50),
      ragged: ctx.ragged.slice(0, 50),
      classes: { new: 0, changed: 0, unchanged: 0, kept: 0, changedExamples: [], keptExamples: [] },
      contents: await this.contentsOf(c, auth.id),
      classification: cls ? { ...cls, ...tally } : null,
      affected: { sentencedRecords: sentenced, recomputed: settled.recomputed, classificationsResolved: settled.resolved },
      summary: '',
    };
    report.summary = classificationSummary(report);
    return report;
  }

  /* -----------------------------------------------------------------------
   * What the authority contains, once the file is in
   * --------------------------------------------------------------------- */
  private async contentsOf(c: any, authorityId: string) {
    return (await c.query(
      `SELECT count(*) FILTER (WHERE NOT cl.is_heading)::int                     AS classes,
              count(*) FILTER (WHERE cl.is_heading)::int                         AS headings,
              count(*) FILTER (WHERE cl.requires_review)::int                    AS "needingReview",
              count(*) FILTER (WHERE cl.retain_style = 1)::int                   AS "retainStyle1",
              (SELECT count(*)::int FROM disposal.class_trigger t
                 JOIN disposal.class c2 ON c2.id = t.class_id
                WHERE c2.authority_id = $1)                                      AS legs,
              (SELECT count(*)::int FROM disposal.class_trigger t
                 JOIN disposal.class c2 ON c2.id = t.class_id
                WHERE c2.authority_id = $1 AND t.action = 'state_archive')       AS "stateArchive",
              (SELECT count(*)::int FROM disposal.class_trigger t
                 JOIN disposal.class c2 ON c2.id = t.class_id
                WHERE c2.authority_id = $1 AND t.months > 0)                     AS months,
              (SELECT count(*)::int FROM disposal.class_trigger t
                 JOIN disposal.class c2 ON c2.id = t.class_id
                WHERE c2.authority_id = $1 AND t.years = 0 AND t.months = 0)     AS "zeroPeriod",
              (SELECT count(*)::int FROM (
                 SELECT t.class_id FROM disposal.class_trigger t
                   JOIN disposal.class c3 ON c3.id = t.class_id
                  WHERE c3.authority_id = $1
                  GROUP BY t.class_id HAVING count(*) > 1) m)                    AS multi
         FROM disposal.class cl WHERE cl.authority_id = $1 AND cl.is_active`, [authorityId])).rows[0];
  }

  /**
   * WHAT THE SCHEME POINTS AT, AND WHAT IT POINTS AT NOTHING.
   *
   * A classification entry naming a schedule class that is not in the register
   * sentences NOTHING: an officer files there, and no retention period follows.
   * That is invisible unless it is counted and named, so it is counted and
   * named — after a schedule load as well as after a scheme load, because a
   * schedule load is exactly what resolves them.
   */
  private async classificationStateOf(c: any, authorityId: string) {
    const row = (await c.query(
      `SELECT count(*)::int                                                       AS total,
              count(*) FILTER (WHERE class_id IS NOT NULL)::int                   AS linked,
              count(*) FILTER (WHERE schedule_class_no IS NULL)::int              AS "noReference",
              count(*) FILTER (WHERE schedule_class_no IS NOT NULL
                                 AND class_id IS NULL)::int                       AS unresolved
         FROM disposal.classification WHERE authority_id = $1 AND is_active`, [authorityId])).rows[0];
    if (!Number(row.total)) return null;
    const examples = (await c.query(
      `SELECT number, schedule_class_no AS "scheduleClassNo"
         FROM disposal.classification
        WHERE authority_id = $1 AND is_active AND schedule_class_no IS NOT NULL AND class_id IS NULL
        ORDER BY number LIMIT 10`, [authorityId])).rows;
    return { ...row, new: 0, changed: 0, unchanged: 0, kept: 0, unresolvedExamples: examples };
  }

  private refused(
    fileName: string, kind: 'schedule' | 'classification', refusal: string,
    extra: { unreadable?: UnreadableRow[]; ragged?: Array<{ line: number; cells: number }>; total?: number } = {},
  ): LoadReport {
    return {
      kind, fileName, committed: false, refusal, authority: null,
      rows: { total: extra.total ?? 0, written: 0, unreadable: (extra.unreadable ?? []).length },
      unreadable: (extra.unreadable ?? []).slice(0, 50),
      ragged: (extra.ragged ?? []).slice(0, 50),
      classes: { new: 0, changed: 0, unchanged: 0, kept: 0, changedExamples: [], keptExamples: [] },
      contents: null, classification: null,
      affected: { sentencedRecords: 0, recomputed: 0, classificationsResolved: 0 },
      summary: 'Nothing was read and nothing was written.',
    };
  }
}

/* ---------------------------------------------------------------------------
 * THE RESULT, IN THE OPERATOR'S TERMS.
 *
 * Not "1491 rows processed, 0 errors". A records officer needs to know what the
 * register now holds, whether it can authorise anything, what happened to their
 * own corrections, and — the sentence that has to be there every time — that
 * nothing has been destroyed by any of it.
 * ------------------------------------------------------------------------- */
const n = (v: any) => Number(v ?? 0).toLocaleString('en-AU');

export function scheduleSummary(r: LoadReport): string {
  const a = r.authority;
  const parts: string[] = [];
  const verb = r.committed ? 'now holds' : 'would hold';
  parts.push(
    `${a?.number}${a?.isNew ? ` is new to the register and` : ''} ${verb} `
    + `${n(r.contents?.classes)} disposal class(es) and ${n(r.contents?.headings)} heading(s), `
    + `with ${n(r.contents?.legs)} trigger(s) between them.`);
  if (Number(r.contents?.multi)) {
    parts.push(`${n(r.contents?.multi)} class(es) run from MORE THAN ONE date and the longest governs — a record under one of those is not due until every one of its dates is known.`);
  }
  if (Number(r.contents?.months)) parts.push(`${n(r.contents?.months)} period(s) are measured in months rather than years.`);
  if (Number(r.contents?.zeroPeriod)) parts.push(`${n(r.contents?.zeroPeriod)} period(s) are zero, which is the authority saying "destroy at that date itself" — not "no period given".`);
  if (Number(r.contents?.needingReview)) parts.push(`${n(r.contents?.needingReview)} class(es) leave the decision to a person and can never fall due on their own.`);

  parts.push(
    `${r.committed ? 'Loaded' : 'Would load'}: ${n(r.classes.new)} new, ${n(r.classes.changed)} changed, `
    + `${n(r.classes.unchanged)} unchanged.`);
  if (r.classes.kept) {
    parts.push(
      `${n(r.classes.kept)} class(es) this council has corrected were LEFT EXACTLY AS THEY ARE — a correction of yours is never overwritten by a load. `
      + `Check those against the new issue yourself: ${r.classes.keptExamples.slice(0, 6).map((k) => k.classNo).join(', ')}.`);
  }
  if (r.rows.unreadable) {
    parts.push(
      `${n(r.rows.unreadable)} row(s) could not be read, so ${a?.number} is marked PARTIALLY LOADED and disposal stays blocked under it. `
      + `Every one of them is listed with its row number and the reason.`);
  } else if (a?.blocksDisposalAfter) {
    parts.push(`${a?.number} still blocks disposal: ${a?.status === 'in_force' ? 'its class list is not fully loaded' : `it is ${a?.status}`}.`);
  } else {
    parts.push(`${a?.number} is fully loaded, so records sentenced under it can fall due.`);
  }
  if (r.affected.classificationsResolved) {
    parts.push(`${n(r.affected.classificationsResolved)} filing place(s) that were waiting for these classes now resolve to one.`);
  }
  if (r.classification && r.classification.unresolved) {
    parts.push(
      `${n(r.classification.unresolved)} filing place(s) in this authority's scheme still name a class that is not here, so filing a record there sentences nothing: `
      + `${r.classification.unresolvedExamples.slice(0, 5).map((e) => `${e.number} → ${e.scheduleClassNo}`).join(', ')}.`);
  }
  if (r.affected.recomputed) parts.push(`${n(r.affected.recomputed)} existing sentence(s) had their due date recomputed.`);
  parts.push(nothingIsDestroyed(r));
  return parts.join(' ');
}

export function classificationSummary(r: LoadReport): string {
  const c = r.classification;
  const parts: string[] = [];
  parts.push(
    `${r.committed ? 'Loaded' : 'Would load'} the business classification scheme for ${r.authority?.number}: `
    + `${n(c?.new)} new, ${n(c?.changed)} changed, ${n(c?.unchanged)} unchanged`
    + `${c?.kept ? `, ${n(c?.kept)} left alone because this council has adjusted them` : ''}.`);
  parts.push(
    `${n(c?.linked)} of ${n(c?.total)} filing places are joined to the disposal class that follows from filing there.`);
  if (c?.unresolved) {
    parts.push(
      `${n(c.unresolved)} name a class that is NOT in the register — filing a record there sentences nothing. `
      + `${c.unresolvedExamples.slice(0, 5).map((e) => `${e.number} → ${e.scheduleClassNo}`).join(', ')}. `
      + `Load that authority's schedule export and they join themselves.`);
  }
  if (c?.noReference) parts.push(`${n(c.noReference)} carry no schedule reference at all in the published scheme — they are scheme headings, and nothing is sentenced through them.`);
  if (r.rows.unreadable) parts.push(`${n(r.rows.unreadable)} row(s) could not be read; each is listed with its row number and the reason.`);
  if (r.affected.recomputed) parts.push(`${n(r.affected.recomputed)} existing sentence(s) had their due date recomputed.`);
  parts.push(nothingIsDestroyed(r));
  return parts.join(' ');
}

/**
 * THE SENTENCE THAT IS ALWAYS THERE.
 *
 * Loading an authority changes when records may be destroyed, and the honest
 * thing to say about that is what it does NOT do. A destruction takes a
 * proposed run, a second person authorising it, and an execution — none of which
 * happens here, and none of which happens by itself.
 */
function nothingIsDestroyed(r: LoadReport): string {
  const affected = Number(r.affected.sentencedRecords ?? 0);
  return (affected
    ? `${n(affected)} record(s) are sentenced under this authority and are affected by what it says. `
    : '')
    + 'Nothing is destroyed by loading an authority. A record is only ever destroyed on a disposal run that somebody proposed, '
    + 'somebody else authorised, and then executed.';
}

import { TenantService } from '../database/tenant.service';
import { CLASS_COLUMNS, classRef } from './disposal.sql';
import { withClassPhrase } from './disposal.vocabulary';
import { registerLabel } from '../records/record-registers';
import { RECORDS_REGISTERS, routesForRegister, recordTypeSqlFor } from './type-registry';
import { outcomeEntity } from './outcome-facts';

/* =============================================================================
 * THE RECORD-LEVEL ANSWER, WRITTEN ONCE.
 *
 * ========================= THE QUESTION IT ANSWERS ==========================
 *
 * "How do I see this in the records within LGERP?" was asked of a service
 * request, and it is true of every other register a council files against. What
 * a person means by it is four facts about the RECORD, not about any one
 * document on it:
 *
 *   1. what it is classified as, and what disposal class follows from that;
 *   2. how long it is therefore kept, in English rather than as a class number;
 *   3. where that decision came from, and where to go and change it;
 *   4. and, for a register whose files are classed by what HAPPENED to them,
 *      what happened.
 *
 * ===================== WHY IT IS A MODULE AND NOT A METHOD ==================
 *
 * A records specialist stated the constraint this file exists to satisfy:
 *
 *      "It doesn't matter where you are in the system, the way you map to the
 *       disposal/classification must be the same and clear."
 *
 * Two endpoints answer that question about the same record. GET
 * /api/disposal/record/... serves the Records classification & disposal panel;
 * GET /api/records/file/... serves the Documents list, which is drawn on TWELVE
 * registers where that panel is drawn on two. If each composed the headline
 * itself, a rates officer and a planning officer would be reading two sentences
 * about one decision, and the day one of them was corrected the other would go
 * on saying the old thing. So the resolution, the precedence and the words are
 * here, once, and both services call in.
 *
 * It is a module of plain functions rather than an injectable service on
 * purpose. RecordsModule is @Global and DisposalModule already depends on it, so
 * making the records side depend back on a disposal PROVIDER would close that
 * loop and make the container's instantiation order load-bearing. A function
 * handed the TenantService it should run against has no such edge.
 *
 * ======================= THE WORDS ARE NOT WRITTEN HERE =====================
 *
 * Every retention sentence comes out of disposal.vocabulary.ts: `withClassPhrase`
 * folded over the whole trigger set, `legs` for the individual rules. A class
 * with two triggers ("25 years after Date of Birth, or 7 years after Termination
 * Date, whichever is later") rendered as one of them is a screen showing a
 * destruction date eighteen years early, so nothing on this path composes a
 * second phrase of its own.
 * ===========================================================================*/

/** One place a person can go and change the decision that governs this record. */
export interface HeadlineRoute {
  entityCode: string;
  kind: 'type' | 'register';
  label: string;
  /** Where it is configured, in the words of the navigation. */
  configuredAt: string;
}

/** What governs the record, ready to print. */
export interface MappingHeadline extends Record<string, unknown> {
  /** Null where nothing is mapped, which is a real answer and never a blank. */
  classId: string | null;
  classRef: string | null;
  className: string | null;
  classificationNumber: string | null;
  classificationName: string | null;
  /** The retention in English, folded over every trigger the class carries. */
  phrase: string | null;
  /** The whole rule, where the class runs from more than one date. */
  legs: Array<{ seq: number; text: string }>;
  /** Classification and retention as one line, which is what a headline prints. */
  sentence: string | null;
  /** Where the decision came from, in the words a person would use. */
  sourceLabel: string;
  /** "So when is that, for THIS record?" Null only where nothing is mapped. */
  due: RecordDue | null;
}

/* =============================================================================
 * "DESTROY 2 YEARS AFTER COMPLETED DATE", SO WHEN IS THAT, FOR THIS RECORD?
 *
 * The headline printed the RULE and stopped, and a records officer's very next
 * question is the date. She asked it of a pothole request in exactly those
 * words, looking at a Due column of dashes:
 *
 *      "why is the date due empty? The system should be able to calculate the
 *       correct date due from the metadata of the record"
 *
 * She is right that the metadata is there, and the two reasons the column was
 * blank are both reasons nobody could read off the screen: the documents were
 * not sentenced yet, and the event the retention runs from had not happened.
 * This is the second of those answered at the top, once, for the whole record.
 *
 * WHY IT IS COMPUTED HERE AND NOT ON THE SCREEN
 * -----------------------------------------------------------------------------
 * Because it needs the database twice over: the record's own date, and
 * `disposal.sentence_due_on` to turn it into a due date. That function is the
 * ONE opinion about when a sentenced record falls due (migration 0220), and a
 * headline that added years to a date in TypeScript would be a second opinion
 * on the most dangerous arithmetic in the product. So the date is worked out by
 * the same function the disposal run uses, and the words are composed beside it
 * so both endpoints print them identically.
 *
 * WHAT IT IS NOT
 * -----------------------------------------------------------------------------
 * It is not a promise about any one DOCUMENT. A records officer can enter a date
 * by hand against a single file, and that date always wins
 * (`disposal.trigger_dates_for`). This is the record's own answer, and the rows
 * below it show each document's.
 * ===========================================================================*/

/** When this record falls due, and what it is waiting for if it does not. */
export interface RecordDue {
  /** The date, where every leg of the governing class has one the RECORD can
   *  answer for by itself. Null is the ordinary answer, for years at a time. */
  dueOn: string | null;
  /** What the screen prints as the value: a date, or the event being waited on.
   *  Never blank, because a blank in a field headed "when" reads as a defect. */
  label: string;
  /** The same answer as one sentence, saying who has to do what next. */
  detail: string;
}

/** One leg of the governing class, with the date the RECORD can answer for. */
interface DueLeg {
  seq: number;
  /** The date's noun, as `disposal.trigger_name` gives it: 'Completed Date'. */
  name: string;
  /** `disposal.trigger_auto_source`'s answer, or null where nothing supplies it. */
  auto: string | null;
  /** The record's own date for this leg, where there is one. */
  date: string | null;
}

/** The class facts the words turn on, all of them already on the composed row. */
interface DueClass {
  disposalAction: string | null;
  requiresReview: boolean | null;
  authorityLoadState: string | null;
}

/** The record-level answer, in the shape both endpoints hand to the screen. */
export interface RecordHeadline {
  register: string;
  registerLabel: string;
  route: HeadlineRoute[];
  recordType: { typeKey: string; typeLabel: string } | null;
  mapping: MappingHeadline;
  /** Null for a register with no outcome rules, and for a record whose outcome
   *  has not happened yet. See `recordedOutcome`. */
  outcome: Record<string, unknown> | null;
}

/** 14/08/2019, the way every other date in the records screens is printed. */
const dmy = (v: unknown): string => String(v ?? '').slice(0, 10).split('-').reverse().join('/');

/** 'a, b and c', so a two-leg class does not read as a comma splice. */
const andList = (xs: string[]): string =>
  xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

/**
 * THE GOVERNING CLASS'S LEGS, WITH THE DATES THIS RECORD CAN ANSWER FOR, AND
 * THE DUE DATE THEY GIVE.
 *
 * ONE STATEMENT, and only for a record that has a class at all.
 *
 * THE `CASE` IS THE WHOLE DESIGN DECISION. `disposal.auto_trigger_date`
 * (migration 0220) answers for a DOCUMENT, and its service-request arm is
 * deliberately narrow: it reads a finalised date only where the document IS an
 * attachment on that request, because the same date name against a property
 * document means the same event and nothing in this product knows whose action
 * completed. The record-level question has the same shape and the same trap, so
 * the same narrowness is written here: a service request can answer for its own
 * completion, and no other register can answer for anybody's.
 *
 * The other two automatic sources (the document's own date, and the date it was
 * registered) are deliberately NOT answered here. They are facts about each
 * FILE, not about the record, and a headline that averaged them into one record
 * date would print a destruction date for documents that do not have it. The
 * words say so instead (`describeRecordDue`), and the rows below carry the real
 * per-document answer.
 *
 * `disposal.sentence_due_on` does the arithmetic. Nothing here adds a year to
 * anything.
 */
async function recordDue(
  tenant: TenantService, council: string, register: string, recordId: string,
  classId: string, cls: DueClass,
): Promise<RecordDue> {
  const row = (await tenant.query<any>(council,
    `WITH leg AS (
       SELECT t.seq,
              disposal.trigger_name(t.trigger_field, t.user_date_name)        AS name,
              disposal.trigger_auto_source(t.trigger_field, t.user_date_name) AS auto,
              CASE WHEN $2 = 'service_request'
                    AND disposal.trigger_auto_source(t.trigger_field, t.user_date_name)
                        = 'service_request.finalised_date'
                   THEN (SELECT sr.finalised_date::date
                           FROM property.service_request sr WHERE sr.id = $3::uuid)
              END AS d
         FROM disposal.class_trigger t
        WHERE t.class_id = $1::uuid
     ), arr AS (
       /* Positionally, by seq, exactly as disposal.trigger_dates_for builds it.
        * A class whose triggers are seq 1 and 3 must still put the seq-3 date at
        * index 3, or the arithmetic reads one leg's date against another leg's
        * period. */
       SELECT CASE WHEN (SELECT max(seq) FROM leg) IS NULL THEN NULL
                   ELSE (SELECT array_agg((SELECT l.d FROM leg l WHERE l.seq = g) ORDER BY g)
                           FROM generate_series(1, (SELECT max(seq) FROM leg)) g) END AS dates
     )
     SELECT disposal.sentence_due_on($1::uuid, (SELECT dates FROM arr)) AS "dueOn",
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
                                'seq', l.seq, 'name', l.name, 'auto', l.auto, 'date', l.d) ORDER BY l.seq)
                        FROM leg l), '[]'::jsonb) AS legs`,
    [classId, register, recordId]))[0] ?? { dueOn: null, legs: [] };

  const legs: DueLeg[] = (row.legs ?? []).map((l: any) => ({
    seq: Number(l.seq), name: String(l.name ?? ''),
    auto: l.auto == null ? null : String(l.auto),
    date: l.date == null ? null : String(l.date).slice(0, 10),
  }));
  return describeRecordDue(cls, legs, row.dueOn == null ? null : String(row.dueOn).slice(0, 10), register);
}

/**
 * THE ANSWER IN WORDS, AND NEVER "WE DO NOT KNOW".
 *
 * Six answers, and each of them is a different thing for the reader to do. The
 * one this was written for is the fifth: "not until this request is completed",
 * which is a correct, safe, permanent state that the screen used to render as an
 * empty cell. An officer reading a blank cannot tell it apart from a fault, so
 * they either chase a fault that is not there or stop trusting the column.
 *
 * A class that is never destroyed and one that waits on a person's review are
 * both real and both common, and neither may read as an absence either.
 */
function describeRecordDue(
  cls: DueClass, legs: DueLeg[], dueOn: string | null, register: string,
): RecordDue {
  const blocked = String(cls.authorityLoadState ?? '') !== 'loaded'
    ? 'Nothing sentenced under this authority can fall due at all until its class list is loaded in full. '
    : '';
  const answer = (label: string, detail: string, date: string | null = null): RecordDue =>
    ({ dueOn: date, label, detail: blocked + detail });

  /* The two class-level suppressions, in the same order `disposal.
   * due_is_suppressed` applies them, so the words cannot claim a date the
   * arithmetic refuses to produce. */
  if (cls.disposalAction === 'retain_permanently') {
    return answer('Never', 'This class is retained permanently. No date falls due and nothing on this record is ever destroyed.');
  }
  if (cls.requiresReview) {
    return answer('A records officer decides',
      'This class is only disposed of after a person has looked at the record, so no date falls due by itself. It goes on the review list, never on a disposal run.');
  }
  if (cls.disposalAction === 'retain_in_agency') {
    return answer('No date falls due', 'The council keeps these indefinitely, so there is nothing for a date to fall due for.');
  }
  /* A STATE ARCHIVE WITH NO PERIOD IS A COMPLETE CLASS, NOT A BROKEN ONE. The
   * authority is saying the record goes to NSW State Archives and the council
   * never destroys it, and reading that back as "no retention period" would send
   * a records manager to correct a class that is already right. Same distinction
   * `retentionPhrase` makes in disposal.vocabulary.ts. */
  if (cls.disposalAction === 'required_as_state_archive' && !legs.length) {
    return answer('Never destroyed by the council',
      'Required as a State archive: the record is transferred to NSW State Archives rather than destroyed, and this class sets no date for that.');
  }
  if (!legs.length) {
    return answer('No date to run from',
      'This class carries no retention period, so there is nothing to work a date out of. A records manager corrects it against the published authority.');
  }

  /* ANY UNDATED LEG BEFORE ANY DATE. `disposal.due_on_multi` already returns
   * NULL when a leg is undated, so this branch and that one agree; it is tested
   * first so the SENTENCE names the event rather than falling through to a
   * fallback about an answer nobody asked for. */
  const waiting = legs.filter((l) => !l.date);
  if (waiting.length) {
    const said = waitingWords(waiting, register);
    return said.length === 1
      ? answer(said[0].label, said[0].detail)
      : answer('Waiting on more than one date', said.map((s) => s.detail).join(' '));
  }

  if (dueOn) {
    return answer(dmy(dueOn),
      `Worked out from the date on the record itself: ${andList(legs.map((l) => `${l.name} (${dmy(l.date)})`))}. `
      + 'Each document below shows its own date, which is this one unless a records officer has entered something different against that file.',
      dueOn);
  }

  /* Every leg dated and still no date out of the arithmetic. Not a state the
   * classes in the published authorities produce, and said plainly rather than
   * left blank, because a blank here is the thing this whole answer replaces. */
  return answer('Not worked out',
    'Every date this class runs from is known, and LGERP still cannot turn them into a due date. Ask a records manager to check the class against the published authority.');
}

/**
 * WHAT AN UNDATED LEG IS WAITING FOR, AND WHO HAS TO DO SOMETHING ABOUT IT.
 *
 * Three answers, and the distinction between them is the one a records officer
 * actually needs: 493 of the 1,491 exported trigger rows are an action-completed
 * date that arrives by itself, and most of the rest are a fact about the world
 * that somebody has to type in. Reading "awaiting trigger" against both is how
 * an officer either waits for ever on a date nothing will ever supply, or goes
 * looking for a field to fill in on a record that is filling it in by itself.
 *
 * The list of automatic sources is `disposal.trigger_auto_source`'s and is not
 * restated: the leg arrives here carrying its own answer, so adding a fourth
 * source in the migration cannot leave this saying there is no source.
 */
function waitingWords(waiting: DueLeg[], register: string): Array<{ label: string; detail: string }> {
  const seen = new Map<string, { label: string; detail: string }>();
  for (const leg of waiting) {
    /* THE RECORD'S OWN EVENT. Only where the record IS the thing that gets
     * completed. The same date name on a rate assessment is the manual case
     * below, because `disposal.auto_trigger_date` will never fill it in there
     * and telling an officer to wait for it would mean waiting for ever. */
    if (leg.auto === 'service_request.finalised_date' && register === 'service_request') {
      seen.set('request', {
        label: 'When this request is completed',
        detail: 'Nobody has to type anything: LGERP takes the date off the request the moment it is completed, and the documents on it fall due '
          + 'from there. Until then nothing on this record can be destroyed.',
      });
      continue;
    }
    /* A FACT ABOUT EACH FILE, NOT ABOUT THE RECORD. The document's own date and
     * the date it was registered are per-document by nature, so the record has
     * no single answer and must not invent one. */
    if (leg.auto === 'record.document_date' || leg.auto === 'record.registered_at') {
      seen.set('document', {
        label: 'Each document has its own date',
        detail: `This class runs from a date that belongs to each document rather than to the record (${leg.name}), so the dates are on the rows below.`,
      });
      continue;
    }
    /* THE NAME GOES AFTER A COLON, AND NOWHERE ELSE IN THE SENTENCE.
     * `disposal.trigger_name` answers with the authority's own noun where it
     * gave one ('Completed Date') and with a CLAUSE where the vocabulary did
     * ('The record becomes inactive'). Grafting either into the middle of a
     * sentence gets one of them wrong, and it is the published authorities'
     * wording, so it cannot be normalised without changing what the class says. */
    seen.set(`manual:${leg.name}`, {
      label: `Waiting on: ${leg.name}`,
      detail: 'This is not a date LGERP records anywhere, so nothing can work it out. A records officer records it against the document, '
        + 'with "Record the date" on the rows below, and the retention runs from there.',
    });
  }
  return [...seen.values()];
}

/** Is this a register the headline can be answered for at all? Both callers ask
 *  before they ask for it, and each refuses in its own words. */
export function isRecordsRegister(register: string): boolean {
  return RECORDS_REGISTERS.includes(register);
}

/**
 * WHAT THIS RECORD IS FILED AS, WITHOUT LOOKING AT ITS DOCUMENTS.
 *
 * Deliberately no document walk. Both callers already have the documents in
 * hand, each for its own reasons and both through the one shared FROM clause
 * (records/file-documents.sql.ts), so a walk here would make every Documents
 * screen in the product pay for the descent twice to answer a question that is
 * about the record and not about the file. That cost is the reason this answer
 * was on two screens instead of twelve, so a fix that spread the cost with it
 * would not be a fix.
 *
 * What it does cost: one small statement for the mapping, one for the record's
 * own type where the register has types, and nothing at all for the outcome on
 * the ten registers that have no outcome rules.
 */
export async function recordHeadline(
  tenant: TenantService, council: string, register: string, recordId: string,
): Promise<RecordHeadline> {
  const routes = routesForRegister(register);
  const typed = routes.find((r) => r.kind === 'type') ?? null;

  /* The record's OWN type, read from the record rather than from its documents:
   * a record with no documents yet still has a type, and its screen must be able
   * to say what will happen to the first file somebody attaches. That is the
   * question an officer is actually asking. */
  let recordType: { typeKey: string; typeLabel: string } | null = null;
  const typeSql = typed ? recordTypeSqlFor(typed.entityCode) : null;
  if (typeSql) {
    const r = (await tenant.query<any>(council, typeSql, [recordId]))[0];
    if (r?.typeKey) recordType = { typeKey: String(r.typeKey), typeLabel: String(r.typeLabel ?? r.typeKey) };
  }

  const mapping = await effectiveMapping(
    tenant, council, register, typed?.entityCode ?? null, recordType?.typeKey ?? null);

  /* WHAT HAPPENED TO THE RECORD, WHICH FOR A DEVELOPMENT APPLICATION IS THE
   * ANSWER AND NOT A FOOTNOTE. FA450 classes applications by their outcome, so a
   * screen that showed only the TYPE mapping would print "destroy 10 years after
   * the Disposal Date" over a refused application whose file is actually on
   * FA450-09.06: right about the rule, wrong about every document under it,
   * which is the exact failure this whole answer exists to end for the mapping.
   *
   * Null for a register with no outcome rules, and for a record whose outcome
   * has not happened yet. An application still being assessed IS an application
   * of its type, and the mapping above is the whole truth about it. */
  const outcome = outcomeEntity(register) ? await recordedOutcome(tenant, council, register, recordId) : null;

  /* AND WHEN THAT FALLS DUE, FOR THE CLASS THAT ACTUALLY GOVERNS.
   *
   * The outcome's class where an outcome has decided, exactly as the document
   * counts are taken against it: a due date worked out from a lodgement mapping
   * the outcome has already superseded would be a confident wrong date, printed
   * under the very sentence that says the outcome moved the file.
   *
   * IT RIDES ON `mapping` ON PURPOSE. `mapping` is the object both endpoints
   * hand to the screen whole; a new field on this interface would reach the
   * Records panel and be silently absent from the Documents list, which is the
   * exact split this module exists to close. One field, one component, twelve
   * registers.
   *
   * Skipped entirely where nothing is mapped, which costs the unmapped record
   * nothing and is already answered above in words. */
  const governingClassId = (outcome?.classId as string | null | undefined) ?? mapping.classId;
  const governingClass: DueClass = outcome?.classId
    ? { disposalAction: (outcome.disposalAction as string | null) ?? null,
        requiresReview: (outcome.requiresReview as boolean | null) ?? null,
        authorityLoadState: (outcome.authorityLoadState as string | null) ?? null }
    : { disposalAction: (mapping.disposalAction as string | null) ?? null,
        requiresReview: (mapping.requiresReview as boolean | null) ?? null,
        authorityLoadState: (mapping.authorityLoadState as string | null) ?? null };
  mapping.due = governingClassId
    ? await recordDue(tenant, council, register, recordId, governingClassId, governingClass)
    : null;

  return {
    register, registerLabel: registerLabel(register),
    route: routes.map((r) => ({ entityCode: r.entityCode, kind: r.kind, label: r.label, configuredAt: r.configuredAt })),
    recordType, mapping, outcome,
  };
}

/**
 * WHICH MAPPING GOVERNS, AND WHERE IT CAME FROM.
 *
 * The same precedence as `disposal.class_for_record` (migration 0225): the type,
 * then the register, then the classification map, asked as three separate
 * questions so the answer can NAME the one that answered. "Filed at 450.28.03"
 * is useful; "filed at 450.28.03 because nobody has mapped this type and the
 * register default caught it" is what tells a records manager whether there is
 * work to do.
 *
 * It is not a second implementation of the precedence: the classes are the same
 * three lookups the SQL function makes, in the same order, and each document row
 * carries what `class_for_record` itself answers for it. If those two ever
 * disagreed the screen would show it, because a document promising a class the
 * record's own mapping does not name is counted as neither inheriting nor about
 * to inherit.
 */
async function effectiveMapping(
  tenant: TenantService, council: string, register: string,
  entityCode: string | null, typeKey: string | null,
): Promise<MappingHeadline> {
  /* A CLASS ONLY COUNTS AS AN ANSWER WHERE IT CAN ACTUALLY BE SENTENCED TO,
   * which is `disposal.class_for_record`'s own test (`is_active AND NOT
   * is_heading`, migration 0233) and was missing from every arm of this one.
   * A mapping left pointing at a withdrawn class, or at a heading, was named in
   * the headline as though it governed, while `class_for_record` refused it and
   * every document row underneath read "Not sentenced yet". The screen said the
   * record was filed somewhere and the register said it was filed nowhere.
   *
   * Written as a subquery per arm rather than a join, so the COALESCE below
   * still falls THROUGH a dead mapping to the next source, exactly as the SQL
   * function does, instead of stopping at it. */
  const live = (classIdExpr: string) =>
    `(SELECT lc.id FROM disposal.class lc
       WHERE lc.id = (${classIdExpr}) AND lc.is_active AND NOT lc.is_heading)`;
  const byType = live(`CASE WHEN $2::text IS NOT NULL AND $3::text IS NOT NULL
                            THEN disposal.class_for_type($2, $3) END`);
  const byRegister = live(`disposal.class_for_register($1)`);
  const byMap = live(`SELECT cm.disposal_class_id FROM platform.record_class_map cm
                       WHERE cm.is_active AND lower(cm.register_code) = lower($1)
                         AND cm.document_type IS NULL`);
  const row = (await tenant.query<any>(council,
    `WITH chosen AS (
       SELECT CASE
                WHEN ${byType}     IS NOT NULL THEN 'type'
                WHEN ${byRegister} IS NOT NULL THEN 'register'
                WHEN ${byMap}      IS NOT NULL THEN 'classification_map'
                ELSE 'none' END AS source,
              COALESCE(${byType}, ${byRegister}, ${byMap}) AS class_id
     )
     SELECT ch.source,
            ts.id                    AS "mappingId",
            ts.entity_code           AS "mappingEntityCode",
            ts.type_key              AS "mappingTypeKey",
            ts.type_label            AS "mappingTypeLabel",
            ts.edrms_record_type     AS "edrmsRecordType",
            ts.edrms_container       AS "edrmsContainer",
            cl.number                AS "classificationNumber",
            cl.name                  AS "classificationName",
            ${CLASS_COLUMNS}
       FROM chosen ch
       LEFT JOIN disposal.type_sentence ts
              ON ts.id = CASE ch.source
                           WHEN 'type'     THEN disposal.type_sentence_for($2, $3)
                           WHEN 'register' THEN (SELECT x.id FROM disposal.type_sentence x
                                                  WHERE x.entity_code = disposal.normalise_register($1)
                                                    AND x.type_key IS NULL LIMIT 1)
                         END
       LEFT JOIN disposal.classification cl ON cl.id = ts.classification_id
       LEFT JOIN disposal.class          c  ON c.id  = ch.class_id
       LEFT JOIN disposal.authority      a  ON a.id  = c.authority_id`,
    [register, entityCode, typeKey]))[0] ?? { source: 'none' };

  const cls = withClassPhrase(row);
  return {
    ...cls,
    /** Where the decision came from, in the words a person would use. */
    sourceLabel: sourceWords(row.source, register, row.mappingTypeLabel, !!entityCode),
    /**
     * The whole thing as one line, which is what the headline prints:
     *   "450.28.03 Abandoned vehicles · destroy 7 years after the Completed Date"
     * The classification half is dropped where a council sentences without a
     * scheme, rather than printing a dangling separator.
     */
    sentence: cls.classId
      ? [[row.classificationNumber, row.classificationName].filter(Boolean).join(' ')
         || classRef(row.authority, row.classNo),
         String(cls.phrase || '').replace(/^(\w)/, (m: string) => m.toLowerCase())]
        .filter(Boolean).join(' · ')
      : null,
    classRef: cls.classId ? classRef(row.authority, row.classNo) : null,
    /* Filled in by `recordHeadline`, which is the only caller that knows which
     * class actually governs once an outcome has had its say. Declared here so
     * the field exists on every mapping rather than appearing on some. */
    due: null,
  } as unknown as MappingHeadline;
}

/**
 * WHAT HAPPENED TO THIS RECORD, AND WHAT THAT FILED IT AS.
 *
 * Lifted out of OutcomeSentencingService so that both endpoints printing the
 * record-level answer read the identical four facts. It was the last part of the
 * answer that lived in one service and was therefore reachable from one screen:
 * a permit's Documents tab would otherwise print the lodgement mapping over a
 * file its outcome had already moved somewhere else.
 *
 * Four statements rather than one, and each is index-driven. The held and the
 * released counts are deliberately separate: the held query rides
 * `idx_sentence_outcome_review` and the released one
 * `idx_sentence_outcome_released`, and folding either into the other would drop
 * a predicate and turn it into a scan of every sentence in the register with a
 * containment walk per row.
 */
export async function recordedOutcome(
  tenant: TenantService, council: string, entityCode: string, recordId: string,
): Promise<Record<string, unknown> | null> {
  const row = (await tenant.query<any>(council,
    `SELECT ro.entity_code AS "entityCode", ro.record_id AS "recordId", ro.reason,
            ro.decided_at AS "decidedAt", ro.documents_moved AS "documentsMoved",
            u.display_name AS "decidedBy",
            r.id AS "ruleId", r.seq AS "ruleSeq", r.label AS "ruleLabel",
            ${CLASS_COLUMNS}
       FROM disposal.record_outcome ro
       LEFT JOIN disposal.outcome_rule r ON r.id = ro.rule_id
       LEFT JOIN disposal.class     c ON c.id = ro.class_id
       LEFT JOIN disposal.authority a ON a.id = c.authority_id
       LEFT JOIN platform.app_user  u ON u.id = ro.decided_by
      WHERE ro.entity_code = $1 AND ro.record_id = $2`, [entityCode, recordId]))[0];
  const open = await tenant.query<any>(council,
    `SELECT q.id, q.question, q.asked_at AS "askedAt", r.label AS "ruleLabel"
       FROM disposal.outcome_question q
       JOIN disposal.outcome_rule r ON r.id = q.rule_id
      WHERE q.entity_code = $1 AND q.record_id = $2 AND q.answered_at IS NULL
      ORDER BY q.asked_at`, [entityCode, recordId]);
  const held = (await tenant.query<any>(council,
    `SELECT count(*)::int AS n, min(s.outcome_review_note) AS note
       FROM disposal.record_sentence s
       CROSS JOIN LATERAL disposal.file_record_of(s.blob_table, s.row_id) fr
      WHERE s.awaiting_outcome_review AND fr.entity_code = $1 AND fr.record_id = $2`,
    [entityCode, recordId]))[0] ?? { n: 0, note: null };

  /* AND WHETHER SOMEBODY HAS ALREADY RELEASED THIS FILE (0236).
   *
   * On the screen because "held" and "held, then released by Jo on the 3rd" are
   * different answers, and after 0236 the second one is permanent: re-running
   * the outcome will not put the file back in the queue. Somebody looking for it
   * there has to be able to see where it went. */
  const rel = (await tenant.query<any>(council,
    `SELECT count(*)::int AS n, max(s.outcome_review_released_at) AS at,
            max(u.display_name) AS "by"
       FROM disposal.record_sentence s
       CROSS JOIN LATERAL disposal.file_record_of(s.blob_table, s.row_id) fr
       LEFT JOIN platform.app_user u ON u.id = s.outcome_review_released_by
      WHERE s.outcome_review_released_at IS NOT NULL
        AND fr.entity_code = $1 AND fr.record_id = $2`,
    [entityCode, recordId]))[0] ?? { n: 0, at: null, by: null };

  if (!row && !open.length && Number(held.n) === 0 && Number(rel.n) === 0) return null;
  return {
    ...(row ? { ...withClassPhrase(row), classRef: row.classId ? classRef(row.authority, row.classNo) : null } : {}),
    questions: open,
    heldForReview: Number(held.n ?? 0),
    heldNote: held.note ?? null,
    /** How many documents on this file a person has released from an outcome
     *  review hold, and who did it last. Zero is the ordinary answer. */
    releasedFromReview: Number(rel.n ?? 0),
    releasedAt: rel.at ?? null,
    releasedBy: rel.by ?? null,
  };
}

/**
 * WHERE THE GOVERNING DECISION CAME FROM, in the words a person would use.
 *
 * The headline says WHICH, because "unmapped, and the register default caught
 * it" and "your council decided this" are the same class and completely
 * different facts.
 *
 * These four sentences are printed verbatim on every screen that shows the
 * record-level answer, so they are stated once here and paraphrased nowhere.
 */
export function sourceWords(source: string, register: string, typeLabel: string | null, hasTypes: boolean): string {
  switch (source) {
    case 'type':
      return `This ${typeLabel ? `record type (${typeLabel})` : 'record type'} is mapped to it`;
    case 'register':
      // Two different facts wear the same word. Where the register HAS record
      // types, falling back to the register mapping means this type is not
      // mapped yet and there is work to do; where it has none (a rate
      // assessment, a customer file) the register mapping IS the decision, and
      // saying "this record type has no mapping of its own" would send a records
      // manager looking for a screen that does not exist.
      return hasTypes
        ? `The ${registerLabel(register).toLowerCase()} register is mapped to it — this record type has no mapping of its own`
        : `The ${registerLabel(register).toLowerCase()} register is mapped to it — these records have no type to map separately`;
    case 'classification_map':
      return `The classification map’s default for the ${registerLabel(register).toLowerCase()} register`;
    default:
      return `Nothing is mapped yet, so these documents are counted as unsentenced rather than filed under something nobody chose`;
  }
}
